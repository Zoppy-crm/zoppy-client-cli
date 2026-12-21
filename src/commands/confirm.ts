import { createInterface, Interface } from 'node:readline/promises';
import { ConfirmationChallenge, ToolManifestItem } from '../api/mcp-client.js';
import { CliError, ExitCode } from '../output/exit-codes.js';

/** Only these run without asking; live, irreversible and any effect this CLI version does not know need consent. */
const UNGATED_EFFECTS: ReadonlySet<string> = new Set(['read', 'draft']);

export interface ConfirmIo {
    interactive: boolean;
    ask(question: string): Promise<string>;
}

/**
 * read/draft run straight away; anything else needs --yes, or a [y/N] answer when a human is at the terminal.
 * Returns whether the user consented, so a server challenge for the same call is completed without asking twice.
 */
export async function confirmEffect(tool: ToolManifestItem, yes: boolean, io: ConfirmIo = terminalIo()): Promise<boolean> {
    if (yes) return true;
    if (UNGATED_EFFECTS.has(tool.effect)) return false;
    const label: string = effectLabel(tool.effect);
    if (!io.interactive) {
        throw new CliError(`${label}: ${tool.name}. Repita com --yes para confirmar.`, ExitCode.Forbidden);
    }
    await ask(io, `${label}: ${tool.name} — ${tool.description}`);
    return true;
}

/**
 * The server decided at call time that this call has a real effect (`effectOf`, e.g. editing something in use).
 * Shows its summary and impact and asks, or fails with exit 4 when nobody can answer and --yes was not given.
 */
export async function confirmChallenge(
    tool: ToolManifestItem,
    challenge: ConfirmationChallenge,
    io: ConfirmIo = terminalIo()
): Promise<void> {
    const label: string = effectLabel(challenge.effect ?? tool.effect);
    const lines: string[] = [`${label}: ${challenge.summary ?? tool.name}`, ...(challenge.impact ? [challenge.impact] : [])];
    if (!io.interactive) {
        throw new CliError(`${lines.join('\n')}\nRepita com --yes para confirmar.`, ExitCode.Forbidden, {
            summary: challenge.summary,
            impact: challenge.impact,
            effect: challenge.effect
        });
    }
    await ask(io, lines.join('\n'));
}

async function ask(io: ConfirmIo, text: string): Promise<void> {
    const answer: string = await io.ask(`${text}\nConfirmar execução? [y/N]: `);
    if (!/^(y|yes|s|sim)$/i.test(answer.trim())) throw new CliError('Cancelado.', ExitCode.Forbidden);
}

function effectLabel(effect: string): string {
    if (effect === 'irreversible') return 'Ação irreversível';
    if (effect === 'live') return 'Ação com efeito real';
    return `Ação de efeito desconhecido (${effect})`;
}

export function terminalIo(): ConfirmIo {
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
