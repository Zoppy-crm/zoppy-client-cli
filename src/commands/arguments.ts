import { readFile } from 'node:fs/promises';
import { CliError, ExitCode } from '../output/exit-codes.js';

const PROTOTYPE_KEY = '__proto__';

export async function buildArguments(
    input: string | undefined,
    pairs: string[],
    stdin: NodeJS.ReadableStream = process.stdin
): Promise<Record<string, unknown>> {
    const base: Record<string, unknown> = input === undefined ? {} : parseObject(await readInput(input, stdin), input);
    return pairs.reduce((args: Record<string, unknown>, pair: string) => setPath(args, ...splitPair(pair)), base);
}

export function parseArgValue(raw: string): unknown {
    try {
        return JSON.parse(raw);
    } catch {
        return raw;
    }
}

function splitPair(pair: string): [string, unknown] {
    const index: number = pair.indexOf('=');
    if (index <= 0) throw new CliError(`--arg espera chave=valor, e um dos argumentos não tem chave ou "=".`, ExitCode.InvalidArgument);
    return [pair.slice(0, index), parseArgValue(pair.slice(index + 1))];
}

function setPath(target: Record<string, unknown>, path: string, value: unknown): Record<string, unknown> {
    const keys: string[] = path.split('.');
    if (keys.includes(PROTOTYPE_KEY)) throw new CliError(`--arg não aceita "${PROTOTYPE_KEY}" na chave.`, ExitCode.InvalidArgument);
    let node: Record<string, unknown> = target;
    keys.slice(0, -1).forEach((key: string) => {
        const next: unknown = node[key];
        if (typeof next !== 'object' || next === null || Array.isArray(next)) node[key] = {};
        node = node[key] as Record<string, unknown>;
    });
    node[keys[keys.length - 1] as string] = value;
    return target;
}

async function readInput(input: string, stdin: NodeJS.ReadableStream): Promise<string> {
    if (input !== '-') {
        try {
            return await readFile(input, 'utf8');
        } catch (error) {
            throw new CliError(`Não foi possível ler ${input}: ${(error as Error).message}`, ExitCode.InvalidArgument);
        }
    }
    const chunks: Buffer[] = [];
    for await (const chunk of stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    return Buffer.concat(chunks).toString('utf8');
}

function parseObject(text: string, source: string): Record<string, unknown> {
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        throw new CliError(`JSON inválido em ${source === '-' ? 'stdin' : source}.`, ExitCode.InvalidArgument);
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new CliError(`--input precisa ser um objeto JSON com os argumentos da tool.`, ExitCode.InvalidArgument);
    }
    return parsed as Record<string, unknown>;
}
