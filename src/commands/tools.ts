import { ToolCallResult, ToolManifestItem } from '../api/mcp-client.js';
import { CliError, ExitCode } from '../output/exit-codes.js';
import { printData, renderTable, renderValue } from '../output/output.js';
import { buildArguments } from './arguments.js';
import { confirmEffect } from './confirm.js';
import { CommandContext } from './context.js';

export async function toolsListCommand(ctx: CommandContext, domain: string | undefined): Promise<void> {
    const tools: ToolManifestItem[] = (await ctx.mcp.listTools()).filter((tool: ToolManifestItem) => !domain || tool.domain === domain);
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
    const tool: ToolManifestItem = findTool(await ctx.mcp.listTools(), name);
    const view: Record<string, unknown> = {
        name: tool.name,
        domain: tool.domain,
        cliPath: tool.cliPath,
        effect: tool.effect,
        description: tool.description,
        inputSchema: tool.inputSchema
    };
    printData(view, ctx.output, () =>
        [`${tool.name} (${tool.effect}) · ${tool.cliPath}`, tool.description, '', JSON.stringify(tool.inputSchema, null, 2)].join('\n')
    );
}

export async function callCommand(
    ctx: CommandContext,
    name: string,
    options: { input?: string; arg: string[]; yes?: boolean }
): Promise<void> {
    const args: Record<string, unknown> = await buildArguments(options.input, options.arg);
    const tools: ToolManifestItem[] = await ctx.mcp.listTools();
    await confirmEffect(
        tools.find((tool: ToolManifestItem) => tool.name === name),
        options.yes === true
    );
    const result: ToolCallResult = await ctx.mcp.callTool(name, args);
    printData(result, ctx.output, () => renderValue(result.data));
}

function findTool(tools: ToolManifestItem[], name: string): ToolManifestItem {
    const tool: ToolManifestItem | undefined = tools.find((item: ToolManifestItem) => item.name === name);
    if (!tool)
        throw new CliError(
            `Tool "${name}" não existe ou não está disponível para esta sessão. Veja "zoppy tools list".`,
            ExitCode.NotFound
        );
    return tool;
}
