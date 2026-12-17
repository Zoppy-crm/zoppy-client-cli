import { ConfirmationRequiredError, ToolCallResult, ToolManifestItem } from '../api/mcp-client.js';
import { CliError, ExitCode } from '../output/exit-codes.js';
import { ConfirmIo, confirmChallenge, confirmEffect, terminalIo } from './confirm.js';
import { CommandContext } from './context.js';

const TOOL_NOT_FOUND = 'MCP_TOOL_NOT_FOUND';

/**
 * Every tool execution goes through here (`call`, the commands generated from cliPath, `company use`).
 * Static effect gate first, then the server's own confirmation when it asks for one: answered once by the user
 * (or by --yes), the confirmationId goes back on the same call without the user ever handling it.
 */
export async function invokeTool(
    ctx: CommandContext,
    tool: ToolManifestItem,
    args: Record<string, unknown>,
    yes: boolean,
    io: ConfirmIo = terminalIo()
): Promise<ToolCallResult> {
    const consented: boolean = await confirmEffect(tool, yes, io);
    let required: ConfirmationRequiredError;
    try {
        return await observed(ctx, () => ctx.mcp.callTool(tool.name, args));
    } catch (error) {
        if (!(error instanceof ConfirmationRequiredError)) throw error;
        required = error;
    }
    if (!consented) await confirmChallenge(tool, required.challenge, io);
    try {
        return await observed(ctx, () => ctx.mcp.callTool(tool.name, args, required.challenge.confirmationId));
    } catch (error) {
        if (!(error instanceof ConfirmationRequiredError)) throw error;
        throw new CliError(
            'O alvo mudou depois da confirmação e nada foi alterado. Releia o estado atual e repita o comando.',
            ExitCode.Conflict,
            error.details
        );
    }
}

/** Keeps the manifest cache honest: a different active company or a tool the server no longer knows drops it. */
async function observed(ctx: CommandContext, call: () => Promise<ToolCallResult>): Promise<ToolCallResult> {
    try {
        const result: ToolCallResult = await call();
        await ctx.manifest.observeCompany(result.activeCompany?.id ?? null);
        return result;
    } catch (error) {
        if (error instanceof CliError && (error.details as { errorType?: unknown } | undefined)?.errorType === TOOL_NOT_FOUND) {
            await ctx.manifest.invalidate();
        }
        throw error;
    }
}
