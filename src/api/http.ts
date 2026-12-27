import { userAgent } from '../config/version.js';
import { CliError, ExitCode, exitCodeForStatus } from '../output/exit-codes.js';
import { redactHeaders, redactUrl, redactValue, rememberReceivedCredentials, rememberSentCredentials } from '../output/redact.js';

export interface HttpResponse {
    status: number;
    body: unknown;
}

export interface RequestOptions {
    method?: string;
    headers?: Record<string, string>;
    json?: unknown;
    form?: Record<string, string>;
    /** multipart/form-data (file upload); fetch writes the boundary header. */
    multipart?: FormData;
    /** Aborts the request after this long (default 10 s, well under the 30 s after which a session lock counts as stale). */
    timeoutMs?: number;
    /** Ctrl+C while following: aborts the request in flight instead of waiting for it to answer (exit 130). */
    signal?: AbortSignal;
}

export const DEFAULT_TIMEOUT_MS = 10_000;

/** Response bodies longer than this are cut in the --verbose trace. */
const TRACE_BODY_LIMIT = 2_000;

let trace: ((line: string) => void) | undefined;

/** `--verbose`: every request and response goes to this writer, with credentials redacted. */
export function configureHttpTrace(writer: ((line: string) => void) | undefined): void {
    trace = writer;
}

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
    const method: string = options.method ?? (body === undefined && options.multipart === undefined ? 'GET' : 'POST');
    const timeoutMs: number = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    rememberSentCredentials(headers, options);
    traceRequest(method, url, headers, options);
    const started: number = Date.now();
    const timeout: AbortSignal = AbortSignal.timeout(timeoutMs);
    try {
        const response: Response = await fetch(url, {
            method,
            headers,
            body: options.multipart ?? body,
            redirect: 'manual',
            signal: options.signal ? AbortSignal.any([timeout, options.signal]) : timeout
        });
        const parsed: HttpResponse = { status: response.status, body: await parseBody(response) };
        rememberReceivedCredentials(parsed.body);
        traceResponse(parsed, Date.now() - started);
        return parsed;
    } catch (error) {
        trace?.(`<- ${(error as Error)?.name ?? 'erro'} após ${Date.now() - started} ms`);
        const origin: string = new URL(url).origin;
        if (options.signal?.aborted) throw new CliError('Interrompido.', ExitCode.Interrupted);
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

function traceRequest(method: string, url: string, headers: Record<string, string>, options: RequestOptions): void {
    if (!trace) return;
    trace(`-> ${method} ${redactUrl(url)}`);
    trace(`   headers: ${JSON.stringify(redactHeaders(headers))}`);
    if (options.json !== undefined) trace(`   body: ${JSON.stringify(redactValue(options.json))}`);
    if (options.form !== undefined) trace(`   body: ${JSON.stringify(redactValue(options.form))}`);
    if (options.multipart !== undefined) trace(`   body: multipart ${describeMultipart(options.multipart)}`);
}

function traceResponse(response: HttpResponse, elapsedMs: number): void {
    if (!trace) return;
    trace(`<- ${response.status} em ${elapsedMs} ms`);
    if (response.body === undefined) return;
    const text: string = JSON.stringify(redactValue(response.body));
    trace(`   body: ${text.length > TRACE_BODY_LIMIT ? `${text.slice(0, TRACE_BODY_LIMIT)}... (${text.length} caracteres)` : text}`);
}

/** File parts show name and size; text parts show only their name. */
function describeMultipart(form: FormData): string {
    const parts: string[] = [];
    form.forEach((value: unknown, key: string) => {
        const file: { name?: string; size?: number } = value as { name?: string; size?: number };
        parts.push(typeof value === 'string' ? key : `${key}=${file.name ?? '?'} (${file.size ?? 0} bytes)`);
    });
    return parts.join(', ');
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
