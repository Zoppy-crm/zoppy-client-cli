import { Command, CommanderError, Option } from 'commander';
import { loginCommand, logoutCommand, whoamiCommand } from './commands/auth.js';
import { buildContext, CommandContext, GlobalOptions } from './commands/context.js';
import { callCommand, schemaCommand, toolsListCommand } from './commands/tools.js';
import { ENVIRONMENTS } from './config/environments.js';
import { CLI_VERSION } from './config/version.js';
import { CliError, ExitCode } from './output/exit-codes.js';
import { resolveJsonMode } from './output/output.js';

export async function run(argv: string[]): Promise<number> {
    const program: Command = buildProgram();
    try {
        await program.parseAsync(argv);
        return ExitCode.Ok;
    } catch (error) {
        return reportError(error, program.opts<GlobalOptions>());
    }
}

function buildProgram(): Command {
    const program: Command = new Command('zoppy')
        .description('CLI oficial da Zoppy')
        .version(CLI_VERSION)
        .option('--json', 'saída JSON (padrão quando a saída não é um terminal)')
        .addOption(new Option('--env <env>', 'ambiente da sessão').choices([...ENVIRONMENTS]))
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
        .action(async (options: { domain?: string }) => toolsListCommand(ctx(), options.domain));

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

    return program;
}

function collect(value: string, previous: string[]): string[] {
    return [...previous, value];
}

function reportError(error: unknown, options: GlobalOptions): number {
    if (error instanceof CommanderError) {
        if (error.code === 'commander.helpDisplayed' || error.code === 'commander.version' || error.code === 'commander.help')
            return ExitCode.Ok;
        process.stderr.write(`${error.message}\n`);
        return ExitCode.InvalidArgument;
    }
    const cliError: CliError =
        error instanceof CliError ? error : new CliError(error instanceof Error ? error.message : String(error), ExitCode.Generic);
    if (resolveJsonMode(options.json)) {
        process.stderr.write(
            `${JSON.stringify({ error: { message: cliError.message, exitCode: cliError.exitCode, details: cliError.details } })}\n`
        );
    } else {
        process.stderr.write(`Erro: ${cliError.message}\n`);
    }
    return cliError.exitCode;
}
