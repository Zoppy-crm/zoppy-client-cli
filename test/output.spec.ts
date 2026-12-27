import { describe, expect, it } from 'vitest';
import { parseFields, printInfo, printProgress, projectFields } from '../src/output/output.js';
import { redactErrorDetails, redactHeaders, redactUrl, redactValue } from '../src/output/redact.js';

describe('projectFields (--fields)', () => {
    it('O1 mantém só os caminhos pedidos, com a forma original; lista aplica o resto do caminho a cada item', () => {
        const data = {
            total: 2,
            items: [
                { id: 'a', name: 'A', extra: 1 },
                { id: 'b', name: 'B', extra: 2 }
            ],
            meta: { page: 1, size: 10 }
        };

        expect(projectFields(data, ['total', 'items.id', 'meta.page', 'ausente.x'])).toEqual({
            total: 2,
            items: [{ id: 'a' }, { id: 'b' }],
            meta: { page: 1 }
        });
    });

    it('O2 a chave inteira vence o subcaminho, em qualquer ordem', () => {
        const data = { task: { id: 't', status: 'RUNNING' } };

        expect(projectFields(data, ['task.id', 'task'])).toEqual(data);
        expect(projectFields(data, ['task', 'task.id'])).toEqual(data);
    });

    it('O3 parseFields separa por vírgula e ignora vazios', () => {
        expect(parseFields(' id, ,task.status ,')).toEqual(['id', 'task.status']);
        expect(parseFields(' , ')).toBeUndefined();
    });
});

describe('redação do --verbose', () => {
    it('R1 Authorization mantém o esquema e esconde a credencial', () => {
        expect(redactHeaders({ authorization: 'Bearer zoauth_abc', accept: 'application/json' })).toEqual({
            authorization: 'Bearer [redacted]',
            accept: 'application/json'
        });
        expect(redactHeaders({ Authorization: 'Ticket tkt_abc' })).toEqual({ Authorization: 'Ticket [redacted]' });
    });

    it('R2 tokens, refresh, ticket, verifier, code e curl somem em qualquer profundidade; Bearer dentro de texto também', () => {
        const value = {
            access_token: 'a',
            refresh_token: 'r',
            data: { ticket: 't', curl: "curl -H 'Authorization: Ticket t'", note: 'use Bearer xyz', uploadUrl: 'https://api/x' },
            form: { code: 'c', code_verifier: 'v', grant_type: 'refresh_token' }
        };

        expect(redactValue(value)).toEqual({
            access_token: '[redacted]',
            refresh_token: '[redacted]',
            data: { ticket: '[redacted]', curl: '[redacted]', note: 'use Bearer [redacted]', uploadUrl: 'https://api/x' },
            form: { code: '[redacted]', code_verifier: '[redacted]', grant_type: 'refresh_token' }
        });
    });

    it('R4 confirmationId do desafio do servidor some do --verbose, no corpo e nos detalhes', () => {
        expect(redactValue({ arguments: { id: 'wf-1' }, confirmationId: 'conf-1' })).toEqual({
            arguments: { id: 'wf-1' },
            confirmationId: '[redacted]'
        });
        expect(redactValue({ details: { confirmationId: 'conf-2', summary: 'Editar' } })).toEqual({
            details: { confirmationId: '[redacted]', summary: 'Editar' }
        });
        expect(redactValue({ details: { confirmation_id: 'conf-3' } })).toEqual({ details: { confirmation_id: '[redacted]' } });
    });

    it('R5 detalhe de erro perde as credenciais e mantém o código do erro', () => {
        expect(
            redactErrorDetails([
                { code: 'forbidden', access_token: 'a', note: 'Bearer xyz', confirmationId: 'conf-1', confirmation_id: 'conf-2' }
            ])
        ).toEqual([
            {
                code: 'forbidden',
                access_token: '[redacted]',
                note: 'Bearer [redacted]',
                confirmationId: '[redacted]',
                confirmation_id: '[redacted]'
            }
        ]);
    });

    it('R7 detalhe de erro e --verbose mascaram o ticket de upload e mantêm o ticket médio', () => {
        expect(redactErrorDetails({ ticket: 't', uploadTicket: 'u', ticketMedio: 120 })).toEqual({
            ticket: '[redacted]',
            uploadTicket: '[redacted]',
            ticketMedio: 120
        });
        expect(redactValue({ ticket: 't', ticketMedio: 120 })).toEqual({ ticket: '[redacted]', ticketMedio: 120 });
        expect(redactValue({ access_token: 'a', token_type: 'Bearer' })).toEqual({ access_token: '[redacted]', token_type: 'Bearer' });
    });

    it.each([
        ['bearer minúsculo', 'recusado: bearer abc.def', 'recusado: bearer [redacted]'],
        ['ticket de upload', 'use TICKET q7Zt1Xw0b2Kc9Lm4Np8Rs5Vd', 'use TICKET [redacted]'],
        ['cabeçalho sem esquema', 'authorization=abc123', 'authorization=[redacted]'],
        ['cabeçalho sem esquema seguido de texto', 'Authorization: abc123 expirou', 'Authorization: [redacted]'],
        ['esquema desconhecido', 'Authorization: Custom abc123 expirou', 'Authorization: [redacted]'],
        ['esquema conhecido seguido de texto', 'Authorization: Basic abc123 expirou', 'Authorization: Basic [redacted]'],
        [
            'dois cabeçalhos em linhas seguidas',
            'Authorization: abc.def\nAuthorization: xyz789',
            'Authorization: [redacted]\nAuthorization: [redacted]'
        ],
        ['cabeçalho com várias partes', 'Authorization: Digest username="u", response="r"', 'Authorization: [redacted]'],
        ['cabeçalho em JSON', '{"Authorization":"Bearer abc","id":1}', '{"Authorization":"Bearer [redacted]","id":1}'],
        ['ticket em JSON', 'corpo {"ticket":"tkt_01","id":1}', 'corpo {"ticket":"[redacted]","id":1}'],
        ['token em JSON escapado', '{\\"refresh_token\\":\\"abc\\"', '{\\"refresh_token\\":\\"[redacted]\\"'],
        [
            'JSON escapado mantém os campos seguintes',
            '{\\"token\\":\\"abc\\",\\"descricao\\":\\"ticket médio\\"}',
            '{\\"token\\":\\"[redacted]\\",\\"descricao\\":\\"ticket médio\\"}'
        ],
        ['aspas internas não encerram a credencial', '{"token":"abc\\"def","id":1}', '{"token":"[redacted]","id":1}'],
        ['aspas que abrem escapadas e não fecham', 'token: \\"abc" def', 'token: \\"[redacted]'],
        ['token em formulário', 'refresh_token=abc&grant_type=refresh_token', 'refresh_token=[redacted]&grant_type=refresh_token'],
        ['ticketMedio em JSON', '{"ticketMedio":120}', '{"ticketMedio":120}'],
        ['ticket curto com prefixo', 'use Ticket tkt_abc agora', 'use Ticket [redacted] agora'],
        ['ticket curto sem prefixo', 'use ticket abc123 agora', 'use ticket [redacted] agora'],
        ['token com esquema no valor', 'token: Bearer exemplo-secreto', 'token: [redacted]'],
        ['token com esquema desconhecido', 'token: Custom abc123 expirou\nTente de novo', 'token: [redacted]\nTente de novo'],
        ['token com esquema e valor entre aspas', 'token: Bearer "exemplo-secreto"', 'token: [redacted]'],
        ['token sem aspas esconde o resto da linha', 'token: abc, "exemplo-secreto"\nTente de novo', 'token: [redacted]\nTente de novo'],
        ['bearer entre aspas', 'recusado: bearer "exemplo-secreto"', 'recusado: bearer "[redacted]"'],
        ['bearer entre aspas escapadas', 'recusado: bearer \\"exemplo-secreto\\"', 'recusado: bearer \\"[redacted]\\"'],
        ['token com esquema e aspas escapadas', 'token: Custom \\"exemplo-secreto\\"', 'token: [redacted]'],
        ['token_type não é credencial', '{"token_type":"Bearer","expires_in":900}', '{"token_type":"Bearer","expires_in":900}'],
        ['nome do esquema em frase', 'Use Bearer, não Basic. Esquema Bearer.', 'Use Bearer, não Basic. Esquema Bearer.'],
        ['code na URL do OAuth', 'falhou em http://x/cb?code=exemplo-secreto&state=1', 'falhou em http://x/cb?code=[redacted]&state=1'],
        ['múltiplo de ticket não é credencial', 'ticket 2x maior', 'ticket 2x maior'],
        ['valor de ticket não é credencial', 'ticket 120 e ticket 2026', 'ticket 120 e ticket 2026'],
        ['ticket médio não é credencial', 'Ticket médio de R$ 120 e ticket alto', 'Ticket médio de R$ 120 e ticket alto']
    ])('R6 aviso e progresso mascaram só credencial: %s', (_case: string, message: string, shown: string) => {
        const written: string[] = [];
        const stderr = { write: (text: string) => written.push(text) } as unknown as NodeJS.WritableStream;
        const streams = { stdout: stderr, stderr };

        printInfo(message, streams);
        printProgress(message, { json: false }, streams);

        expect(written).toEqual([`${shown}\n`, `${shown}\n`]);
    });

    it('R3 query string com code ou token é mascarada', () => {
        expect(redactUrl('http://127.0.0.1:9/cb?code=abc&state=s')).toBe('http://127.0.0.1:9/cb?code=%5Bredacted%5D&state=s');
    });
});
