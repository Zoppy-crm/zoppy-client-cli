import { userAgent } from '../config/version.js';
import { CliError, ExitCode, exitCodeForStatus } from '../output/exit-codes.js';

export interface HttpResponse {
    status: number;
    body: unknown;
}

export interface RequestOptions {
    method?: string;
    headers?: Record<string, string>;
    json?: unknown;
    form?: Record<string, string>;
    /** Aborts the request after this long (default 10 s, well under the 30 s after which a session lock counts as stale). */
    timeoutMs?: number;
}

export const DEFAULT_TIMEOUT_MS = 10_000;

export async function request(url: string, options: RequestOptions = {}): Promise<HttpResponse> {
    const headers: Record<string, string> = { 'user-agent': userAgent(), accept: 'application/json', ...options.headers };
    let body: string | undefined;
    if (options.json !== undefined) {
        headers['content-type'] = 'application/json';
        body = JSON.stringify(options.json);
    } else if (options.form !== undefined) {
        headers['content-type'] = 'application/x-www-form-urlencoded';
        body = new URLSearchParams(options.form).toString();
    }
    const timeoutMs: number = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    try {
        const response: Response = await fetch(url, {
            method: options.method ?? (body === undefined ? 'GET' : 'POST'),
            headers,
            body,
            redirect: 'manual',
            signal: AbortSignal.timeout(timeoutMs)
        });
        return { status: response.status, body: await parseBody(response) };
    } catch (error) {
        const origin: string = new URL(url).origin;
        if ((error as Error)?.name === 'TimeoutError') {
            throw new CliError(`${origin} não respondeu em ${Math.round(timeoutMs / 1000)} s.`, ExitCode.Transient);
        }
        throw new CliError(`Falha de rede ao acessar ${origin}: ${describeCause(error)}`, ExitCode.Transient);
    }
}

/** Raises a CliError carrying the exit code of the HTTP status and the server's own explanation. */
export function failFromResponse(response: HttpResponse, fallback: string): never {
    throw new CliError(
        errorMessage(response.body) ?? `${fallback} (HTTP ${response.status})`,
        exitCodeForStatus(response.status),
        response.body
    );
}

export function errorMessage(body: unknown): string | undefined {
    if (typeof body !== 'object' || body === null) return typeof body === 'string' && body.length > 0 ? body : undefined;
    const record: Record<string, unknown> = body as Record<string, unknown>;
    const main: unknown = record.message ?? record.error_description ?? record.error;
    if (typeof main !== 'string') return undefined;
    const problems: string[] = extractProblems(record.details);
    return problems.length > 0 ? [main, ...problems.map((problem: string) => `  - ${problem}`)].join('\n') : main;
}

function extractProblems(details: unknown): string[] {
    if (typeof details !== 'object' || details === null) return [];
    const problems: unknown = (details as Record<string, unknown>).problems;
    if (!Array.isArray(problems)) return [];
    return problems.map((problem: unknown) => {
        const item: Record<string, unknown> = (problem ?? {}) as Record<string, unknown>;
        const where: string = typeof item.item === 'string' ? `${item.item}: ` : '';
        const expected: string = typeof item.expected === 'string' ? ` (esperado: ${item.expected})` : '';
        return `${where}${String(item.message ?? '')}${expected}`;
    });
}

async function parseBody(response: Response): Promise<unknown> {
    const text: string = await response.text();
    if (text.length === 0) return undefined;
    try {
        return JSON.parse(text);
    } catch {
        return text;
    }
}

function describeCause(error: unknown): string {
    const cause: unknown = (error as { cause?: unknown })?.cause;
    if (cause instanceof Error) return cause.message;
    return error instanceof Error ? error.message : String(error);
}
