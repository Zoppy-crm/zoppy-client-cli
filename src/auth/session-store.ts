import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { chmod, mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises';
import { homedir, hostname, userInfo } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { CliError, ExitCode } from '../output/exit-codes.js';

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
    scope: string;
}

export interface StoreData {
    activeEnv?: string;
    sessions: Record<string, Session>;
}

interface EncryptedFile {
    v: 1;
    salt: string;
    iv: string;
    tag: string;
    data: string;
}

const FILE_NAME = 'credentials.enc';
const LOCK_NAME = 'credentials.lock';
const LOCK_STALE_MS = 30_000;
const LOCK_WAIT_MS = 15_000;

/**
 * Encrypted file store (AES-256-GCM, mode 0600). The key is derived from this machine and this OS user, so a copied
 * file does not open elsewhere. It does not protect against code running as the same user: the OS keychain does.
 */
export class SessionStore {
    public constructor(
        private readonly dir: string,
        private readonly machineSecret: string = defaultMachineSecret()
    ) {}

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

    public async write(data: StoreData): Promise<void> {
        await mkdir(this.dir, { recursive: true, mode: 0o700 });
        const tmp: string = `${this.filePath}.${process.pid}.tmp`;
        const handle = await open(tmp, 'w', 0o600);
        try {
            await handle.writeFile(this.encrypt(data), 'utf8');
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
        await this.acquire(lockPath);
        try {
            return await fn();
        } finally {
            await rm(lockPath, { force: true });
        }
    }

    private async acquire(lockPath: string): Promise<void> {
        const deadline: number = Date.now() + LOCK_WAIT_MS;
        for (;;) {
            try {
                const handle = await open(lockPath, 'wx', 0o600);
                await handle.close();
                return;
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
            }
            if (await this.isStale(lockPath)) {
                await rm(lockPath, { force: true });
                continue;
            }
            if (Date.now() > deadline)
                throw new CliError('Outra execução do zoppy está renovando a sessão. Tente de novo.', ExitCode.Transient);
            await sleep(50);
        }
    }

    private async isStale(lockPath: string): Promise<boolean> {
        try {
            const info = await stat(lockPath);
            return Date.now() - info.mtimeMs > LOCK_STALE_MS;
        } catch {
            return false;
        }
    }

    private encrypt(data: StoreData): string {
        const salt: Buffer = randomBytes(16);
        const iv: Buffer = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', this.key(salt), iv);
        const encrypted: Buffer = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);
        const file: EncryptedFile = {
            v: 1,
            salt: salt.toString('base64'),
            iv: iv.toString('base64'),
            tag: cipher.getAuthTag().toString('base64'),
            data: encrypted.toString('base64')
        };
        return JSON.stringify(file);
    }

    private decrypt(raw: string): StoreData {
        try {
            const file: EncryptedFile = JSON.parse(raw) as EncryptedFile;
            const decipher = createDecipheriv('aes-256-gcm', this.key(Buffer.from(file.salt, 'base64')), Buffer.from(file.iv, 'base64'));
            decipher.setAuthTag(Buffer.from(file.tag, 'base64'));
            const plain: string = Buffer.concat([decipher.update(Buffer.from(file.data, 'base64')), decipher.final()]).toString('utf8');
            return { ...emptyStore(), ...(JSON.parse(plain) as Partial<StoreData>) };
        } catch {
            throw new CliError(
                `Não foi possível abrir ${this.filePath} (arquivo de outra máquina ou corrompido). Rode "zoppy logout" e "zoppy login".`,
                ExitCode.Unauthenticated
            );
        }
    }

    private key(salt: Buffer): Buffer {
        return scryptSync(this.machineSecret, salt, 32);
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
