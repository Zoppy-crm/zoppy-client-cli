import { Command, Option } from 'commander';
import { ToolManifestItem } from '../api/mcp-client.js';
import { flagsForSchema, SchemaFlag } from '../manifest/schema-flags.js';
import { CliError, ExitCode } from '../output/exit-codes.js';
import { buildArguments } from './arguments.js';

/** `extra` carries the values of the options a ToolExtras entry added to that tool's command (e.g. `--watch`). */
export type ToolRunner = (
    tool: ToolManifestItem,
    args: Record<string, unknown>,
    yes: boolean,
    extra: Record<string, unknown>
) => Promise<void>;

/** Options this CLI adds on top of the schema for a known tool, by tool name (`get_task` gains `--watch`). */
export type ToolExtras = Record<string, () => Option[]>;

interface LeafOptions {
    input?: string;
    arg: string[];
    yes?: boolean;
    [attribute: string]: unknown;
}

/**
 * Turns each tool's cliPath into a command (`segments.create` → `zoppy segments create`), with flags from its input
 * schema. Groups that already exist (`tools`) gain the new leaves; a path already taken by a fixed command keeps it.
 */
export function attachToolCommands(program: Command, tools: ToolManifestItem[], runTool: ToolRunner, extras: ToolExtras = {}): void {
    const created: Set<Command> = new Set();
    for (const tool of tools) {
        const segments: string[] = (tool.cliPath ?? '').split('.').filter((segment: string) => segment.length > 0);
        if (segments.length === 0) continue;
        const parent: Command | undefined = ensureGroups(program, segments.slice(0, -1), created);
        const leaf: string = segments[segments.length - 1] as string;
        if (!parent || findChild(parent, leaf)) continue;
        addLeaf(parent, leaf, tool, runTool, extras[tool.name]?.() ?? []);
    }
    created.forEach((group: Command) => group.description(group.commands.map((command: Command) => command.name()).join(', ')));
}

/** True when the words typed can only be answered by a manifest that knows them (a tool path or a group of them). */
export function pathIsKnown(tools: ToolManifestItem[], words: string[]): boolean {
    const typed: string = words.join('.');
    return tools.some((tool: ToolManifestItem) => {
        const path: string = tool.cliPath ?? '';
        return path === typed || path.startsWith(`${typed}.`) || typed.startsWith(`${path}.`);
    });
}

function ensureGroups(program: Command, groups: string[], created: Set<Command>): Command | undefined {
    let node: Command = program;
    for (const name of groups) {
        const existing: Command | undefined = findChild(node, name);
        if (existing && !hasSubcommands(existing)) return undefined;
        if (!existing) created.add((node = node.command(name)));
        else node = existing;
    }
    return node;
}

function addLeaf(parent: Command, name: string, tool: ToolManifestItem, runTool: ToolRunner, extraOptions: Option[]): void {
    const flags: SchemaFlag[] = flagsForSchema(tool.inputSchema);
    const positional: SchemaFlag | undefined = positionalFlag(tool, flags);
    const command: Command = parent
        .command(name)
        .summary(`${firstSentence(tool.description)} [${tool.effect}]`)
        .description(`${tool.description}\n\nTool: ${tool.name} · efeito: ${tool.effect}`)
        .option('--input <arquivo>', 'objeto JSON com os argumentos (use - para stdin)')
        .option('--arg <chave=valor>', 'argumento avulso; repita para vários', collect, [])
        .option('--yes', 'confirma ações live/irreversible sem perguntar');
    if (positional) command.argument(`[${positional.property}]`, `o mesmo que ${positional.option.long}`);
    flags.forEach((flag: SchemaFlag) => command.addOption(flag.option));
    extraOptions.forEach((option: Option) => command.addOption(option));
    command.action(async () => {
        const options: LeafOptions = command.opts<LeafOptions>();
        const args: Record<string, unknown> = await buildArguments(options.input, options.arg);
        flags.forEach((flag: SchemaFlag) => {
            if (options[flag.attribute] !== undefined) args[flag.property] = options[flag.attribute];
        });
        if (positional) applyPositional(args, positional, command.processedArgs[0] as string | undefined);
        const extra: Record<string, unknown> = Object.fromEntries(
            extraOptions.map((option: Option) => [option.attributeName(), options[option.attributeName()]])
        );
        await runTool(tool, args, options.yes === true, extra);
    });
}

/**
 * A tool whose only required input is one string (`get_task` → taskId) takes it as a positional too:
 * `zoppy tasks get <taskId>`. companyId stays a flag: it is copied from whoami, never the subject of the command.
 */
function positionalFlag(tool: ToolManifestItem, flags: SchemaFlag[]): SchemaFlag | undefined {
    const required: unknown = tool.inputSchema?.required;
    if (!Array.isArray(required) || required.length !== 1) return undefined;
    const property: string = String(required[0]);
    if (property === 'companyId') return undefined;
    const schema: unknown = (tool.inputSchema.properties as Record<string, unknown> | undefined)?.[property];
    if ((schema as { type?: unknown } | undefined)?.type !== 'string') return undefined;
    return flags.find((flag: SchemaFlag) => flag.property === property);
}

function applyPositional(args: Record<string, unknown>, flag: SchemaFlag, value: string | undefined): void {
    if (value === undefined) return;
    if (args[flag.property] !== undefined && args[flag.property] !== value) {
        throw new CliError(
            `${flag.property} veio duas vezes com valores diferentes (posição e ${flag.option.long}).`,
            ExitCode.InvalidArgument
        );
    }
    args[flag.property] = value;
}

function findChild(parent: Command, name: string): Command | undefined {
    return parent.commands.find((command: Command) => command.name() === name || command.aliases().includes(name));
}

function hasSubcommands(command: Command): boolean {
    return command.commands.length > 0;
}

function firstSentence(text: string): string {
    const line: string = (text ?? '').split('\n')[0]?.trim() ?? '';
    const sentence: string = line.split(/(?<=\.)\s/)[0] ?? line;
    return sentence.length > 90 ? `${sentence.slice(0, 87)}...` : sentence;
}

export function collect(value: string, previous: string[]): string[] {
    return [...previous, value];
}
