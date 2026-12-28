import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToolManifestItem } from '../src/api/mcp-client.js';
import { configureHttpTrace, request } from '../src/api/http.js';
import { CommandContext } from '../src/commands/context.js';
import { schemaCommand } from '../src/commands/tools.js';
import { printData, renderValue } from '../src/output/output.js';
import { run } from '../src/program.js';
import { FakeTool, FakeZoppyApi, startFakeZoppyApi } from './support/fake-zoppy-api.js';
import { cliEnv, loginThroughBrowser } from './support/run-cli.js';

const UNSAFE = /[\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;

const codesBetween = (first: number, last: number): number[] =>
    Array.from({ length: last - first + 1 }, (_item: unknown, index: number) => first + index);

const UNSAFE_CODES: number[] = [
    ...codesBetween(0x7f, 0x9f),
    ...codesBetween(0x2028, 0x2029),
    ...codesBetween(0x202a, 0x202e),
    ...codesBetween(0x2066, 0x2069)
];
const HOSTILE: string = `a${String.fromCharCode(...UNSAFE_CODES)}z`;

const escapeOf = (code: number): string => `\\u${code.toString(16).padStart(4, '0')}`;

const printed = (data: unknown, options: { json: boolean; fields?: string[] }): string => {
    let text = '';
    const stream = { write: (chunk: string) => ((text += chunk), true) } as unknown as NodeJS.WritableStream;
    printData(data, options, renderValue, { stdout: stream, stderr: stream });
    return text;
};

describe('JSON impresso com texto do servidor', () => {
    let server: Server | undefined;

    const closeServer = async (): Promise<void> => {
        const open: Server | undefined = server;
        server = undefined;
        if (!open) return;
        await new Promise<void>((resolve: () => void) => {
            open.close(() => resolve());
            open.closeAllConnections();
        });
    };

    afterEach(async () => {
        vi.restoreAllMocks();
        configureHttpTrace(undefined);
        await closeServer();
    });

    it.each([
        ['com --json', { json: true }],
        ['com --json e --fields', { json: true, fields: ['nome'] }],
        ['legível, dado que não é texto', { json: false }],
        ['legível com --fields', { json: false, fields: ['nome'] }]
    ])('J1 %s: controle de 8 bits, quebra e direção Unicode saem escapados e o valor é o mesmo', (_case, options) => {
        const data = { nome: HOSTILE };
        const text: string = printed(data, options);

        expect(text).not.toMatch(UNSAFE);
        UNSAFE_CODES.forEach((code: number) => expect(text).toContain(escapeOf(code)));
        expect(JSON.parse(text)).toEqual(data);
    });

    it('J2 o nome do campo também sai escapado', () => {
        const data = { [HOSTILE]: 1 };
        const text: string = printed(data, { json: true });

        expect(text).not.toMatch(UNSAFE);
        expect(JSON.parse(text)).toEqual(data);
    });

    it('J3 acento, emoji e texto que já parece escape ficam como estavam', () => {
        const data = { nome: 'Promoção 🎉 \\u009b "ok"\n' };

        expect(printed(data, { json: true })).toBe(`${JSON.stringify(data, null, 2)}\n`);
    });

    it('J4 schema de uma tool no modo legível sai escapado', async () => {
        const item: ToolManifestItem = {
            name: 'list',
            domain: 'recursos',
            cliPath: 'resources.list',
            effect: 'read',
            description: 'Lista',
            inputSchema: { description: HOSTILE }
        };
        const ctx = { output: { json: false }, manifest: { find: async () => item } } as unknown as CommandContext;
        const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true);

        await schemaCommand(ctx, 'list');

        const text = String(write.mock.calls[0]?.[0]);
        write.mockRestore();
        expect(text).not.toMatch(UNSAFE);
        expect(JSON.parse(text.slice(text.indexOf('{')))).toEqual(item.inputSchema);
    });

    it('J5 erro em JSON no stderr sai escapado, em uma linha', async () => {
        let text = '';
        vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array): boolean => ((text += String(chunk)), true));

        const code: number = await run(['node', 'zoppy', 'agent', 'setup', HOSTILE, '--json']);

        expect(code).toBe(2);
        expect(text.trimEnd().split('\n')).toHaveLength(1);
        expect(text).not.toMatch(UNSAFE);
        expect(JSON.parse(text).error.message).toContain(HOSTILE);
    });

    it('J6 --verbose: corpo enviado e recebido saem escapados, e o servidor recebe o corpo sem escape', async () => {
        const received: Buffer[] = [];
        server = createServer((incoming: IncomingMessage, reply: ServerResponse) => {
            incoming.on('data', (chunk: Buffer) => received.push(chunk));
            incoming.on('end', () => reply.end(JSON.stringify({ nome: HOSTILE })));
        });
        await new Promise<void>((resolve: () => void) => server?.listen(0, '127.0.0.1', resolve));
        const lines: string[] = [];
        configureHttpTrace((line: string) => lines.push(line));

        const response = await request(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, { json: { busca: HOSTILE } });

        expect(response.body).toEqual({ nome: HOSTILE });
        expect(Buffer.concat(received).toString('utf8')).toBe(JSON.stringify({ busca: HOSTILE }));
        expect(lines.filter((line: string) => line.includes(escapeOf(0x9b)))).toHaveLength(2);
        expect(lines.join('\n')).not.toMatch(UNSAFE);
    });
});

describe('valor sem representação JSON, pela CLI', () => {
    const TOOL_WITHOUT_SCHEMA = 'sem_schema';
    const TOOL_WITHOUT_DATA = 'list';
    const MISSING_FIELD = 'Aviso: a resposta veio sem dados; não há o que mostrar de --fields (nome).\n';
    const terminal: boolean = process.stdout.isTTY;
    let api: FakeZoppyApi | undefined;
    let dir: string;

    const runInTerminal = async (args: string[]): Promise<{ code: number; stdout: string; stderr: string }> => {
        let stdout = '';
        let stderr = '';
        process.stdout.isTTY = true;
        vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array): boolean => ((stdout += String(chunk)), true));
        vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array): boolean => ((stderr += String(chunk)), true));
        const code: number = await run(['node', 'zoppy', ...args]);
        return { code, stdout, stderr };
    };

    beforeEach(async () => {
        dir = await mkdtemp(join(tmpdir(), 'zoppy-cli-json-'));
        api = await startFakeZoppyApi({ toolsWithoutData: [TOOL_WITHOUT_DATA] });
        api.addTool({
            name: TOOL_WITHOUT_SCHEMA,
            domain: 'testes',
            cliPath: 'tests.sem-schema',
            effect: 'read',
            description: 'Sem schema.'
        } as FakeTool);
        const env: NodeJS.ProcessEnv = cliEnv(dir, api);
        Object.entries(env).forEach(([name, value]: [string, string | undefined]) => vi.stubEnv(name, value));
        await loginThroughBrowser(env);
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
        process.stdout.isTTY = terminal;
        await api?.close();
        await rm(dir, { recursive: true, force: true });
    });

    it.each([
        [
            'schema de tool sem inputSchema, legível',
            ['schema', TOOL_WITHOUT_SCHEMA],
            'sem_schema (read) · tests.sem-schema\nSem schema.\n\nnull\n',
            ''
        ],
        ['resposta sem data, legível', ['call', TOOL_WITHOUT_DATA], 'null\n', ''],
        ['resposta sem data, legível com --fields', ['call', TOOL_WITHOUT_DATA, '--fields', 'nome'], 'null\n', MISSING_FIELD],
        ['resposta sem data, em comando do catálogo com --fields', ['resources', 'list', '--fields', 'nome'], 'null\n', MISSING_FIELD],
        ['resposta sem data, com --json e --fields', ['call', TOOL_WITHOUT_DATA, '--json', '--fields', 'nome'], 'null\n', MISSING_FIELD]
    ])('J7 %s: sai null, com código 0', async (_case: string, args: string[], stdout: string, stderr: string) => {
        expect(await runInTerminal(args)).toEqual({ code: 0, stdout, stderr });
    });

    it('J8 resposta com data e --fields: nenhum aviso', async () => {
        const args: string[] = ['call', 'create_segment', '--arg', 'nome=VIP', '--json', '--fields', 'echo.nome'];
        const { code, stdout, stderr } = await runInTerminal(args);

        expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
        expect(JSON.parse(stdout)).toEqual({ echo: { nome: 'VIP' } });
    });

    it('J9 comando que não é chamada de tool: campo de --fields que não existe não gera aviso', async () => {
        expect(await runInTerminal(['whoami', '--json', '--fields', 'nome'])).toEqual({ code: 0, stdout: '{}\n', stderr: '' });
    });
});
