import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToolCallResult, ToolManifestItem } from '../src/api/mcp-client.js';
import { CommandContext } from '../src/commands/context.js';
import { followPoll, FollowDeps, operationFailure, pollNow, taskFailure, TaskView, watchTask } from '../src/commands/follow.js';
import { runToolCommand } from '../src/commands/tools.js';
import { CliError, ExitCode } from '../src/output/exit-codes.js';

const tool = (name: string): ToolManifestItem => ({
    name,
    domain: 'testes',
    cliPath: `testes.${name}`,
    effect: 'read',
    description: '',
    inputSchema: {}
});

type Follow = (ctx: CommandContext, deps: FollowDeps) => Promise<{ result: ToolCallResult; stopped: boolean }>;

const poll = { tool: 'poll', arguments: { job: 'campaign', requestId: 'req-1' } };
const processing: ToolCallResult = { data: { status: 'PROCESSING' }, activeCompany: null, poll };
const stillProcessing: ToolCallResult = { data: { status: 'PROCESSING', requestId: 'req-1' }, activeCompany: null };
const finished: ToolCallResult = { data: { status: 'READY', requestId: 'req-1', result: { campaignId: 'camp-1' } }, activeCompany: null };
const task = (status: string): ToolCallResult => ({ data: { task: { id: 'task-1', status } }, activeCompany: null });

describe('Ctrl+C depois que a leitura respondeu, enquanto a CLI ainda grava a empresa vista', () => {
    let stdout: string;

    beforeEach(() => {
        stdout = '';
        vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array): boolean => ((stdout += String(chunk)), true));
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    const run = async (name: string, answers: ToolCallResult[], extra: Record<string, unknown> = {}): Promise<CliError> => {
        const last: number = answers.length;
        let observed = 0;
        const ctx = {
            output: { json: true, quiet: true },
            mcp: { callTool: async () => answers.shift() },
            manifest: {
                activeCompany: async () => undefined,
                observeCompany: async () => void (++observed === last && process.emit('SIGINT'))
            }
        } as unknown as CommandContext;
        return (await runToolCommand(ctx, tool(name), {}, false, extra).catch((error: unknown) => error)) as CliError;
    };

    it('F1 poll com o resultado final: mostra o resultado e sai com 130', async () => {
        const error = await run('generate_campaign', [processing, finished]);

        expect(error?.exitCode).toBe(130);
        expect(JSON.parse(stdout)).toEqual(finished);
    });

    it('F2 poll ainda em andamento: sai com 130 e diz como buscar o resultado', async () => {
        const error = await run('generate_campaign', [processing, stillProcessing]);

        expect(error?.exitCode).toBe(130);
        expect(error.message).toContain('zoppy call poll --arg job=campaign --arg requestId=req-1');
        expect(stdout).toBe('');
    });

    it.each(['completed', 'failed'])('F3 --watch com a tarefa já terminada (%s): mostra o estado final e sai com 130', async (status) => {
        const error = await run('get_task', [task(status)], { watch: true, interval: 1 });

        expect(error?.exitCode).toBe(130);
        expect(JSON.parse(stdout)).toEqual(task(status));
    });
});

describe('espera de uma operação que não termina', () => {
    let stderr: string;

    beforeEach(() => {
        stderr = '';
        vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array): boolean => ((stderr += String(chunk)), true));
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    const run = async (follow: Follow, failingCall?: number): Promise<{ error: CliError; calls: number; pauses: number }> => {
        let calls = 0;
        let pauses = 0;
        const callTool = async (): Promise<ToolCallResult> => {
            calls += 1;
            if (calls === failingCall) throw new CliError('Falha simulada', ExitCode.Transient);
            return stillProcessing;
        };
        const ctx = {
            output: { json: true, quiet: false },
            mcp: { callTool },
            manifest: { activeCompany: async () => undefined, observeCompany: async () => undefined }
        } as unknown as CommandContext;
        const deps: FollowDeps = {
            sleep: async () => void (pauses += 1),
            interruption: () => ({
                stopped: false,
                signal: new Promise<void>(() => undefined),
                abort: new AbortController().signal,
                dispose: () => undefined
            })
        };
        const error = (await follow(ctx, deps).catch((e: unknown) => e)) as CliError;
        return { error, calls, pauses };
    };

    const fromTool: Follow = (ctx: CommandContext, deps: FollowDeps): ReturnType<Follow> => followPoll(ctx, processing, deps);
    const fromPoll: Follow = (ctx: CommandContext, deps: FollowDeps): ReturnType<Follow> => pollNow(ctx, poll.arguments, deps);

    it.each<[string, Follow, number]>([
        ['de uma tool assíncrona', fromTool, 30],
        ['do próprio poll', fromPoll, 29]
    ])(
        'F4 a partir %s, para no limite de 30 consultas com exit 7 e a diretiva para repetir depois',
        async (_origin, follow, expectedPauses) => {
            const { error, calls, pauses } = await run(follow);

            expect(error.exitCode).toBe(7);
            expect(error.details).toEqual({ poll });
            expect(calls).toBe(30);
            expect(pauses).toBe(expectedPauses);
        }
    );

    it.each([
        ['na penúltima consulta avisa que tenta de novo', 29, 1],
        ['na última consulta não promete outra tentativa', 30, 0]
    ])('F7 falha temporária %s', async (_case, failingCall, notices) => {
        const { error, calls } = await run(fromPoll, failingCall);

        expect(error.exitCode).toBe(7);
        expect(calls).toBe(30);
        expect(stderr.split('tentando de novo')).toHaveLength(notices + 1);
    });
});

describe('--watch com resposta 200 sem a tarefa', () => {
    const NOTICE = 'Falha temporária ao ler a tarefa (A resposta veio sem a tarefa.); tentando de novo.';
    const withoutTask = { data: {}, activeCompany: null } as ToolCallResult;
    const networkFailure = new CliError('Falha simulada', ExitCode.Transient);
    let stderr: string;

    beforeEach(() => {
        stderr = '';
        vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array): boolean => ((stderr += String(chunk)), true));
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    const watch = async (answers: unknown[]): Promise<{ outcome: unknown; calls: number }> => {
        let calls = 0;
        const callTool = async (): Promise<unknown> => {
            if (calls === answers.length) throw new CliError('Passou do limite de leituras', ExitCode.Generic);
            const answer: unknown = answers[calls++];
            if (answer instanceof Error) throw answer;
            return answer;
        };
        const ctx = {
            output: { json: true, quiet: false },
            mcp: { callTool },
            manifest: { activeCompany: async () => undefined, observeCompany: async () => undefined }
        } as unknown as CommandContext;
        const deps: FollowDeps = {
            sleep: async () => undefined,
            interruption: () => ({
                stopped: false,
                signal: new Promise<void>(() => undefined),
                abort: new AbortController().signal,
                dispose: () => undefined
            })
        };
        const outcome: unknown = await watchTask(ctx, tool('get_task'), { taskId: 'task-1' }, 1, deps).catch((error: unknown) => error);
        return { outcome, calls };
    };

    it.each<[string, unknown]>([
        ['data vazio', withoutTask],
        ['sem data', { activeCompany: null }],
        ['task nula', { data: { task: null }, activeCompany: null }],
        ['task sem status', { data: { task: { id: 'task-1' } }, activeCompany: null }],
        ['página HTML', '<html></html>']
    ])('F13 %s: avisa 3 vezes e para na quarta leitura com exit 7', async (_case, answer) => {
        const { outcome, calls } = await watch(Array.from({ length: 10 }, () => answer));

        expect(outcome).toMatchObject({ message: 'A resposta veio sem a tarefa.', exitCode: 7 });
        expect(calls).toBe(4);
        expect(stderr.trimEnd().split('\n')).toEqual([NOTICE, NOTICE, NOTICE]);
    });

    it('F14 uma leitura boa zera a conta, e a tarefa segue até terminar', async () => {
        const threeWithoutTask: unknown[] = [withoutTask, withoutTask, withoutTask];
        const { outcome, calls } = await watch([...threeWithoutTask, task('running'), ...threeWithoutTask, task('completed')]);

        expect(outcome).toMatchObject({ task: { id: 'task-1', status: 'completed' }, stopped: false });
        expect(calls).toBe(8);
    });

    it('F15 falha de rede e resposta sem a tarefa somam na mesma conta', async () => {
        const { outcome, calls } = await watch([networkFailure, withoutTask, networkFailure, withoutTask, task('completed')]);

        expect(outcome).toMatchObject({ exitCode: 7 });
        expect(calls).toBe(4);
    });
});

describe('tarefa pausada', () => {
    const paused: TaskView = { id: 'task-1', status: 'paused', statusLabel: 'pausada' };
    const asking = (question: TaskView['question']): TaskView => ({ ...paused, statusLabel: 'esperando resposta', question });

    it('F8 com pergunta e opções: mostra as duas e o comando para responder', () => {
        const error = taskFailure(asking({ text: 'Qual público usar?', options: ['VIP', 'Novos'] }));

        expect(error?.exitCode).toBe(1);
        expect(error?.message.split('\n')).toEqual([
            'A tarefa espera a sua resposta: "Qual público usar?"',
            'Opções:',
            '- "VIP"',
            '- "Novos"',
            'Responda com: zoppy tasks resume task-1 --answer "<sua resposta>"'
        ]);
        expect(error?.details).toEqual({ taskId: 'task-1', status: 'paused' });
    });

    it('F10 controle de 8 bits, quebra de linha e direção Unicode, que o JSON deixa passar, também saem escapados', () => {
        const message = taskFailure(
            asking({ text: 'Qual?\u009b2J\u0085fim', options: ['\u009d0;x\u009c\u007f', 'A\u2028B\u2029C', 'D\u202eE\u2066F'] })
        )?.message;

        expect(message).toContain('"Qual?\\u009b2J\\u0085fim"');
        expect(message).toContain('- "\\u009d0;x\\u009c\\u007f"');
        expect(message).toContain('- "A\\u2028B\\u2029C"');
        expect(message).toContain('- "D\\u202eE\\u2066F"');
        expect(message).not.toMatch(/[\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/);
    });

    it('F9 pergunta sem opções: não mostra a lista', () => {
        expect(taskFailure(asking({ text: 'Qual o prazo?', options: [] }))?.message.split('\n')).toEqual([
            'A tarefa espera a sua resposta: "Qual o prazo?"',
            'Responda com: zoppy tasks resume task-1 --answer "<sua resposta>"'
        ]);
    });

    it('F12 caractere de controle na pergunta ou na opção sai escapado, sem agir no terminal', () => {
        const message = taskFailure(asking({ text: 'Qual?\n\u001b[2J', options: ['A\rB'] }))?.message;

        expect(message).toContain('"Qual?\\n\\u001b[2J"');
        expect(message).toContain('- "A\\rB"');
        expect(message).not.toContain('\r');
        expect(message).not.toContain('\u001b');
    });

    it.each([
        ['servidor antigo, sem question', paused],
        ['pausa sem pergunta', { ...paused, question: null }]
    ])('F11 %s: continua sugerindo só o resume', (_case, task) => {
        expect(taskFailure(task)?.message).toBe('A tarefa parou com status "pausada". Retome com: zoppy tasks resume task-1');
    });
});

describe('resposta que só parece uma operação', () => {
    it('F5 PROCESSING sem diretiva, em tool que não é poll: devolve a resposta sem consultar', async () => {
        await expect(followPoll({} as CommandContext, stillProcessing)).resolves.toEqual({ result: stillProcessing, stopped: false });
    });

    it.each([undefined, ''])('F6 FAILED sem requestId (%j) não vira falha de operação', (requestId) => {
        expect(operationFailure({ data: { status: 'FAILED', requestId }, activeCompany: null })).toBeUndefined();
    });
});

describe('diretiva poll vinda da resposta', () => {
    const catalog: ToolManifestItem[] = [
        tool('get_report'),
        ...(['draft', 'live', 'irreversible'] as const).map((effect) => ({ ...tool(`tool_${effect}`), effect })),
        { name: 'sem_effect' } as ToolManifestItem
    ];
    const directive = (name: unknown, args: unknown = { id: '1' }): ToolCallResult =>
        ({ data: { status: 'PROCESSING' }, activeCompany: null, poll: { tool: name, arguments: args } }) as ToolCallResult;

    const follow = async (
        first: ToolCallResult,
        answers: ToolCallResult[],
        lookup: () => ToolManifestItem[] = () => catalog
    ): Promise<{ outcome: unknown; called: string[] }> => {
        const called: string[] = [];
        const ctx = {
            output: { json: true, quiet: true },
            mcp: { callTool: async (name: string) => (called.push(name), answers.shift()) },
            manifest: {
                activeCompany: async () => undefined,
                observeCompany: async () => undefined,
                lookup: async (match: (item: ToolManifestItem) => boolean) => lookup().find(match)
            }
        } as unknown as CommandContext;
        const deps: FollowDeps = {
            sleep: async () => undefined,
            interruption: () => ({
                stopped: false,
                signal: new Promise<void>(() => undefined),
                abort: new AbortController().signal,
                dispose: () => undefined
            })
        };
        const outcome: unknown = await followPoll(ctx, first, deps).catch((error: unknown) => error);
        return { outcome, called };
    };

    const unavailable = (): ToolManifestItem[] => {
        throw new CliError('Falha simulada', ExitCode.Transient);
    };

    it.each<[string, ToolCallResult, (() => ToolManifestItem[])?]>([
        ['tool draft', directive('tool_draft')],
        ['tool live', directive('tool_live')],
        ['tool irreversible', directive('tool_irreversible')],
        ['tool sem effect no catálogo', directive('sem_effect')],
        ['tool fora do catálogo', directive('desconhecida')],
        ['catálogo que não pôde ser lido', directive('get_report'), unavailable],
        ['nome que não é texto', directive(7)],
        ['poll sem arguments', directive('poll', null)]
    ])('F16 %s: não é chamada e sai com 8', async (_case, first, lookup) => {
        const { outcome, called } = await follow(first, [finished], lookup);

        expect(outcome).toMatchObject({ exitCode: 8, message: expect.stringContaining('Confira o estado atual antes de repetir') });
        expect(called).toEqual([]);
    });

    it('F17 tool que o catálogo diz ser read: é seguida até o resultado', async () => {
        const { outcome, called } = await follow(directive('get_report'), [finished]);

        expect(outcome).toEqual({ result: finished, stopped: false });
        expect(called).toEqual(['get_report']);
    });

    it('F18 diretiva que passa a apontar para uma alteração no meio da espera: para com 8 sem chamá-la', async () => {
        const { outcome, called } = await follow(processing, [directive('tool_draft'), finished]);

        expect(outcome).toMatchObject({ exitCode: 8 });
        expect(called).toEqual(['poll']);
    });

    it('F19 poll é seguida sem consultar o catálogo', async () => {
        const { outcome, called } = await follow(processing, [finished], unavailable);

        expect(outcome).toEqual({ result: finished, stopped: false });
        expect(called).toEqual(['poll']);
    });
});
