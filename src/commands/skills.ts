import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { ToolCallResult, ToolManifestItem } from '../api/mcp-client.js';
import { CliError, ExitCode } from '../output/exit-codes.js';
import { printData, printProgress } from '../output/output.js';
import { CommandContext } from './context.js';
import { invokeTool } from './invoke.js';

const LIST_RECIPES = 'list_recipes';
const LOAD_RECIPE = 'load_recipe';
/** Claude Code reads project skills from here; other agents take `--target`. */
export const DEFAULT_SKILLS_DIR: string = join('.claude', 'skills');
/** Agent Skills: lowercase letters, digits and hyphens, up to 64 characters, equal to the directory name. */
const MAX_NAME = 64;
const PREFIX = 'zoppy-';

interface RecipeSummary {
    key: string;
    name: string;
    whenToUse: string;
}

export interface InstalledSkill {
    key: string;
    name: string;
    path: string;
    status: 'created' | 'updated' | 'unchanged';
}

/**
 * `zoppy skills install [--target <dir>]`: the curated Zoppy recipes (`list_recipes`, then `load_recipe` for each)
 * become one `zoppy-<key>/SKILL.md` per recipe in the target directory. Running it again updates what changed and
 * leaves the rest untouched; skills that are not Zoppy's are never touched.
 */
export async function skillsInstallCommand(ctx: CommandContext, options: { target?: string }): Promise<void> {
    const target: string = resolve(options.target ?? DEFAULT_SKILLS_DIR);
    const listTool: ToolManifestItem = await ctx.manifest.find(LIST_RECIPES);
    const loadTool: ToolManifestItem = await ctx.manifest.find(LOAD_RECIPE);
    const recipes: RecipeSummary[] = recipesOf(await invokeTool(ctx, listTool, {}, false));
    const names: string[] = skillNames(recipes.map((recipe: RecipeSummary) => recipe.key));
    const installed: InstalledSkill[] = [];
    for (const [index, recipe] of recipes.entries()) {
        const name: string = names[index] as string;
        printProgress(`Baixando o roteiro ${recipe.name}...`, ctx.output);
        const content: string = contentOf(await invokeTool(ctx, loadTool, { recipe: recipe.key }, false), recipe.key);
        const path: string = join(target, name, 'SKILL.md');
        installed.push({ key: recipe.key, name, path, status: await writeIfChanged(path, skillMarkdown(name, recipe, content)) });
    }
    printData({ target, skills: installed }, ctx.output, () => render(target, installed));
}

function recipesOf(result: ToolCallResult): RecipeSummary[] {
    const recipes: unknown = (result.data as { recipes?: unknown } | null)?.recipes;
    if (!Array.isArray(recipes)) throw new CliError('O servidor não devolveu a lista de roteiros.', ExitCode.Generic, result.data);
    return recipes.filter(
        (item: unknown): item is RecipeSummary =>
            typeof (item as RecipeSummary)?.key === 'string' && typeof (item as RecipeSummary)?.name === 'string'
    );
}

function contentOf(result: ToolCallResult, key: string): string {
    const content: unknown = (result.data as { recipe?: { content?: unknown } } | null)?.recipe?.content;
    if (typeof content !== 'string') throw new CliError(`O servidor não devolveu o roteiro ${key}.`, ExitCode.Generic, result.data);
    return content;
}

/** The key comes from the server: only [a-z0-9-] reaches the file system, so it can never leave the target directory. */
export function skillName(key: string): string {
    const slug: string = key
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
    return `${PREFIX}${slug || 'roteiro'}`.slice(0, MAX_NAME).replace(/-+$/, '');
}

/**
 * One directory per recipe: keys that sanitize to the same name (`natal-acao` and `Natal Ação`) get a suffix from
 * their own key, stable across runs, instead of overwriting each other.
 */
export function skillNames(keys: string[]): string[] {
    const plain: string[] = keys.map(skillName);
    return plain.map((name: string, index: number) => {
        if (plain.indexOf(name) === plain.lastIndexOf(name)) return name;
        const hash: string = createHash('sha256')
            .update(keys[index] as string)
            .digest('hex')
            .slice(0, 6);
        return `${name.slice(0, MAX_NAME - hash.length - 1).replace(/-+$/, '')}-${hash}`;
    });
}

export function skillMarkdown(name: string, recipe: RecipeSummary, content: string): string {
    const description: string = `Roteiro curado da Zoppy: ${recipe.name}. Use para: ${recipe.whenToUse ?? ''}`.trim().slice(0, 1024);
    return [
        '---',
        `name: ${name}`,
        `description: ${JSON.stringify(description)}`,
        '---',
        '',
        `# ${recipe.name}`,
        '',
        content.trim(),
        '',
        '---',
        '',
        'Roteiro da Zoppy instalado por `zoppy skills install` (rode de novo para atualizar). Os passos usam as tools do MCP da Zoppy (`zoppy agent setup`) ou da CLI (`zoppy tools list`).',
        ''
    ].join('\n');
}

async function writeIfChanged(path: string, text: string): Promise<InstalledSkill['status']> {
    const current: string | undefined = await readFile(path, 'utf8').catch(() => undefined);
    if (current === text) return 'unchanged';
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, text, 'utf8');
    return current === undefined ? 'created' : 'updated';
}

function render(target: string, skills: InstalledSkill[]): string {
    if (skills.length === 0) return `Nenhum roteiro disponível para esta conta; nada foi gravado em ${target}.`;
    const labels: Record<InstalledSkill['status'], string> = { created: 'novo', updated: 'atualizado', unchanged: 'sem mudança' };
    return [
        `${skills.length} roteiro(s) em ${target}:`,
        ...skills.map((skill: InstalledSkill) => `  ${skill.name}/SKILL.md (${labels[skill.status]})`)
    ].join('\n');
}
