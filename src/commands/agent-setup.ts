import { constants } from 'node:fs';
import { chmod, copyFile, mkdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { mcpServerUrl } from '../config/environments.js';
import { CliError, ExitCode } from '../output/exit-codes.js';
import { toTerminalJson } from '../output/json.js';
import { printData } from '../output/output.js';
import { CommandContext } from './context.js';

export const SERVER_NAME = 'zoppy';

export const AGENTS = ['claude-code', 'cursor', 'codex', 'vscode', 'claude-desktop'] as const;
export type AgentName = (typeof AGENTS)[number];

interface AgentTarget {
    file: (env: NodeJS.ProcessEnv, platform: NodeJS.Platform) => string;
    apply: (current: string | undefined, url: string, file: string) => string;
    next: string;
}

const TRANSPORT_KEYS: readonly string[] = ['type', 'url', 'serverUrl', 'transport', 'command', 'args'];

const jsonTarget = (
    file: AgentTarget['file'],
    container: string,
    entry: (url: string) => Record<string, unknown>,
    next: string
): AgentTarget => ({
    file,
    next,
    apply: (current: string | undefined, url: string, path: string): string => setJsonEntry(current, path, container, entry(url))
});

const TARGETS: Record<AgentName, AgentTarget> = {
    'claude-code': jsonTarget(
        () => join(homedir(), '.claude.json'),
        'mcpServers',
        (url: string) => ({ type: 'http', url }),
        'Se o Claude Code estava aberto, feche-o e rode este comando de novo: ao sair, ele regrava o ~/.claude.json e pode desfazer a mudança. Depois, no Claude Code, rode /mcp e autentique o servidor zoppy no navegador.'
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
    'claude-desktop': jsonTarget(
        (env: NodeJS.ProcessEnv, platform: NodeJS.Platform) => join(appConfigDir(env, platform), 'Claude', 'claude_desktop_config.json'),
        'mcpServers',
        (url: string) => ({ command: 'npx', args: ['-y', 'mcp-remote', url] }),
        'Reinicie o Claude Desktop; o mcp-remote abre o navegador para autenticar.'
    ),
    codex: {
        file: (env: NodeJS.ProcessEnv) => join(env.CODEX_HOME || join(homedir(), '.codex'), 'config.toml'),
        apply: (current: string | undefined, url: string, path: string): string => setTomlServer(current ?? '', url, path),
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

function setJsonEntry(current: string | undefined, file: string, container: string, entry: Record<string, unknown>): string {
    const snippet: string = toTerminalJson({ [container]: { [SERVER_NAME]: entry } }, 2);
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
    const existing: unknown = servers[SERVER_NAME];
    const kept: Record<string, unknown> = isObject(existing)
        ? Object.fromEntries(Object.entries(existing).filter(([key]: [string, unknown]) => !TRANSPORT_KEYS.includes(key)))
        : {};
    const merged: Record<string, unknown> = { ...kept, ...entry };
    if (JSON.stringify(existing) === JSON.stringify(merged)) return current as string;
    const next: Record<string, unknown> = { ...root, [container]: { ...servers, [SERVER_NAME]: merged } };
    return `${JSON.stringify(next, null, indentOf(current))}\n`;
}

function indentOf(text: string | undefined): string | number {
    const match: RegExpMatchArray | null | undefined = text?.match(/\n([ \t]+)\S/);
    return match?.[1] ?? 2;
}

export function setTomlServer(current: string, url: string, file: string): string {
    const urlLine: string = `url = ${JSON.stringify(url)}`;
    const block: string = `[mcp_servers.${SERVER_NAME}]\n${urlLine}\n`;
    const refuse = (why: string): never => {
        throw new CliError(`${file}: ${why}; o arquivo não foi alterado. Ajuste à mão para:\n${block}`, ExitCode.Generic);
    };
    const lines: string[] = current.split('\n');
    const own: number[] = [];
    const zoppyKey: RegExp = new RegExp(`^\\s*["']?${SERVER_NAME}["']?\\s*[.=]`);
    let table: string = '';
    lines.forEach((line: string, index: number) => {
        const name: string | undefined = tableName(line);
        if (name !== undefined) {
            table = name;
            if (name === `mcp_servers.${SERVER_NAME}`) own.push(index);
            return;
        }
        if (table === '' && /^\s*mcp_servers\s*[.=]/.test(line) && line.includes(SERVER_NAME))
            refuse('o servidor zoppy está em chave pontilhada ou tabela inline');
        if (table === 'mcp_servers' && zoppyKey.test(line)) refuse('o servidor zoppy está em chave pontilhada ou tabela inline');
    });
    if (own.length > 1) refuse('há mais de uma seção [mcp_servers.zoppy]');
    const start: number | undefined = own[0];
    if (start === undefined) {
        const separator: string = current === '' ? '' : current.endsWith('\n\n') ? '' : current.endsWith('\n') ? '\n' : '\n\n';
        return `${current}${separator}${block}`;
    }
    let end: number = start + 1;
    while (end < lines.length && tableName(lines[end] as string) === undefined) end += 1;
    const body: string[] = lines.slice(start + 1, end);
    if (body.some((line: string) => line.includes('"""') || line.includes("'''")))
        refuse('a seção [mcp_servers.zoppy] tem string de várias linhas');
    const kept: string[] = [];
    let wroteUrl = false;
    for (let index = 0; index < body.length; index += 1) {
        const line: string = body[index] as string;
        const key: string | undefined = line.match(/^\s*["']?([A-Za-z0-9_-]+)["']?\s*=/)?.[1];
        if (key === 'url') {
            if (!wroteUrl) kept.push(urlLine);
            wroteUrl = true;
        } else if (key === 'command' || key === 'args') {
            let depth: number = bracketDepth(line.slice(line.indexOf('=') + 1));
            while (depth > 0 && index + 1 < body.length) depth += bracketDepth(body[++index] as string);
        } else {
            kept.push(line);
        }
    }
    if (!wroteUrl) kept.unshift(urlLine);
    return [...lines.slice(0, start + 1), ...kept, ...lines.slice(end)].join('\n');
}

function tableName(line: string): string | undefined {
    const array: RegExpMatchArray | null = line.match(/^\s*\[\[\s*([^[\]]+?)\s*\]\]\s*(#.*)?$/);
    if (array) return `[[${array[1]}]]`;
    const match: RegExpMatchArray | null = line.match(/^\s*\[\s*([^[\]]+?)\s*\]\s*(#.*)?$/);
    return match?.[1]
        ?.split('.')
        .map((part: string) => part.trim().replace(/^["']|["']$/g, ''))
        .join('.');
}

function bracketDepth(text: string): number {
    const code: string = text.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '').replace(/#.*/, '');
    return (code.match(/\[/g)?.length ?? 0) - (code.match(/]/g)?.length ?? 0);
}

export async function backUp(file: string, now: Date): Promise<string> {
    const stamp: string = now.toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-');
    for (let attempt = 1; ; attempt += 1) {
        const backup: string = `${file}.zoppy-backup-${stamp}${attempt > 1 ? `-${attempt}` : ''}`;
        try {
            await copyFile(file, backup, constants.COPYFILE_EXCL);
            return backup;
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        }
    }
}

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
