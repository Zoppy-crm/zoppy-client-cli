import { describe, expect, it } from 'vitest';
import { ConfirmationRequiredError, ToolCallResult, ToolManifestItem } from '../src/api/mcp-client.js';
import { ConfirmIo } from '../src/commands/confirm.js';
import { CommandContext } from '../src/commands/context.js';
import { invokeTool } from '../src/commands/invoke.js';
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

function fakeContext(answers: Array<ToolCallResult | Error>): { ctx: CommandContext; state: FakeState } {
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
            invalidate: async () => void (state.invalidated += 1),
            forgetCurrent: async () => void (state.forgotten += 1)
        }
    } as unknown as CommandContext;
    return { ctx, state };
}

const terminal = (answer: string): ConfirmIo & { questions: string[] } => {
    const questions: string[] = [];
    return { interactive: true, questions, ask: async (question: string) => (questions.push(question), answer) };
};

const ok: ToolCallResult = { data: { ok: true }, activeCompany: { id: 'c-1', name: 'Loja Exemplo' } };

describe('invokeTool', () => {
    it('I1 no terminal, depois do sim ao efeito estático, o desafio do servidor é perguntado com resumo, impacto e empresa', async () => {
        const { ctx, state } = fakeContext([challenge('conf-1'), ok]);
        const io = terminal('s');

        await invokeTool(ctx, tool('accept_opportunity', 'live'), {}, false, io);

        expect(io.questions).toHaveLength(2);
        expect(io.questions[0]).toContain('Empresa ativa: Loja Exemplo (c-1)');
        expect(io.questions[1]).toContain('Editar o modelo em uso "Boas-vindas".');
        expect(io.questions[1]).toContain('Muda as próximas mensagens.');
        expect(io.questions[1]).toContain('Empresa ativa: Loja Exemplo (c-1)');
        expect(state.calls).toEqual([undefined, 'conf-1']);
    });

    it('I2 não ao desafio do servidor cancela com 4 sem repetir a chamada', async () => {
        const { ctx, state } = fakeContext([challenge('conf-1'), ok]);
        let answers = 0;
        const io: ConfirmIo = { interactive: true, ask: async () => (++answers === 1 ? 's' : 'n') };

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
});
