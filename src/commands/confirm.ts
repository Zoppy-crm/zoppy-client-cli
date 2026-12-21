import { createInterface, Interface } from 'node:readline/promises';
import { ToolManifestItem } from '../api/mcp-client.js';
import { CliError, ExitCode } from '../output/exit-codes.js';

/** Only these run without asking; live, irreversible and any effect this CLI version does not know need consent. */
const UNGATED_EFFECTS: ReadonlySet<string> = new Set(['read', 'draft']);

export interface ConfirmIo {
    interactive: boolean;
    ask(question: string): Promise<string>;
}

/** read/draft run straight away; anything else needs --yes, or a [y/N] answer when a human is at the terminal. */
export async function confirmEffect(tool: ToolManifestItem, yes: boolean, io: ConfirmIo = terminalIo()): Promise<void> {
    if (yes || UNGATED_EFFECTS.has(tool.effect)) return;
    const label: string = effectLabel(tool.effect);
    if (!io.interactive) {
        throw new CliError(`${label}: ${tool.name}. Repita com --yes para confirmar.`, ExitCode.Forbidden);
    }
    const answer: string = await io.ask(`${label}: ${tool.name} — ${tool.description}\nConfirmar execução? [y/N]: `);
    if (!/^(y|yes|s|sim)$/i.test(answer.trim())) throw new CliError('Cancelado.', ExitCode.Forbidden);
}

function effectLabel(effect: string): string {
    if (effect === 'irreversible') return 'Ação irreversível';
    if (effect === 'live') return 'Ação com efeito real';
    return `Ação de efeito desconhecido (${effect})`;
}

function terminalIo(): ConfirmIo {
    return {
        interactive: process.stdin.isTTY === true && process.stderr.isTTY === true,
        ask: async (question: string): Promise<string> => {
            const rl: Interface = createInterface({ input: process.stdin, output: process.stderr });
            try {
                return await rl.question(question);
            } finally {
                rl.close();
            }
        }
    };
}
