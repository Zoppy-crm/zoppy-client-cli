import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { request } from '../src/api/http.js';
import { CliError } from '../src/output/exit-codes.js';
import { redactErrorDetails, redactText, redactUrl, redactValue } from '../src/output/redact.js';

describe('request', () => {
    let server: Server | undefined;

    afterEach(async () => {
        server?.closeAllConnections();
        await new Promise<void>((resolve: () => void) => (server ? server.close(() => resolve()) : resolve()));
    });

    it('E28 servidor que não responde é abortado no timeout e sai com 7', async () => {
        server = createServer(() => undefined);
        await new Promise<void>((resolve: () => void) => server?.listen(0, '127.0.0.1', resolve));
        const { port } = server.address() as AddressInfo;

        const error: unknown = await request(`http://127.0.0.1:${port}/api/oauth/token`, { timeoutMs: 200 }).catch(
            (caught: unknown) => caught
        );

        expect(error).toBeInstanceOf(CliError);
        expect((error as CliError).exitCode).toBe(7);
        expect((error as CliError).message).toContain('não respondeu');
    });

    it('R8 credencial enviada ou recebida é mascarada em qualquer texto, e o code de um erro continua legível', async () => {
        server = createServer((_req, res) => {
            res.setHeader('content-type', 'application/json');
            res.end(
                JSON.stringify({
                    data: {
                        ticket: 'recebido-ticket-a',
                        authorization: 'recebida-aut-e',
                        token: 'Bearer recebido-token-g',
                        nested: { Authorization: 'Bearer  recebida-aut-f' }
                    },
                    confirmationId: 'recebida-conf-b',
                    averageTicket: 'ticket-medio-120',
                    code: 'BUSINESS_ERROR'
                })
            );
        });
        await new Promise<void>((resolve: () => void) => server?.listen(0, '127.0.0.1', resolve));
        const { port } = server.address() as AddressInfo;

        await request(`http://127.0.0.1:${port}/x`, {
            headers: { authorization: 'Bearer enviado-token-c' },
            form: { code: 'enviado-code-d', grant_type: 'authorization_code' }
        });

        expect(redactText('eco (recebido-ticket-a), <recebida-conf-b>, [enviado-token-c] e enviado-code-d')).toBe(
            'eco ([redacted]), <[redacted]>, [[redacted]] e [redacted]'
        );
        expect(redactText('eco recebida-aut-e e recebida-aut-f')).toBe('eco [redacted] e [redacted]');
        expect(redactText('eco (recebido-token-g)')).toBe('eco ([redacted])');
        expect(redactErrorDetails({ 'recebido-ticket-a': 'inválido' })).toEqual({ '[redacted]': 'inválido' });
        expect(redactValue({ campo: { 'recebido-ticket-a': 1 } })).toEqual({ campo: { '[redacted]': 1 } });
        expect(redactUrl('https://exemplo.test/envios/recebido-ticket-a')).toBe('https://exemplo.test/envios/[redacted]');
        expect(redactText('BUSINESS_ERROR, authorization_code e ticket-medio-120')).toBe(
            'BUSINESS_ERROR, authorization_code e ticket-medio-120'
        );
    });
});
