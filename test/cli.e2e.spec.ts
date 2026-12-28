import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeZoppyApi, startFakeZoppyApi, STILL_WRITING } from './support/fake-zoppy-api.js';
import { SessionStore, StoreData } from '../src/auth/session-store.js';
import { CliRun, cliEnv, loginThroughBrowser, runCli } from './support/run-cli.js';

describe('zoppy (binário em subprocesso, sem TTY)', () => {
    let api: FakeZoppyApi;
    let dir: string;
    let env: NodeJS.ProcessEnv;

    beforeEach(async () => {
        api = await startFakeZoppyApi();
        dir = await mkdtemp(join(tmpdir(), 'zoppy-cli-e2e-'));
        env = cliEnv(dir, api);
    });

    afterEach(async () => {
        await api.close();
        await rm(dir, { recursive: true, force: true });
    });

    it('E1 login abre o authorize com PKCE S256, loopback 127.0.0.1 e resource, e grava a sessão 0600 sem token em claro', async () => {
        const run = await loginThroughBrowser(env);

        expect(run.code).toBe(0);
        const authorize = new URL(run.authorizeUrl);
        expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
        expect(authorize.searchParams.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
        expect(authorize.searchParams.get('resource')).toBe(api.resource);
        expect(authorize.searchParams.get('scope')).toBe('mcp:operate segments:read segments:write');
        expect(JSON.parse(run.stdout)).toMatchObject({
            env: 'custom',
            apiUrl: api.url,
            scopes: ['mcp:operate', 'segments:read'],
            storage: 'arquivo cifrado (chave da máquina)'
        });
        const exchange = api.tokenRequests.find((form: Record<string, string>) => form.grant_type === 'authorization_code');
        expect(exchange?.redirect_uri).toBe(authorize.searchParams.get('redirect_uri'));
        const file = join(dir, 'credentials.enc');
        expect((await stat(file)).mode & 0o777).toBe(0o600);
        expect(await readFile(file, 'utf8')).not.toContain('zoauth_');
    });

    it('E2 whoami --json fora de TTY devolve usuário, empresa e escopos no stdout com exit 0', async () => {
        await loginThroughBrowser(env);

        const run = await runCli(['whoami'], env);

        expect(run.code).toBe(0);
        expect(JSON.parse(run.stdout)).toMatchObject({
            user: { id: 'u-1', role: 'ADMIN' },
            company: { id: 'c0ffee00-0000-4000-8000-000000000001' },
            scopes: ['mcp:operate', 'segments:read'],
            env: 'custom'
        });
        expect(run.stderr).toBe('');
    });

    it('E3 sem sessão, whoami sai com 3 e explica em stderr como entrar (sem sugerir --env custom, que não é opção)', async () => {
        const run = await runCli(['whoami'], env);

        expect(run.code).toBe(3);
        expect(run.stdout).toBe('');
        expect(JSON.parse(run.stderr).error.message).toBe('Você não está autenticado em custom. Rode "zoppy login".');
    });

    it('E4 tools list filtra por domínio e schema imprime schema, efeito e cliPath', async () => {
        await loginThroughBrowser(env);

        const list = await runCli(['tools', 'list', '--domain', 'cerebro'], env);
        const schema = await runCli(['schema', 'list'], env);

        expect(list.code).toBe(0);
        expect(JSON.parse(list.stdout).map((tool: { name: string }) => tool.name)).toEqual(['accept_opportunity']);
        expect(schema.code).toBe(0);
        expect(JSON.parse(schema.stdout)).toMatchObject({
            name: 'list',
            effect: 'read',
            cliPath: 'resources.list',
            inputSchema: { required: ['resource'] }
        });
    });

    it('E5 schema de tool fora do catálogo sai com 5', async () => {
        await loginThroughBrowser(env);

        const run = await runCli(['schema', 'nao_existe'], env);

        expect(run.code).toBe(5);
    });

    it('E6 call junta --input de stdin com --arg (valor JSON e chave com ponto) e devolve o envelope com a empresa ativa', async () => {
        await loginThroughBrowser(env);

        const run = await runCli(
            ['call', 'create_segment', '--input', '-', '--arg', 'limit=5', '--arg', 'filter.status=active'],
            env,
            '{"name":"VIP","limit":1}'
        );

        expect(run.code).toBe(0);
        expect(api.calls.at(-1)).toEqual({ name: 'create_segment', args: { name: 'VIP', limit: 5, filter: { status: 'active' } } });
        expect(JSON.parse(run.stdout)).toEqual({
            data: { echo: { name: 'VIP', limit: 5, filter: { status: 'active' } } },
            activeCompany: { id: 'c0ffee00-0000-4000-8000-000000000001', name: 'Loja Exemplo' }
        });
    });

    it('E7 call de tool irreversível confirmada pelo servidor sem --yes fora de TTY pede confirmação e sai com 4 sem executar; com --yes chama', async () => {
        await loginThroughBrowser(env);

        const refused = await runCli(['call', 'accept_opportunity', '--arg', 'opportunityId=opp-1'], env);
        const callsAfterRefusal = [...api.calls];
        const accepted = await runCli(['call', 'accept_opportunity', '--arg', 'opportunityId=opp-1', '--yes'], env);

        expect(refused.code).toBe(4);
        expect(JSON.parse(refused.stderr).error).toMatchObject({
            exitCode: 4,
            details: { summary: 'Executar accept_opportunity', effect: 'irreversible' }
        });
        expect(JSON.parse(refused.stderr).error.message).toContain('--yes');
        expect(refused.stderr).not.toContain('conf-');
        expect(callsAfterRefusal).toEqual([{ name: 'accept_opportunity', args: { opportunityId: 'opp-1' } }]);
        expect(accepted.code).toBe(0);
        expect(api.calls).toEqual([
            { name: 'accept_opportunity', args: { opportunityId: 'opp-1' } },
            { name: 'accept_opportunity', args: { opportunityId: 'opp-1' } },
            { name: 'accept_opportunity', args: { opportunityId: 'opp-1' }, confirmationId: 'conf-2' }
        ]);
    });

    it('E7b alteração que passou do prazo da API: mostra a resposta, avisa para não repetir e sai com 8, sem chamar de novo', async () => {
        await loginThroughBrowser(env);

        const run = await runCli(['call', 'accept_opportunity', '--arg', 'opportunityId=opp-lenta', '--yes'], env);

        expect(run.code).toBe(8);
        expect(JSON.parse(run.stdout).data).toEqual(STILL_WRITING);
        expect(JSON.parse(run.stderr.trim().split('\n').at(-1) ?? '').error).toMatchObject({
            exitCode: 8,
            message: `${STILL_WRITING.message} ${STILL_WRITING.nextStep}`
        });
        expect(run.stderr.split(STILL_WRITING.nextStep)).toHaveLength(2);
        expect(api.calls).toEqual([
            { name: 'accept_opportunity', args: { opportunityId: 'opp-lenta' } },
            { name: 'accept_opportunity', args: { opportunityId: 'opp-lenta' }, confirmationId: 'conf-1' }
        ]);
    });

    it.each([
        ['invalid_tool', 2],
        ['forbidden_tool', 4],
        ['tool_inexistente', 5],
        ['conflict_tool', 6],
        ['broken_tool', 7]
    ])('E8 erro HTTP de %s vira exit %i com a mensagem e os problems do servidor em stderr', async (tool: string, code: number) => {
        await loginThroughBrowser(env);

        const run = await runCli(['call', tool], env);

        expect(run.code).toBe(code);
        expect(run.stdout).toBe('');
    });

    it('E8b call de tool fora do manifesto sai com 5 sem chamar a api', async () => {
        await loginThroughBrowser(env);

        const run = await runCli(['call', 'tool_inexistente', '--yes'], env);

        expect(run.code).toBe(5);
        expect(api.calls).toEqual([]);
    });

    it('E9 problems do servidor chegam ao stderr', async () => {
        await loginThroughBrowser(env);

        const run = await runCli(['call', 'invalid_tool'], env);

        expect(JSON.parse(run.stderr).error.message).toBe('Falha simulada 422.\n  - resource: valor inválido (esperado: segments)');
    });

    it('E10 access token recusado (401) é renovado pelo refresh e a chamada é repetida sem novo login', async () => {
        await loginThroughBrowser(env);
        api.expireAccessTokens();

        const run = await runCli(['whoami'], env);

        expect(run.code).toBe(0);
        expect(api.tokenRequests.filter((form: Record<string, string>) => form.grant_type === 'refresh_token')).toHaveLength(1);
        const again = await runCli(['whoami'], env);
        expect(again.code).toBe(0);
        expect(api.tokenRequests.filter((form: Record<string, string>) => form.grant_type === 'refresh_token')).toHaveLength(1);
    });

    it('E11 cinco processos em paralelo com o access expirado renovam uma vez só e não queimam o grant por replay', async () => {
        await loginThroughBrowser(env);
        api.expireAccessTokens();

        const runs = await Promise.all(Array.from({ length: 5 }, () => runCli(['whoami'], env)));

        expect(runs.map((run) => run.code)).toEqual([0, 0, 0, 0, 0]);
        expect(api.tokenRequests.filter((form: Record<string, string>) => form.grant_type === 'refresh_token')).toHaveLength(1);
        expect(api.grantRevoked()).toBe(false);
    });

    it('E12 refresh recusado pelo servidor (grant revogado) sai com 3 pedindo novo login', async () => {
        await loginThroughBrowser(env);
        api.expireAccessTokens();
        api.revokeAllGrants();

        const run = await runCli(['whoami'], env);

        expect(api.tokenRequests.filter((form: Record<string, string>) => form.grant_type === 'refresh_token')).toHaveLength(1);
        expect(run.code).toBe(3);
        expect(JSON.parse(run.stderr).error.message).toContain('zoppy login');
    });

    it('E13 logout revoga no servidor pelo refresh token e apaga a sessão local', async () => {
        await loginThroughBrowser(env);

        const run = await runCli(['logout'], env);
        const after = await runCli(['whoami'], env);

        expect(run.code).toBe(0);
        expect(JSON.parse(run.stdout)).toEqual({ loggedOut: true, env: 'custom', revoked: true });
        expect(api.revoked).toHaveLength(1);
        expect(api.grantRevoked()).toBe(true);
        expect(after.code).toBe(3);
        await expect(stat(join(dir, 'credentials.enc'))).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('E14 argumento inválido sai com 2', async () => {
        await loginThroughBrowser(env);

        const badArg = await runCli(['call', 'list', '--arg', 'semigual'], env);
        const badJson = await runCli(['call', 'list', '--input', '-'], env, '{nao json');
        const unknownEnv = await runCli(['--env', 'marte', 'whoami'], env);
        const internalEnv = await runCli(['--env', 'staging', 'whoami'], env);

        expect([badArg.code, badJson.code, unknownEnv.code, internalEnv.code]).toEqual([2, 2, 2, 2]);
    });

    it('E25 credenciais ilegíveis (hostname mudou): logout apaga o arquivo e login sobrescreve avisando em stderr', async () => {
        const file = join(dir, 'credentials.enc');
        await writeFile(file, '{"v":1,"salt":"AA==","iv":"AA==","tag":"AA==","data":"AA=="}');

        const stuck = await runCli(['whoami'], env);
        const logout = await runCli(['logout'], env);
        const fileAfterLogout = await stat(file).catch(() => undefined);
        await writeFile(file, 'lixo');
        const login = await loginThroughBrowser(env);
        const whoami = await runCli(['whoami'], env);

        expect(stuck.code).toBe(3);
        expect(logout.code).toBe(0);
        expect(JSON.parse(logout.stdout)).toEqual({ loggedOut: true, revoked: false, storeRemoved: true });
        expect(fileAfterLogout).toBeUndefined();
        expect(login.code).toBe(0);
        expect(login.stderr).toContain('foi substituído');
        expect(whoami.code).toBe(0);
    });

    describe('cache do catálogo que não grava', () => {
        const cache = (): string => join(dir, 'cache');

        const readOnlyCache = async (before: string[][] = [['tools', 'list']]): Promise<void> => {
            await loginThroughBrowser(env);
            for (const args of before) await runCli(args, env);
            await chmod(cache(), 0o500);
        };

        afterEach(async () => {
            await chmod(cache(), 0o700).catch(() => undefined);
        });

        it('E35 ação aceita com o cache somente leitura: resultado no stdout, exit 0 e aviso no stderr', async () => {
            await readOnlyCache();

            const run = await runCli(['call', 'accept_opportunity', '--arg', 'opportunityId=opp-1', '--yes'], env);

            expect(run.code).toBe(0);
            expect(JSON.parse(run.stdout)).toMatchObject({
                data: { echo: { opportunityId: 'opp-1' } },
                activeCompany: { name: 'Loja Exemplo' }
            });
            expect(run.stderr).toContain('Aviso: o cache local do catálogo não foi atualizado');
            expect(api.calls.filter((call) => call.confirmationId)).toHaveLength(1);
        });

        it('E36 cache que nunca pôde ser gravado: a tool roda com o catálogo do servidor e whoami responde', async () => {
            await loginThroughBrowser(env);
            await writeFile(cache(), '');

            const accepted = await runCli(['call', 'accept_opportunity', '--yes'], env);
            const whoami = await runCli(['whoami'], env);

            expect([accepted.code, whoami.code]).toEqual([0, 0]);
            expect(JSON.parse(whoami.stdout)).toMatchObject({ user: { id: 'u-1' } });
            expect(whoami.stderr).toContain('Aviso:');
        });

        it('E37 tool que sumiu do servidor mantém o exit 5 quando o cache não pode ser limpo', async () => {
            await readOnlyCache([['whoami'], ['tools', 'list']]);
            api.removeTool('list');

            const run = await runCli(['call', 'list'], env);

            expect(run.code).toBe(5);
            expect(lastErrorOf(run).message).toBe('Tool list não existe.');
        });

        it('E38 logout revoga no servidor mesmo quando a limpeza do cache falha', async () => {
            await readOnlyCache();

            const run = await runCli(['logout'], env);

            expect(run.code).toBe(0);
            expect(JSON.parse(run.stdout)).toEqual({ loggedOut: true, env: 'custom', revoked: true });
            expect(api.grantRevoked()).toBe(true);
            expect(run.stderr).toContain('Aviso:');
        });
    });

    it.each([
        ['ambiente inválido', ['--json', '--env', 'marte', 'whoami'], 2],
        ['argumento obrigatório ausente', ['call'], 2],
        ['flag desconhecida', ['whoami', '--nao-existe'], 2],
        ['valor de opção inválido', ['company', 'list', '--page', 'x'], 2],
        ['--arg sem chave=valor', ['call', 'list', '--arg', 'semigual'], 2],
        ['--arg com __proto__', ['call', 'list', '--arg', '__proto__.x=1'], 2],
        ['HTTP 403', ['call', 'forbidden_tool'], 4],
        ['HTTP 500', ['call', 'broken_tool'], 7],
        ['confirmação ausente', ['call', 'accept_opportunity'], 4]
    ])('E39 erro em JSON tem um formato só: %s', async (_case: string, args: string[], code: number) => {
        await loginThroughBrowser(env);

        const run = await runCli(args, env);

        expect(run.code).toBe(code);
        expect(run.stdout).toBe('');
        expect(Object.keys(JSON.parse(run.stderr))).toEqual(['error']);
        expect(lastErrorOf(run)).toMatchObject({ message: expect.any(String), exitCode: code });
        expect(lastErrorOf(run).message).not.toMatch(/^error:/);
    });

    it.each<[string, string[], string | undefined, string]>([
        [
            'só com --arg',
            ['constructor=x', 'prototype=y', 'nome=__proto__'],
            undefined,
            '{"constructor":"x","prototype":"y","nome":"__proto__"}'
        ],
        ['com caminho', ['constructor.prototype.x=1'], undefined, '{"constructor":{"prototype":{"x":1}}}'],
        [
            'somado ao --input',
            ['constructor.prototype.x=1', 'filtro.nome=__proto__', 'limite=5'],
            '{"constructor":{"a":1},"filtro":{"cidade":"Recife"},"limite":3}',
            '{"constructor":{"a":1,"prototype":{"x":1}},"filtro":{"cidade":"Recife","nome":"__proto__"},"limite":5}'
        ]
    ])('A2 constructor, prototype e valor __proto__ chegam à tool, %s', async (_case, pairs, input, expected) => {
        await loginThroughBrowser(env);
        const args: string[] = pairs.flatMap((pair: string) => ['--arg', pair]);

        const run = await runCli(['call', 'create_segment', ...(input ? ['--input', '-'] : []), ...args], env, input);

        expect(run.code).toBe(0);
        expect(api.calls.map((call) => [call.name, JSON.stringify(call.args)])).toEqual([['create_segment', expected]]);
    });

    it.each(['Authorization: Bearer exemplo-secreto', '{"ticket":"exemplo-secreto"}', 'exemplo-secreto'])(
        'E43 argumento inválido não volta no erro: %s',
        async (pair: string) => {
            await loginThroughBrowser(env);

            const run = await runCli(['call', 'list', '--arg', pair], env);

            expect(run.code).toBe(2);
            expect(lastErrorOf(run).message).toContain('--arg espera chave=valor');
            expect(run.stderr).not.toContain('exemplo-secreto');
        }
    );

    it('E45 JSON inválido no --input não mostra trecho do conteúdo', async () => {
        await loginThroughBrowser(env);

        const run = await runCli(['call', 'list', '--input', '-'], env, 'exemplo-secreto');

        expect(run.code).toBe(2);
        expect(lastErrorOf(run).message).toBe('JSON inválido em stdin.');
        expect(run.stderr).not.toContain('exemplo');
    });

    it('E40 --help e --version continuam em texto puro com exit 0 em modo JSON', async () => {
        const help = await runCli(['--json', 'call', '--help'], env);
        const version = await runCli(['--json', '--version'], env);

        expect([help.code, version.code]).toEqual([0, 0]);
        expect(help.stdout).toContain('Usage: zoppy call');
        expect(version.stdout).toMatch(/^\d+\.\d+\.\d+\S*\n$/);
        expect([help.stderr, version.stderr]).toEqual(['', '']);
    });
});

describe('zoppy com servidor que recusa a revogação', () => {
    let api: FakeZoppyApi;
    let dir: string;
    let env: NodeJS.ProcessEnv;

    beforeEach(async () => {
        api = await startFakeZoppyApi({ revocationFailure: 'recusado para bearer exemplo-secreto' });
        dir = await mkdtemp(join(tmpdir(), 'zoppy-cli-revoke-'));
        env = cliEnv(dir, api);
    });

    afterEach(async () => {
        await api.close();
        await rm(dir, { recursive: true, force: true });
    });

    it('E44 aviso de revogação recusada mascara a credencial e o resultado diz que não revogou', async () => {
        await loginThroughBrowser(env);

        const run = await runCli(['logout'], env);

        expect(run.code).toBe(0);
        expect(JSON.parse(run.stdout)).toMatchObject({ loggedOut: true, revoked: false });
        expect(run.stderr).toContain('bearer [redacted]');
        expect(run.stderr).not.toContain('exemplo-secreto');
    });
});

describe('zoppy com servidor que devolve a credencial no meio de uma frase', () => {
    let api: FakeZoppyApi;
    let dir: string;
    let env: NodeJS.ProcessEnv;

    beforeEach(async () => {
        api = await startFakeZoppyApi({ revocationFailure: 'não conheço {token} nesta loja' });
        dir = await mkdtemp(join(tmpdir(), 'zoppy-cli-eco-'));
        env = cliEnv(dir, api);
    });

    afterEach(async () => {
        await api.close();
        await rm(dir, { recursive: true, force: true });
    });

    it('E46 a credencial enviada some do aviso mesmo sem rótulo ao redor', async () => {
        await loginThroughBrowser(env);

        const run = await runCli(['logout'], env);

        expect(run.code).toBe(0);
        expect(run.stderr).toContain('não conheço [redacted] nesta loja');
    });
});

describe('zoppy com servidor OAuth que omite scope na resposta do token', () => {
    let api: FakeZoppyApi;
    let dir: string;
    let env: NodeJS.ProcessEnv;

    beforeEach(async () => {
        api = await startFakeZoppyApi({ omitScope: true });
        dir = await mkdtemp(join(tmpdir(), 'zoppy-cli-scope-'));
        env = cliEnv(dir, api);
    });

    afterEach(async () => {
        await api.close();
        await rm(dir, { recursive: true, force: true });
    });

    it('E41 login e whoami mostram o escopo pedido no authorize, inclusive depois do refresh', async () => {
        const requested: string[] = ['mcp:operate', 'segments:read', 'segments:write'];

        const login = await loginThroughBrowser(env);
        api.expireAccessTokens();
        const whoami = await runCli(['whoami'], env);

        expect([login.code, whoami.code]).toEqual([0, 0]);
        expect(JSON.parse(login.stdout).scopes).toEqual(requested);
        expect(JSON.parse(whoami.stdout).scopes).toEqual(requested);
    });

    it('E42 sessão já gravada sem scope por uma versão anterior: whoami responde com a lista vazia', async () => {
        await loginThroughBrowser(env);
        vi.stubEnv('HOME', dir);
        const store: SessionStore = new SessionStore(dir);
        vi.unstubAllEnvs();
        const data: StoreData = await store.read();
        delete (data.sessions.custom as { scope?: string }).scope;
        await store.write(data);

        const run = await runCli(['whoami'], env);

        expect(run.code).toBe(0);
        expect(JSON.parse(run.stdout).scopes).toEqual([]);
    });
});

function lastErrorOf(run: CliRun): { message: string; exitCode: number } {
    return JSON.parse(run.stderr.trim().split('\n').pop() as string).error;
}
