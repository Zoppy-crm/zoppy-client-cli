import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { backUp, setTomlServer } from '../src/commands/agent-setup.js';

const URL_MCP = 'https://mcp.zoppy.com.br/mcp';

describe('agent setup: cópia e TOML', () => {
    let dir: string;

    beforeEach(async () => {
        dir = await mkdtemp(join(tmpdir(), 'zoppy-agent-setup-'));
    });

    afterEach(async () => {
        await rm(dir, { recursive: true, force: true });
    });

    it('AS1 duas cópias no mesmo segundo não se sobrescrevem: a segunda ganha sufixo', async () => {
        const file: string = join(dir, 'mcp.json');
        const now = new Date('2026-12-17T15:00:00.123Z');
        await writeFile(file, 'v1');
        const first: string = await backUp(file, now);
        await writeFile(file, 'v2');
        const second: string = await backUp(file, now);

        expect(first).toBe(`${file}.zoppy-backup-20261217-150000`);
        expect(second).toBe(`${file}.zoppy-backup-20261217-150000-2`);
        expect([await readFile(first, 'utf8'), await readFile(second, 'utf8')]).toEqual(['v1', 'v2']);
    });

    it('AS2 servidor zoppy em chave pontilhada ou seção duplicada é recusado; sem url na seção, ela entra logo após o cabeçalho', () => {
        expect(() => setTomlServer('mcp_servers.zoppy.url = "x"\n', URL_MCP, 'c.toml')).toThrow(/chave pontilhada/);
        expect(() => setTomlServer('[mcp_servers]\nzoppy.url = "x"\n', URL_MCP, 'c.toml')).toThrow(/chave pontilhada/);
        expect(() => setTomlServer('[mcp_servers.zoppy]\nurl = "a"\n[mcp_servers."zoppy"]\n', URL_MCP, 'c.toml')).toThrow(/mais de uma/);
        expect(setTomlServer('[mcp_servers.outro]\nurl = "o"\n[mcp_servers.zoppy] # meu\nenabled = true\n', URL_MCP, 'c.toml')).toBe(
            `[mcp_servers.outro]\nurl = "o"\n[mcp_servers.zoppy] # meu\nurl = "${URL_MCP}"\nenabled = true\n`
        );
    });
});
