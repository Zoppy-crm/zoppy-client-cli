import { ConfirmationRequiredError, ToolCallResult, ToolManifestItem } from '../api/mcp-client.js';
import { ActiveCompany } from '../manifest/manifest-service.js';
import { CliError, ExitCode } from '../output/exit-codes.js';
import { printProgress } from '../output/output.js';
import { ConfirmIo, confirmChallenge, confirmEffect, terminalIo } from './confirm.js';
import { CommandContext } from './context.js';

const TOOL_NOT_FOUND = 'MCP_TOOL_NOT_FOUND';

/** Switching company changes the catalog, whichever command did it (`company use`, the generated command, `call`). */
export const ASSUME_COMPANY = 'assume_company';

/**
 * Every tool execution goes through here (`call`, the commands generated from cliPath, `company use`).
 * Static effect gate first, then the server's own confirmation when it asks for one. In the terminal the server's summary
 * and impact are shown and asked about before the call is repeated with the confirmationId; with --yes they go to stderr
 * and the call completes. The user never handles the confirmationId. `signal` aborts the request in flight (Ctrl+C).
 */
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

/** Keeps the manifest cache honest: a company switch, a different active company or a tool the server no longer knows drops it. */
async function observed(ctx: CommandContext, tool: ToolManifestItem, call: () => Promise<ToolCallResult>): Promise<ToolCallResult> {
    try {
        const result: ToolCallResult = await call();
        if (tool.name === ASSUME_COMPANY) await ctx.manifest.invalidate();
        await ctx.manifest.observeCompany(result.activeCompany ?? null);
        return result;
    } catch (error) {
        if (error instanceof CliError && (error.details as { errorType?: unknown } | undefined)?.errorType === TOOL_NOT_FOUND) {
            await ctx.manifest.invalidate();
        }
        throw error;
    }
}
