import { ToolCallResult, ToolManifestItem } from '../api/mcp-client.js';
import { CliError, ExitCode } from '../output/exit-codes.js';
import { printData, renderTable } from '../output/output.js';
import { CommandContext } from './context.js';
import { invokeTool } from './invoke.js';

const LIST_COMPANIES = 'list_my_companies';
const ASSUME_COMPANY = 'assume_company';

interface Company {
    id: string;
    name: string;
}

export async function companyListCommand(ctx: CommandContext, options: { search?: string; page?: number }): Promise<void> {
    const tool: ToolManifestItem = await operatorTool(ctx, LIST_COMPANIES);
    const args: Record<string, unknown> = {
        ...(options.search ? { searchText: options.search } : {}),
        ...(options.page ? { page: options.page } : {})
    };
    const result: ToolCallResult = await invokeTool(ctx, tool, args, false);
    const companies: Company[] = ((result.data as { data?: Company[] } | null)?.data ?? []) as Company[];
    const activeId: string | undefined = result.activeCompany?.id;
    printData({ ...(result.data as object), activeCompany: result.activeCompany }, ctx.output, () =>
        renderTable(
            companies.map((company: Company) => ({ active: company.id === activeId ? '*' : '', id: company.id, name: company.name })),
            [
                { key: 'active', title: '' },
                { key: 'id', title: 'ID' },
                { key: 'name', title: 'NOME' }
            ]
        )
    );
}

/** Same effect policy as any live tool: asks in the terminal, needs --yes outside it. The catalog is refetched for the new company. */
export async function companyUseCommand(ctx: CommandContext, companyId: string, options: { yes?: boolean }): Promise<void> {
    const tool: ToolManifestItem = await operatorTool(ctx, ASSUME_COMPANY);
    const result: ToolCallResult = await invokeTool(ctx, tool, { companyId }, options.yes === true);
    await ctx.manifest.invalidate();
    const company: Company = result.data as Company;
    printData({ activeCompany: company }, ctx.output, () => `Empresa ativa: ${company.name} (${company.id}).`);
}

async function operatorTool(ctx: CommandContext, name: string): Promise<ToolManifestItem> {
    const tool: ToolManifestItem | undefined = await ctx.manifest.lookup((item: ToolManifestItem) => item.name === name);
    if (tool) return tool;
    throw new CliError(
        'Trocar de empresa é só para operador Zoppy (persona GLOBAL). Esta sessão fica na empresa escolhida no login.',
        ExitCode.Forbidden
    );
}
