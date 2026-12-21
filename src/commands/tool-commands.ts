import { Command } from 'commander';
import { ToolManifestItem } from '../api/mcp-client.js';
import { flagsForSchema, SchemaFlag } from '../manifest/schema-flags.js';
import { buildArguments } from './arguments.js';

export type ToolRunner = (tool: ToolManifestItem, args: Record<string, unknown>, yes: boolean) => Promise<void>;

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
export function attachToolCommands(program: Command, tools: ToolManifestItem[], runTool: ToolRunner): void {
    const created: Set<Command> = new Set();
    for (const tool of tools) {
        const segments: string[] = (tool.cliPath ?? '').split('.').filter((segment: string) => segment.length > 0);
        if (segments.length === 0) continue;
        const parent: Command | undefined = ensureGroups(program, segments.slice(0, -1), created);
        const leaf: string = segments[segments.length - 1] as string;
        if (!parent || findChild(parent, leaf)) continue;
        addLeaf(parent, leaf, tool, runTool);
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

function addLeaf(parent: Command, name: string, tool: ToolManifestItem, runTool: ToolRunner): void {
    const flags: SchemaFlag[] = flagsForSchema(tool.inputSchema);
    const command: Command = parent
        .command(name)
        .summary(`${firstSentence(tool.description)} [${tool.effect}]`)
        .description(`${tool.description}\n\nTool: ${tool.name} · efeito: ${tool.effect}`)
        .option('--input <arquivo>', 'objeto JSON com os argumentos (use - para stdin)')
        .option('--arg <chave=valor>', 'argumento avulso; repita para vários', collect, [])
        .option('--yes', 'confirma ações live/irreversible sem perguntar');
    flags.forEach((flag: SchemaFlag) => command.addOption(flag.option));
    command.action(async (options: LeafOptions) => {
        const args: Record<string, unknown> = await buildArguments(options.input, options.arg);
        flags.forEach((flag: SchemaFlag) => {
            if (options[flag.attribute] !== undefined) args[flag.property] = options[flag.attribute];
        });
        await runTool(tool, args, options.yes === true);
    });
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
