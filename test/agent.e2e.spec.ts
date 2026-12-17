import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeZoppyApi, startFakeZoppyApi } from './support/fake-zoppy-api.js';
import { CliRun, cliEnv, loginThroughBrowser, runCli } from './support/run-cli.js';

const PROD_MCP = 'https://mcp.zoppy.com.br/mcp';

describe('zoppy agent setup e skills install', () => {
    let dir: string;
    let env: NodeJS.ProcessEnv;
    let api: FakeZoppyApi | undefined;

    const backups = async (path: string): Promise<string[]> =>
        (await readdir(path)).filter((name: string) => name.includes('.zoppy-backup-'));

    beforeEach(async () => {
        dir = await mkdtemp(join(tmpdir(), 'zoppy-cli-agent-'));
        env = { PATH: process.env.PATH, HOME: dir, XDG_CONFIG_HOME: join(dir, '.config'), ZOPPY_NO_KEYCHAIN: '1' };
    });

    afterEach(async () => {
        await api?.close();
        api = undefined;
        await rm(dir, { recursive: true, force: true });
    });

    it('A1 (C7) claude-code: grava o MCP remoto preservando o resto, com cópia antes; repetir não muda nada', async () => {
        const config: string = join(dir, '.claude.json');
        await writeFile(config, JSON.stringify({ theme: 'dark', mcpServers: { outro: { type: 'stdio', command: 'x' } } }, null, 2));

        const first: CliRun = await runCli(['agent', 'setup', 'claude-code', '--json'], env);
        const second: CliRun = await runCli(['agent', 'setup', 'claude-code', '--json'], env);

        expect(first.code).toBe(0);
        expect(JSON.parse(first.stdout)).toMatchObject({ agent: 'claude-code', file: config, url: PROD_MCP, changed: true });
        expect(JSON.parse(await readFile(config, 'utf8'))).toEqual({
            theme: 'dark',
            mcpServers: { outro: { type: 'stdio', command: 'x' }, zoppy: { type: 'http', url: PROD_MCP } }
        });
        const [backup] = await backups(dir);
        expect(JSON.parse(await readFile(join(dir, backup as string), 'utf8')).mcpServers.zoppy).toBeUndefined();
        expect(second.code).toBe(0);
        expect(JSON.parse(second.stdout)).toMatchObject({ changed: false, backup: null });
        expect(await backups(dir)).toHaveLength(1);
    });

    it('A2 codex: na seção [mcp_servers.zoppy] só a url muda (stdio antigo sai), comentários e o resto ficam; vscode e claude-desktop vão para os arquivos do usuário', async () => {
        const codex: string = join(dir, '.codex', 'config.toml');
        await mkdir(join(dir, '.codex'));
        await writeFile(
            codex,
            [
                'model = "o4"',
                '',
                '[mcp_servers.zoppy]',
                'command = "npx"',
                'args = [',
                '  "-y", # comentário com ]',
                '  "mcp-remote",',
                ']',
                'startup_timeout_sec = 30',
                '',
                '# perfil de testes',
                '[profiles.x]',
                'model = "y"',
                ''
            ].join('\n')
        );

        const run: CliRun = await runCli(['agent', 'setup', 'codex', '--json'], env);
        const again: CliRun = await runCli(['agent', 'setup', 'codex', '--json'], env);
        const vscode: CliRun = await runCli(['agent', 'setup', 'vscode', '--json'], env);
        const desktop: CliRun = await runCli(['agent', 'setup', 'claude-desktop', '--json'], env);

        expect(run.code).toBe(0);
        expect(await readFile(codex, 'utf8')).toBe(
            `model = "o4"\n\n[mcp_servers.zoppy]\nurl = "${PROD_MCP}"\nstartup_timeout_sec = 30\n\n# perfil de testes\n[profiles.x]\nmodel = "y"\n`
        );
        expect(JSON.parse(again.stdout).changed).toBe(false);
        expect(JSON.parse(await readFile(join(dir, '.config', 'Code', 'User', 'mcp.json'), 'utf8'))).toEqual({
            servers: { zoppy: { type: 'http', url: PROD_MCP } }
        });
        expect(JSON.parse(vscode.stdout).backup).toBeNull();
        expect(JSON.parse(await readFile(join(dir, '.config', 'Claude', 'claude_desktop_config.json'), 'utf8'))).toEqual({
            mcpServers: { zoppy: { command: 'npx', args: ['-y', 'mcp-remote', PROD_MCP] } }
        });
        expect(desktop.code).toBe(0);
    });

    it('A3 arquivo com comentários não é reescrito: sai com 1 e mostra o trecho para colar; agente desconhecido sai com 2; a ajuda do grupo roda sem sessão', async () => {
        const cursor: string = join(dir, '.cursor', 'mcp.json');
        await mkdir(join(dir, '.cursor'));
        const original = '{\n  // meu servidor\n  "mcpServers": {}\n}\n';
        await writeFile(cursor, original);

        const run: CliRun = await runCli(['agent', 'setup', 'cursor', '--json'], env);
        const unknown: CliRun = await runCli(['agent', 'setup', 'emacs'], env);
        const help: CliRun = await runCli(['agent', '--help'], env);

        expect(run.code).toBe(1);
        expect(JSON.parse(run.stderr.trim()).error.message).toContain(`"url": "${PROD_MCP}"`);
        expect(await readFile(cursor, 'utf8')).toBe(original);
        expect(await backups(join(dir, '.cursor'))).toHaveLength(0);
        expect(unknown.code).toBe(2);
        expect(help.code).toBe(0);
        expect(help.stdout).toContain('setup');
    });

    it('A4 entrada zoppy existente: transporte trocado, campos do usuário mantidos; TOML com o servidor em tabela inline é recusado', async () => {
        const config: string = join(dir, '.claude.json');
        await writeFile(
            config,
            JSON.stringify({
                mcpServers: { zoppy: { type: 'stdio', command: 'antigo', args: ['x'], headers: { 'X-Loja': '1' }, disabled: false } }
            })
        );
        const codex: string = join(dir, '.codex', 'config.toml');
        await mkdir(join(dir, '.codex'));
        const inline = '[mcp_servers]\nzoppy = { url = "https://antigo" }\n';
        await writeFile(codex, inline);

        const run: CliRun = await runCli(['agent', 'setup', 'claude-code', '--json'], env);
        const again: CliRun = await runCli(['agent', 'setup', 'claude-code', '--json'], env);
        const refused: CliRun = await runCli(['agent', 'setup', 'codex', '--json'], env);

        expect(run.code).toBe(0);
        expect(JSON.parse(await readFile(config, 'utf8')).mcpServers.zoppy).toEqual({
            headers: { 'X-Loja': '1' },
            disabled: false,
            type: 'http',
            url: PROD_MCP
        });
        expect(JSON.parse(again.stdout).changed).toBe(false);
        expect(JSON.parse(run.stdout).next).toContain('~/.claude.json');
        expect(refused.code).toBe(1);
        expect(JSON.parse(refused.stderr.trim()).error.message).toContain(`[mcp_servers.zoppy]\nurl = "${PROD_MCP}"`);
        expect(await readFile(codex, 'utf8')).toBe(inline);
    });

    it('S1 (C7) skills install: um SKILL.md por roteiro (list_recipes + load_recipe), chave saneada, repetir não reescreve', async () => {
        api = await startFakeZoppyApi();
        const session: NodeJS.ProcessEnv = cliEnv(dir, api);
        await loginThroughBrowser(session);
        const target: string = join(dir, 'projeto', '.claude', 'skills');

        const first: CliRun = await runCli(['skills', 'install', '--target', target, '--json'], session);
        const second: CliRun = await runCli(['skills', 'install', '--target', target, '--json'], session);

        expect(first.code).toBe(0);
        expect(JSON.parse(first.stdout).skills.map((skill: { name: string; status: string }) => [skill.name, skill.status])).toEqual([
            ['zoppy-black-friday', 'created'],
            ['zoppy-natal-acao', 'created']
        ]);
        expect((await readdir(target)).sort()).toEqual(['zoppy-black-friday', 'zoppy-natal-acao']);
        const skill: string = await readFile(join(target, 'zoppy-natal-acao', 'SKILL.md'), 'utf8');
        expect(skill).toMatch(
            /^---\nname: zoppy-natal-acao\ndescription: "Roteiro curado da Zoppy: Natal\. Use para: Planejar ações de \\"Natal\\"\."\n---\n/
        );
        expect(skill).toContain('# Natal\n\n1. Defina o prazo de entrega.');
        expect(api.calls.map((call) => call.name)).toEqual([
            'list_recipes',
            'load_recipe',
            'load_recipe',
            'list_recipes',
            'load_recipe',
            'load_recipe'
        ]);
        expect(JSON.parse(second.stdout).skills.every((item: { status: string }) => item.status === 'unchanged')).toBe(true);
    });
});
