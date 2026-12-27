import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToolCallResult, ToolManifestItem } from '../src/api/mcp-client.js';
import { CommandContext } from '../src/commands/context.js';
import { followPoll, FollowDeps, operationFailure, pollNow } from '../src/commands/follow.js';
import { runToolCommand } from '../src/commands/tools.js';
import { CliError } from '../src/output/exit-codes.js';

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
    it.each<[string, Follow]>([
        ['de uma tool assíncrona', (ctx: CommandContext, deps: FollowDeps): ReturnType<Follow> => followPoll(ctx, processing, deps)],
        ['do próprio poll', (ctx: CommandContext, deps: FollowDeps): ReturnType<Follow> => pollNow(ctx, poll.arguments, deps)]
    ])('F4 a partir %s, para no limite de 30 consultas com exit 7 e a diretiva para repetir depois', async (_origin, follow) => {
        let calls = 0;
        const ctx = {
            output: { json: true, quiet: true },
            mcp: { callTool: async () => ((calls += 1), stillProcessing) },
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

        const error = (await follow(ctx, deps).catch((e: unknown) => e)) as CliError;

        expect(error.exitCode).toBe(7);
        expect(error.details).toEqual({ poll });
        expect(calls).toBe(30);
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
