import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { McpClient, ToolManifestItem } from '../src/api/mcp-client.js';
import { SessionManager } from '../src/auth/session-manager.js';
import { Session } from '../src/auth/session-store.js';
import { ManifestCache } from '../src/manifest/manifest-cache.js';
import { MANIFEST_TTL_MS, ManifestService } from '../src/manifest/manifest-service.js';

const tool: ToolManifestItem = {
    name: 'whoami',
    domain: 'conta',
    cliPath: 'account.whoami',
    effect: 'read',
    description: '',
    inputSchema: {}
};

describe('ManifestService', () => {
    let dir: string;
    let session: Session;
    let fetches: number;
    let clock: number;
    let service: ManifestService;

    beforeEach(async () => {
        dir = await mkdtemp(join(tmpdir(), 'zoppy-manifest-'));
        session = { env: 'prod', apiUrl: 'https://api', clientId: 'dcr_1', scope: 'mcp:operate' } as Session;
        fetches = 0;
        clock = 1_000;
        const mcp = { listTools: async () => ((fetches += 1), [tool]) } as unknown as McpClient;
        const sessions = { current: async () => session } as unknown as SessionManager;
        service = new ManifestService(new ManifestCache(dir), mcp, sessions, () => clock);
    });

    afterEach(async () => {
        await rm(dir, { recursive: true, force: true });
    });

    it('M1 reaproveita o cache e relê ao vencer o TTL', async () => {
        await service.tools();
        await service.tools();
        clock += MANIFEST_TTL_MS;
        await service.tools();

        expect(fetches).toBe(2);
    });

    it('M2 relê quando muda o login (client), o escopo ou a api', async () => {
        await service.tools();
        session = { ...session, clientId: 'dcr_2' };
        await service.tools();
        session = { ...session, scope: 'mcp:operate segments:write' };
        await service.tools();
        session = { ...session, apiUrl: 'https://outra' };
        await service.tools();

        expect(fetches).toBe(4);
    });

    it('M3 a empresa ativa vista nas respostas fica gravada; outra empresa derruba o cache', async () => {
        await service.tools();
        await service.observeCompany({ id: 'c-1', name: 'Loja Um' });
        await service.observeCompany({ id: 'c-1', name: 'Loja Um' });
        await service.tools();
        expect(await service.activeCompany()).toEqual({ id: 'c-1', name: 'Loja Um' });
        await service.observeCompany({ id: 'c-2', name: 'Loja Dois' });
        await service.tools();

        expect(fetches).toBe(2);
    });

    it('M5 a empresa ativa sobrevive ao refetch do catálogo (company use, TTL) e não passa para outro login', async () => {
        await service.tools();
        await service.observeCompany({ id: 'c-2', name: 'Loja Dois' });
        await service.invalidate();
        await service.tools();
        clock += MANIFEST_TTL_MS;
        await service.tools();

        expect(fetches).toBe(3);
        expect(await service.activeCompany()).toEqual({ id: 'c-2', name: 'Loja Dois' });
        session = { ...session, clientId: 'dcr_2' };
        expect(await service.activeCompany()).toBeUndefined();
    });

    it('M4 cachedTools não busca na rede', async () => {
        expect(await service.cachedTools()).toBeUndefined();
        expect(fetches).toBe(0);
    });
});
