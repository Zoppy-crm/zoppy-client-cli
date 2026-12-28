import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeZoppyApi, startFakeZoppyApi } from './support/fake-zoppy-api.js';
import { CliRun, cliEnv, loginThroughBrowser, runCli } from './support/run-cli.js';

const TOKEN = '/api/oauth/token';
const CATALOG = '/api/mcp/tools';
const UPLOAD = '/api/mcp/imports/upload';
const HTML = '<html><body>Manutenção</body></html>';
const TECHNICAL_ERROR = /undefined|is not a function|Cannot read|Invalid time|Invalid URL/;

const callPath = (tool: string): string => `${CATALOG}/${tool}`;

const lastErrorOf = (run: CliRun): { message: string; exitCode: number } => JSON.parse(run.stderr.trim().split('\n').pop() as string).error;

const NO_OBJECT: Array<[string, string]> = [
    ['página HTML', HTML],
    ['corpo vazio', ''],
    ['objeto vazio', '{}'],
    ['null', 'null'],
    ['lista', '[]']
];

const INCOMPLETE_TOKENS: Array<[string, string]> = [
    ...NO_OBJECT,
    ['sem access_token', '{"refresh_token":"r-novo","expires_in":900}'],
    ['access_token vazio', '{"access_token":"","refresh_token":"r-novo","expires_in":900}'],
    ['sem refresh_token', '{"access_token":"a-novo","expires_in":900}'],
    ['sem expires_in', '{"access_token":"a-novo","refresh_token":"r-novo"}'],
    ['scope em número', '{"access_token":"a-novo","refresh_token":"r-novo","expires_in":900,"scope":7}'],
    ['scope em lista', '{"access_token":"a-novo","refresh_token":"r-novo","expires_in":900,"scope":["mcp:operate"]}']
];

const BROKEN_ENVELOPES: Array<[string, string]> = [
    ...NO_OBJECT,
    ['sem activeCompany', '{"data":{"ok":true}}'],
    ['activeCompany em texto', '{"data":{"ok":true},"activeCompany":"Loja"}'],
    ['activeCompany em lista', '{"data":{"ok":true},"activeCompany":[]}']
];

describe('resposta 200 fora do contrato', () => {
    let api: FakeZoppyApi;
    let dir: string;
    let env: NodeJS.ProcessEnv;

    beforeEach(async () => {
        api = await startFakeZoppyApi();
        dir = await mkdtemp(join(tmpdir(), 'zoppy-cli-contract-'));
        env = cliEnv(dir, api);
        await loginThroughBrowser(env);
    });

    afterEach(async () => {
        await api.close();
        await rm(dir, { recursive: true, force: true });
    });

    const expectProtocolError = (run: CliRun, exitCode: number): void => {
        expect({ code: run.code, stdout: run.stdout }).toEqual({ code: exitCode, stdout: '' });
        expect(lastErrorOf(run).message).not.toMatch(TECHNICAL_ERROR);
        expect(lastErrorOf(run).message).not.toContain('<html>');
    };

    it.each(INCOMPLETE_TOKENS)('RC1 renovação com %s: sai com 7 e a sessão guardada continua valendo', async (_case, body) => {
        api.expireAccessTokens();
        api.replaceAnswer({ path: TOKEN, body });
        const refused = await runCli(['whoami'], env);
        api.replaceAnswer(undefined);

        const later = await runCli(['whoami'], env);

        expectProtocolError(refused, 7);
        expect(lastErrorOf(refused).message).toContain('a sessão guardada não mudou');
        expect(later.code).toBe(0);
    });

    it('RC1 renovação inválida depois de a API gastar o refresh token: o comando seguinte pede login', async () => {
        api.expireAccessTokens();
        api.replaceAnswer({ path: TOKEN, body: '{}', spendsRefreshToken: true });
        const refused = await runCli(['whoami'], env);
        api.replaceAnswer(undefined);

        const later = await runCli(['whoami'], env);

        expectProtocolError(refused, 7);
        expectProtocolError(later, 3);
        expect(lastErrorOf(later).message).toContain('Rode "zoppy login"');
    });

    it.each(INCOMPLETE_TOKENS)('RC2 login com %s: sai com 7 e a sessão anterior continua valendo', async (_case, body) => {
        api.replaceAnswer({ path: TOKEN, body });
        const refused = await loginThroughBrowser(env);
        api.replaceAnswer(undefined);

        const later = await runCli(['whoami'], env);

        expect({ code: refused.code, stdout: refused.stdout }).toEqual({ code: 7, stdout: '' });
        expect(lastErrorOf(refused).message).toContain('a sessão guardada não mudou');
        expect(later.code).toBe(0);
    });

    it.each([
        ['a descoberta', '/.well-known/oauth-authorization-server'],
        ['o registro', '/api/oauth/register']
    ])('RC3 login com %s de corpo vazio: erro legível', async (_case, path) => {
        api.replaceAnswer({ path, body: '' });

        expectProtocolError(await runCli(['login'], env), 1);
    });

    it.each(BROKEN_ENVELOPES)('RC4 leitura com %s: sai com 7, sem nada no stdout', async (_case, body) => {
        api.replaceAnswer({ path: callPath('list'), body });

        expectProtocolError(await runCli(['call', 'list'], env), 7);
    });

    it('RC4 whoami com objeto vazio: sai com 7, sem nada no stdout', async () => {
        api.replaceAnswer({ path: callPath('whoami'), body: '{}' });

        expectProtocolError(await runCli(['whoami'], env), 7);
    });

    it.each(BROKEN_ENVELOPES)('RC5 alteração com %s: sai com 8, manda conferir e não repete', async (_case, body) => {
        api.replaceAnswer({ path: callPath('create_segment'), body });

        const run = await runCli(['call', 'create_segment'], env);

        expectProtocolError(run, 8);
        expect(lastErrorOf(run).message).toContain('Confira o estado atual antes de repetir');
        expect(api.replacedAnswers()).toBe(1);
    });

    it('RC6 alteração confirmada com página HTML: sai com 8 e não repete', async () => {
        api.replaceAnswer({ path: callPath('accept_opportunity'), body: HTML, onlyConfirmed: true });

        const run = await runCli(['call', 'accept_opportunity', '--yes'], env);

        expectProtocolError(run, 8);
        expect([api.calls.length, api.replacedAnswers()]).toEqual([1, 1]);
    });

    it('RC7 alteração que nem saiu porque a renovação veio incompleta: sai com 7, não com 8', async () => {
        await runCli(['whoami'], env);
        await runCli(['tools', 'list'], env);
        api.expireAccessTokens();
        api.replaceAnswer({ path: TOKEN, body: '{}' });

        const run = await runCli(['call', 'create_segment', '--verbose'], env);

        expectProtocolError(run, 7);
        expect(run.stderr.match(/^-> .*$/gm)).toEqual([`-> POST ${api.url}${callPath('create_segment')}`, `-> POST ${api.url}${TOKEN}`]);
        expect(api.calls.map((call) => call.name)).toEqual(['whoami']);
    });

    it.each([
        ...NO_OBJECT.filter(([name]: [string, string]) => name !== 'lista'),
        ['item que não é objeto', '[null]'],
        ['item sem name', '[{"cliPath":"resources.list"}]']
    ])('RC8 catálogo com %s: sai com 7 e não fica guardado', async (_case, body) => {
        const saved = (): Promise<string> => readFile(join(dir, 'cache', 'manifest-custom.json'), 'utf8');
        await runCli(['whoami'], env);
        const valid = await runCli(['tools', 'list'], env);
        const before = await saved();
        api.replaceAnswer({ path: CATALOG, body });
        const refused = await runCli(['tools', 'list', '--refresh'], env);
        api.replaceAnswer(undefined);

        const later = await runCli(['tools', 'list'], env);

        expectProtocolError(refused, 7);
        expect(await saved()).toBe(before);
        expect(later).toEqual(valid);
        expect(api.manifestReads()).toBe(1);
    });

    it.each([
        ['data nulo e nenhuma empresa', '{"data":null,"activeCompany":null}'],
        ['sem data', '{"activeCompany":{"id":"c-1","name":"Loja"}}'],
        ['campo novo', '{"data":[],"activeCompany":null,"structuredContent":{},"novo":1}']
    ])('RC9 resposta legítima com %s: sai com 0 e mostra o corpo', async (_case, body) => {
        api.replaceAnswer({ path: callPath('create_segment'), body });

        const run = await runCli(['call', 'create_segment'], env);

        expect(run.code).toBe(0);
        expect(JSON.parse(run.stdout)).toEqual(JSON.parse(body));
    });

    it.each([
        ['sem nenhuma tool', '[]'],
        ['sem cliPath, como na API anterior a esse campo', '[{"name":"list","domain":"outras","effect":"read","description":"Lista."}]']
    ])('RC9 catálogo %s: sai com 0', async (_case, body) => {
        api.replaceAnswer({ path: CATALOG, body });

        const run = await runCli(['tools', 'list'], env);

        expect({ code: run.code, stdout: JSON.parse(run.stdout) }).toEqual({ code: 0, stdout: JSON.parse(body) });
    });

    it.each([
        ['--watch com corpo vazio', 'get_task', '', ['tasks', 'get', 'task-1', '--watch', '--interval', '1']],
        ['poll com página HTML', 'poll', HTML, ['call', 'poll', '--arg', 'job=campaign', '--arg', 'requestId=req-1']]
    ])('RC10 %s: avisa 3 vezes e para na quarta leitura com 7', async (_case, tool, body, args) => {
        api.replaceAnswer({ path: callPath(tool), body });

        const run = await runCli(args, env);

        expectProtocolError(run, 7);
        expect(run.stderr.match(/tentando de novo/g)).toHaveLength(3);
        expect(api.replacedAnswers()).toBe(4);
    });

    it.each([...NO_OBJECT, ['draftId vazio', '{"draftId":""}'], ['draftId em número', '{"draftId":7}']])(
        'RC11 envio da planilha com %s: sai com 8, manda conferir e não reenvia',
        async (_case, body) => {
            const sheet = join(dir, 'clientes.csv');
            await writeFile(sheet, 'nome\nAna\n');
            api.replaceAnswer({ path: UPLOAD, body });

            const run = await runCli(['imports', 'upload', sheet], env);

            expectProtocolError(run, 8);
            expect(lastErrorOf(run).message).toContain('Confira o estado atual antes de repetir');
            expect(lastErrorOf(run)).not.toHaveProperty('details');
            expect([api.replacedAnswers(), api.calls.map((call) => call.name)]).toEqual([1, ['request_upload_url']]);
        }
    );

    it('RC12 diretiva poll que aponta para tool que altera: sai com 8 e a tool não é chamada', async () => {
        const poll = { tool: 'create_segment', arguments: { name: 'VIP' } };
        api.replaceAnswer({
            path: callPath('generate_campaign'),
            body: JSON.stringify({ data: { status: 'PROCESSING' }, activeCompany: null, poll })
        });

        const run = await runCli(['call', 'generate_campaign'], env);

        expectProtocolError(run, 8);
        expect(api.calls).toEqual([]);
    });

    it('RC13 catálogo sem effect, como na API anterior a esse campo: a diretiva poll é seguida até o resultado', async () => {
        api.replaceAnswer({ path: CATALOG, body: '[{"name":"generate_campaign"},{"name":"poll"}]' });

        const run = await runCli(['call', 'generate_campaign', '--yes'], env);

        expect(run.code).toBe(0);
        expect(JSON.parse(run.stdout).data.status).toBe('READY');
        expect(api.calls.map((call) => call.name)).toEqual(['generate_campaign', 'poll', 'poll', 'poll']);
    });

    it('RC14 catálogo sem effect, com confirmationId e confirmação dinâmica: sai com 4 e nenhum POST', async () => {
        api.replaceAnswer({
            path: CATALOG,
            body: JSON.stringify([
                {
                    name: 'update_workflow',
                    domain: 'workflows',
                    cliPath: 'workflows.update',
                    description: 'Edita um workflow.',
                    inputSchema: {
                        type: 'object',
                        properties: { id: { type: 'string' }, confirmationId: { type: 'string' } },
                        required: ['id']
                    }
                }
            ])
        });

        const run = await runCli(['workflows', 'update', '--id', 'wf-rascunho'], env);

        expect(run.code).toBe(4);
        expect(run.stdout).toBe('');
        expect(lastErrorOf(run).message).toContain('--yes');
        expect(api.calls).toEqual([]);
    });

    it('RC15 catálogo antigo sem alwaysConfirms (com confirmationId no schema): aceito, sai com 4 e nenhum POST', async () => {
        api.replaceAnswer({
            path: CATALOG,
            body: JSON.stringify([
                {
                    name: 'accept_opportunity',
                    domain: 'cerebro',
                    cliPath: 'brain.opportunities.accept',
                    effect: 'irreversible',
                    description: 'Aceita uma oportunidade.',
                    inputSchema: {
                        type: 'object',
                        properties: { opportunityId: { type: 'string' }, confirmationId: { type: 'string' } }
                    }
                }
            ])
        });

        const run = await runCli(['call', 'accept_opportunity', '--arg', 'opportunityId=opp-1'], env);

        expect(run.code).toBe(4);
        expect(run.stdout).toBe('');
        expect(lastErrorOf(run)).toEqual({
            message: 'Ação irreversível: accept_opportunity. Repita com --yes para confirmar.',
            exitCode: 4
        });
        expect(api.calls).toEqual([]);
    });

    it.each<[string, unknown]>([
        ['texto "true"', 'true'],
        ['número 1', 1],
        ['nulo', null]
    ])(
        'RC16 catálogo com alwaysConfirms em %s: aceito sem erro de contrato, campo descartado, sai com 4 e nenhum POST',
        async (_case, value) => {
            await runCli(['whoami'], env);
            api.replaceAnswer({
                path: CATALOG,
                body: JSON.stringify([
                    {
                        name: 'accept_opportunity',
                        domain: 'cerebro',
                        cliPath: 'brain.opportunities.accept',
                        effect: 'irreversible',
                        description: 'Aceita uma oportunidade.',
                        inputSchema: {
                            type: 'object',
                            properties: { opportunityId: { type: 'string' }, confirmationId: { type: 'string' } }
                        },
                        alwaysConfirms: value
                    }
                ])
            });

            const run = await runCli(['call', 'accept_opportunity', '--arg', 'opportunityId=opp-1'], env);
            const cached = JSON.parse(await readFile(join(dir, 'cache', 'manifest-custom.json'), 'utf8')) as {
                tools: Array<Record<string, unknown>>;
            };

            expect(run.code).toBe(4);
            expect(run.stdout).toBe('');
            expect(lastErrorOf(run)).toEqual({
                message: 'Ação irreversível: accept_opportunity. Repita com --yes para confirmar.',
                exitCode: 4
            });
            expect(cached.tools[0]).not.toHaveProperty('alwaysConfirms');
            expect(api.calls.filter((call) => call.name === 'accept_opportunity')).toEqual([]);
        }
    );
});
