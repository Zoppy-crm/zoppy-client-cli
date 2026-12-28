import { chmod, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeOptions, FakeZoppyApi, startFakeZoppyApi, STILL_WRITING } from './support/fake-zoppy-api.js';
import { cliEnv, loginThroughBrowser, runCli, runCliInterrupted } from './support/run-cli.js';

describe('zoppy: comandos gerados do manifesto, cache e confirmação do servidor (sem TTY)', () => {
    let api: FakeZoppyApi;
    let dir: string;
    let env: NodeJS.ProcessEnv;

    const start = async (options: FakeOptions = {}): Promise<void> => {
        api = await startFakeZoppyApi(options);
        env = cliEnv(dir, api);
        await loginThroughBrowser(env);
    };

    beforeEach(async () => {
        dir = await mkdtemp(join(tmpdir(), 'zoppy-cli-tree-'));
    });

    afterEach(async () => {
        await api?.close();
        await chmod(join(dir, 'cache'), 0o700).catch(() => undefined);
        await rm(dir, { recursive: true, force: true });
    });

    it('T1 (C2) cliPath vira comando com flags do inputSchema; draft roda direto e --input se junta às flags', async () => {
        await start();

        const run = await runCli(['segments', 'create', '--input', '-', '--arg', 'limit=5'], env, '{"name":"VIP"}');
        const typed = await runCli(['resources', 'list', '--resource', 'segments'], env);

        expect(run.code).toBe(0);
        expect(typed.code).toBe(0);
        expect(api.calls).toEqual([
            { name: 'create_segment', args: { name: 'VIP', limit: 5 } },
            { name: 'list', args: { resource: 'segments' } }
        ]);
    });

    it('T2 (C3) irreversível pela árvore: sem --yes pede confirmação ao servidor e sai com 4 sem executar; com --yes despacha e completa a confirmação', async () => {
        await start();

        const refused = await runCli(['brain', 'opportunities', 'accept', '--arg', 'opportunityId=opp-1'], env);
        const callsAfterRefusal = [...api.calls];
        const accepted = await runCli(['brain', 'opportunities', 'accept', '--arg', 'opportunityId=opp-1', '--yes'], env);

        expect(refused.code).toBe(4);
        expect(JSON.parse(refused.stderr).error.details).toEqual({
            summary: 'Executar accept_opportunity',
            effect: 'irreversible'
        });
        expect(refused.stderr).not.toContain('conf-');
        expect(callsAfterRefusal).toEqual([{ name: 'accept_opportunity', args: { opportunityId: 'opp-1' } }]);
        expect(accepted.code).toBe(0);
        expect(api.calls.at(-1)).toEqual({ name: 'accept_opportunity', args: { opportunityId: 'opp-1' }, confirmationId: 'conf-2' });
    });

    it('T3 (C4) efeito dinâmico: sem --yes sai com 4 mostrando o resumo do servidor; com --yes repete com o confirmationId sem flag de token', async () => {
        await start();

        const refused = await runCli(['workflows', 'update', '--id', 'wf-ativo', '--name', 'Novo'], env);
        const accepted = await runCli(['workflows', 'update', '--id', 'wf-ativo', '--name', 'Novo', '--yes'], env);
        const inactive = await runCli(['workflows', 'update', '--id', 'wf-rascunho'], env);

        expect(refused.code).toBe(4);
        const error = JSON.parse(refused.stderr).error;
        expect(error.message).toContain('Editar o workflow ativo "Boas-vindas"');
        expect(error.message).toContain('120 clientes');
        expect(error.message).toContain('--yes');
        expect(accepted.code).toBe(0);
        expect(api.calls.slice(1, 3)).toEqual([
            { name: 'update_workflow', args: { id: 'wf-ativo', name: 'Novo' } },
            { name: 'update_workflow', args: { id: 'wf-ativo', name: 'Novo' }, confirmationId: 'conf-2' }
        ]);
        expect(inactive.code).toBe(0);
        expect(api.calls.at(-1)).toEqual({ name: 'update_workflow', args: { id: 'wf-rascunho' } });
    });

    it('T4 alvo mudou entre a confirmação e a execução (revisão divergente): exit 6 e nada é repetido de novo', async () => {
        await start();
        api.staleConfirmations();

        const run = await runCli(['workflows', 'update', '--id', 'wf-ativo', '--yes'], env);

        expect(run.code).toBe(6);
        expect(run.stderr).toContain('Confirmado com --yes: Editar o workflow ativo "Boas-vindas"');
        expect(JSON.parse(run.stderr.trim().split('\n').pop() as string).error.message).toContain('O alvo mudou');
        expect(run.stderr).not.toContain('conf-');
        expect(api.calls).toHaveLength(2);
    });

    it('T5 confirmationId fica fora do schema e das flags: o usuário nunca lida com ele', async () => {
        await start();

        const schema = await runCli(['schema', 'update_workflow'], env);
        const flag = await runCli(['workflows', 'update', '--id', 'wf-1', '--confirmation-id', 'forjado'], env);

        expect(JSON.parse(schema.stdout).inputSchema).toEqual({
            type: 'object',
            properties: { id: { type: 'string' }, name: { type: 'string' } },
            required: ['id']
        });
        expect(flag.code).toBe(2);
    });

    it('T6 (C6) tool publicada no servidor depois do cache vira comando e funciona no call, sem nova versão da CLI', async () => {
        await start();
        await runCli(['whoami'], env);
        await runCli(['tools', 'list'], env);
        api.addTool({
            name: 'list_referrals',
            domain: 'indicacoes',
            cliPath: 'referrals.list',
            effect: 'read',
            description: 'Lista indicações.',
            inputSchema: { type: 'object', properties: { pageSize: { type: 'integer' } } }
        });

        const viaTree = await runCli(['referrals', 'list', '--page-size', '10'], env);
        const viaCall = await runCli(['call', 'list_referrals'], env);

        expect(viaTree.code).toBe(0);
        expect(viaCall.code).toBe(0);
        expect(api.calls).toEqual([
            { name: 'whoami', args: {} },
            { name: 'list_referrals', args: { pageSize: 10 } },
            { name: 'list_referrals', args: {} }
        ]);
    });

    it('T7 cache: relido uma vez depois da primeira empresa vista, e depois reaproveitado; --refresh e tool que sumiu do servidor (404) forçam releitura', async () => {
        await start();

        await runCli(['segments', 'create'], env);
        const afterFirst = api.manifestReads();
        await runCli(['resources', 'list', '--resource', 'x'], env);
        const afterSecond = api.manifestReads();
        await runCli(['resources', 'list', '--resource', 'x'], env);
        const afterThird = api.manifestReads();
        await runCli(['tools', 'list', '--refresh'], env);
        const afterRefresh = api.manifestReads();
        api.removeTool('create_segment');
        const gone = await runCli(['call', 'create_segment'], env);
        await runCli(['tools', 'list'], env);

        expect(afterFirst).toBe(1);
        expect(afterSecond).toBe(2);
        expect(afterThird).toBe(2);
        expect(afterRefresh).toBe(3);
        expect(gone.code).toBe(5);
        expect(api.manifestReads()).toBe(4);
        const cached = await readdir(join(dir, 'cache'));
        expect(cached.sort()).toEqual(['company-custom.json', 'manifest-custom.json']);
        for (const name of cached) {
            const cacheFile = join(dir, 'cache', name);
            expect((await stat(cacheFile)).mode & 0o777).toBe(0o600);
            expect(await readFile(cacheFile, 'utf8')).not.toContain('zoauth_');
        }
    });

    it('T8 número inválido em flag tipada sai com 2 sem chamar a api', async () => {
        await start();
        api.addTool({
            name: 'list_referrals',
            domain: 'indicacoes',
            cliPath: 'referrals.list',
            effect: 'read',
            description: 'Lista indicações.',
            inputSchema: { type: 'object', properties: { pageSize: { type: 'integer' } } }
        });

        const run = await runCli(['referrals', 'list', '--page-size', 'dez'], env);

        expect(run.code).toBe(2);
        expect(api.calls).toEqual([]);
    });

    it('T9 operador GLOBAL: company list mostra as empresas; company use pede --yes fora de TTY e, confirmado, troca a empresa e o catálogo', async () => {
        await start({ persona: 'GLOBAL' });

        const before = await runCli(['tools', 'list'], env);
        const list = await runCli(['company', 'list'], env);
        const refused = await runCli(['company', 'use', 'c0ffee00-0000-4000-8000-000000000002'], env);
        const used = await runCli(['company', 'use', 'c0ffee00-0000-4000-8000-000000000002', '--yes'], env);
        const after = await runCli(['segments', 'create', '--arg', 'name=VIP'], env);
        const whoami = await runCli(['whoami'], env);

        expect(JSON.parse(before.stdout).map((tool: { name: string }) => tool.name)).not.toContain('create_segment');
        expect(list.code).toBe(0);
        expect(JSON.parse(list.stdout).data.map((company: { name: string }) => company.name)).toEqual(['Loja Exemplo', 'Outra Loja']);
        expect(refused.code).toBe(4);
        expect(used.code).toBe(0);
        expect(JSON.parse(used.stdout)).toEqual({ activeCompany: { id: 'c0ffee00-0000-4000-8000-000000000002', name: 'Outra Loja' } });
        expect(after.code).toBe(0);
        expect(JSON.parse(whoami.stdout).activeCompany.name).toBe('Outra Loja');
    });

    it.each<[string, 'slowTools' | 'hangingTools', number | null]>([
        ['T13 troca de empresa ainda em andamento: mostra a resposta e sai com 8', 'slowTools', 8],
        ['T14 Ctrl+C durante a troca de empresa: encerra', 'hangingTools', null]
    ])('%s, sem catálogo nem empresa anterior guardados', async (_name, behavior, code) => {
        const affected: string[] = [];
        await start({ persona: 'GLOBAL', [behavior]: affected });
        await runCli(['company', 'use', 'c0ffee00-0000-4000-8000-000000000001', '--yes'], env);
        await runCli(['tools', 'list'], env);
        const stored = async (): Promise<string[]> => (await readdir(join(dir, 'cache'))).sort();
        const before = await stored();
        const company = JSON.parse(await readFile(join(dir, 'cache', 'company-custom.json'), 'utf8'));
        affected.push('assume_company');

        const args = ['company', 'use', 'c0ffee00-0000-4000-8000-000000000002', '--yes'];
        const run = code === null ? await runCliInterrupted(args, env, () => api.hangingCalls() > 0) : await runCli(args, env);
        const after = await stored();

        expect(company.name).toBe('Loja Exemplo');
        expect(before).toEqual(['company-custom.json', 'manifest-custom.json']);
        if (code !== null) expect(JSON.parse(run.stdout).data).toEqual(STILL_WRITING);
        expect(run.code).toBe(code ?? -1);
        expect(after).toEqual([]);
    });

    it.each([
        ['o atalho', ['segments', 'create', '--input', '-']],
        ['o zoppy call', ['call', 'create_segment', '--input', '-']]
    ])('T15 novo login em outro terminal enquanto %s espera o stdin: para com 6 e nada é enviado', async (_name, args) => {
        await start();
        const relogin = async (): Promise<string> => {
            await vi.waitFor(() => expect(api.manifestReads()).toBe(1), { timeout: 10_000 });
            await loginThroughBrowser(env);
            return '{"name":"VIP"}';
        };

        const run = await runCli(args, env, relogin());

        expect(run.code).toBe(6);
        expect(JSON.parse(run.stderr).error.message).toContain('O login mudou em outro terminal');
        expect(api.calls).toEqual([]);
    });

    it('T12 troca de empresa com o cache somente leitura: avisa e a ação seguinte vale para a empresa nova', async () => {
        await start({ persona: 'GLOBAL' });
        await runCli(['company', 'use', 'c0ffee00-0000-4000-8000-000000000001', '--yes'], env);
        const before = await runCli(['segments', 'create', '--arg', 'name=Antes'], env);
        expect(JSON.parse(before.stdout).activeCompany.name).toBe('Loja Exemplo');
        await chmod(join(dir, 'cache'), 0o500);

        const used = await runCli(['company', 'use', 'c0ffee00-0000-4000-8000-000000000002', '--yes'], env);
        const created = await runCli(['segments', 'create', '--arg', 'name=VIP'], env);

        expect([used.code, created.code]).toEqual([0, 0]);
        expect(used.stderr).toContain('confira com "zoppy whoami"');
        expect(JSON.parse(created.stdout).activeCompany.name).toBe('Outra Loja');
    });

    it('T10 usuário de loja (não GLOBAL): company list sai com 4 explicando que é só para operador', async () => {
        await start();

        const run = await runCli(['company', 'list'], env);

        expect(run.code).toBe(4);
        expect(JSON.parse(run.stderr).error.message).toContain('GLOBAL');
    });

    it('T11 ajuda sem comando não acessa a rede e lista os grupos do catálogo em cache', async () => {
        await start();
        await runCli(['whoami'], env);
        await runCli(['tools', 'list'], env);
        const reads = api.manifestReads();

        const help = await runCli(['--help'], env);

        expect(help.code).toBe(0);
        expect(help.stdout).toContain('segments');
        expect(help.stdout).toContain('company');
        expect(api.manifestReads()).toBe(reads);
    });

    it('T16 fora de TTY, irreversível com alwaysConfirms true mostra resumo, impacto e effect no JSON, sai com 4 sem executar e sem vazar confirmationId', async () => {
        await start();
        api.addTool({
            name: 'schedule_campaign_proposal',
            domain: 'campanhas',
            cliPath: 'campaigns.proposals.schedule',
            effect: 'irreversible',
            description: 'Agenda uma proposta de campanha.',
            inputSchema: { type: 'object', properties: { proposalId: { type: 'string' } }, required: ['proposalId'] },
            alwaysConfirms: true,
            challenge: {
                summary: 'Agendar campanha "Volta às aulas" para 320 clientes em 2026-12-29 às 14:00.',
                impact: 'Custo estimado: R$ 48,00. Saldo insuficiente (disponível: R$ 12,00).',
                effect: 'irreversible'
            }
        });

        const refused = await runCli(['campaigns', 'proposals', 'schedule', '--proposal-id', 'prop-1', '--verbose'], env);
        const callsAfterRefusal = [...api.calls];
        const accepted = await runCli(['campaigns', 'proposals', 'schedule', '--proposal-id', 'prop-1', '--yes'], env);

        expect(refused.code).toBe(4);
        expect(refused.stdout).toBe('');
        const error = JSON.parse(refused.stderr.trim().split('\n').pop() as string).error;
        expect(error.exitCode).toBe(4);
        expect(error.message).toContain('Agendar campanha "Volta às aulas" para 320 clientes em 2026-12-29 às 14:00.');
        expect(error.message).toContain('Custo estimado: R$ 48,00. Saldo insuficiente (disponível: R$ 12,00).');
        expect(error.message).toContain('--yes');
        expect(error.details).toEqual({
            summary: 'Agendar campanha "Volta às aulas" para 320 clientes em 2026-12-29 às 14:00.',
            impact: 'Custo estimado: R$ 48,00. Saldo insuficiente (disponível: R$ 12,00).',
            effect: 'irreversible'
        });
        expect(refused.stderr).not.toContain('conf-');
        expect(callsAfterRefusal).toEqual([{ name: 'schedule_campaign_proposal', args: { proposalId: 'prop-1' } }]);
        expect(accepted.code).toBe(0);
        expect(api.calls.slice(1)).toEqual([
            { name: 'schedule_campaign_proposal', args: { proposalId: 'prop-1' } },
            { name: 'schedule_campaign_proposal', args: { proposalId: 'prop-1' }, confirmationId: 'conf-2' }
        ]);
    });

    it('T17 fora de TTY, irreversível com alwaysConfirms false (mesmo com confirmationId no schema) mantém a mensagem local sem chamar a ferramenta', async () => {
        await start();
        api.addTool({
            name: 'purge_draft_export',
            domain: 'exportacoes',
            cliPath: 'exports.purge',
            effect: 'irreversible',
            description: 'Apaga exportações em rascunho.',
            inputSchema: {
                type: 'object',
                properties: { exportId: { type: 'string' }, confirmationId: { type: 'string' } },
                required: ['exportId']
            },
            alwaysConfirms: false
        });

        const refused = await runCli(['exports', 'purge', '--export-id', 'exp-1'], env);

        expect(refused.code).toBe(4);
        expect(refused.stdout).toBe('');
        const error = JSON.parse(refused.stderr).error;
        expect(error).toEqual({
            message: 'Ação irreversível: purge_draft_export. Repita com --yes para confirmar.',
            exitCode: 4
        });
        expect(api.calls).toEqual([]);
    });

    it('T18 cache antigo dizendo alwaysConfirms true e releitura dizendo false não envia POST e sai com 4', async () => {
        await start();
        const proposal = {
            name: 'schedule_campaign_proposal',
            domain: 'campanhas',
            cliPath: 'campaigns.proposals.schedule',
            effect: 'irreversible' as const,
            description: 'Agenda uma proposta de campanha.',
            inputSchema: {
                type: 'object',
                properties: { proposalId: { type: 'string' }, confirmationId: { type: 'string' } },
                required: ['proposalId']
            }
        };
        api.addTool({ ...proposal, alwaysConfirms: true });
        await runCli(['whoami'], env);
        await runCli(['tools', 'list'], env);
        const cachedBefore = JSON.parse(await readFile(join(dir, 'cache', 'manifest-custom.json'), 'utf8')) as {
            tools: Array<{ name: string; alwaysConfirms?: boolean }>;
        };
        expect(cachedBefore.tools.find((item) => item.name === 'schedule_campaign_proposal')?.alwaysConfirms).toBe(true);
        api.removeTool('schedule_campaign_proposal');
        api.addTool({ ...proposal, alwaysConfirms: false });

        const refused = await runCli(['campaigns', 'proposals', 'schedule', '--proposal-id', 'prop-1'], env);

        expect(refused.code).toBe(4);
        expect(refused.stdout).toBe('');
        expect(JSON.parse(refused.stderr).error).toEqual({
            message: 'Ação irreversível: schedule_campaign_proposal. Repita com --yes para confirmar.',
            exitCode: 4
        });
        expect(api.calls.filter((call) => call.name === 'schedule_campaign_proposal')).toEqual([]);
    });

    it('T19 --quiet --fields com confirmação remota traz o erro completo no stderr e stdout vazio', async () => {
        await start();
        api.addTool({
            name: 'schedule_campaign_proposal',
            domain: 'campanhas',
            cliPath: 'campaigns.proposals.schedule',
            effect: 'irreversible',
            description: 'Agenda uma proposta de campanha.',
            inputSchema: { type: 'object', properties: { proposalId: { type: 'string' } }, required: ['proposalId'] },
            alwaysConfirms: true,
            challenge: {
                summary: 'Agendar campanha "Volta às aulas" para 320 clientes.',
                impact: 'Custo estimado: R$ 48,00.',
                effect: 'irreversible'
            }
        });

        const refused = await runCli(
            ['campaigns', 'proposals', 'schedule', '--proposal-id', 'prop-1', '--quiet', '--fields', 'data.id'],
            env
        );

        expect(refused.code).toBe(4);
        expect(refused.stdout).toBe('');
        expect(JSON.parse(refused.stderr).error).toEqual({
            message:
                'Ação irreversível: Agendar campanha "Volta às aulas" para 320 clientes.\nCusto estimado: R$ 48,00.\nRepita com --yes para confirmar.',
            exitCode: 4,
            details: {
                summary: 'Agendar campanha "Volta às aulas" para 320 clientes.',
                impact: 'Custo estimado: R$ 48,00.',
                effect: 'irreversible'
            }
        });
        expect(refused.stderr).not.toContain('conf-');
        expect(api.calls).toEqual([{ name: 'schedule_campaign_proposal', args: { proposalId: 'prop-1' } }]);
    });

    it('T20 --yes --verbose mascara o confirmationId no segundo POST e executa com sucesso', async () => {
        await start();
        api.addTool({
            name: 'schedule_campaign_proposal',
            domain: 'campanhas',
            cliPath: 'campaigns.proposals.schedule',
            effect: 'irreversible',
            description: 'Agenda uma proposta de campanha.',
            inputSchema: { type: 'object', properties: { proposalId: { type: 'string' } }, required: ['proposalId'] },
            alwaysConfirms: true,
            challenge: {
                summary: 'Agendar campanha "Volta às aulas" para 320 clientes.',
                impact: 'Custo estimado: R$ 48,00.',
                effect: 'irreversible'
            }
        });

        const accepted = await runCli(['campaigns', 'proposals', 'schedule', '--proposal-id', 'prop-1', '--yes', '--verbose'], env);

        expect(accepted.code).toBe(0);
        expect(accepted.stdout).not.toContain('conf-');
        expect(accepted.stderr).toContain('"confirmationId":"[redacted]"');
        expect(accepted.stderr).not.toContain('conf-');
        const postBodies: string[] = accepted.stderr.split('\n').filter((line: string) => line.startsWith('   body: {"arguments":'));
        expect(postBodies).toEqual([
            '   body: {"arguments":{"proposalId":"prop-1"}}',
            '   body: {"arguments":{"proposalId":"prop-1"},"confirmationId":"[redacted]"}'
        ]);
        expect(api.calls).toEqual([
            { name: 'schedule_campaign_proposal', args: { proposalId: 'prop-1' } },
            { name: 'schedule_campaign_proposal', args: { proposalId: 'prop-1' }, confirmationId: 'conf-1' }
        ]);
    });

    it('T21 ação sensível com catálogo já guardado e falha na releitura obrigatória sai com erro e não envia POST', async () => {
        await start();
        api.addTool({
            name: 'schedule_campaign_proposal',
            domain: 'campanhas',
            cliPath: 'campaigns.proposals.schedule',
            effect: 'irreversible',
            description: 'Agenda uma proposta de campanha.',
            inputSchema: { type: 'object', properties: { proposalId: { type: 'string' } }, required: ['proposalId'] },
            alwaysConfirms: true
        });
        await runCli(['whoami'], env);
        await runCli(['tools', 'list'], env);
        const cached = JSON.parse(await readFile(join(dir, 'cache', 'manifest-custom.json'), 'utf8')) as {
            tools: Array<{ name: string; alwaysConfirms?: boolean }>;
        };
        expect(cached.tools.find((item) => item.name === 'schedule_campaign_proposal')?.alwaysConfirms).toBe(true);
        api.replaceAnswer({ path: '/api/mcp/tools', body: '<html>erro</html>' });

        const failed = await runCli(['campaigns', 'proposals', 'schedule', '--proposal-id', 'prop-1'], env);

        expect(failed.code).toBe(7);
        expect(failed.stdout).toBe('');
        expect(JSON.parse(failed.stderr).error.exitCode).toBe(7);
        expect(api.replacedAnswers()).toBe(1);
        expect(api.calls.filter((call) => call.name === 'schedule_campaign_proposal')).toEqual([]);
    });
});
