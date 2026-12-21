import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { request } from '../src/api/http.js';
import { CliError } from '../src/output/exit-codes.js';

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
});
