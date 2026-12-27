import { describe, expect, it } from 'vitest';
import { ToolCallResult, ToolManifestItem } from '../src/api/mcp-client.js';
import { pendingWrite } from '../src/commands/pending.js';

const tool = (effect: ToolManifestItem['effect']): ToolManifestItem => ({
    name: 'delete_segment',
    domain: 'segments',
    cliPath: 'segments.delete',
    effect,
    description: '',
    inputSchema: {}
});

const answer = (data: unknown, poll?: ToolCallResult['poll']): ToolCallResult => ({ data, activeCompany: null, ...(poll && { poll }) });

const stillWriting = { status: 'PROCESSING', message: 'Continua no servidor.', nextStep: 'Não repita o comando.' };

describe('alteração ainda em andamento', () => {
    it.each(['draft', 'live', 'irreversible'] as const)('PD1 %s sem poll sai como pendente', (effect) => {
        expect(pendingWrite(tool(effect), answer(stillWriting))).toMatchObject({
            exitCode: 8,
            message: 'Continua no servidor. Não repita o comando.'
        });
    });

    it.each([
        ['leitura', tool('read'), answer(stillWriting)],
        ['resposta com poll', tool('live'), answer(stillWriting, { tool: 'poll', arguments: {} })],
        ['item criado que a própria tool descreve como em processamento', tool('draft'), answer({ status: 'PROCESSING', id: 'camp-1' })],
        ['outro estado', tool('live'), answer({ ...stillWriting, status: 'COMPLETED' })],
        ['resposta sem orientação', tool('live'), answer({ ...stillWriting, nextStep: ' ' })],
        ['resposta vazia', tool('live'), answer(null)]
    ])('PD2 %s não é pendente', (_name, item, result) => {
        expect(pendingWrite(item, result)).toBeUndefined();
    });
});
