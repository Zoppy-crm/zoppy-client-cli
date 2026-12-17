import { mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Session, SessionStore, takeOverStaleLock } from '../src/auth/session-store.js';
import { CliError } from '../src/output/exit-codes.js';

const session: Session = {
    env: 'prod',
    apiUrl: 'https://api.zoppy.com.br',
    resource: 'https://mcp.zoppy.com.br/mcp',
    clientId: 'dcr_1',
    tokenEndpoint: 'https://api.zoppy.com.br/api/oauth/token',
    revocationEndpoint: 'https://api.zoppy.com.br/api/oauth/revoke',
    accessToken: 'zoauth_secret',
    refreshToken: 'refresh_secret',
    accessExpiresAt: 0,
    scope: 'mcp:operate'
};

describe('SessionStore', () => {
    let dir: string;

    beforeEach(async () => {
        dir = await mkdtemp(join(tmpdir(), 'zoppy-store-'));
    });

    afterEach(async () => {
        await rm(dir, { recursive: true, force: true });
    });

    it('E17 grava e relê a sessão, com diretório 0700', async () => {
        const store = new SessionStore(join(dir, 'zoppy'), 'maquina-a');
        await store.write({ activeEnv: 'prod', sessions: { prod: session } });

        expect(await store.read()).toEqual({ activeEnv: 'prod', sessions: { prod: session } });
        expect((await stat(join(dir, 'zoppy'))).mode & 0o777).toBe(0o700);
    });

    it('E18 arquivo copiado para outra máquina (outro segredo) não abre e pede novo login (exit 3)', async () => {
        await new SessionStore(dir, 'maquina-a').write({ sessions: { prod: session } });

        const error: unknown = await new SessionStore(dir, 'maquina-b').read().catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(CliError);
        expect((error as CliError).exitCode).toBe(3);
    });

    it('E19 sem arquivo, o store começa vazio', async () => {
        expect(await new SessionStore(dir, 'maquina-a').read()).toEqual({ sessions: {} });
    });

    it('E26 trava tomada por outro processo (a nossa ficou velha) não é apagada no fim', async () => {
        const store = new SessionStore(dir, 'maquina-a');
        const lock = join(dir, 'credentials.lock');

        await store.withLock(async () => {
            await writeFile(lock, 'dono-novo');
        });

        expect(await readFile(lock, 'utf8')).toBe('dono-novo');
    });

    it('E27 a trava própria é removida ao terminar', async () => {
        const store = new SessionStore(dir, 'maquina-a');

        await store.withLock(async () => undefined);

        expect(await stat(join(dir, 'credentials.lock')).catch(() => undefined)).toBeUndefined();
    });

    it('E34 trava velha é tomada; trava trocada por outro processo entre a checagem e a tomada fica intacta', async () => {
        const store = new SessionStore(dir, 'maquina-a');
        const lock = join(dir, 'credentials.lock');
        await writeFile(lock, 'dono-morto');
        const old = new Date(Date.now() - 60_000);
        await utimes(lock, old, old);

        await store.withLock(async () => expect(await readFile(lock, 'utf8')).not.toBe('dono-morto'));

        await writeFile(lock, 'dono-novo');
        await takeOverStaleLock(lock, 'dono-morto');
        expect(await readFile(lock, 'utf8')).toBe('dono-novo');

        await takeOverStaleLock(lock, 'dono-novo');
        expect(await stat(lock).catch(() => undefined)).toBeUndefined();
    });
});
