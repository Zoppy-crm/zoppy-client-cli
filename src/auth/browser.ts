import { spawn } from 'node:child_process';

export function openBrowser(url: string, env: NodeJS.ProcessEnv = process.env): void {
    if (env.ZOPPY_NO_BROWSER === '1') return;
    const [command, args] = browserCommand(url);
    try {
        const child = spawn(command, args, { stdio: 'ignore', detached: true });
        child.on('error', () => undefined);
        child.unref();
    } catch {
        return;
    }
}

function browserCommand(url: string): [string, string[]] {
    if (process.platform === 'darwin') return ['open', [url]];
    if (process.platform === 'win32') return ['cmd', ['/c', 'start', '""', url.replace(/&/g, '^&')]];
    return ['xdg-open', [url]];
}
