import { createInterface, Interface } from 'node:readline/promises';
import { ToolManifestItem } from '../api/mcp-client.js';
import { CliError, ExitCode } from '../output/exit-codes.js';

const GATED_EFFECTS: ReadonlySet<string> = new Set(['live', 'irreversible']);

export interface ConfirmIo {
    interactive: boolean;
    ask(question: string): Promise<string>;
}

/** read/draft run straight away; live/irreversible need --yes, or a [y/N] answer when a human is at the terminal. */
export async function confirmEffect(tool: ToolManifestItem | undefined, yes: boolean, io: ConfirmIo = terminalIo()): Promise<void> {
    if (!tool || !GATED_EFFECTS.has(tool.effect) || yes) return;
    const label: string = tool.effect === 'irreversible' ? 'Ação irreversível' : 'Ação com efeito real';
    if (!io.interactive) {
        throw new CliError(`${label}: ${tool.name}. Repita com --yes para confirmar.`, ExitCode.Forbidden);
    }
    const answer: string = await io.ask(`${label}: ${tool.name} — ${tool.description}\nConfirmar execução? [y/N]: `);
    if (!/^(y|yes|s|sim)$/i.test(answer.trim())) throw new CliError('Cancelado.', ExitCode.Forbidden);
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
