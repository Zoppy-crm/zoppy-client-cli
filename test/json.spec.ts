import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToolManifestItem } from '../src/api/mcp-client.js';
import { configureHttpTrace, request } from '../src/api/http.js';
import { CommandContext } from '../src/commands/context.js';
import { schemaCommand } from '../src/commands/tools.js';
import { printData, renderValue } from '../src/output/output.js';
import { run } from '../src/program.js';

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

    afterEach(() => {
        vi.restoreAllMocks();
        configureHttpTrace(undefined);
        server?.close();
        server = undefined;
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

        const line: string = text.trim().split('\n').pop() as string;
        expect(code).toBe(2);
        expect(line).not.toMatch(UNSAFE);
        expect(JSON.parse(line).error.message).toContain(HOSTILE);
    });

    it('J6 --verbose: corpo enviado e recebido saem escapados', async () => {
        server = createServer((_request, response) => response.end(JSON.stringify({ nome: HOSTILE })));
        await new Promise<void>((resolve: () => void) => server?.listen(0, '127.0.0.1', resolve));
        const lines: string[] = [];
        configureHttpTrace((line: string) => lines.push(line));

        const response = await request(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, { json: { busca: HOSTILE } });

        expect(response.body).toEqual({ nome: HOSTILE });
        expect(lines.filter((line: string) => line.includes(escapeOf(0x9b)))).toHaveLength(2);
        expect(lines.join('\n')).not.toMatch(UNSAFE);
    });
});
