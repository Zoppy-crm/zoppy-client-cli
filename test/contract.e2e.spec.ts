import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeZoppyApi, startFakeZoppyApi } from './support/fake-zoppy-api.js';
import { CliRun, cliEnv, loginThroughBrowser, runCli } from './support/run-cli.js';

const TOKEN = '/api/oauth/token';
const CATALOG = '/api/mcp/tools';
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
    ['sem expires_in', '{"access_token":"a-novo","refresh_token":"r-novo"}']
];

const BROKEN_ENVELOPES: Array<[string, string]> = [
    ...NO_OBJECT,
    ['sem activeCompany', '{"data":{"ok":true}}'],
    ['activeCompany em texto', '{"data":{"ok":true},"activeCompany":"Loja"}']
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
        await runCli(['tools', 'list'], env);
        api.expireAccessTokens();
        api.replaceAnswer({ path: TOKEN, body: '{}' });

        const run = await runCli(['call', 'create_segment'], env);

        expectProtocolError(run, 7);
        expect(api.calls).toEqual([]);
    });

    it.each([
        ...NO_OBJECT.filter(([name]: [string, string]) => name !== 'lista'),
        ['item que não é objeto', '[null]'],
        ['item sem name', '[{"cliPath":"resources.list"}]']
    ])('RC8 catálogo com %s: sai com 7 e não fica guardado', async (_case, body) => {
        api.replaceAnswer({ path: CATALOG, body });
        const refused = await runCli(['tools', 'list', '--refresh'], env);
        api.replaceAnswer(undefined);

        const later = await runCli(['tools', 'list'], env);

        expectProtocolError(refused, 7);
        expect(JSON.parse(later.stdout).length).toBeGreaterThan(0);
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
});
