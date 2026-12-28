import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeOptions, FakeZoppyApi, startFakeZoppyApi, TASK_QUESTION } from './support/fake-zoppy-api.js';
import { CliRun, cliEnv, loginThroughBrowser, runCli, runCliInterrupted } from './support/run-cli.js';

const lastJsonLine = (stderr: string): { error: { message: string; exitCode: number; details?: unknown } } =>
    JSON.parse(stderr.trim().split('\n').pop() as string);

describe('zoppy: tarefas, poll, upload de planilha e saída para agentes (sem TTY)', () => {
    let api: FakeZoppyApi;
    let dir: string;
    let env: NodeJS.ProcessEnv;

    const start = async (options: FakeOptions = {}): Promise<void> => {
        api = await startFakeZoppyApi(options);
        env = cliEnv(dir, api);
        await loginThroughBrowser(env);
    };

    const startTask = async (brief: string): Promise<string> => {
        const run: CliRun = await runCli(['tasks', 'start', '--kind', 'analyst', '--brief', brief], env);
        expect(run.code).toBe(0);
        return JSON.parse(run.stdout).data.task.id as string;
    };

    beforeEach(async () => {
        dir = await mkdtemp(join(tmpdir(), 'zoppy-cli-work-'));
    });

    afterEach(async () => {
        await api?.close();
        await rm(dir, { recursive: true, force: true });
    });

    it('W1 (C5) tasks start + tasks get <id> --watch: progresso no stderr, resultado final no stdout, exit 0', async () => {
        await start();
        const id: string = await startTask('Como foram as vendas do mês?');

        const run: CliRun = await runCli(['tasks', 'get', id, '--watch', '--interval', '1'], env);

        expect(run.code).toBe(0);
        expect(JSON.parse(run.stdout).data.task).toMatchObject({
            id,
            status: 'completed',
            summary: { text: 'Vendas subiram 12% no mês.' }
        });
        expect(run.stderr.trim().split('\n')).toEqual([
            'tarefa 7a5c0000: na fila',
            'tarefa 7a5c0000: rodando · passo 1: Lendo as vendas do mês',
            'tarefa 7a5c0000: rodando · passo 2: Comparando com o mês anterior',
            'tarefa 7a5c0000: concluída'
        ]);
        expect(api.calls.filter((call) => call.name === 'get_task')).toHaveLength(4);
    });

    it('W2 tarefa que falha: estado final no stdout, motivo no erro e exit 1; sem --watch é uma leitura só', async () => {
        await start();
        const id: string = await startTask('falhar de propósito');

        const once: CliRun = await runCli(['tasks', 'get', '--task-id', id], env);
        const run: CliRun = await runCli(['tasks', 'get', id, '--watch', '--interval', '1', '--quiet'], env);

        expect(once.code).toBe(0);
        expect(JSON.parse(once.stdout).data.task.status).toBe('queued');
        expect(run.code).toBe(1);
        expect(JSON.parse(run.stdout).data.task.status).toBe('failed');
        expect(run.stderr.trim().split('\n')).toHaveLength(1);
        expect(lastJsonLine(run.stderr).error.message).toContain('A tarefa parou com status "falhou": Sem dados de vendas.');
    });

    it('W3 Ctrl+C no --watch: para de acompanhar com exit 130 e diz como pausar ou cancelar; a tarefa continua', async () => {
        await start();
        const id: string = await startTask('tarefa lenta');

        const run: CliRun = await runCliInterrupted(['tasks', 'get', id, '--watch'], env, /rodando/);

        expect(run.code).toBe(130);
        const error = lastJsonLine(run.stderr).error;
        expect(error.message).toContain(`zoppy tasks pause ${id}`);
        expect(error.message).toContain(`zoppy tasks cancel ${id}`);
        expect(api.calls.some((call) => call.name === 'cancel_task' || call.name === 'pause_task')).toBe(false);
    });

    it('W10 Ctrl+C com a leitura em curso: aborta a requisição na hora, sem esperar o servidor responder', async () => {
        await start();
        const id: string = await startTask('tarefa travada');

        const started: number = Date.now();
        const run: CliRun = await runCliInterrupted(['tasks', 'get', id, '--watch', '--interval', '1'], env, () => api.hangingCalls() > 0);

        expect(run.code).toBe(130);
        expect(Date.now() - started).toBeLessThan(10_000);
        expect(lastJsonLine(run.stderr).error.message).toContain(`zoppy tasks cancel ${id}`);
    });

    it('W11 tarefa que pergunta: question no stdout, só JSON no erro com o comando, e a resposta chega em answer', async () => {
        await start();
        const id: string = await startTask('perguntar o público');

        const asked: CliRun = await runCli(['tasks', 'get', id, '--watch', '--interval', '1', '--quiet', '--json'], env);
        const unanswered: CliRun = await runCli(['tasks', 'resume', id], env);
        const answered: CliRun = await runCli(['tasks', 'resume', id, '--answer', 'Novos'], env);
        const finished: CliRun = await runCli(['tasks', 'get', id, '--watch', '--interval', '1'], env);

        expect(asked.code).toBe(1);
        expect(JSON.parse(asked.stdout).data.task).toMatchObject({ pauseReason: 'awaiting_answer', question: TASK_QUESTION });
        expect(asked.stderr.trim().split('\n')).toHaveLength(1);
        expect(lastJsonLine(asked.stderr).error.message).toContain(`zoppy tasks resume ${id} --answer "<sua resposta>"`);
        expect(unanswered.code).not.toBe(0);
        expect(unanswered.stderr).toContain('A tarefa espera uma resposta.');
        expect(answered.code).toBe(0);
        expect(api.calls.filter((call) => call.name === 'resume_task').at(-1)?.args).toEqual({ taskId: id, answer: 'Novos' });
        expect(finished.code).toBe(0);
    });

    it('W4 posição e flag com valores diferentes saem com 2; --interval abaixo de 1 também', async () => {
        await start();

        const both: CliRun = await runCli(['tasks', 'get', 'a', '--task-id', 'b'], env);
        const interval: CliRun = await runCli(['tasks', 'get', 'a', '--watch', '--interval', '0.2'], env);

        expect(both.code).toBe(2);
        expect(interval.code).toBe(2);
        expect(api.calls.filter((call) => call.name === 'get_task')).toHaveLength(0);
    });

    it('W5 tool assíncrona: a CLI segue a diretiva poll até o resultado e devolve só ele', async () => {
        await start();

        const run: CliRun = await runCli(['campaigns', 'generate', '--goal', 'volta às aulas'], env);

        expect(run.code).toBe(0);
        expect(JSON.parse(run.stdout).data).toEqual({
            status: 'READY',
            requestId: 'req-1',
            result: { campaignId: 'camp-1', name: 'Volta às aulas' }
        });
        expect(api.calls.map((call) => call.name)).toEqual(['generate_campaign', 'poll', 'poll', 'poll']);
        expect(api.calls.at(-1)?.args).toEqual({ job: 'campaign', requestId: 'req-1' });
        expect(run.stderr).toContain('Aguardando o resultado (campaign)');
    });

    it.each([
        ['depois de esperar', false, 3],
        ['já na primeira resposta', true, 0]
    ])('W5c operação que falha %s: resposta no stdout, motivo no erro e exit 1', async (_case, jobBornFinished, polls) => {
        await start({ job: 'FAILED', jobBornFinished });

        const run: CliRun = await runCli(['campaigns', 'generate', '--goal', 'volta às aulas'], env);

        expect(run.code).toBe(1);
        expect(JSON.parse(run.stdout).data).toMatchObject({ status: 'FAILED', requestId: 'req-1' });
        expect(lastJsonLine(run.stderr).error).toEqual({
            message: 'A operação falhou no servidor: A geração não encontrou público.',
            exitCode: 1,
            details: { requestId: 'req-1', status: 'FAILED', reason: 'A geração não encontrou público.' }
        });
        expect(api.calls.filter((call) => call.name === 'poll')).toHaveLength(polls);
    });

    it('W5d operação que já nasce pronta: resultado no stdout, exit 0 e nenhuma consulta', async () => {
        await start({ jobBornFinished: true });

        const run: CliRun = await runCli(['campaigns', 'generate', '--goal', 'volta às aulas'], env);

        expect(run.code).toBe(0);
        expect(JSON.parse(run.stdout).data.status).toBe('READY');
        expect(api.calls.map((call) => call.name)).toEqual(['generate_campaign']);
    });

    it('W5e o comando sugerido para buscar o resultado também espera até ele ficar pronto', async () => {
        await start();

        const run: CliRun = await runCli(['call', 'poll', '--arg', 'job=campaign', '--arg', 'requestId=req-1'], env);

        expect(run.code).toBe(0);
        expect(JSON.parse(run.stdout).data.status).toBe('READY');
        expect(api.calls.map((call) => call.name)).toEqual(['poll', 'poll', 'poll']);
    });

    it('W5b Ctrl+C esperando o resultado de uma tool assíncrona: sai 130 sem reler o catálogo', async () => {
        await start({ hangingTools: ['poll'] });

        const run: CliRun = await runCliInterrupted(
            ['campaigns', 'generate', '--goal', 'volta às aulas'],
            env,
            () => api.hangingCalls() > 0
        );

        expect(run.code).toBe(130);
        expect(api.manifestReads()).toBe(1);
    });

    it('W5f Ctrl+C já na primeira consulta de zoppy call poll: sai 130 e diz como retomar', async () => {
        await start({ hangingTools: ['poll'] });

        const run: CliRun = await runCliInterrupted(
            ['call', 'poll', '--arg', 'job=campaign', '--arg', 'requestId=req-1'],
            env,
            () => api.hangingCalls() > 0
        );

        expect(run.code).toBe(130);
        expect(lastJsonLine(run.stderr).error).toMatchObject({
            message: expect.stringContaining('zoppy call poll --arg job=campaign --arg requestId=req-1'),
            details: { poll: { tool: 'poll', arguments: { job: 'campaign', requestId: 'req-1' } } }
        });
    });

    it('W6 (C7) imports upload: abre o ticket, manda o multipart e devolve o mapeamento com o ID do rascunho', async () => {
        await start();
        const sheet: string = join(dir, 'clientes.csv');
        await writeFile(sheet, 'nome,email\nAna,ana@example.test\n');

        const run: CliRun = await runCli(['imports', 'upload', sheet, '--json'], env);

        expect(run.code).toBe(0);
        expect(JSON.parse(run.stdout).data).toMatchObject({ draftId: 'draft-1', status: 'READY', columnsToReview: ['telefone'] });
        expect(api.uploads).toHaveLength(1);
        expect(api.uploads[0]).toMatchObject({ fileName: 'clientes.csv', content: 'nome,email\nAna,ana@example.test\n', status: 202 });
        expect(api.uploads[0]?.authorization).toMatch(/^Ticket tkt_/);
        expect(run.stdout).not.toContain('tkt_');
        expect(api.calls.map((call) => call.name)).toEqual(['request_upload_url', 'get_import_mapping', 'get_import_mapping']);
    });

    it('W7 upload recusado: arquivo inexistente e formato errado saem com 2 sem gastar o ticket; 413 do servidor também sai com 2', async () => {
        await start({ serverMaxBytes: 10 });
        const wrong: string = join(dir, 'clientes.pdf');
        const big: string = join(dir, 'grande.csv');
        await writeFile(wrong, 'x');
        await writeFile(big, 'nome,email\nAna,ana@example.test\n');

        const missing: CliRun = await runCli(['imports', 'upload', join(dir, 'nao-existe.csv')], env);
        const format: CliRun = await runCli(['imports', 'upload', wrong], env);
        const tooBig: CliRun = await runCli(['imports', 'upload', big], env);

        expect(missing.code).toBe(2);
        expect(format.code).toBe(2);
        expect(lastJsonLine(format.stderr).error.message).toContain('.csv, .xlsx');
        expect(tooBig.code).toBe(2);
        expect(api.uploads.map((upload) => upload.status)).toEqual([413]);
    });

    it('W8 --fields projeta os dados (caminho com ponto, depois do comando) e --quiet cala o progresso', async () => {
        await start();
        const id: string = await startTask('Como foram as vendas do mês?');

        const run: CliRun = await runCli(
            ['tasks', 'get', id, '--watch', '--interval', '1', '--fields', 'task.status,task.summary', '--quiet'],
            env
        );

        expect(run.code).toBe(0);
        expect(JSON.parse(run.stdout)).toEqual({
            task: { status: 'completed', summary: { text: 'Vendas subiram 12% no mês.', aggregates: [], ids: [] } }
        });
        expect(run.stderr).toBe('');
    });

    it('W9 --verbose mostra as requisições no stderr sem Bearer, refresh nem ticket em claro', async () => {
        await start({ accessTtlSeconds: 0 });
        const sheet: string = join(dir, 'clientes.csv');
        await writeFile(sheet, 'nome\nAna\n');

        const run: CliRun = await runCli(['imports', 'upload', sheet, '--verbose'], env);

        expect(run.code).toBe(0);
        const refresh: string | undefined = api.tokenRequests.at(-1)?.refresh_token;
        expect(refresh).toBeDefined();
        expect(run.stderr).toContain('-> POST');
        expect(run.stderr).toContain('"authorization":"Bearer [redacted]"');
        expect(run.stderr).toContain('"authorization":"Ticket [redacted]"');
        expect(run.stderr).toContain('file=clientes.csv');
        expect(run.stderr).not.toMatch(/zoauth_[0-9a-f]/);
        expect(run.stderr).not.toMatch(/tkt_[0-9a-f]/);
        expect(run.stderr).not.toContain(refresh as string);
        expect(run.stderr).not.toMatch(/[0-9a-f]{32}/);
    });
});
