import { describe, expect, it } from 'vitest';
import { ToolManifestItem } from '../src/api/mcp-client.js';
import { confirmChallenge, confirmEffect, ConfirmIo } from '../src/commands/confirm.js';
import { CliError } from '../src/output/exit-codes.js';

const tool = (effect: string): ToolManifestItem => ({
    name: 'accept_opportunity',
    domain: 'cerebro',
    cliPath: 'brain.opportunities.accept',
    effect: effect as ToolManifestItem['effect'],
    description: 'Aceita uma oportunidade.',
    inputSchema: {}
});

const io = (interactive: boolean, answer = ''): ConfirmIo & { asked: number } => {
    const state = { asked: 0, interactive, ask: async (): Promise<string> => ((state.asked += 1), answer) };
    return state;
};

const exitCodeOf = async (promise: Promise<unknown>): Promise<number | undefined> =>
    promise.then(
        () => undefined,
        (error: unknown) => (error as CliError).exitCode
    );

describe('confirmEffect', () => {
    it.each(['read', 'draft'] as const)('E20 %s roda direto, sem perguntar e sem --yes', async (effect) => {
        const terminal = io(true);

        expect(await exitCodeOf(confirmEffect(tool(effect), false, terminal))).toBeUndefined();
        expect(terminal.asked).toBe(0);
    });

    it.each(['live', 'irreversible', 'destructive'])(
        'E21 %s fora de TTY sem --yes sai com 4 (efeito desconhecido também pede)',
        async (effect) => {
            expect(await exitCodeOf(confirmEffect(tool(effect), false, io(false)))).toBe(4);
        }
    );

    it.each(['y', 'sim', 'S'])('E22 irreversible em TTY confirma com "%s"', async (answer: string) => {
        expect(await exitCodeOf(confirmEffect(tool('irreversible'), false, io(true, answer)))).toBeUndefined();
    });

    it.each(['', 'n', 'talvez'])('E23 irreversible em TTY cancela com "%s" (padrão N) e sai com 4', async (answer: string) => {
        expect(await exitCodeOf(confirmEffect(tool('irreversible'), false, io(true, answer)))).toBe(4);
    });

    it('E24 --yes dispensa a pergunta mesmo em TTY', async () => {
        const terminal = io(true);

        expect(await exitCodeOf(confirmEffect(tool('live'), true, terminal))).toBeUndefined();
        expect(terminal.asked).toBe(0);
    });
});

describe('confirmChallenge (o servidor pediu confirmação: efeito dinâmico)', () => {
    const challenge = {
        confirmationId: 'conf-1',
        summary: 'Editar o workflow ativo "Boas-vindas"',
        impact: 'Afeta 120 clientes.',
        effect: 'live'
    };

    it('E32 no terminal pergunta mostrando o resumo e o impacto do servidor', async () => {
        const questions: string[] = [];
        const terminal: ConfirmIo = { interactive: true, ask: async (question: string) => (questions.push(question), 's') };

        expect(await exitCodeOf(confirmChallenge(tool('draft'), challenge, terminal))).toBeUndefined();
        expect(questions[0]).toContain('Editar o workflow ativo "Boas-vindas"');
        expect(questions[0]).toContain('Afeta 120 clientes.');
    });

    it('E33 no terminal, resposta não cancela com 4', async () => {
        expect(await exitCodeOf(confirmChallenge(tool('draft'), challenge, io(true, 'n')))).toBe(4);
    });

    it('E34 fora de TTY sai com 4 levando summary, impact e effect nos detalhes (com fallback para o efeito da tool) e sem confirmationId', async () => {
        const error = (await confirmChallenge(
            tool('irreversible'),
            {
                confirmationId: 'conf-segredo-99',
                summary: 'Agendar campanha "Volta às aulas" para 320 clientes às 14h.',
                impact: 'Custo estimado: R$ 48,00. Saldo insuficiente.'
            },
            io(false)
        ).catch((e: unknown) => e)) as CliError;

        expect(error.exitCode).toBe(4);
        expect(error.message).toContain('Ação irreversível: Agendar campanha "Volta às aulas" para 320 clientes às 14h.');
        expect(error.message).toContain('Custo estimado: R$ 48,00. Saldo insuficiente.');
        expect(error.message).toContain('--yes');
        expect(error.details).toEqual({
            summary: 'Agendar campanha "Volta às aulas" para 320 clientes às 14h.',
            impact: 'Custo estimado: R$ 48,00. Saldo insuficiente.',
            effect: 'irreversible'
        });
        expect(error.message).not.toContain('conf-segredo-99');
        expect(JSON.stringify(error.details)).not.toContain('conf-segredo-99');
    });
});
