import { Argument, Command, CommanderError, InvalidArgumentError, Option } from 'commander';
import { agentSetupCommand, AgentName, AGENTS, AgentSetupOptions } from './commands/agent-setup.js';
import { loginCommand, logoutCommand, whoamiCommand } from './commands/auth.js';
import { buildContext, CommandContext, GlobalOptions } from './commands/context.js';
import { companyListCommand, companyUseCommand } from './commands/company.js';
import { GET_TASK, watchOptions } from './commands/follow.js';
import { importsUploadCommand } from './commands/imports.js';
import { DEFAULT_SKILLS_DIR, skillsInstallCommand } from './commands/skills.js';
import { attachToolCommands, collect, pathIsKnown, ToolExtras } from './commands/tool-commands.js';
import { callCommand, runToolCommand, schemaCommand, toolsListCommand } from './commands/tools.js';
import { configureHttpTrace } from './api/http.js';
import { ToolManifestItem } from './api/mcp-client.js';
import { ENVIRONMENTS } from './config/environments.js';
import { CLI_VERSION } from './config/version.js';
import { CliError, ExitCode } from './output/exit-codes.js';
import { resolveJsonMode } from './output/output.js';
import { redactErrorDetails, redactText } from './output/redact.js';

/** Commands that never need the catalog: they run without touching the network before their own action. */
const FIXED_PATHS: readonly string[][] = [
    ['login'],
    ['logout'],
    ['whoami'],
    ['schema'],
    ['call'],
    ['tools', 'list'],
    ['company', 'list'],
    ['company', 'use'],
    ['imports', 'upload'],
    // Local groups, with no catalog domain of the same name: their help works without a session.
    ['agent'],
    ['skills']
];

const COMMANDER_ERROR_PREFIX = /^error: /;
const COMMANDER_INFORMATIVE_CODES: readonly string[] = ['commander.helpDisplayed', 'commander.version', 'commander.help'];

/** Options this CLI adds to known tools on top of their schema. */
const TOOL_EXTRAS: ToolExtras = { [GET_TASK]: watchOptions };

export async function run(argv: string[]): Promise<number> {
    const program: Command = buildProgram();
    const typed: TypedCommand = scanArgs(argv.slice(2));
    configureHttpTrace(typed.options.verbose ? traceToStderr : undefined);
    try {
        await loadToolCommands(program, typed);
        await program.parseAsync(argv);
        return ExitCode.Ok;
    } catch (error) {
        return reportError(error, { ...typed.options, ...program.opts<GlobalOptions>() });
    }
}

function traceToStderr(line: string): void {
    process.stderr.write(`${line}\n`);
}

interface TypedCommand {
    words: string[];
    options: GlobalOptions;
}

/**
 * The tree under the fixed commands comes from the catalog (`cliPath`). The catalog is read only when the words typed
 * need it; help without a command uses whatever is cached, without network. A path the cache does not know triggers one
 * refetch, so a tool published on the server becomes a command without a new release.
 */
async function loadToolCommands(program: Command, typed: TypedCommand): Promise<void> {
    const words: string[] = typed.words[0] === 'help' ? typed.words.slice(1) : typed.words;
    if (FIXED_PATHS.some((path: string[]) => path.every((word: string, index: number) => words[index] === word))) return;
    const ctx: CommandContext = buildContext(typed.options);
    const runTool = async (
        tool: ToolManifestItem,
        args: Record<string, unknown>,
        yes: boolean,
        extra: Record<string, unknown>
    ): Promise<void> => runToolCommand(buildContext(program.opts<GlobalOptions>()), tool, args, yes, extra);
    if (words.length === 0) {
        attachToolCommands(program, (await ctx.manifest.cachedTools()) ?? [], runTool, TOOL_EXTRAS);
        return;
    }
    let tools: ToolManifestItem[] = await ctx.manifest.tools();
    if (!pathIsKnown(tools, words)) tools = await ctx.manifest.tools({ refresh: true });
    attachToolCommands(program, tools, runTool, TOOL_EXTRAS);
}

/**
 * Leading command words (until the first option of the command itself) and the global options wherever they are, before
 * `--`: they decide the environment, the catalog lookup and the HTTP trace before commander parses anything.
 */
function scanArgs(args: string[]): TypedCommand {
    const words: string[] = [];
    const options: GlobalOptions = {};
    let inWords = true;
    for (let index = 0; index < args.length; index += 1) {
        const arg: string = args[index] as string;
        if (arg === '--') break;
        if (arg === '--json') options.json = true;
        else if (arg === '--quiet') options.quiet = true;
        else if (arg === '--verbose') options.verbose = true;
        else if (arg === '--env' || arg === '--fields') options[arg === '--env' ? 'env' : 'fields'] = args[++index];
        else if (arg.startsWith('--env=')) options.env = arg.slice('--env='.length);
        else if (arg.startsWith('--fields=')) options.fields = arg.slice('--fields='.length);
        else if (arg.startsWith('-')) inWords = words.length === 0;
        else if (inWords) words.push(arg);
    }
    return { words, options };
}

function buildProgram(): Command {
    const program: Command = new Command('zoppy')
        .description('CLI oficial da Zoppy')
        .version(CLI_VERSION)
        .option('--json', 'saída JSON (padrão quando a saída não é um terminal)')
        .addOption(new Option('--env <env>', 'ambiente da sessão').choices([...ENVIRONMENTS]))
        .option('--fields <a,b.c>', 'só esses campos dos dados na saída (caminhos com ponto; numa lista, vale para cada item)')
        .option('--quiet', 'sem progresso no stderr (erros continuam saindo)')
        .option('--verbose', 'mostra as requisições HTTP no stderr, com tokens e tickets mascarados')
        .exitOverride()
        .configureOutput({ outputError: () => undefined });

    const ctx = (): CommandContext => buildContext(program.opts<GlobalOptions>());

    program
        .command('login')
        .description('Conecta a CLI à sua conta Zoppy (OAuth com PKCE no navegador)')
        .action(async () => loginCommand(ctx(), program.opts<GlobalOptions>().env));
    program
        .command('logout')
        .description('Encerra a sessão e revoga o acesso no servidor')
        .action(async () => logoutCommand(ctx()));
    program
        .command('whoami')
        .description('Mostra o usuário, a empresa ativa e os escopos da sessão')
        .action(async () => whoamiCommand(ctx()));

    const tools: Command = program.command('tools').description('Catálogo de tools da sua sessão');
    tools
        .command('list')
        .description('Lista as tools disponíveis')
        .option('--domain <domain>', 'filtra por domínio')
        .option('--refresh', 'ignora o cache e busca o catálogo no servidor')
        .action(async (options: { domain?: string; refresh?: boolean }) => toolsListCommand(ctx(), options));

    program
        .command('schema <tool>')
        .description('Mostra o JSON Schema, o efeito e o cliPath de uma tool')
        .action(async (name: string) => schemaCommand(ctx(), name));

    program
        .command('call <tool>')
        .description('Chama qualquer tool do catálogo')
        .option('--input <arquivo>', 'objeto JSON com os argumentos (use - para stdin)')
        .option('--arg <chave=valor>', 'argumento avulso; repita para vários', collect, [])
        .option('--yes', 'confirma ações live/irreversible sem perguntar')
        .action(async (name: string, options: { input?: string; arg: string[]; yes?: boolean }) => callCommand(ctx(), name, options));

    const company: Command = program.command('company').description('Empresa ativa da sessão (operador Zoppy, persona GLOBAL)');
    company
        .command('list')
        .description('Lista as empresas que você pode assumir')
        .option('--search <texto>', 'filtra pelo nome')
        .option('--page <n>', 'página', (value: string) => positiveInteger(value))
        .action(async (options: { search?: string; page?: number }) => companyListCommand(ctx(), options));
    company
        .command('use <companyId>')
        .description('Assume uma empresa; os comandos passam a operar nela')
        .option('--yes', 'confirma sem perguntar (obrigatório fora de um terminal)')
        .action(async (companyId: string, options: { yes?: boolean }) => companyUseCommand(ctx(), companyId, options));

    const imports: Command = program.command('imports').description('Importação de planilhas (clientes, pedidos)');
    imports
        .command('upload <arquivo>')
        .description('Envia uma planilha CSV ou XLSX e devolve o mapeamento de colunas para revisar (com o ID do rascunho)')
        .action(async (path: string) => importsUploadCommand(ctx(), path));

    program
        .command('agent')
        .description('Conecta agentes de IA (Claude Code, Cursor, Codex, VS Code, Claude Desktop) ao MCP da Zoppy')
        .command('setup')
        .description('Configura o servidor MCP remoto da Zoppy no agente, com cópia do arquivo antes de alterar')
        .addArgument(new Argument('<agente>', 'agente a configurar').choices([...AGENTS]))
        .option('--url <url>', 'endereço do MCP (padrão: o do ambiente da sessão)')
        .option('--config <arquivo>', 'arquivo de configuração do agente, se não estiver no lugar padrão')
        .action(async (agent: AgentName, options: AgentSetupOptions) => agentSetupCommand(ctx(), agent, options));

    program
        .command('skills')
        .description('Roteiros curados da Zoppy como skills para agentes')
        .command('install')
        .description('Grava um SKILL.md por roteiro da Zoppy (list_recipes + load_recipe) no diretório alvo')
        .option('--target <dir>', 'diretório das skills', DEFAULT_SKILLS_DIR)
        .action(async (options: { target?: string }) => skillsInstallCommand(ctx(), options));

    return program;
}

function positiveInteger(value: string): number {
    const parsed: number = Number(value);
    if (!Number.isInteger(parsed) || parsed < 1) throw new InvalidArgumentError('esperado um inteiro positivo.');
    return parsed;
}

function reportError(error: unknown, options: GlobalOptions): number {
    if (error instanceof CommanderError && COMMANDER_INFORMATIVE_CODES.includes(error.code)) return ExitCode.Ok;
    const cliError: CliError = toCliError(error);
    const message: string = redactText(cliError.message);
    if (resolveJsonMode(options.json)) {
        process.stderr.write(
            `${JSON.stringify({ error: { message, exitCode: cliError.exitCode, details: redactErrorDetails(cliError.details) } })}\n`
        );
    } else {
        process.stderr.write(`Erro: ${message}\n`);
    }
    return cliError.exitCode;
}

function toCliError(error: unknown): CliError {
    if (error instanceof CliError) return error;
    if (error instanceof CommanderError) return new CliError(error.message.replace(COMMANDER_ERROR_PREFIX, ''), ExitCode.InvalidArgument);
    return new CliError(error instanceof Error ? error.message : String(error), ExitCode.Generic);
}
