import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { chmod, link, mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises';
import { homedir, hostname, userInfo } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { CliError, ExitCode } from '../output/exit-codes.js';
import { KeyVault, VaultUnavailableError } from './keychain.js';

export interface Session {
    env: string;
    apiUrl: string;
    resource: string;
    clientId: string;
    tokenEndpoint: string;
    revocationEndpoint: string;
    accessToken: string;
    refreshToken: string;
    /** Epoch milliseconds when the access token stops being valid. */
    accessExpiresAt: number;
    scope?: string;
}

export function scopesOf(session: Session): string[] {
    return (session.scope ?? '').split(' ').filter(Boolean);
}

export interface StoreData {
    activeEnv?: string;
    sessions: Record<string, Session>;
}

interface EncryptedFile {
    v: 1;
    /** Where the key came from: the OS keychain, or (absent) derived from this machine and user. */
    key?: 'keychain';
    salt: string;
    iv: string;
    tag: string;
    data: string;
}

interface StoreKey {
    source: 'keychain' | 'machine';
    secret: string;
}

/** Shown after login when the keychain could not be used. */
export const FILE_STORAGE = 'arquivo cifrado (chave da máquina)';

const FILE_NAME = 'credentials.enc';
const LOCK_NAME = 'credentials.lock';
const LOCK_STALE_MS = 30_000;
const LOCK_WAIT_MS = 15_000;

/** The file exists but does not open here: other machine, changed hostname, key gone from the keychain, or corrupted. login overwrites it, logout removes it. */
export class UnreadableStoreError extends CliError {
    public constructor(
        filePath: string,
        reason = 'arquivo de outra máquina, hostname alterado ou corrompido',
        advice = 'Rode "zoppy login" para entrar de novo.'
    ) {
        super(`Não foi possível abrir ${filePath} (${reason}). ${advice}`, ExitCode.Unauthenticated);
        this.name = 'UnreadableStoreError';
    }
}

/**
 * Encrypted file store (AES-256-GCM, mode 0600). The key is a random secret kept in the OS keychain (macOS Keychain,
 * Linux Secret Service) when there is one; without it, a key derived from this machine and this OS user, so a copied
 * file does not open elsewhere. With the keychain, the file alone opens nothing.
 */
export class SessionStore {
    /** The keychain is asked once per process: every read and write of the same run reuses the answer. */
    private vaultSecret?: Promise<string | undefined>;
    private lastSource?: StoreKey['source'];

    public constructor(
        private readonly dir: string,
        private readonly machineSecret: string = defaultMachineSecret(),
        private readonly vault: KeyVault | null = null
    ) {}

    /** Where the last write put the key: the keychain name, or the machine-derived fallback. */
    public get storage(): string {
        return this.lastSource === 'keychain' && this.vault ? this.vault.name : FILE_STORAGE;
    }

    public get filePath(): string {
        return join(this.dir, FILE_NAME);
    }

    public async read(): Promise<StoreData> {
        let raw: string;
        try {
            raw = await readFile(this.filePath, 'utf8');
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyStore();
            throw error;
        }
        return this.decrypt(raw);
    }

    /** Drops the credentials file and its key (logout of the last session, or a store this machine cannot open). */
    public async remove(): Promise<void> {
        await rm(this.filePath, { force: true });
        if (!this.vault) return;
        this.vaultSecret = Promise.resolve(undefined);
        await this.vault.remove().catch(() => undefined);
    }

    public async write(data: StoreData): Promise<void> {
        await mkdir(this.dir, { recursive: true, mode: 0o700 });
        const key: StoreKey = await this.writeKey();
        const tmp: string = `${this.filePath}.${process.pid}.tmp`;
        const handle = await open(tmp, 'w', 0o600);
        try {
            await handle.writeFile(this.encrypt(data, key), 'utf8');
            this.lastSource = key.source;
        } finally {
            await handle.close();
        }
        await chmod(tmp, 0o600);
        await rename(tmp, this.filePath);
    }

    /** Serializes read-modify-write across concurrent zoppy processes (a refresh token is single use). */
    public async withLock<T>(fn: () => Promise<T>): Promise<T> {
        await mkdir(this.dir, { recursive: true, mode: 0o700 });
        const lockPath: string = join(this.dir, LOCK_NAME);
        const owner: string = randomBytes(16).toString('hex');
        await this.acquire(lockPath, owner);
        try {
            return await fn();
        } finally {
            await releaseIfOwned(lockPath, owner);
        }
    }

    private async acquire(lockPath: string, owner: string): Promise<void> {
        const deadline: number = Date.now() + LOCK_WAIT_MS;
        for (;;) {
            try {
                const handle = await open(lockPath, 'wx', 0o600);
                try {
                    await handle.writeFile(owner, 'utf8');
                } finally {
                    await handle.close();
                }
                return;
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
            }
            const staleOwner: string | undefined = await staleLockOwner(lockPath);
            if (staleOwner !== undefined) {
                await takeOverStaleLock(lockPath, staleOwner);
                continue;
            }
            if (Date.now() > deadline)
                throw new CliError('Outra execução do zoppy está renovando a sessão. Tente de novo.', ExitCode.Transient);
            await sleep(50);
        }
    }

    /**
     * The keychain key, created on the first write; a keychain that cannot be reached (no D-Bus, headless, locked and
     * dismissed) falls back to the machine key. An older machine-key file moves to the keychain on its next write.
     */
    private async writeKey(): Promise<StoreKey> {
        if (!this.vault) return { source: 'machine', secret: this.machineSecret };
        try {
            const existing: string | undefined = await this.readVault();
            if (existing) return { source: 'keychain', secret: existing };
            await this.vault.set(randomBytes(32).toString('hex'));
            // Read back: when two first logins race, both end up encrypting with the key that stayed in the keychain.
            const stored: string | undefined = await this.vault.get();
            if (!stored) throw new VaultUnavailableError('o item gravado não foi relido');
            this.vaultSecret = Promise.resolve(stored);
            return { source: 'keychain', secret: stored };
        } catch (error) {
            if (!(error instanceof VaultUnavailableError)) throw error;
            return { source: 'machine', secret: this.machineSecret };
        }
    }

    private readVault(): Promise<string | undefined> {
        if (!this.vault) return Promise.resolve(undefined);
        this.vaultSecret ??= this.vault.get();
        return this.vaultSecret;
    }

    private encrypt(data: StoreData, key: StoreKey): string {
        const salt: Buffer = randomBytes(16);
        const iv: Buffer = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', this.key(key.secret, salt), iv);
        const encrypted: Buffer = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);
        const file: EncryptedFile = {
            v: 1,
            ...(key.source === 'keychain' ? { key: 'keychain' as const } : {}),
            salt: salt.toString('base64'),
            iv: iv.toString('base64'),
            tag: cipher.getAuthTag().toString('base64'),
            data: encrypted.toString('base64')
        };
        return JSON.stringify(file);
    }

    private async decrypt(raw: string): Promise<StoreData> {
        let file: EncryptedFile;
        try {
            file = JSON.parse(raw) as EncryptedFile;
        } catch {
            throw new UnreadableStoreError(this.filePath);
        }
        const secret: string = file.key === 'keychain' ? await this.keychainSecret() : this.machineSecret;
        try {
            const decipher = createDecipheriv(
                'aes-256-gcm',
                this.key(secret, Buffer.from(file.salt, 'base64')),
                Buffer.from(file.iv, 'base64')
            );
            decipher.setAuthTag(Buffer.from(file.tag, 'base64'));
            const plain: string = Buffer.concat([decipher.update(Buffer.from(file.data, 'base64')), decipher.final()]).toString('utf8');
            this.lastSource = file.key === 'keychain' ? 'keychain' : 'machine';
            return { ...emptyStore(), ...(JSON.parse(plain) as Partial<StoreData>) };
        } catch {
            throw new UnreadableStoreError(this.filePath);
        }
    }

    /**
     * The file says its key is in the keychain. Item gone (another machine, removed by hand): only a new login helps.
     * Keychain unreachable (ssh or cron without D-Bus, locked and dismissed): the session is still there, so say how
     * to get to it or to keep a separate one here.
     */
    private async keychainSecret(): Promise<string> {
        let secret: string | undefined;
        try {
            secret = await this.readVault();
        } catch (error) {
            if (!(error instanceof VaultUnavailableError)) throw error;
            throw new UnreadableStoreError(
                this.filePath,
                `a chave da sessão fica no keychain do sistema, que não respondeu; ${error.message}`,
                'Desbloqueie o keychain e tente de novo; numa sessão sem keychain (ssh, cron, contêiner), use ZOPPY_NO_KEYCHAIN=1 e rode "zoppy login".'
            );
        }
        if (!secret) throw new UnreadableStoreError(this.filePath, 'a chave da sessão fica no keychain do sistema e não foi encontrada');
        return secret;
    }

    private key(secret: string, salt: Buffer): Buffer {
        return scryptSync(secret, salt, 32);
    }
}

/** A lock taken over as stale belongs to someone else now: removing it would let a third process in. */
/** Owner token of a lock older than LOCK_STALE_MS (its process died holding it); undefined when the lock is fresh or gone. */
async function staleLockOwner(lockPath: string): Promise<string | undefined> {
    try {
        const info = await stat(lockPath);
        if (Date.now() - info.mtimeMs <= LOCK_STALE_MS) return undefined;
        return await readFile(lockPath, 'utf8');
    } catch {
        return undefined;
    }
}

/**
 * Removes a stale lock without ever deleting a fresh one. Between judging it stale and acting, another process may have
 * taken it over and written its own lock: the atomic rename moves whatever is there aside, and if that is not the lock
 * judged stale (different owner) it goes back with `link`, which fails instead of overwriting a lock created meanwhile.
 */
export async function takeOverStaleLock(lockPath: string, staleOwner: string): Promise<void> {
    const aside: string = `${lockPath}.${randomBytes(6).toString('hex')}`;
    try {
        await rename(lockPath, aside);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
        throw error;
    }
    try {
        const moved: string | undefined = await readFile(aside, 'utf8').catch(() => undefined);
        if (moved !== staleOwner) await link(aside, lockPath).catch(() => undefined);
    } finally {
        await rm(aside, { force: true });
    }
}

async function releaseIfOwned(lockPath: string, owner: string): Promise<void> {
    try {
        if ((await readFile(lockPath, 'utf8')) === owner) await rm(lockPath, { force: true });
    } catch {
        // already gone
    }
}

export function emptyStore(): StoreData {
    return { sessions: {} };
}

function defaultMachineSecret(): string {
    return ['zoppy-cli/v1', readMachineId(), hostname(), userInfo().username, homedir()].join('|');
}

function readMachineId(): string {
    for (const path of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
        try {
            return readFileSync(path, 'utf8').trim();
        } catch {
            // next candidate
        }
    }
    return '';
}
