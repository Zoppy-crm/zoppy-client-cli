import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { McpClient, ToolManifestItem } from '../src/api/mcp-client.js';
import { SessionManager } from '../src/auth/session-manager.js';
import { Session } from '../src/auth/session-store.js';
import { ManifestCache, ManifestEntry } from '../src/manifest/manifest-cache.js';
import { ActiveCompany, MANIFEST_TTL_MS, ManifestService } from '../src/manifest/manifest-service.js';
import { CliError } from '../src/output/exit-codes.js';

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
    let warnings: string[];

    beforeEach(async () => {
        dir = await mkdtemp(join(tmpdir(), 'zoppy-manifest-'));
        session = { env: 'prod', apiUrl: 'https://api', clientId: 'dcr_1', scope: 'mcp:operate' } as Session;
        fetches = 0;
        clock = 1_000;
        warnings = [];
        const mcp = { listTools: async () => ((fetches += 1), [tool]) } as unknown as McpClient;
        const sessions = { current: async () => session } as unknown as SessionManager;
        service = new ManifestService(
            new ManifestCache(dir),
            mcp,
            sessions,
            () => clock,
            (message: string) => void warnings.push(message)
        );
    });

    afterEach(async () => {
        await chmod(dir, 0o700).catch(() => undefined);
        await rm(dir, { recursive: true, force: true });
    });

    it('M1 reaproveita o cache e relê ao vencer o TTL', async () => {
        await service.observeCompany({ id: 'c-1', name: 'Loja Um' });
        await service.tools();
        await service.tools();
        clock += MANIFEST_TTL_MS;
        await service.tools();

        expect(fetches).toBe(2);
    });

    it('M2 relê quando muda o login (client), o escopo ou a api', async () => {
        await service.observeCompany({ id: 'c-1', name: 'Loja Um' });
        await service.tools();
        session = { ...session, clientId: 'dcr_2' };
        await service.observeCompany({ id: 'c-1', name: 'Loja Um' });
        await service.tools();
        session = { ...session, scope: 'mcp:operate segments:write' };
        await service.tools();
        session = { ...session, apiUrl: 'https://outra' };
        await service.tools();

        expect(fetches).toBe(4);
    });

    it('M3 a empresa ativa vista nas respostas fica gravada; a primeira vista e cada troca fazem o catálogo ser relido, a repetida não', async () => {
        await service.tools();
        await service.observeCompany({ id: 'c-1', name: 'Loja Um' });
        await service.tools();
        await service.observeCompany({ id: 'c-1', name: 'Loja Um' });
        await service.tools();
        expect(fetches).toBe(2);
        expect(await service.activeCompany()).toEqual({ id: 'c-1', name: 'Loja Um' });
        await service.observeCompany({ id: 'c-2', name: 'Loja Dois' });
        await service.tools();

        expect(fetches).toBe(3);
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

    it('M8 catálogo lido por outro comando enquanto a empresa estava esquecida é relido quando a empresa nova aparece', async () => {
        await service.observeCompany({ id: 'c-1', name: 'Loja Um' });
        await service.forgetCurrent();
        await service.tools();
        await service.observeCompany({ id: 'c-2', name: 'Loja Dois' });
        await service.tools();

        expect(fetches).toBe(2);
    });

    it('M9 catálogo lido por outro comando não traz de volta a empresa esquecida', async () => {
        const other = new ManifestCache(dir);
        await service.observeCompany({ id: 'c-1', name: 'Loja Um' });
        await service.tools();
        const entry = (await other.read('prod')) as ManifestEntry;

        await Promise.all([service.forgetCurrent(), other.write('prod', entry)]);

        expect(await service.activeCompany()).toBeUndefined();
    });

    it('M10 ambientes diferentes não se misturam, mesmo com porta no nome', async () => {
        const cache = new ManifestCache(dir);
        const company = { clientId: 'dcr_1', id: 'c-1', name: 'Loja Um' };
        await cache.writeCompany('localhost:3000', company);
        await cache.writeCompany('localhost:4000', { ...company, id: 'c-2' });
        session = { ...session, env: 'localhost:3000' };
        await service.tools();
        session = { ...session, env: 'localhost:4000' };
        await service.tools();
        await cache.forget('localhost:4000');

        expect(await cache.readCompany('localhost:3000')).toEqual(company);
        expect((await cache.read('localhost:3000'))?.key.env).toBe('localhost:3000');
        expect(await cache.readCompany('localhost:4000')).toBeUndefined();
        expect(await cache.read('localhost:4000')).toBeUndefined();
    });

    it.each(['', '{', 'null'])('M11 arquivo de cache estragado (%j) vale como vazio', async (content: string) => {
        await writeFile(join(dir, 'manifest-prod.json'), content);
        await writeFile(join(dir, 'company-prod.json'), content);

        expect(await service.activeCompany()).toBeUndefined();
        expect(await service.tools()).toEqual([tool]);
    });

    it('M12 login refeito em outro terminal: ler a empresa repassa o erro em vez de seguir sem ela', async () => {
        const relogged = { current: async (): Promise<Session> => Promise.reject(new CliError('O login mudou em outro terminal.', 6)) };
        const stopped = new ManifestService(new ManifestCache(dir), {} as McpClient, relogged as unknown as SessionManager);

        await expect(stopped.activeCompany()).rejects.toMatchObject({ exitCode: 6 });
    });

    it.each<[string, ActiveCompany | null | undefined]>([
        ['sem empresa vista', undefined],
        ['sem empresa ativa', null],
        ['com a empresa anterior', { id: 'c-1', name: 'Loja Um' }]
    ])('M13 gravação suspensa do catálogo lido %s termina depois da troca de empresa: ele é relido', async (_name, before) => {
        const old: ToolManifestItem = { ...tool, name: 'da_empresa_anterior' };
        let suspended: () => void = () => undefined;
        let resume: () => void = () => undefined;
        const reachedWrite = new Promise<void>((resolve) => (suspended = resolve));
        const released = new Promise<void>((resolve) => (resume = resolve));
        class SuspendedCache extends ManifestCache {
            public override async write(env: string, entry: ManifestEntry): Promise<void> {
                suspended();
                await released;
                await super.write(env, entry);
            }
        }
        const sessions = { current: async () => session } as unknown as SessionManager;
        const other = new ManifestService(new SuspendedCache(dir), { listTools: async () => [old] } as unknown as McpClient, sessions);
        if (before !== undefined) await service.observeCompany(before);

        const reading = other.tools();
        await reachedWrite;
        await service.forgetCurrent();
        await service.observeCompany({ id: 'c-2', name: 'Loja Dois' });
        resume();
        await reading;

        expect((await new ManifestCache(dir).read('prod'))?.tools).toEqual([old]);
        expect(await service.cachedTools()).toBeUndefined();
        expect(await service.tools()).toEqual([tool]);
        expect(await service.cachedTools()).toEqual([tool]);
    });

    it('M14 catálogo guardado sem a empresa é relido', async () => {
        await service.observeCompany({ id: 'c-1', name: 'Loja Um' });
        await service.tools();
        const cache = new ManifestCache(dir);
        const entry = (await cache.read('prod')) as ManifestEntry;
        await cache.write('prod', { ...entry, companyId: undefined });

        await service.tools();

        expect(fetches).toBe(2);
    });

    it('M15 enquanto a empresa não é conhecida, o catálogo guardado não vale', async () => {
        await service.tools();
        await service.tools();

        expect(await service.cachedTools()).toBeUndefined();
        expect(fetches).toBe(2);
    });

    it.each([
        ['o servidor deixou de confirmar sempre', true, false],
        ['o servidor passou a confirmar sempre', false, true]
    ])('M16 catálogo guardado de quando %s: vale a resposta atual, sem mostrar o confirmationId', async (_name, before, now) => {
        const listed = (alwaysConfirms: boolean): ToolManifestItem => ({
            ...tool,
            effect: 'irreversible',
            alwaysConfirms,
            inputSchema: { type: 'object', properties: { confirmationId: { type: 'string' } } }
        });
        const answers: ToolManifestItem[] = [listed(before), listed(now)];
        const mcp = { listTools: async () => [answers.shift()] } as unknown as McpClient;
        const sessions = { current: async () => session } as unknown as SessionManager;
        const catalog = new ManifestService(new ManifestCache(dir), mcp, sessions);
        await catalog.observeCompany({ id: 'c-1', name: 'Loja Um' });
        await catalog.tools();

        expect(await catalog.confirmsRemotely(tool.name)).toBe(now);
        expect((await catalog.cachedTools())?.[0]?.inputSchema.properties).toEqual({});
    });

    it('M17 tool que saiu do catálogo não conta como confirmada pelo servidor', async () => {
        const removed: ToolManifestItem = {
            ...tool,
            name: 'delete_segment',
            effect: 'irreversible',
            alwaysConfirms: true,
            inputSchema: { type: 'object', properties: { confirmationId: { type: 'string' } } }
        };
        const answers: ToolManifestItem[][] = [[removed], [tool]];
        const mcp = { listTools: async () => answers.shift() } as unknown as McpClient;
        const catalog = new ManifestService(new ManifestCache(dir), mcp, { current: async () => session } as unknown as SessionManager);
        await catalog.observeCompany({ id: 'c-1', name: 'Loja Um' });
        await catalog.tools();

        expect(await catalog.confirmsRemotely('delete_segment')).toBe(false);
    });

    it.each<[string, Record<string, unknown>]>([
        ['alwaysConfirms ausente (catálogo antigo)', { effect: 'irreversible' }],
        ['alwaysConfirms false', { effect: 'irreversible', alwaysConfirms: false }],
        ['alwaysConfirms em texto', { effect: 'irreversible', alwaysConfirms: 'true' }],
        ['alwaysConfirms em número', { effect: 'irreversible', alwaysConfirms: 1 }],
        ['alwaysConfirms nulo', { effect: 'irreversible', alwaysConfirms: null }],
        ['efeito desconhecido mesmo com alwaysConfirms true', { effect: 'destructive', alwaysConfirms: true }],
        ['sem effect mesmo com alwaysConfirms true', { effect: undefined, alwaysConfirms: true }]
    ])('M18 %s com confirmationId no schema não dispensa a confirmação local', async (_case, overrides) => {
        const item = {
            ...tool,
            name: 'delete_segment',
            inputSchema: { type: 'object', properties: { confirmationId: { type: 'string' } } },
            ...overrides
        } as ToolManifestItem;
        const mcp = { listTools: async () => [item] } as unknown as McpClient;
        const catalog = new ManifestService(new ManifestCache(dir), mcp, { current: async () => session } as unknown as SessionManager);

        expect(await catalog.confirmsRemotely('delete_segment')).toBe(false);
    });

    it('M4 cachedTools não busca na rede', async () => {
        expect(await service.cachedTools()).toBeUndefined();
        expect(fetches).toBe(0);
    });

    it('M6 cache que não grava: o catálogo lido do servidor é devolvido e a falha vira um aviso só', async () => {
        await rm(dir, { recursive: true, force: true });
        await writeFile(dir, '');

        expect(await service.tools()).toEqual([tool]);
        await service.observeCompany({ id: 'c-1', name: 'Loja Um' });

        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain('Aviso: o cache local do catálogo não foi atualizado');
    });

    it.each([
        ['observeCompany', (): Promise<void> => service.observeCompany({ id: 'c-2', name: 'Loja Dois' })],
        ['invalidate', (): Promise<void> => service.invalidate()],
        ['forget', (): Promise<void> => service.forget('prod')]
    ])('M7 %s não derruba o comando quando a manutenção do cache falha', async (_name: string, maintain: () => Promise<void>) => {
        await service.observeCompany({ id: 'c-1', name: 'Loja Um' });
        await service.tools();
        await chmod(dir, 0o500);

        await maintain();

        expect(warnings).toHaveLength(1);
    });
});
