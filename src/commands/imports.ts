import { readFile, stat } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { failFromResponse, HttpResponse, request } from '../api/http.js';
import { ToolCallResult, ToolManifestItem } from '../api/mcp-client.js';
import { CliError, ExitCode } from '../output/exit-codes.js';
import { printProgress } from '../output/output.js';
import { CommandContext } from './context.js';
import { terminalIo } from './confirm.js';
import { defaultFollowDeps, FollowDeps, interrupted, Interruption } from './follow.js';
import { invokeTool } from './invoke.js';
import { printResult } from './tools.js';

const REQUEST_UPLOAD_URL = 'request_upload_url';
const GET_IMPORT_MAPPING = 'get_import_mapping';
/** A 25 MB sheet over a slow link; the ticket itself lasts longer than this. */
const UPLOAD_TIMEOUT_MS = 300_000;
const MAPPING_PAUSE_MS = 2_000;
/** About a minute of analysis; after that the draft ID is enough to come back with `imports mapping get`. */
const MAX_MAPPING_ROUNDS = 30;

interface UploadTicket {
    uploadUrl: string;
    ticket: string;
    maxBytes?: number;
    acceptedExtensions?: string[];
}

/**
 * `zoppy imports upload <arquivo>`: asks for the single-use ticket (`request_upload_url`), sends the sheet as multipart
 * to the URL it names and waits for the analysis, returning the mapping summary (`get_import_mapping`) with the draft ID.
 * The ticket never reaches stdout or `--verbose`.
 */
export async function importsUploadCommand(ctx: CommandContext, path: string, deps: FollowDeps = defaultFollowDeps): Promise<void> {
    const size: number = await fileSize(path);
    const ticketTool: ToolManifestItem = await ctx.manifest.find(REQUEST_UPLOAD_URL);
    const ticket: UploadTicket = ticketOf(await invokeTool(ctx, ticketTool, {}, false));
    checkFile(path, size, ticket);

    printProgress(`Enviando ${basename(path)} (${size} bytes)...`, ctx.output);
    const form: FormData = new FormData();
    form.append('file', new Blob([await readFile(path)]), basename(path));
    const response: HttpResponse = await request(ticket.uploadUrl, {
        method: 'POST',
        headers: { authorization: `Ticket ${ticket.ticket}` },
        multipart: form,
        timeoutMs: UPLOAD_TIMEOUT_MS
    });
    if (response.status < 200 || response.status >= 300) failFromResponse(response, 'Falha ao enviar a planilha');
    const draftId: unknown = (response.body as { draftId?: unknown } | null)?.draftId;
    if (typeof draftId !== 'string')
        throw new CliError('O servidor não devolveu o ID do rascunho da importação.', ExitCode.Generic, response.body);

    const mappingTool: ToolManifestItem | undefined = await ctx.manifest.lookup(
        (tool: ToolManifestItem) => tool.name === GET_IMPORT_MAPPING
    );
    if (!mappingTool) {
        printResult(ctx, { data: { draftId }, activeCompany: null });
        return;
    }
    const mapping: ToolCallResult = await waitForMapping(ctx, mappingTool, draftId, deps);
    printResult(ctx, mapping);
    if (statusOf(mapping) === 'FAILED') {
        throw new CliError(
            `A análise da planilha falhou (rascunho ${draftId}). Corrija a planilha e envie de novo; detalhes: ${mappingCommand(draftId)}`,
            ExitCode.Generic,
            { draftId, status: 'FAILED' }
        );
    }
}

async function fileSize(path: string): Promise<number> {
    const info = await stat(path).catch(() => undefined);
    if (!info?.isFile()) throw new CliError(`Arquivo não encontrado: ${path}`, ExitCode.InvalidArgument);
    return info.size;
}

function ticketOf(result: ToolCallResult): UploadTicket {
    const data: Partial<UploadTicket> = (result.data ?? {}) as Partial<UploadTicket>;
    if (typeof data.uploadUrl !== 'string' || typeof data.ticket !== 'string') {
        throw new CliError('O servidor não devolveu o endereço de envio da planilha.', ExitCode.Generic);
    }
    return data as UploadTicket;
}

/** Same checks the server does, before spending the single-use ticket on a file it would refuse. */
function checkFile(path: string, size: number, ticket: UploadTicket): void {
    const extension: string = extname(path).slice(1).toLowerCase();
    const accepted: string[] = ticket.acceptedExtensions ?? [];
    if (accepted.length > 0 && !accepted.includes(extension)) {
        throw new CliError(
            `Formato não aceito (.${extension}). Envie: ${accepted.map((item: string) => `.${item}`).join(', ')}.`,
            ExitCode.InvalidArgument
        );
    }
    if (ticket.maxBytes !== undefined && size > ticket.maxBytes) {
        throw new CliError(`Arquivo maior que o limite de ${ticket.maxBytes} bytes.`, ExitCode.InvalidArgument);
    }
}

/**
 * The server analyses the sheet after the upload; the mapping is worth returning only once it leaves ANALYZING.
 * Still analyzing after about a minute is exit 7 and Ctrl+C is exit 130, both with the draft ID and the command to
 * come back: the draft stays on the server either way.
 */
async function waitForMapping(ctx: CommandContext, tool: ToolManifestItem, draftId: string, deps: FollowDeps): Promise<ToolCallResult> {
    const interruption: Interruption = deps.interruption();
    const read = (): Promise<ToolCallResult> =>
        invokeTool(ctx, tool, { draftId }, false, terminalIo(), interruption.abort).catch((error: unknown) => {
            if (interrupted(error, interruption)) throw stoppedWaiting(draftId);
            throw error;
        });
    try {
        let result: ToolCallResult = await read();
        for (let round = 1; statusOf(result) === 'ANALYZING'; round += 1) {
            if (round >= MAX_MAPPING_ROUNDS) {
                throw new CliError(
                    `A planilha ainda está em análise (rascunho ${draftId}). Consulte mais tarde com: ${mappingCommand(draftId)}`,
                    ExitCode.Transient,
                    { draftId, status: 'ANALYZING' }
                );
            }
            printProgress(`Analisando a planilha (rascunho ${draftId})...`, ctx.output);
            await deps.sleep(MAPPING_PAUSE_MS, interruption);
            if (interruption.stopped) throw stoppedWaiting(draftId);
            result = await read();
        }
        return result;
    } finally {
        interruption.dispose();
    }
}

function stoppedWaiting(draftId: string): CliError {
    return new CliError(
        `Parou de esperar a análise; o rascunho ${draftId} continua no servidor. Consulte com: ${mappingCommand(draftId)}`,
        ExitCode.Interrupted,
        { draftId }
    );
}

function mappingCommand(draftId: string): string {
    return `zoppy imports mapping get ${draftId}`;
}

function statusOf(result: ToolCallResult): unknown {
    return (result.data as { status?: unknown } | null)?.status;
}
