import { createInterface, Interface } from 'node:readline/promises';
import { ConfirmationChallenge, ToolManifestItem } from '../api/mcp-client.js';
import { ActiveCompany } from '../manifest/manifest-service.js';
import { CliError, ExitCode } from '../output/exit-codes.js';

/** Only these run without asking; live, irreversible and any effect this CLI version does not know need consent. */
const UNGATED_EFFECTS: ReadonlySet<string> = new Set(['read', 'draft']);

export interface ConfirmIo {
    interactive: boolean;
    ask(question: string): Promise<string>;
}

/**
 * read/draft run straight away; anything else needs --yes, or a [y/N] answer when a human is at the terminal.
 * The prompt names the active company, so a consent never lands on a company the user did not mean.
 */
export async function confirmEffect(
    tool: ToolManifestItem,
    yes: boolean,
    io: ConfirmIo = terminalIo(),
    company?: ActiveCompany | null
): Promise<void> {
    if (yes || UNGATED_EFFECTS.has(tool.effect)) return;
    const label: string = effectLabel(tool.effect);
    if (!io.interactive) {
        throw new CliError(`${label}: ${tool.name}. Repita com --yes para confirmar.`, ExitCode.Forbidden);
    }
    await ask(io, [`${label}: ${tool.name} — ${tool.description}`, ...companyLine(company)].join('\n'));
}

/**
 * The server read the target at call time and asks for confirmation (live tools, or `effectOf` such as editing something
 * in use). Its summary and impact are what the user answers to, even after a first consent on the static effect; with
 * nobody at the terminal and no --yes it fails with exit 4 carrying them.
 */
export async function confirmChallenge(
    tool: ToolManifestItem,
    challenge: ConfirmationChallenge,
    io: ConfirmIo = terminalIo(),
    company?: ActiveCompany | null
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
    await ask(io, [...lines, ...companyLine(company)].join('\n'));
}

function companyLine(company: ActiveCompany | null | undefined): string[] {
    if (company === undefined) return [];
    return [company === null ? 'Empresa ativa: nenhuma' : `Empresa ativa: ${company.name} (${company.id})`];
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
