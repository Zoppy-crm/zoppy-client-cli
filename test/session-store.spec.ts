import { mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { KeyVault, VaultUnavailableError } from '../src/auth/keychain.js';
import { FILE_STORAGE, Session, SessionStore, takeOverStaleLock } from '../src/auth/session-store.js';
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

/** In-memory keychain; `down` makes every call fail as a keychain with no D-Bus would. */
class FakeVault implements KeyVault {
    public readonly name = 'Keychain de teste';
    public secret: string | undefined;
    public down = false;
    public reads = 0;

    public async get(): Promise<string | undefined> {
        this.reads += 1;
        if (this.down) throw new VaultUnavailableError('sem D-Bus');
        return this.secret;
    }

    public async set(secret: string): Promise<void> {
        if (this.down) throw new VaultUnavailableError('sem D-Bus');
        this.secret = secret;
    }

    public async remove(): Promise<void> {
        if (this.down) throw new VaultUnavailableError('sem D-Bus');
        this.secret = undefined;
    }
}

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

    it('K1 com keychain: a chave aleatória fica no keychain, o arquivo sozinho não abre (exit 3) e o keychain é lido uma vez por processo', async () => {
        const vault = new FakeVault();
        const store = new SessionStore(dir, 'maquina-a', vault);
        await store.write({ activeEnv: 'prod', sessions: { prod: session } });

        expect(JSON.parse(await readFile(store.filePath, 'utf8')).key).toBe('keychain');
        expect(vault.secret).toMatch(/^[0-9a-f]{64}$/);
        expect(store.storage).toBe('Keychain de teste');
        expect(await new SessionStore(dir, 'maquina-a', vault).read()).toEqual({ activeEnv: 'prod', sessions: { prod: session } });

        const reader = new SessionStore(dir, 'maquina-a', vault);
        await reader.read();
        await reader.write({ activeEnv: 'prod', sessions: { prod: session } });
        await reader.read();
        expect(vault.reads).toBe(4);

        const withoutKey: unknown = await new SessionStore(dir, 'maquina-a', new FakeVault()).read().catch((e: unknown) => e);
        expect((withoutKey as CliError).exitCode).toBe(3);
        expect((withoutKey as CliError).message).toContain('keychain');
        const withoutVault: unknown = await new SessionStore(dir, 'maquina-a').read().catch((e: unknown) => e);
        expect((withoutVault as CliError).exitCode).toBe(3);
    });

    it('K2 keychain fora do ar: cai para o arquivo com a chave da máquina, que continua abrindo sem keychain', async () => {
        const vault = new FakeVault();
        vault.down = true;
        const store = new SessionStore(dir, 'maquina-a', vault);
        await store.write({ sessions: { prod: session } });

        expect(JSON.parse(await readFile(store.filePath, 'utf8')).key).toBeUndefined();
        expect(store.storage).toBe(FILE_STORAGE);
        expect(await new SessionStore(dir, 'maquina-a').read()).toEqual({ sessions: { prod: session } });
    });

    it('K3 arquivo antigo com a chave da máquina abre e passa para o keychain na escrita seguinte', async () => {
        await new SessionStore(dir, 'maquina-a').write({ sessions: { prod: session } });
        const vault = new FakeVault();
        const store = new SessionStore(dir, 'maquina-a', vault);

        const data = await store.read();
        await store.write(data);

        expect(JSON.parse(await readFile(store.filePath, 'utf8')).key).toBe('keychain');
        expect(await new SessionStore(dir, 'outra-maquina', vault).read()).toEqual({ sessions: { prod: session } });
    });

    it('K5 keychain que não responde (ssh sem D-Bus) não é tratado como chave ausente: a mensagem cita ZOPPY_NO_KEYCHAIN', async () => {
        const vault = new FakeVault();
        await new SessionStore(dir, 'maquina-a', vault).write({ sessions: { prod: session } });
        vault.down = true;

        const unreachable: unknown = await new SessionStore(dir, 'maquina-a', vault).read().catch((e: unknown) => e);
        const missing: unknown = await new SessionStore(dir, 'maquina-a', new FakeVault()).read().catch((e: unknown) => e);

        expect((unreachable as CliError).exitCode).toBe(3);
        expect((unreachable as CliError).message).toContain('não respondeu; keychain indisponível: sem D-Bus');
        expect((unreachable as CliError).message).toContain('ZOPPY_NO_KEYCHAIN=1');
        expect((missing as CliError).message).toContain('não foi encontrada');
        expect((missing as CliError).message).not.toContain('ZOPPY_NO_KEYCHAIN');
    });

    it('K4 remove apaga o arquivo e a chave do keychain', async () => {
        const vault = new FakeVault();
        const store = new SessionStore(dir, 'maquina-a', vault);
        await store.write({ sessions: { prod: session } });

        await store.remove();

        expect(vault.secret).toBeUndefined();
        expect(await stat(store.filePath).catch(() => undefined)).toBeUndefined();
    });
});
