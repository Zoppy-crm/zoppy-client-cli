import { spawn } from 'node:child_process';
import { resolve } from 'node:path';

/** Keychain item: service + account (the config dir, so `ZOPPY_CONFIG_DIR` profiles do not share a key). */
const SERVICE = 'zoppy-cli';
const LABEL = 'Zoppy CLI';
/** A locked keyring may ask for the password on the desktop; past this the CLI gives up on the keychain. */
const COMMAND_TIMEOUT_MS = 20_000;
/** `security` exits with this when the item does not exist. */
const MAC_NOT_FOUND = 44;

/**
 * Where the key that encrypts the credentials file lives: the OS keychain (macOS Keychain through `security`, Linux
 * Secret Service through `secret-tool`). Without one, the store falls back to a key derived from the machine.
 */
export interface KeyVault {
    /** Shown after `zoppy login`, where the session key went. */
    readonly name: string;
    /** undefined when the item does not exist; throws VaultUnavailableError when the keychain cannot be reached. */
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

/** Runs a keychain command; the secret only ever travels on stdin or as the output of the command. */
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

/** The OS keychain for this config dir, or null: other OS, or `ZOPPY_NO_KEYCHAIN=1` (CI, containers, tests). */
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

/** macOS: `security` generic password. The key never goes as an argument; on its own it opens nothing (the 0600 file holds the data). */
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

    /**
     * Through `security -i`, which reads the command from stdin: as an argument (`-w <chave>`) the key would show in
     * `ps` to every user of the machine while the command runs.
     */
    public async set(secret: string): Promise<void> {
        const words: string[] = ['-U', '-s', SERVICE, '-a', this.account, '-l', LABEL, '-w', secret].map((word: string) =>
            word.startsWith('-') ? word : quoteForSecurity(word)
        );
        const line: string = ['add-generic-password', ...words].join(' ');
        const result: CommandResult = await this.run('security', ['-i'], `${line}\n`);
        // Interactive mode may exit 0 after a failed command: the error is on stderr.
        if (result.code !== 0 || result.stderr.trim() !== '') throw new VaultUnavailableError(describe(result));
    }

    public async remove(): Promise<void> {
        const result: CommandResult = await this.run('security', ['delete-generic-password', '-s', SERVICE, '-a', this.account]);
        if (result.code !== 0 && result.code !== MAC_NOT_FOUND) throw new VaultUnavailableError(describe(result));
    }
}

/** Linux: Secret Service (GNOME Keyring, KWallet) through `secret-tool`, the secret on stdin. */
export class SecretServiceVault implements KeyVault {
    public readonly name = 'Secret Service do Linux';

    public constructor(
        private readonly account: string,
        private readonly run: CommandRunner = runCommand
    ) {}

    public async get(): Promise<string | undefined> {
        const result: CommandResult = await this.run('secret-tool', ['lookup', ...this.attributes()]);
        if (result.code === 0) return result.stdout.trim() || undefined;
        // Not found is exit 1 with nothing on stderr; no D-Bus / no keyring daemon says why on stderr.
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

/** A word for `security -i`'s line parser: double quotes, with `\\` and `"` escaped. */
function quoteForSecurity(word: string): string {
    return `"${word.replace(/[\\"]/g, '\\$&')}"`;
}

function describe(result: CommandResult): string {
    return result.stderr.trim() || `saída ${String(result.code)}`;
}
