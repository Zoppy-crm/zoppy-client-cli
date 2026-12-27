import { ToolCallResult, ToolManifestItem } from '../api/mcp-client.js';
import { CliError, ExitCode } from '../output/exit-codes.js';

export const PROCESSING_STATUS = 'PROCESSING';

export function pendingWrite(tool: ToolManifestItem, result: ToolCallResult): CliError | undefined {
    if (tool.effect === 'read' || result.poll) return undefined;
    const data = result.data as { status?: unknown; message?: unknown; nextStep?: unknown } | null | undefined;
    if (data?.status !== PROCESSING_STATUS) return undefined;
    const nextStep: string = textOf(data.nextStep);
    if (!nextStep) return undefined;
    return new CliError([textOf(data.message), nextStep].filter(Boolean).join(' '), ExitCode.Pending);
}

function textOf(value: unknown): string {
    return typeof value === 'string' ? value.trim() : '';
}
