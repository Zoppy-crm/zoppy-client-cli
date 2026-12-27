import { ConfirmationRequiredError, ToolCallResult, ToolManifestItem } from '../api/mcp-client.js';
import { ActiveCompany } from '../manifest/manifest-service.js';
import { CliError, ExitCode } from '../output/exit-codes.js';
import { printProgress } from '../output/output.js';
import { ConfirmIo, confirmChallenge, confirmEffect, terminalIo } from './confirm.js';
import { CommandContext } from './context.js';
import { pendingWrite } from './pending.js';

const TOOL_NOT_FOUND = 'MCP_TOOL_NOT_FOUND';

export const ASSUME_COMPANY = 'assume_company';

export async function invokeTool(
    ctx: CommandContext,
    tool: ToolManifestItem,
    args: Record<string, unknown>,
    yes: boolean,
    io: ConfirmIo = terminalIo(),
    signal?: AbortSignal
): Promise<ToolCallResult> {
    const company: ActiveCompany | null | undefined = await ctx.manifest.activeCompany();
    await confirmEffect(tool, yes, io, company);
    let required: ConfirmationRequiredError;
    try {
        return await observed(ctx, tool, () => ctx.mcp.callTool(tool.name, args, undefined, signal));
    } catch (error) {
        if (!(error instanceof ConfirmationRequiredError)) throw error;
        required = error;
    }
    if (yes) printProgress(`Confirmado com --yes: ${required.challenge.summary ?? tool.name}`, ctx.output);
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

async function observed(ctx: CommandContext, tool: ToolManifestItem, call: () => Promise<ToolCallResult>): Promise<ToolCallResult> {
    try {
        const result: ToolCallResult = await call();
        if (tool.name === ASSUME_COMPANY && pendingWrite(tool, result)) {
            await ctx.manifest.forgetCurrent();
            return result;
        }
        if (tool.name === ASSUME_COMPANY) await ctx.manifest.invalidate();
        await ctx.manifest.observeCompany(result.activeCompany ?? null);
        return result;
    } catch (error) {
        if (tool.name === ASSUME_COMPANY && isUncertain(error)) await ctx.manifest.forgetCurrent();
        if (error instanceof CliError && (error.details as { errorType?: unknown } | undefined)?.errorType === TOOL_NOT_FOUND) {
            await ctx.manifest.invalidate();
        }
        throw error;
    }
}

function isUncertain(error: unknown): boolean {
    return error instanceof CliError && (error.exitCode === ExitCode.Transient || error.exitCode === ExitCode.Interrupted);
}
