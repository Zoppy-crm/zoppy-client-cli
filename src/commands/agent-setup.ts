import { chmod, copyFile, mkdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { mcpServerUrl } from '../config/environments.js';
import { CliError, ExitCode } from '../output/exit-codes.js';
import { printData } from '../output/output.js';
import { CommandContext } from './context.js';

/** Name of the MCP server entry in every agent's config. */
export const SERVER_NAME = 'zoppy';

export const AGENTS = ['claude-code', 'cursor', 'codex', 'vscode', 'claude-desktop'] as const;
export type AgentName = (typeof AGENTS)[number];

interface AgentTarget {
    /** Config file for this user on this OS. */
    file: (env: NodeJS.ProcessEnv, platform: NodeJS.Platform) => string;
    /** The new config text, or the same text when the entry is already there. */
    apply: (current: string | undefined, url: string, file: string) => string;
    /** What is left for the user to do in the agent (authorize the MCP in the browser, restart). */
    next: string;
}

/** JSON configs: `<container>.zoppy = entry`, everything else in the file kept as it was. */
const jsonTarget = (file: AgentTarget['file'], container: string, entry: (url: string) => unknown, next: string): AgentTarget => ({
    file,
    next,
    apply: (current: string | undefined, url: string, path: string): string => setJsonEntry(current, path, container, entry(url))
});

const TARGETS: Record<AgentName, AgentTarget> = {
    'claude-code': jsonTarget(
        () => join(homedir(), '.claude.json'),
        'mcpServers',
        (url: string) => ({ type: 'http', url }),
        'No Claude Code, rode /mcp e autentique o servidor zoppy no navegador.'
    ),
    cursor: jsonTarget(
        () => join(homedir(), '.cursor', 'mcp.json'),
        'mcpServers',
        (url: string) => ({ url }),
        'No Cursor, abra Settings > MCP e conecte o servidor zoppy.'
    ),
    vscode: jsonTarget(
        (env: NodeJS.ProcessEnv, platform: NodeJS.Platform) => join(appConfigDir(env, platform), 'Code', 'User', 'mcp.json'),
        'servers',
        (url: string) => ({ type: 'http', url }),
        'No VS Code, abra o mcp.json e clique em Start no servidor zoppy.'
    ),
    // Claude Desktop reads local (stdio) servers from this file; mcp-remote bridges to the remote MCP and does the OAuth.
    'claude-desktop': jsonTarget(
        (env: NodeJS.ProcessEnv, platform: NodeJS.Platform) => join(appConfigDir(env, platform), 'Claude', 'claude_desktop_config.json'),
        'mcpServers',
        (url: string) => ({ command: 'npx', args: ['-y', 'mcp-remote', url] }),
        'Reinicie o Claude Desktop; o mcp-remote abre o navegador para autenticar.'
    ),
    codex: {
        file: (env: NodeJS.ProcessEnv) => join(env.CODEX_HOME || join(homedir(), '.codex'), 'config.toml'),
        apply: (current: string | undefined, url: string): string => setTomlServer(current ?? '', url),
        next: 'Rode "codex mcp login zoppy" para autenticar.'
    }
};

export interface AgentSetupOptions {
    url?: string;
    config?: string;
}

export interface AgentSetupDeps {
    env: NodeJS.ProcessEnv;
    platform: NodeJS.Platform;
    now: () => Date;
}

const defaultDeps: AgentSetupDeps = { env: process.env, platform: process.platform, now: () => new Date() };

/**
 * `zoppy agent setup <agente>`: points the agent at the remote Zoppy MCP. Idempotent: an entry already equal leaves the
 * file untouched; otherwise the file is copied aside first (`<arquivo>.zoppy-backup-<data>`) and only the `zoppy`
 * entry changes. A file it cannot parse is never rewritten: the error carries the snippet to paste by hand.
 */
export async function agentSetupCommand(
    ctx: CommandContext,
    agent: AgentName,
    options: AgentSetupOptions,
    deps: AgentSetupDeps = defaultDeps
): Promise<void> {
    const target: AgentTarget = TARGETS[agent];
    const url: string = options.url ?? mcpServerUrl(ctx.requestedEnv, deps.env);
    checkUrl(url);
    const file: string = resolve(options.config ?? target.file(deps.env, deps.platform));
    const current: string | undefined = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return undefined;
        throw new CliError(`Não foi possível ler ${file}: ${error.message}`, ExitCode.Generic);
    });
    const updated: string = target.apply(current, url, file);
    const changed: boolean = updated !== current;
    let backup: string | null = null;
    if (changed) {
        if (current !== undefined) backup = await backUp(file, deps.now());
        await writeAtomically(file, updated);
    }
    printData({ agent, file, url, changed, backup, next: target.next }, ctx.output, () =>
        [
            changed ? `Servidor ${SERVER_NAME} (${url}) configurado em ${file}.` : `${file} já aponta para ${url}; nada mudou.`,
            ...(backup ? [`Cópia do arquivo anterior: ${backup}`] : []),
            target.next
        ].join('\n')
    );
}

function checkUrl(url: string): void {
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        throw new CliError(`URL inválida: ${url}`, ExitCode.InvalidArgument);
    }
    if (parsed.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(parsed.hostname)) {
        throw new CliError(`O MCP precisa de https: ${url}`, ExitCode.InvalidArgument);
    }
}

function setJsonEntry(current: string | undefined, file: string, container: string, entry: unknown): string {
    const snippet: string = JSON.stringify({ [container]: { [SERVER_NAME]: entry } }, null, 2);
    let root: unknown = {};
    if (current !== undefined && current.trim() !== '') {
        try {
            root = JSON.parse(current);
        } catch {
            throw new CliError(
                `${file} não é JSON puro (tem comentários ou está corrompido) e não foi alterado. Adicione à mão:\n${snippet}`,
                ExitCode.Generic
            );
        }
    }
    const servers: unknown = isObject(root) ? (root[container] ?? {}) : undefined;
    if (!isObject(root) || !isObject(servers)) {
        throw new CliError(
            `${file} não tem o formato esperado ("${container}" deveria ser um objeto). Adicione à mão:\n${snippet}`,
            ExitCode.Generic
        );
    }
    if (JSON.stringify(servers[SERVER_NAME]) === JSON.stringify(entry)) return current as string;
    const next: Record<string, unknown> = { ...root, [container]: { ...servers, [SERVER_NAME]: entry } };
    return `${JSON.stringify(next, null, indentOf(current))}\n`;
}

/** Keeps the indentation the file already uses (tabs or N spaces), two spaces for a new file. */
function indentOf(text: string | undefined): string | number {
    const match: RegExpMatchArray | null | undefined = text?.match(/\n([ \t]+)\S/);
    return match?.[1] ?? 2;
}

/** `[mcp_servers.zoppy]` and its subtables are replaced as a whole; the rest of the TOML is not parsed nor touched. */
function setTomlServer(current: string, url: string): string {
    const block: string = `[mcp_servers.${SERVER_NAME}]\nurl = ${JSON.stringify(url)}\n`;
    const lines: string[] = current.split('\n');
    const isOwnHeader = (line: string): boolean => /^\s*\[\s*mcp_servers\.("zoppy"|zoppy)(\.[^\]]+)?\s*\]/.test(line);
    const start: number = lines.findIndex(isOwnHeader);
    if (start === -1) {
        const separator: string = current === '' ? '' : current.endsWith('\n\n') ? '' : current.endsWith('\n') ? '\n' : '\n\n';
        return `${current}${separator}${block}`;
    }
    let end: number = start + 1;
    while (end < lines.length && !(/^\s*\[/.test(lines[end] as string) && !isOwnHeader(lines[end] as string))) end += 1;
    const existing: string = lines.slice(start, end).join('\n').trim();
    if (existing === block.trim()) return current;
    const after: string[] = lines.slice(end);
    return [...lines.slice(0, start), ...block.split('\n').slice(0, -1), ...(after.length > 0 ? ['', ...after] : [''])].join('\n');
}

async function backUp(file: string, now: Date): Promise<string> {
    const stamp: string = now.toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-');
    const backup: string = `${file}.zoppy-backup-${stamp}`;
    await copyFile(file, backup);
    return backup;
}

/**
 * Same mode as the file it replaces (0600 for a new one: some of these configs hold other servers' tokens). A symlinked
 * config (dotfiles) is written through the link, which stays a link.
 */
async function writeAtomically(link: string, text: string): Promise<void> {
    const file: string = await realpath(link).catch(() => link);
    await mkdir(dirname(file), { recursive: true });
    const mode: number = (await stat(file).catch(() => undefined))?.mode ?? 0o600;
    const temp: string = `${file}.${process.pid}.tmp`;
    await writeFile(temp, text, { mode: mode & 0o777 });
    await chmod(temp, mode & 0o777);
    await rename(temp, file);
}

function appConfigDir(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
    if (platform === 'darwin') return join(homedir(), 'Library', 'Application Support');
    if (platform === 'win32') return env.APPDATA || join(homedir(), 'AppData', 'Roaming');
    return env.XDG_CONFIG_HOME || join(homedir(), '.config');
}

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
