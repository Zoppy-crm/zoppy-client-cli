import { spawn } from 'node:child_process';
import { resolve } from 'node:path';

const SERVICE = 'zoppy-cli';
const LABEL = 'Zoppy CLI';
const COMMAND_TIMEOUT_MS = 20_000;
const MAC_NOT_FOUND = 44;

export interface KeyVault {
    readonly name: string;
    get(): Promise<string | undefined>;
    set(secret: string): Promise<void>;
    remove(): Promise<void>;
}

export class VaultUnavailableError extends Error {
    public constructor(detail: string) {
        super(`keychain indisponível: ${detail}`);
        this.name = 'VaultUnavailableError';
    }
}

export interface CommandResult {
    code: number | null;
    stdout: string;
    stderr: string;
}

export type CommandRunner = (command: string, args: string[], input?: string) => Promise<CommandResult>;

export const runCommand: CommandRunner = (command: string, args: string[], input?: string): Promise<CommandResult> =>
    new Promise<CommandResult>((done: (result: CommandResult) => void, fail: (error: Error) => void) => {
        const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], timeout: COMMAND_TIMEOUT_MS });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
        child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
        child.on('error', (error: NodeJS.ErrnoException) =>
            fail(new VaultUnavailableError(error.code === 'ENOENT' ? `${command} não instalado` : error.message))
        );
        child.on('close', (code: number | null) => done({ code, stdout, stderr }));
        child.stdin.on('error', () => undefined);
        child.stdin.end(input ?? '');
    });

export function defaultVault(
    configDir: string,
    env: NodeJS.ProcessEnv = process.env,
    platform: NodeJS.Platform = process.platform,
    run: CommandRunner = runCommand
): KeyVault | null {
    if (env.ZOPPY_NO_KEYCHAIN === '1' || env.ZOPPY_NO_KEYCHAIN === 'true') return null;
    const account: string = resolve(configDir);
    if (platform === 'darwin') return new MacKeychain(account, run);
    if (platform === 'linux') return new SecretServiceVault(account, run);
    return null;
}

export class MacKeychain implements KeyVault {
    public readonly name = 'Keychain do macOS';

    public constructor(
        private readonly account: string,
        private readonly run: CommandRunner = runCommand
    ) {}

    public async get(): Promise<string | undefined> {
        const result: CommandResult = await this.run('security', ['find-generic-password', '-s', SERVICE, '-a', this.account, '-w']);
        if (result.code === 0) return result.stdout.trim() || undefined;
        if (result.code === MAC_NOT_FOUND) return undefined;
        throw new VaultUnavailableError(describe(result));
    }

    public async set(secret: string): Promise<void> {
        const words: string[] = ['-U', '-s', SERVICE, '-a', this.account, '-l', LABEL, '-w', secret].map((word: string) =>
            word.startsWith('-') ? word : quoteForSecurity(word)
        );
        const line: string = ['add-generic-password', ...words].join(' ');
        const result: CommandResult = await this.run('security', ['-i'], `${line}\n`);
        if (result.code !== 0 || result.stderr.trim() !== '') throw new VaultUnavailableError(describe(result));
    }

    public async remove(): Promise<void> {
        const result: CommandResult = await this.run('security', ['delete-generic-password', '-s', SERVICE, '-a', this.account]);
        if (result.code !== 0 && result.code !== MAC_NOT_FOUND) throw new VaultUnavailableError(describe(result));
    }
}

export class SecretServiceVault implements KeyVault {
    public readonly name = 'Secret Service do Linux';

    public constructor(
        private readonly account: string,
        private readonly run: CommandRunner = runCommand
    ) {}

    public async get(): Promise<string | undefined> {
        const result: CommandResult = await this.run('secret-tool', ['lookup', ...this.attributes()]);
        if (result.code === 0) return result.stdout.trim() || undefined;
        if (result.code === 1 && result.stderr.trim() === '') return undefined;
        throw new VaultUnavailableError(describe(result));
    }

    public async set(secret: string): Promise<void> {
        const result: CommandResult = await this.run('secret-tool', ['store', `--label=${LABEL}`, ...this.attributes()], secret);
        if (result.code !== 0) throw new VaultUnavailableError(describe(result));
    }

    public async remove(): Promise<void> {
        const result: CommandResult = await this.run('secret-tool', ['clear', ...this.attributes()]);
        if (result.code !== 0 && result.stderr.trim() !== '') throw new VaultUnavailableError(describe(result));
    }

    private attributes(): string[] {
        return ['service', SERVICE, 'account', this.account];
    }
}

function quoteForSecurity(word: string): string {
    return `"${word.replace(/[\\"]/g, '\\$&')}"`;
}

function describe(result: CommandResult): string {
    return result.stderr.trim() || `saída ${String(result.code)}`;
}
