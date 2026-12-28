import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmationRequiredError, McpClient, ToolCallResult, ToolManifestItem } from '../src/api/mcp-client.js';
import { SessionManager } from '../src/auth/session-manager.js';
import { Session, SessionStore, StoreData } from '../src/auth/session-store.js';
import { ConfirmIo } from '../src/commands/confirm.js';
import { CommandContext } from '../src/commands/context.js';
import { invokeTool } from '../src/commands/invoke.js';
import { runToolCommand } from '../src/commands/tools.js';
import { ManifestCache } from '../src/manifest/manifest-cache.js';
import { ManifestService } from '../src/manifest/manifest-service.js';
import { CliError } from '../src/output/exit-codes.js';

const tool = (name: string, effect: ToolManifestItem['effect']): ToolManifestItem => ({
    name,
    domain: 'testes',
    cliPath: `testes.${name}`,
    effect,
    description: 'Ferramenta de teste.',
    inputSchema: {}
});

const challenge = (confirmationId: string): ConfirmationRequiredError =>
    new ConfirmationRequiredError(
        { confirmationId, summary: 'Editar o modelo em uso "Boas-vindas".', impact: 'Muda as próximas mensagens.', effect: 'live' },
        { errorType: 'CONFIRMATION_REQUIRED', details: { confirmationId } }
    );

interface FakeState {
    calls: Array<string | undefined>;
    forgottenBeforeCall: number[];
    invalidated: number;
    forgotten: number;
    observed: unknown[];
}

function fakeContext(answers: Array<ToolCallResult | Error>, confirmsRemotely: boolean = true): { ctx: CommandContext; state: FakeState } {
    const state: FakeState = { calls: [], forgottenBeforeCall: [], invalidated: 0, forgotten: 0, observed: [] };
    const ctx = {
        output: { json: true, quiet: true },
        mcp: {
            callTool: async (_name: string, _args: unknown, confirmationId?: string): Promise<ToolCallResult> => {
                state.calls.push(confirmationId);
                state.forgottenBeforeCall.push(state.forgotten);
                const next = answers.shift();
                if (next instanceof Error) throw next;
                return next as ToolCallResult;
            }
        },
        manifest: {
            activeCompany: async () => ({ id: 'c-1', name: 'Loja Exemplo' }),
            observeCompany: async (company: unknown) => void state.observed.push(company),
            confirmsRemotely: async () => confirmsRemotely,
            invalidate: async () => void (state.invalidated += 1),
            forgetCurrent: async () => void (state.forgotten += 1)
        }
    } as unknown as CommandContext;
    return { ctx, state };
}

const terminal = (...answers: string[]): ConfirmIo & { questions: string[] } => {
    const questions: string[] = [];
    return {
        interactive: true,
        questions,
        ask: async (question: string) => (questions.push(question), answers.length > 1 ? (answers.shift() as string) : (answers[0] ?? ''))
    };
};

const ok: ToolCallResult = { data: { ok: true }, activeCompany: { id: 'c-1', name: 'Loja Exemplo' } };

interface RealManifestHarness {
    ctx: CommandContext;
    manifest: ManifestService;
    calls: Array<string | undefined>;
}

async function withRealManifest(
    tools: ToolManifestItem[],
    answers: Array<ToolCallResult | Error>,
    run: (harness: RealManifestHarness) => Promise<void>
): Promise<void> {
    const cacheDir: string = await mkdtemp(join(tmpdir(), 'zoppy-invoke-company-'));
    try {
        const session: Session = { env: 'prod', apiUrl: 'https://api', clientId: 'dcr_1', scope: 'mcp:operate' } as Session;
        const sessions: SessionManager = new SessionManager(
            { read: async () => ({ activeEnv: 'prod', sessions: { prod: session } }) } as unknown as SessionStore,
            undefined
        );
        const calls: Array<string | undefined> = [];
        const queue: Array<ToolCallResult | Error> = [...answers];
        const mcp: McpClient = {
            listTools: async (): Promise<ToolManifestItem[]> => tools,
            callTool: async (_name: string, _args: unknown, confirmationId?: string): Promise<ToolCallResult> => {
                calls.push(confirmationId);
                const next: ToolCallResult | Error | undefined = queue.shift();
                if (next instanceof Error) throw next;
                return next as ToolCallResult;
            }
        } as unknown as McpClient;
        const manifest: ManifestService = new ManifestService(new ManifestCache(cacheDir), mcp, sessions);
        await manifest.observeCompany({ id: 'c-1', name: 'Loja A' });
        const ctx: CommandContext = { output: { json: true, quiet: true }, mcp, manifest, sessions } as unknown as CommandContext;
        await run({ ctx, manifest, calls });
    } finally {
        await rm(cacheDir, { recursive: true, force: true });
    }
}

describe('invokeTool', () => {
    it('I1 no terminal, quando o servidor confirma a tool, só a pergunta dele aparece, com resumo, impacto e empresa', async () => {
        const { ctx, state } = fakeContext([challenge('conf-1'), ok]);
        const io = terminal('s');

        await invokeTool(ctx, tool('accept_opportunity', 'live'), {}, false, io);

        expect(io.questions).toHaveLength(1);
        expect(io.questions[0]).toContain('Editar o modelo em uso "Boas-vindas".');
        expect(io.questions[0]).toContain('Muda as próximas mensagens.');
        expect(io.questions[0]).toContain('Empresa ativa: Loja Exemplo (c-1)');
        expect(state.calls).toEqual([undefined, 'conf-1']);
    });

    it.each(['live', 'irreversible', 'destructive'])(
        'I14 no terminal, quando o servidor não confirma a tool %s, só a pergunta da CLI aparece e o não impede a chamada',
        async (effect: string) => {
            const accepted = fakeContext([ok], false);
            const refused = fakeContext([ok], false);
            const yes = terminal('s');
            const no = terminal('n');
            const sensitive = tool('delete_segment', effect as ToolManifestItem['effect']);

            await invokeTool(accepted.ctx, sensitive, {}, false, yes);
            const error = await invokeTool(refused.ctx, sensitive, {}, false, no).catch((e: unknown) => e);

            expect([yes.questions.length, no.questions.length]).toEqual([1, 1]);
            expect(yes.questions[0]).toContain('Empresa ativa: Loja Exemplo (c-1)');
            expect(accepted.state.calls).toEqual([undefined]);
            expect((error as CliError).exitCode).toBe(4);
            expect(refused.state.calls).toEqual([]);
        }
    );

    it.each([true, false])('I15 --yes não pergunta nada, com o servidor confirmando ou não (%s)', async (confirmsRemotely: boolean) => {
        const { ctx, state } = fakeContext(confirmsRemotely ? [challenge('conf-1'), ok] : [ok], confirmsRemotely);
        const io = terminal('n');

        await invokeTool(ctx, tool('delete_segment', 'irreversible'), {}, true, io);

        expect(io.questions).toEqual([]);
        expect(state.calls).toEqual(confirmsRemotely ? [undefined, 'conf-1'] : [undefined]);
    });

    it('I2 não ao desafio do servidor cancela com 4 sem repetir a chamada', async () => {
        const { ctx, state } = fakeContext([challenge('conf-1'), ok]);
        const io = terminal('n');

        const error = await invokeTool(ctx, tool('accept_opportunity', 'live'), {}, false, io).catch((e: unknown) => e);

        expect((error as CliError).exitCode).toBe(4);
        expect(state.calls).toEqual([undefined]);
    });

    it('I3 alvo mudou (novo desafio): exit 6 sem o confirmationId novo nos detalhes', async () => {
        const { ctx } = fakeContext([challenge('conf-1'), challenge('conf-2')]);

        const error = (await invokeTool(ctx, tool('accept_opportunity', 'live'), {}, true).catch((e: unknown) => e)) as CliError;

        expect(error.exitCode).toBe(6);
        expect(JSON.stringify(error.details)).not.toContain('conf-');
        expect(error.details).toEqual({
            summary: 'Editar o modelo em uso "Boas-vindas".',
            impact: 'Muda as próximas mensagens.',
            effect: 'live'
        });
    });

    it('I4 assume_company por qualquer caminho esquece o catálogo em cache e grava a empresa assumida', async () => {
        const assumed: ToolCallResult = { data: { id: 'c-2' }, activeCompany: { id: 'c-2', name: 'Outra Loja' } };
        const { ctx, state } = fakeContext([assumed]);

        await invokeTool(ctx, tool('assume_company', 'live'), { companyId: 'c-2' }, true);

        expect(state.forgotten).toBe(1);
        expect(state.observed).toEqual([{ id: 'c-2', name: 'Outra Loja' }]);
    });

    it.each<[string, ToolCallResult | Error]>([
        [
            'ficou pendente',
            {
                data: { status: 'PROCESSING', message: 'Continua no servidor.', nextStep: 'Não repita o comando.' },
                activeCompany: { id: 'c-1', name: 'Loja Exemplo' }
            }
        ],
        ['perdeu a resposta', new CliError('Tempo esgotado.', 7)],
        ['foi interrompida', new CliError('Interrompido.', 130)]
    ])('I5 troca de empresa que %s: esquece a empresa guardada em vez de mostrar a antiga', async (_name, answer) => {
        const { ctx, state } = fakeContext([answer]);

        await invokeTool(ctx, tool('assume_company', 'live'), { companyId: 'c-2' }, true).catch(() => undefined);

        expect(state.forgottenBeforeCall).toEqual([1]);
        expect(state.observed).toEqual([]);
    });

    it('I6 troca de empresa recusada repassa a recusa e deixa a empresa guardada esquecida', async () => {
        const { ctx, state } = fakeContext([new CliError('Empresa não encontrada.', 5)]);

        const error = (await invokeTool(ctx, tool('assume_company', 'live'), { companyId: 'c-9' }, true).catch(
            (e: unknown) => e
        )) as CliError;

        expect(error.exitCode).toBe(5);
        expect(state.forgottenBeforeCall).toEqual([1]);
        expect(state.observed).toEqual([]);
    });

    it('I7 pergunta do servidor na troca de empresa: o não cancela com 4 sem repetir; o sim grava a empresa assumida', async () => {
        const assumed: ToolCallResult = { data: { id: 'c-2' }, activeCompany: { id: 'c-2', name: 'Outra Loja' } };
        const refused = fakeContext([challenge('conf-1')]);
        const accepted = fakeContext([challenge('conf-1'), assumed]);
        const no = terminal('n');

        const error = await invokeTool(refused.ctx, tool('assume_company', 'draft'), { companyId: 'c-2' }, false, no).catch(
            (e: unknown) => e
        );
        await invokeTool(accepted.ctx, tool('assume_company', 'draft'), { companyId: 'c-2' }, false, terminal('s'));

        expect((error as CliError).exitCode).toBe(4);
        expect(no.questions).toHaveLength(1);
        expect(refused.state.calls).toEqual([undefined]);
        expect(refused.state.observed).toEqual([]);
        expect(refused.state.forgottenBeforeCall).toEqual([1]);
        expect(accepted.state.forgottenBeforeCall).toEqual([1, 2]);
        expect(accepted.state.calls).toEqual([undefined, 'conf-1']);
        expect(accepted.state.observed).toEqual([{ id: 'c-2', name: 'Outra Loja' }]);
    });

    it('I8 alteração comum não esquece a empresa guardada', async () => {
        const { ctx, state } = fakeContext([ok]);

        await invokeTool(ctx, tool('create_segment', 'draft'), {}, true);

        expect(state.forgotten).toBe(0);
    });

    it('I16 fora de TTY, quando o servidor confirma a tool, pede o desafio ao servidor e sai com 4 mostrando resumo e impacto, sem executar nem vazar confirmationId', async () => {
        const proposalChallenge = new ConfirmationRequiredError(
            {
                confirmationId: 'conf-segredo-42',
                summary: 'Agendar campanha "Volta às aulas" para 320 clientes em 2026-12-29 às 14:00.',
                impact: 'Custo estimado: R$ 48,00. Saldo insuficiente.',
                effect: 'irreversible'
            },
            { errorType: 'CONFIRMATION_REQUIRED', details: { confirmationId: 'conf-segredo-42' } }
        );
        const { ctx, state } = fakeContext([proposalChallenge, ok], true);
        const nonTty: ConfirmIo = { interactive: false, ask: async () => 's' };

        const error = (await invokeTool(
            ctx,
            tool('schedule_campaign_proposal', 'irreversible'),
            { proposalId: 'prop-1' },
            false,
            nonTty
        ).catch((e: unknown) => e)) as CliError;

        expect(error.exitCode).toBe(4);
        expect(error.message).toContain('Agendar campanha "Volta às aulas" para 320 clientes em 2026-12-29 às 14:00.');
        expect(error.message).toContain('Custo estimado: R$ 48,00. Saldo insuficiente.');
        expect(error.message).toContain('--yes');
        expect(error.details).toEqual({
            summary: 'Agendar campanha "Volta às aulas" para 320 clientes em 2026-12-29 às 14:00.',
            impact: 'Custo estimado: R$ 48,00. Saldo insuficiente.',
            effect: 'irreversible'
        });
        expect(error.message).not.toContain('conf-segredo-42');
        expect(JSON.stringify(error.details)).not.toContain('conf-segredo-42');
        expect(state.calls).toEqual([undefined]);
    });

    it('I17 fora de TTY, quando o servidor não confirma sempre a tool, sai com 4 mantendo a mensagem local sem chamar a ferramenta', async () => {
        const { ctx, state } = fakeContext([ok], false);
        const nonTty: ConfirmIo = { interactive: false, ask: async () => 's' };

        const error = (await invokeTool(ctx, tool('purge_draft_export', 'irreversible'), {}, false, nonTty).catch(
            (e: unknown) => e
        )) as CliError;

        expect(error.exitCode).toBe(4);
        expect(error.message).toBe('Ação irreversível: purge_draft_export. Repita com --yes para confirmar.');
        expect(error.details).toBeUndefined();
        expect(state.calls).toEqual([]);
    });

    it.each<[string, ToolManifestItem['effect']]>([
        ['efeito desconhecido', 'destructive' as ToolManifestItem['effect']],
        ['sem effect', undefined as unknown as ToolManifestItem['effect']]
    ])('I18 %s não dispensa a confirmação local mesmo quando o catálogo responderia true', async (_case, effect) => {
        const nonTty = fakeContext([ok], true);
        const tty = fakeContext([ok], true);
        const io = terminal('n');
        const target = tool('unknown_action', effect);

        const outside = (await invokeTool(nonTty.ctx, target, {}, false, { interactive: false, ask: async () => 's' }).catch(
            (e: unknown) => e
        )) as CliError;
        const inside = (await invokeTool(tty.ctx, target, {}, false, io).catch((e: unknown) => e)) as CliError;

        expect(outside.exitCode).toBe(4);
        expect(outside.details).toBeUndefined();
        expect(nonTty.state.calls).toEqual([]);
        expect(inside.exitCode).toBe(4);
        expect(io.questions).toHaveLength(1);
        expect(tty.state.calls).toEqual([]);
    });

    it('I19 no terminal com API antiga (sem alwaysConfirms) que devolve desafio: pergunta uma vez só, envia os dois POSTs e não guarda o consentimento no mesmo contexto e terminal', async () => {
        const { ctx, state } = fakeContext([challenge('conf-1'), ok, challenge('conf-2'), ok], false);
        const io = terminal('s', 'n');
        const sensitive = tool('accept_opportunity', 'irreversible');

        const result = await invokeTool(ctx, sensitive, { opportunityId: 'opp-1' }, false, io);
        const nextError = (await invokeTool(ctx, sensitive, { opportunityId: 'opp-2' }, false, io).catch((e: unknown) => e)) as CliError;

        expect(result).toEqual(ok);
        expect(nextError.exitCode).toBe(4);
        expect(io.questions).toHaveLength(2);
        expect(io.questions[0]).toContain('accept_opportunity');
        expect(io.questions[1]).toContain('accept_opportunity');
        expect(state.calls).toEqual([undefined, 'conf-1']);
    });

    it('I20 API antiga sem alwaysConfirms: não faz 1 pergunta e 0 POST; alwaysConfirms true faz 1 pergunta no desafio; fora de TTY sai com 4 e 0 POST', async () => {
        const refused = fakeContext([challenge('conf-1'), ok], false);
        const no = terminal('n');
        const refusedError = (await invokeTool(refused.ctx, tool('accept_opportunity', 'irreversible'), {}, false, no).catch(
            (e: unknown) => e
        )) as CliError;

        const remote = fakeContext([challenge('conf-1'), ok], true);
        const yes = terminal('s');
        await invokeTool(remote.ctx, tool('accept_opportunity', 'irreversible'), {}, false, yes);

        const outside = fakeContext([challenge('conf-1'), ok], false);
        const nonTty: ConfirmIo = { interactive: false, ask: async () => 's' };
        const outsideError = (await invokeTool(outside.ctx, tool('accept_opportunity', 'irreversible'), {}, false, nonTty).catch(
            (e: unknown) => e
        )) as CliError;

        expect(refusedError.exitCode).toBe(4);
        expect(no.questions).toHaveLength(1);
        expect(refused.state.calls).toEqual([]);
        expect(yes.questions).toHaveLength(1);
        expect(yes.questions[0]).toContain('Editar o modelo em uso "Boas-vindas".');
        expect(remote.state.calls).toEqual([undefined, 'conf-1']);
        expect(outsideError.exitCode).toBe(4);
        expect(outsideError.details).toBeUndefined();
        expect(outside.state.calls).toEqual([]);
    });

    it('I21 ação sensível com catálogo já guardado e falha na releitura obrigatória sai com erro, sem perguntar e sem POST', async () => {
        const cacheDir = await mkdtemp(join(tmpdir(), 'zoppy-invoke-refresh-'));
        try {
            const sensitive: ToolManifestItem = { ...tool('schedule_campaign_proposal', 'irreversible'), alwaysConfirms: true };
            const session = { env: 'prod', apiUrl: 'https://api', clientId: 'dcr_1', scope: 'mcp:operate' } as Session;
            const sessions = new SessionManager(
                { read: async () => ({ activeEnv: 'prod', sessions: { prod: session } }) } as unknown as SessionStore,
                undefined
            );
            let listCalls = 0;
            let toolCalls = 0;
            const mcp = {
                listTools: async (): Promise<ToolManifestItem[]> => {
                    listCalls += 1;
                    if (listCalls === 1) return [sensitive];
                    throw new CliError('Falha ao ler o catálogo de tools.', 7);
                },
                callTool: async (): Promise<ToolCallResult> => ((toolCalls += 1), ok)
            } as unknown as McpClient;
            const manifest = new ManifestService(new ManifestCache(cacheDir), mcp, sessions);
            await manifest.observeCompany({ id: 'c-1', name: 'Loja Exemplo' });
            await manifest.tools();
            const ctx = { output: { json: true, quiet: true }, mcp, manifest, sessions } as unknown as CommandContext;
            const io = terminal('s');

            const error = (await invokeTool(ctx, sensitive, { proposalId: 'prop-1' }, false, io).catch((e: unknown) => e)) as CliError;

            expect(error.exitCode).toBe(7);
            expect(listCalls).toBe(2);
            expect(io.questions).toEqual([]);
            expect(toolCalls).toBe(0);
        } finally {
            await rm(cacheDir, { recursive: true, force: true });
        }
    });

    it('I22 empresa trocada durante a pergunta local faz segunda pergunta mostrando a empresa nova e o não impede o POST confirmado', async () => {
        const sensitive = tool('accept_opportunity', 'irreversible');
        await withRealManifest([sensitive], [challenge('conf-1'), ok], async ({ ctx, manifest, calls }) => {
            const questions: string[] = [];
            const io: ConfirmIo = {
                interactive: true,
                ask: async (question: string): Promise<string> => {
                    questions.push(question);
                    if (questions.length === 1) {
                        await manifest.observeCompany({ id: 'c-2', name: 'Loja B' });
                        return 's';
                    }
                    return 'n';
                }
            };

            const error = (await invokeTool(ctx, sensitive, { opportunityId: 'opp-1' }, false, io).catch((e: unknown) => e)) as CliError;

            expect(error.exitCode).toBe(4);
            expect(questions).toHaveLength(2);
            expect(questions[0]).toContain('Empresa ativa: Loja A (c-1)');
            expect(questions[1]).toContain('Editar o modelo em uso "Boas-vindas".');
            expect(questions[1]).toContain('Empresa ativa: Loja B (c-2)');
            expect(calls).toEqual([undefined]);
        });
    });

    it('I23 mesma empresa (mesmo id) depois do desafio confirma com uma única pergunta', async () => {
        const sensitive = tool('accept_opportunity', 'irreversible');
        await withRealManifest([sensitive], [challenge('conf-1'), ok], async ({ ctx, manifest, calls }) => {
            const questions: string[] = [];
            const io: ConfirmIo = {
                interactive: true,
                ask: async (question: string): Promise<string> => {
                    questions.push(question);
                    await manifest.observeCompany({ id: 'c-1', name: 'Loja A Renomeada' });
                    return 's';
                }
            };

            const result = await invokeTool(ctx, sensitive, { opportunityId: 'opp-1' }, false, io);

            expect(result).toEqual(ok);
            expect(questions).toHaveLength(1);
            expect(questions[0]).toContain('Empresa ativa: Loja A (c-1)');
            expect(calls).toEqual([undefined, 'conf-1']);
        });
    });

    it('I24 assume_company: com API antiga pergunta duas vezes (esquece antes do envio); com alwaysConfirms true pergunta uma só', async () => {
        const oldAssume = tool('assume_company', 'live');
        const newAssume: ToolManifestItem = { ...oldAssume, alwaysConfirms: true };
        const assumed: ToolCallResult = { data: { id: 'c-2' }, activeCompany: { id: 'c-2', name: 'Loja B' } };

        await withRealManifest([oldAssume], [challenge('conf-1'), assumed], async ({ ctx, manifest, calls }) => {
            const io = terminal('s', 's');

            const result = await invokeTool(ctx, oldAssume, { companyId: 'c-2' }, false, io);

            expect(result).toEqual(assumed);
            expect(io.questions).toHaveLength(2);
            expect(io.questions[0]).toContain('Empresa ativa: Loja A (c-1)');
            expect(io.questions[1]).toContain('Editar o modelo em uso "Boas-vindas".');
            expect(io.questions[1]).not.toContain('Empresa ativa:');
            expect(calls).toEqual([undefined, 'conf-1']);
            expect(await manifest.activeCompany()).toEqual({ id: 'c-2', name: 'Loja B' });
        });

        await withRealManifest([newAssume], [challenge('conf-2'), assumed], async ({ ctx, manifest, calls }) => {
            const io = terminal('s', 'n');

            const result = await invokeTool(ctx, newAssume, { companyId: 'c-2' }, false, io);

            expect(result).toEqual(assumed);
            expect(io.questions).toHaveLength(1);
            expect(io.questions[0]).toContain('Editar o modelo em uso "Boas-vindas".');
            expect(io.questions[0]).not.toContain('Empresa ativa:');
            expect(calls).toEqual([undefined, 'conf-2']);
            expect(await manifest.activeCompany()).toEqual({ id: 'c-2', name: 'Loja B' });
        });
    });

    it('I26 assume_company com API antiga: recusa na segunda pergunta sai com 4 sem enviar o POST confirmado e deixa a empresa esquecida', async () => {
        const assume = tool('assume_company', 'live');
        const assumed: ToolCallResult = { data: { id: 'c-3' }, activeCompany: { id: 'c-3', name: 'Loja C' } };
        await withRealManifest([assume], [challenge('conf-1'), assumed], async ({ ctx, manifest, calls }) => {
            const io = terminal('s', 'n');

            const error = (await invokeTool(ctx, assume, { companyId: 'c-3' }, false, io).catch((e: unknown) => e)) as CliError;

            expect(error.exitCode).toBe(4);
            expect(io.questions).toHaveLength(2);
            expect(io.questions[0]).toContain('Empresa ativa: Loja A (c-1)');
            expect(io.questions[1]).toContain('Editar o modelo em uso "Boas-vindas".');
            expect(io.questions[1]).not.toContain('Empresa ativa:');
            expect(calls).toEqual([undefined]);
            expect(await manifest.activeCompany()).toBeUndefined();
        });
    });

    it('I28 assume_company com API antiga: empresa B gravada entre a leitura e forgetCurrent não reaproveita o sim local e pergunta de novo', async () => {
        const assume = tool('assume_company', 'live');
        const assumed: ToolCallResult = { data: { id: 'c-3' }, activeCompany: { id: 'c-3', name: 'Loja C' } };
        await withRealManifest([assume], [challenge('conf-1'), assumed], async ({ ctx, manifest, calls }) => {
            const forgetCurrent: () => Promise<void> = manifest.forgetCurrent.bind(manifest);
            manifest.forgetCurrent = async (): Promise<void> => {
                await manifest.observeCompany({ id: 'c-2', name: 'Loja B' });
                await forgetCurrent();
            };
            const io = terminal('s', 'n');

            const error = (await invokeTool(ctx, assume, { companyId: 'c-3' }, false, io).catch((e: unknown) => e)) as CliError;

            expect(error.exitCode).toBe(4);
            expect(io.questions).toHaveLength(2);
            expect(io.questions[0]).toContain('Empresa ativa: Loja A (c-1)');
            expect(io.questions[1]).toContain('Editar o modelo em uso "Boas-vindas".');
            expect(io.questions[1]).not.toContain('Empresa ativa:');
            expect(calls).toEqual([undefined]);
            expect(await manifest.activeCompany()).toBeUndefined();
        });
    });

    it('I29 empresa conhecida na pergunta local que vira desconhecida antes do desafio não reaproveita o sim local e pergunta de novo', async () => {
        const sensitive = tool('accept_opportunity', 'irreversible');
        await withRealManifest([sensitive], [challenge('conf-1'), ok], async ({ ctx, manifest, calls }) => {
            const questions: string[] = [];
            const io: ConfirmIo = {
                interactive: true,
                ask: async (question: string): Promise<string> => {
                    questions.push(question);
                    if (questions.length === 1) {
                        await manifest.forgetCurrent();
                        return 's';
                    }
                    return 'n';
                }
            };

            const error = (await invokeTool(ctx, sensitive, { opportunityId: 'opp-1' }, false, io).catch((e: unknown) => e)) as CliError;

            expect(error.exitCode).toBe(4);
            expect(questions).toHaveLength(2);
            expect(questions[0]).toContain('Empresa ativa: Loja A (c-1)');
            expect(questions[1]).toContain('Editar o modelo em uso "Boas-vindas".');
            expect(questions[1]).not.toContain('Empresa ativa:');
            expect(calls).toEqual([undefined]);
        });
    });

    it('I30 empresa null na pergunta local e depois do desafio reaproveita o sim local em uma única pergunta', async () => {
        const sensitive = tool('accept_opportunity', 'irreversible');
        const withoutCompany: ToolCallResult = { data: { ok: true }, activeCompany: null };
        await withRealManifest([sensitive], [challenge('conf-1'), withoutCompany], async ({ ctx, manifest, calls }) => {
            await manifest.observeCompany(null);
            const io = terminal('s', 'n');

            const result = await invokeTool(ctx, sensitive, { opportunityId: 'opp-1' }, false, io);

            expect(result).toEqual(withoutCompany);
            expect(io.questions).toHaveLength(1);
            expect(io.questions[0]).toContain('Empresa ativa: nenhuma');
            expect(calls).toEqual([undefined, 'conf-1']);
        });
    });

    it.each<[string, ToolManifestItem['effect']]>([
        ['accept_opportunity', 'irreversible'],
        ['assume_company', 'live']
    ])(
        'I31 empresa nova gravada durante o primeiro POST (%s) faz segunda pergunta mostrando a empresa nova e o não impede o POST confirmado',
        async (name, effect) => {
            const target = tool(name, effect);
            await withRealManifest([target], [challenge('conf-1'), ok], async ({ ctx, manifest, calls }) => {
                const callTool = ctx.mcp.callTool.bind(ctx.mcp);
                ctx.mcp.callTool = async (
                    toolName: string,
                    args: Record<string, unknown>,
                    confirmationId?: string,
                    signal?: AbortSignal
                ): Promise<ToolCallResult> => {
                    if (confirmationId === undefined) await manifest.observeCompany({ id: 'c-2', name: 'Loja B' });
                    return callTool(toolName, args, confirmationId, signal);
                };
                const io = terminal('s', 'n');

                const error = (await invokeTool(ctx, target, {}, false, io).catch((e: unknown) => e)) as CliError;

                expect(error.exitCode).toBe(4);
                expect(io.questions).toHaveLength(2);
                expect(io.questions[0]).toContain('Empresa ativa: Loja A (c-1)');
                expect(io.questions[1]).toContain('Editar o modelo em uso "Boas-vindas".');
                expect(io.questions[1]).toContain('Empresa ativa: Loja B (c-2)');
                expect(calls).toEqual([undefined]);
                expect(await manifest.activeCompany()).toEqual({ id: 'c-2', name: 'Loja B' });
            });
        }
    );

    it('I32 consentimento local seguido de pergunta de tarefa no mesmo fluxo ainda exige resposta própria da tarefa', async () => {
        const sensitive = tool('accept_opportunity', 'irreversible');
        const getTask = tool('get_task', 'read');
        const pausedTask: ToolCallResult = {
            data: {
                task: {
                    id: 'task-1',
                    status: 'paused',
                    statusLabel: 'esperando resposta',
                    question: { text: 'Qual público usar?', options: ['VIP', 'Novos'] }
                }
            },
            activeCompany: { id: 'c-1', name: 'Loja A' }
        };
        const called: Array<{ name: string; confirmationId?: string }> = [];
        await withRealManifest([sensitive, getTask], [challenge('conf-1'), ok, pausedTask], async ({ ctx }) => {
            const callTool = ctx.mcp.callTool.bind(ctx.mcp);
            ctx.mcp.callTool = async (
                name: string,
                args: Record<string, unknown>,
                confirmationId?: string,
                signal?: AbortSignal
            ): Promise<ToolCallResult> => {
                called.push({ name, confirmationId });
                return callTool(name, args, confirmationId, signal);
            };
            const io = terminal('s');
            let stdout = '';
            const outSpy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array): boolean => {
                stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
                return true;
            });
            try {
                const confirmed = await invokeTool(ctx, sensitive, { opportunityId: 'opp-1' }, false, io);
                const taskError = (await runToolCommand(ctx, getTask, { taskId: 'task-1' }, false, {
                    watch: true,
                    interval: 1
                }).catch((e: unknown) => e)) as CliError;

                expect(confirmed).toEqual(ok);
                expect(io.questions).toHaveLength(1);
                expect(taskError.exitCode).toBe(1);
                expect(taskError.message).toContain('A tarefa espera a sua resposta: "Qual público usar?"');
                expect(taskError.message).toContain('zoppy tasks resume task-1 --answer "<sua resposta>"');
                expect(JSON.parse(stdout)).toEqual(pausedTask);
                expect(called).toEqual([
                    { name: 'accept_opportunity', confirmationId: undefined },
                    { name: 'accept_opportunity', confirmationId: 'conf-1' },
                    { name: 'get_task', confirmationId: undefined }
                ]);
            } finally {
                outSpy.mockRestore();
            }
        });
    });

    it.each<[string, ToolManifestItem['effect']]>([
        ['accept_opportunity', 'irreversible'],
        ['assume_company', 'live']
    ])(
        'I27 empresa desconhecida nas duas leituras (%s) não reaproveita o sim local e pergunta de novo no desafio',
        async (name, effect) => {
            const target = tool(name, effect);
            await withRealManifest([target], [challenge('conf-1'), ok], async ({ ctx, manifest, calls }) => {
                await manifest.forgetCurrent();
                const io = terminal('s', 'n');

                const error = (await invokeTool(ctx, target, {}, false, io).catch((e: unknown) => e)) as CliError;

                expect(error.exitCode).toBe(4);
                expect(io.questions).toHaveLength(2);
                expect(io.questions[0]).not.toContain('Empresa ativa:');
                expect(io.questions[1]).toContain('Editar o modelo em uso "Boas-vindas".');
                expect(calls).toEqual([undefined]);
            });
        }
    );

    it('I25 sem quiet, confirmação reaproveitada escreve Confirmado no stderr e não expõe confirmationId em stdout nem stderr', async () => {
        const { ctx, state } = fakeContext([challenge('conf-segredo-99'), ok], false);
        ctx.output = { json: true, quiet: false };
        const io = terminal('s');
        let stdout = '';
        let stderr = '';
        const outSpy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array): boolean => {
            stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
            return true;
        });
        const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array): boolean => {
            stderr += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
            return true;
        });
        try {
            await invokeTool(ctx, tool('accept_opportunity', 'irreversible'), { opportunityId: 'opp-1' }, false, io);
        } finally {
            outSpy.mockRestore();
            errSpy.mockRestore();
        }

        expect(stdout).toBe('');
        expect(stderr).toBe('Confirmado: Editar o modelo em uso "Boas-vindas".\n');
        expect(stdout).not.toContain('conf-segredo-99');
        expect(stderr).not.toContain('conf-segredo-99');
        expect(state.calls).toEqual([undefined, 'conf-segredo-99']);
    });
});

describe('invokeTool com o login refeito em outro terminal', () => {
    let dir: string;
    let data: StoreData;
    let calls: number;
    let warnings: string[];

    const relogin = (): void => void (data.sessions.prod = { env: 'prod', clientId: 'dcr_outro' } as Session);

    const contextAnswering = async (answer: () => ToolCallResult): Promise<CommandContext> => {
        const sessions = new SessionManager({ read: async () => data } as unknown as SessionStore, undefined);
        const mcp = {
            callTool: async () => ((calls += 1), answer()),
            listTools: async () => [tool('assume_company', 'live')]
        } as unknown as McpClient;
        const manifest = new ManifestService(
            new ManifestCache(dir),
            mcp,
            sessions,
            Date.now,
            (message: string) => void warnings.push(message)
        );
        await manifest.observeCompany({ id: 'c-1', name: 'Loja Exemplo' });
        return { output: { json: true, quiet: true }, mcp, manifest, sessions } as unknown as CommandContext;
    };

    beforeEach(async () => {
        dir = await mkdtemp(join(tmpdir(), 'zoppy-invoke-'));
        data = { activeEnv: 'prod', sessions: { prod: { env: 'prod', clientId: 'dcr_1' } as Session } };
        calls = 0;
        warnings = [];
    });

    afterEach(async () => {
        await rm(dir, { recursive: true, force: true });
    });

    it('I9 antes da pergunta do efeito: para com 6 sem perguntar e sem chamar', async () => {
        const ctx = await contextAnswering(() => ok);
        const io = terminal('n');
        relogin();

        const error = await invokeTool(ctx, tool('accept_opportunity', 'live'), {}, false, io).catch((e: unknown) => e);

        expect((error as CliError).exitCode).toBe(6);
        expect([io.questions, calls]).toEqual([[], 0]);
    });

    it.each([false, true])('I10 enquanto o servidor prepara a confirmação (--yes: %s): para com 6 sem perguntar', async (yes: boolean) => {
        const ctx = await contextAnswering(() => {
            relogin();
            throw challenge('conf-1');
        });
        const io = terminal('n');

        const error = await invokeTool(ctx, tool('update_workflow', 'draft'), {}, yes, io).catch((e: unknown) => e);

        expect((error as CliError).exitCode).toBe(6);
        expect([io.questions, calls]).toEqual([[], 1]);
    });

    it('I11 enquanto a resposta chega: devolve a resposta, sem aviso de cache e sem gravar a empresa no login novo', async () => {
        const ctx = await contextAnswering(() => {
            relogin();
            return { ...ok, activeCompany: { id: 'c-2', name: 'Outra Loja' } };
        });

        const result = await invokeTool(ctx, tool('create_segment', 'draft'), {}, false);

        expect(result.data).toEqual({ ok: true });
        expect(warnings).toEqual([]);
        expect(await new ManifestCache(dir).readCompany('prod')).toEqual({ clientId: 'dcr_1', id: 'c-1', name: 'Loja Exemplo' });
    });

    it('I12 enquanto a chamada falha porque a tool sumiu: a saída continua 5, sem aviso de cache', async () => {
        const ctx = await contextAnswering(() => {
            relogin();
            throw new CliError('Tool não existe.', 5, { errorType: 'MCP_TOOL_NOT_FOUND' });
        });

        const error = await invokeTool(ctx, tool('create_segment', 'draft'), {}, false).catch((e: unknown) => e);

        expect((error as CliError).exitCode).toBe(5);
        expect(warnings).toEqual([]);
    });

    it('I13 enquanto a pessoa responde à troca de empresa: para com 6 sem enviar e sem aviso de cache', async () => {
        const ctx = await contextAnswering(() => ok);
        const io: ConfirmIo = { interactive: true, ask: async () => (relogin(), 's') };

        const error = await invokeTool(ctx, tool('assume_company', 'live'), { companyId: 'c-2' }, false, io).catch((e: unknown) => e);

        expect((error as CliError).exitCode).toBe(6);
        expect([calls, warnings]).toEqual([0, []]);
    });
});
