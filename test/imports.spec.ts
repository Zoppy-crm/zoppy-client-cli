import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildContext, CommandContext } from '../src/commands/context.js';
import { defaultFollowDeps, FollowDeps, Interruption } from '../src/commands/follow.js';
import { importsUploadCommand } from '../src/commands/imports.js';
import { CliError } from '../src/output/exit-codes.js';
import { FakeOptions, FakeZoppyApi, startFakeZoppyApi, STILL_WRITING } from './support/fake-zoppy-api.js';
import { cliEnv, loginThroughBrowser } from './support/run-cli.js';

function instantDeps(stopAfter = Infinity): FollowDeps {
    let pauses = 0;
    let stopped = false;
    return {
        sleep: async (): Promise<void> => void (++pauses >= stopAfter && (stopped = true)),
        interruption: (): Interruption => ({
            get stopped(): boolean {
                return stopped;
            },
            signal: new Promise<void>(() => undefined),
            abort: new AbortController().signal,
            dispose: (): void => undefined
        })
    };
}

const interruptAfter =
    (last: number) =>
    (reads: number): void =>
        void (reads === last && process.emit('SIGINT'));

describe('imports upload: fim da análise da planilha', () => {
    let api: FakeZoppyApi;
    let dir: string;
    let sheet: string;

    const upload = async (
        options: FakeOptions,
        deps: FollowDeps,
        afterTicket: (env: NodeJS.ProcessEnv) => Promise<unknown> = async () => undefined,
        onObserved: (mappingReads: number) => void = () => undefined
    ): Promise<{ error: CliError; stdout: string; stderr: string }> => {
        api = await startFakeZoppyApi(options);
        const env: NodeJS.ProcessEnv = cliEnv(dir, api);
        await loginThroughBrowser(env);
        vi.stubEnv('HOME', dir);
        let stdout = '';
        vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array): boolean => ((stdout += String(chunk)), true));
        let stderr = '';
        vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array): boolean => ((stderr += String(chunk)), true));
        const ctx: CommandContext = buildContext({ json: true }, env);
        const observe = ctx.manifest.observeCompany.bind(ctx.manifest);
        vi.spyOn(ctx.manifest, 'observeCompany').mockImplementation(async (company) => {
            await observe(company);
            onObserved(api.calls.filter((call) => call.name === 'get_import_mapping').length);
        });
        const callTool = ctx.mcp.callTool.bind(ctx.mcp);
        vi.spyOn(ctx.mcp, 'callTool').mockImplementation(async (...args: Parameters<typeof callTool>) => {
            const result = await callTool(...args);
            if (args[0] === 'request_upload_url') await afterTicket(env);
            return result;
        });
        const error: unknown = await importsUploadCommand(ctx, sheet, deps).catch((caught: unknown) => caught);
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
        return { error: error as CliError, stdout, stderr };
    };

    beforeEach(async () => {
        dir = await mkdtemp(join(tmpdir(), 'zoppy-cli-imports-'));
        sheet = join(dir, 'clientes.csv');
        await writeFile(sheet, 'nome\nAna\n');
    });

    afterEach(async () => {
        await api?.close();
        await rm(dir, { recursive: true, force: true });
    });

    it('IM1 análise que falha: o rascunho vai para o stdout e a saída é 1, com o ID e o comando para ver', async () => {
        const { error, stdout } = await upload({ mapping: 'FAILED' }, instantDeps());

        expect(error.exitCode).toBe(1);
        expect(error.message).toContain('zoppy imports mapping get draft-1');
        expect(error.details).toEqual({ draftId: 'draft-1', status: 'FAILED' });
        expect(JSON.parse(stdout).data).toMatchObject({ draftId: 'draft-1', status: 'FAILED' });
    });

    it('IM2 análise que não termina nas rodadas: saída 7 com o ID do rascunho', async () => {
        const { error } = await upload({ mapping: 'ANALYZING' }, instantDeps());

        expect(error.exitCode).toBe(7);
        expect(error.message).toContain('zoppy imports mapping get draft-1');
        expect(api.calls.filter((call) => call.name === 'get_import_mapping')).toHaveLength(30);
    });

    it('IM3 Ctrl+C esperando a análise: saída 130, o rascunho continua no servidor', async () => {
        const { error, stdout } = await upload({ mapping: 'ANALYZING' }, instantDeps(1));

        expect(error.exitCode).toBe(130);
        expect(error.message).toContain('rascunho draft-1 continua no servidor');
        expect(stdout).toBe('');
        expect(api.calls.filter((call) => call.name === 'get_import_mapping')).toHaveLength(1);
    });

    it('IM4 pedido de envio ainda em andamento: mostra a resposta, sai com 8 e não envia a planilha', async () => {
        const { error, stdout } = await upload({ slowTools: ['request_upload_url'] }, instantDeps());

        expect(error.exitCode).toBe(8);
        expect(JSON.parse(stdout).data).toEqual(STILL_WRITING);
        expect(api.calls.map((call) => call.name)).toEqual(['request_upload_url']);
        expect(api.uploads).toEqual([]);
    });

    it('IM5 login refeito em outro terminal depois do pedido de envio: para com 6 e a planilha não sai', async () => {
        const { error, stderr } = await upload({}, instantDeps(), loginThroughBrowser);

        expect(error.exitCode).toBe(6);
        expect(stderr).toBe('');
        expect(error.message).toContain('O login mudou em outro terminal');
        expect(api.calls.map((call) => call.name)).toEqual(['request_upload_url']);
        expect(api.uploads).toEqual([]);
    });

    it.each<[string, 'READY' | 'FAILED', number]>([
        ['mapeamento pronto', 'READY', 2],
        ['análise que falhou', 'FAILED', 2]
    ])('IM6 Ctrl+C quando a última leitura já respondeu (%s): mostra o resultado e sai com 130', async (_name, mapping, last) => {
        const { error, stdout } = await upload({ mapping }, defaultFollowDeps, undefined, interruptAfter(last));

        expect(error.exitCode).toBe(130);
        expect(JSON.parse(stdout).data).toMatchObject({ draftId: 'draft-1', status: mapping });
    });

    it('IM7 Ctrl+C na última rodada com a análise em andamento: sai com 130, não com 7', async () => {
        let stopped = false;
        const deps: FollowDeps = {
            ...instantDeps(),
            interruption: () => ({
                get stopped(): boolean {
                    return stopped;
                },
                signal: new Promise<void>(() => undefined),
                abort: new AbortController().signal,
                dispose: (): void => undefined
            })
        };

        const { error, stdout } = await upload({ mapping: 'ANALYZING' }, deps, undefined, (reads) => void (stopped = reads === 30));

        expect(error.exitCode).toBe(130);
        expect(stdout).toBe('');
    });
});
