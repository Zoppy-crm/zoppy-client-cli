import {
    ConfirmationRequiredError,
    InvalidToolResultError,
    isConfirmedEffect,
    ToolCallResult,
    ToolManifestItem
} from '../api/mcp-client.js';
import { ActiveCompany } from '../manifest/manifest-service.js';
import { CliError, ExitCode } from '../output/exit-codes.js';
import { printProgress } from '../output/output.js';
import { ConfirmIo, confirmChallenge, confirmEffect, terminalIo } from './confirm.js';
import { CommandContext } from './context.js';
import { pendingWrite, uncertainWrite } from './pending.js';

const TOOL_NOT_FOUND = 'MCP_TOOL_NOT_FOUND';

export const ASSUME_COMPANY = 'assume_company';

interface LocalConsent {
    confirmed: boolean;
    company: ActiveCompany | null | undefined;
}

export async function invokeTool(
    ctx: CommandContext,
    tool: ToolManifestItem,
    args: Record<string, unknown>,
    yes: boolean,
    io: ConfirmIo = terminalIo(),
    signal?: AbortSignal
): Promise<ToolCallResult> {
    const local: LocalConsent = await confirmLocally(ctx, tool, yes, io);
    const beforeForget: ActiveCompany | null | undefined =
        local.confirmed && tool.name === ASSUME_COMPANY ? await ctx.manifest.activeCompany() : undefined;
    let required: ConfirmationRequiredError;
    try {
        return await observed(ctx, tool, () => ctx.mcp.callTool(tool.name, args, undefined, signal));
    } catch (error) {
        if (!(error instanceof ConfirmationRequiredError)) throw error;
        required = error;
    }
    const afterCall: ActiveCompany | null | undefined = await ctx.manifest.activeCompany();
    const company: ActiveCompany | null | undefined = afterCall !== undefined ? afterCall : beforeForget;
    if (yes) printProgress(`Confirmado com --yes: ${required.challenge.summary ?? tool.name}`, ctx.output);
    else if (coversCompany(local, company)) printProgress(`Confirmado: ${required.challenge.summary ?? tool.name}`, ctx.output);
    else await confirmChallenge(tool, required.challenge, io, company);
    try {
        return await observed(ctx, tool, () => ctx.mcp.callTool(tool.name, args, required.challenge.confirmationId, signal));
    } catch (error) {
        if (!(error instanceof ConfirmationRequiredError)) throw error;
        const { summary, impact, effect } = error.challenge;
        throw new CliError(
            'O alvo mudou depois da confirmação e nada foi alterado. Releia o estado atual e repita o comando.',
            ExitCode.Conflict,
            { summary, impact, effect }
        );
    }
}

async function confirmLocally(ctx: CommandContext, tool: ToolManifestItem, yes: boolean, io: ConfirmIo): Promise<LocalConsent> {
    if (await serverAsks(ctx, tool, yes)) return { confirmed: false, company: undefined };
    const company: ActiveCompany | null | undefined = await ctx.manifest.activeCompany();
    return { confirmed: await confirmEffect(tool, yes, io, company), company };
}

function coversCompany(local: LocalConsent, current: ActiveCompany | null | undefined): boolean {
    if (!local.confirmed || local.company === undefined || current === undefined) return false;
    return (local.company?.id ?? null) === (current?.id ?? null);
}

async function serverAsks(ctx: CommandContext, tool: ToolManifestItem, yes: boolean): Promise<boolean> {
    if (yes || !isConfirmedEffect(tool.effect)) return false;
    return ctx.manifest.confirmsRemotely(tool.name);
}

async function observed(ctx: CommandContext, tool: ToolManifestItem, call: () => Promise<ToolCallResult>): Promise<ToolCallResult> {
    const switching: boolean = tool.name === ASSUME_COMPANY;
    if (switching) await ctx.manifest.forgetCurrent();
    try {
        const result: ToolCallResult = await call();
        if (!switching || !pendingWrite(tool, result)) await ctx.manifest.observeCompany(result.activeCompany ?? null);
        return result;
    } catch (error) {
        if (error instanceof InvalidToolResultError && tool.effect !== 'read') throw uncertainWrite(tool.name);
        if (error instanceof CliError && (error.details as { errorType?: unknown } | undefined)?.errorType === TOOL_NOT_FOUND) {
            await ctx.manifest.invalidate();
        }
        throw error;
    }
}
