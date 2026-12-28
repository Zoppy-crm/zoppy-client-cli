import { ToolCallResult, ToolManifestItem } from '../api/mcp-client.js';
import { CliError } from '../output/exit-codes.js';
import { toTerminalJson } from '../output/json.js';
import { printData, printInfo, renderTable, renderValue } from '../output/output.js';
import { buildArguments } from './arguments.js';
import { CommandContext } from './context.js';
import { followPoll, GET_TASK, operationFailure, POLL, pollNow, stoppedWithResult, taskFailure, watchTask } from './follow.js';
import { invokeTool } from './invoke.js';
import { pendingWrite } from './pending.js';

export async function toolsListCommand(ctx: CommandContext, options: { domain?: string; refresh?: boolean }): Promise<void> {
    const domain: string | undefined = options.domain;
    const tools: ToolManifestItem[] = (await ctx.manifest.tools({ refresh: options.refresh === true })).filter(
        (tool: ToolManifestItem) => !domain || tool.domain === domain
    );
    const view: Array<Pick<ToolManifestItem, 'name' | 'domain' | 'cliPath' | 'effect' | 'description'>> = tools.map(
        (tool: ToolManifestItem) => ({
            name: tool.name,
            domain: tool.domain,
            cliPath: tool.cliPath,
            effect: tool.effect,
            description: tool.description
        })
    );
    printData(view, ctx.output, () =>
        renderTable(
            tools.map((tool: ToolManifestItem) => ({ name: tool.name, domain: tool.domain, effect: tool.effect, cliPath: tool.cliPath })),
            [
                { key: 'name', title: 'TOOL' },
                { key: 'domain', title: 'DOMÍNIO' },
                { key: 'effect', title: 'EFEITO' },
                { key: 'cliPath', title: 'CLI PATH' }
            ]
        )
    );
}

export async function schemaCommand(ctx: CommandContext, name: string): Promise<void> {
    const tool: ToolManifestItem = await ctx.manifest.find(name);
    const view: Record<string, unknown> = {
        name: tool.name,
        domain: tool.domain,
        cliPath: tool.cliPath,
        effect: tool.effect,
        description: tool.description,
        inputSchema: tool.inputSchema
    };
    printData(view, ctx.output, () =>
        [`${tool.name} (${tool.effect}) · ${tool.cliPath}`, tool.description, '', toTerminalJson(tool.inputSchema, 2)].join('\n')
    );
}

export async function callCommand(
    ctx: CommandContext,
    name: string,
    options: { input?: string; arg: string[]; yes?: boolean }
): Promise<void> {
    const tool: ToolManifestItem = await ctx.manifest.find(name);
    const args: Record<string, unknown> = await buildArguments(options.input, options.arg);
    await runToolCommand(ctx, tool, args, options.yes === true);
}

export async function runToolCommand(
    ctx: CommandContext,
    tool: ToolManifestItem,
    args: Record<string, unknown>,
    yes: boolean,
    extra: Record<string, unknown> = {}
): Promise<void> {
    if (tool.name === GET_TASK && extra.watch === true) {
        const { result, task, stopped } = await watchTask(ctx, tool, args, Number(extra.interval));
        printResult(ctx, result);
        const failure: Error | undefined = stopped ? stoppedWithResult() : taskFailure(task);
        if (failure) throw failure;
        return;
    }
    const { result, stopped } = tool.name === POLL ? await pollNow(ctx, args) : await callAndFollow(ctx, tool, args, yes);
    printResult(ctx, result);
    const failure: CliError | undefined = stopped ? stoppedWithResult() : operationFailure(result);
    if (failure) throw failure;
}

async function callAndFollow(
    ctx: CommandContext,
    tool: ToolManifestItem,
    args: Record<string, unknown>,
    yes: boolean
): Promise<{ result: ToolCallResult; stopped: boolean }> {
    const first: ToolCallResult = await invokeTool(ctx, tool, args, yes);
    stopIfPending(ctx, tool, first);
    return followPoll(ctx, first);
}

export function stopIfPending(ctx: CommandContext, tool: ToolManifestItem, result: ToolCallResult): void {
    const pending: CliError | undefined = pendingWrite(tool, result);
    if (!pending) return;
    printResult(ctx, result);
    throw pending;
}

export function printResult(ctx: CommandContext, result: ToolCallResult): void {
    const fields: string[] | undefined = ctx.output.fields;
    if (fields && result.data === undefined) {
        printInfo(`Aviso: a resposta veio sem dados; não há o que mostrar de --fields (${fields.join(', ')}).`);
    }
    printData(fields ? result.data : result, ctx.output, () => renderValue(result.data));
}
