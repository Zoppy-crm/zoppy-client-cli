import { ChildProcess, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const CLI_PATH: string = fileURLToPath(new URL('../../dist/cli.js', import.meta.url));

export interface CliRun {
    code: number;
    stdout: string;
    stderr: string;
}

export function cliEnv(configDir: string, api: { url: string; resource: string }): NodeJS.ProcessEnv {
    return {
        PATH: process.env.PATH,
        HOME: configDir,
        ZOPPY_CONFIG_DIR: configDir,
        ZOPPY_CACHE_DIR: `${configDir}/cache`,
        ZOPPY_API_URL: api.url,
        ZOPPY_MCP_RESOURCE: api.resource,
        ZOPPY_NO_BROWSER: '1',
        // Never the developer's real keychain: the keychain path has its own specs with a fake.
        ZOPPY_NO_KEYCHAIN: '1'
    };
}

export function runCli(args: string[], env: NodeJS.ProcessEnv, stdin?: string): Promise<CliRun> {
    const child: ChildProcess = spawn(process.execPath, [CLI_PATH, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    return collect(child, stdin);
}

/** Runs the CLI and sends it SIGINT (Ctrl+C) once its stderr matches `trigger`, or once `trigger()` turns true. */
export function runCliInterrupted(args: string[], env: NodeJS.ProcessEnv, trigger: RegExp | (() => boolean)): Promise<CliRun> {
    const child: ChildProcess = spawn(process.execPath, [CLI_PATH, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    const done: Promise<CliRun> = collect(child);
    let buffer = '';
    let sent = false;
    const interrupt = (): void => {
        if (sent) return;
        sent = true;
        child.kill('SIGINT');
    };
    if (trigger instanceof RegExp) {
        child.stderr?.on('data', (chunk: Buffer) => {
            buffer += chunk.toString();
            if (trigger.test(buffer)) interrupt();
        });
        return done;
    }
    const timer: NodeJS.Timeout = setInterval(() => trigger() && interrupt(), 20);
    return done.finally(() => clearInterval(timer));
}

/** Starts `zoppy login` and plays the browser: follows the printed authorize URL back to the loopback callback. */
export async function loginThroughBrowser(env: NodeJS.ProcessEnv, extraArgs: string[] = []): Promise<CliRun & { authorizeUrl: string }> {
    const child: ChildProcess = spawn(process.execPath, [CLI_PATH, 'login', ...extraArgs], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    const done: Promise<CliRun> = collect(child);
    const authorizeUrl: string = await new Promise<string>((resolve: (url: string) => void) => {
        let buffer = '';
        child.stderr?.on('data', (chunk: Buffer) => {
            buffer += chunk.toString();
            const match: RegExpMatchArray | null = buffer.match(/(http:\/\/\S+\/api\/oauth\/authorize\S*)/);
            if (match?.[1]) resolve(match[1]);
        });
    });
    const authorize: Response = await fetch(authorizeUrl, { redirect: 'manual' });
    const callback: string | null = authorize.headers.get('location');
    if (callback) await fetch(callback);
    return { ...(await done), authorizeUrl };
}

function collect(child: ChildProcess, stdin?: string): Promise<CliRun> {
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr?.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    child.stdin?.end(stdin ?? '');
    return new Promise<CliRun>((resolve: (run: CliRun) => void) =>
        child.on('close', (code: number | null) => resolve({ code: code ?? -1, stdout, stderr }))
    );
}
