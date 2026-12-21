import { spawn } from 'node:child_process';

/** Best effort: the URL is always printed too, so a failure here never blocks the login. */
export function openBrowser(url: string, env: NodeJS.ProcessEnv = process.env): void {
    if (env.ZOPPY_NO_BROWSER === '1') return;
    const [command, args] = browserCommand(url);
    try {
        const child = spawn(command, args, { stdio: 'ignore', detached: true });
        child.on('error', () => undefined);
        child.unref();
    } catch {
        // the printed URL is the fallback
    }
}

function browserCommand(url: string): [string, string[]] {
    if (process.platform === 'darwin') return ['open', [url]];
    if (process.platform === 'win32') return ['cmd', ['/c', 'start', '""', url.replace(/&/g, '^&')]];
    return ['xdg-open', [url]];
}
