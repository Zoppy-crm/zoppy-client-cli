import { createInterface, Interface } from 'node:readline/promises';
import { ConfirmationChallenge, ToolManifestItem } from '../api/mcp-client.js';
import { ActiveCompany } from '../manifest/manifest-service.js';
import { CliError, ExitCode } from '../output/exit-codes.js';

const UNGATED_EFFECTS: ReadonlySet<string> = new Set(['read', 'draft']);

export interface ConfirmIo {
    interactive: boolean;
    ask(question: string): Promise<string>;
}

export function asksBeforeRunning(tool: ToolManifestItem): boolean {
    return !UNGATED_EFFECTS.has(tool.effect);
}

export async function confirmEffect(
    tool: ToolManifestItem,
    yes: boolean,
    io: ConfirmIo = terminalIo(),
    company?: ActiveCompany | null
): Promise<boolean> {
    if (yes || !asksBeforeRunning(tool)) return false;
    const label: string = effectLabel(tool.effect);
    if (!io.interactive) {
        throw new CliError(`${label}: ${tool.name}. Repita com --yes para confirmar.`, ExitCode.Forbidden);
    }
    await ask(io, [`${label}: ${tool.name} — ${tool.description}`, ...companyLine(company)].join('\n'));
    return true;
}

export async function confirmChallenge(
    tool: ToolManifestItem,
    challenge: ConfirmationChallenge,
    io: ConfirmIo = terminalIo(),
    company?: ActiveCompany | null
): Promise<void> {
    const effect: string = challenge.effect ?? tool.effect;
    const label: string = effectLabel(effect);
    const lines: string[] = [`${label}: ${challenge.summary ?? tool.name}`, ...(challenge.impact ? [challenge.impact] : [])];
    if (!io.interactive) {
        throw new CliError(`${lines.join('\n')}\nRepita com --yes para confirmar.`, ExitCode.Forbidden, {
            summary: challenge.summary,
            impact: challenge.impact,
            effect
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
