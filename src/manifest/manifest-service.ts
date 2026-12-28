import { isConfirmedEffect, McpClient, ToolManifestItem } from '../api/mcp-client.js';
import { SessionManager } from '../auth/session-manager.js';
import { Session } from '../auth/session-store.js';
import { CLI_VERSION } from '../config/version.js';
import { CliError, ExitCode } from '../output/exit-codes.js';
import { printInfo } from '../output/output.js';
import { ManifestCache, ManifestEntry, ManifestKey, StoredCompany } from './manifest-cache.js';

export interface ActiveCompany {
    id: string;
    name: string;
}

export const MANIFEST_TTL_MS: number = 60 * 60 * 1000;

const CONFIRMATION_PROPERTY = 'confirmationId';
const HIDDEN_PROPERTIES: readonly string[] = [CONFIRMATION_PROPERTY];

export class ManifestService {
    private cacheFailureReported = false;

    public constructor(
        private readonly cache: ManifestCache,
        private readonly mcp: McpClient,
        private readonly sessions: SessionManager,
        private readonly now: () => number = Date.now,
        private readonly warn: (message: string) => void = printInfo
    ) {}

    public async cachedTools(): Promise<ToolManifestItem[] | undefined> {
        try {
            return await this.freshTools(await this.sessions.current());
        } catch {
            return undefined;
        }
    }

    public async tools(options: { refresh?: boolean } = {}): Promise<ToolManifestItem[]> {
        const session: Session = await this.sessions.current();
        const cached: ToolManifestItem[] | undefined = options.refresh ? undefined : await this.freshTools(session);
        if (cached) return cached;
        const companyId: string | null | undefined = (await this.storedCompany(session))?.id;
        const tools: ToolManifestItem[] = (await this.mcp.listTools()).map(withoutHiddenProperties);
        await this.maintainCache(() => this.cache.write(session.env, { key: keyOf(session), companyId, fetchedAt: this.now(), tools }));
        return tools;
    }

    public async find(name: string): Promise<ToolManifestItem> {
        const tool: ToolManifestItem | undefined = await this.lookup((item: ToolManifestItem) => item.name === name);
        if (tool) return tool;
        throw new CliError(
            `Tool "${name}" não existe ou não está disponível para esta sessão. Veja "zoppy tools list".`,
            ExitCode.NotFound
        );
    }

    public async lookup(match: (tool: ToolManifestItem) => boolean): Promise<ToolManifestItem | undefined> {
        return (await this.tools()).find(match) ?? (await this.tools({ refresh: true })).find(match);
    }

    public async confirmsRemotely(name: string): Promise<boolean> {
        const current: ToolManifestItem[] = await this.tools({ refresh: true });
        return current.some(
            (tool: ToolManifestItem) => tool.name === name && isConfirmedEffect(tool.effect) && tool.alwaysConfirms === true
        );
    }

    public async forget(env: string): Promise<void> {
        await this.maintainCache(() => this.cache.forget(env));
    }

    public async forgetCurrent(): Promise<void> {
        await this.forget((await this.sessions.current()).env);
    }

    public async invalidate(): Promise<void> {
        const session: Session | undefined = await this.sameLogin();
        if (session) await this.maintainCache(() => this.cache.remove(session.env));
    }

    public async observeCompany(company: ActiveCompany | null): Promise<void> {
        const session: Session | undefined = await this.sameLogin();
        if (!session) return;
        const seen: StoredCompany | undefined = await this.storedCompany(session);
        const id: string | null = company?.id ?? null;
        const name: string | null = company?.name ?? null;
        if (seen?.id === id && seen.name === name) return;
        await this.maintainCache(() => this.cache.writeCompany(session.env, { clientId: session.clientId, id, name }));
    }

    public async activeCompany(): Promise<ActiveCompany | null | undefined> {
        const seen: StoredCompany | undefined = await this.storedCompany(await this.sessions.current());
        if (!seen) return undefined;
        return seen.id === null ? null : { id: seen.id, name: seen.name ?? seen.id };
    }

    private sameLogin(): Promise<Session | undefined> {
        return this.sessions.current().catch(() => undefined);
    }

    private async freshTools(session: Session): Promise<ToolManifestItem[] | undefined> {
        const entry: ManifestEntry | undefined = await this.cache.read(session.env);
        const company: StoredCompany | undefined = await this.storedCompany(session);
        if (!entry || !company || entry.companyId !== company.id || !sameKey(entry.key, keyOf(session))) return undefined;
        return this.now() - entry.fetchedAt < MANIFEST_TTL_MS && Array.isArray(entry.tools) ? entry.tools : undefined;
    }

    private async storedCompany(session: Session): Promise<StoredCompany | undefined> {
        const seen: StoredCompany | undefined = await this.cache.readCompany(session.env);
        return seen?.clientId === session.clientId ? seen : undefined;
    }

    private async maintainCache(task: () => Promise<void>): Promise<void> {
        try {
            await task();
        } catch (error) {
            this.reportCacheFailure(error);
        }
    }

    private reportCacheFailure(error: unknown): void {
        if (this.cacheFailureReported) return;
        this.cacheFailureReported = true;
        const reason: string = error instanceof Error ? error.message : String(error);
        this.warn(
            `Aviso: o cache local do catálogo não foi atualizado (${reason}). A empresa ativa mostrada nas confirmações pode estar desatualizada; confira com "zoppy whoami".`
        );
    }
}

function keyOf(session: Session): ManifestKey {
    return { cliVersion: CLI_VERSION, env: session.env, apiUrl: session.apiUrl, clientId: session.clientId, scope: session.scope };
}

function sameKey(a: ManifestKey | undefined, b: ManifestKey): boolean {
    return (
        a !== undefined &&
        a.cliVersion === b.cliVersion &&
        a.env === b.env &&
        a.apiUrl === b.apiUrl &&
        a.clientId === b.clientId &&
        a.scope === b.scope
    );
}

function withoutHiddenProperties(tool: ToolManifestItem): ToolManifestItem {
    const properties: unknown = tool.inputSchema?.properties;
    if (typeof properties !== 'object' || properties === null) return tool;
    const visible: Record<string, unknown> = { ...(properties as Record<string, unknown>) };
    HIDDEN_PROPERTIES.forEach((name: string) => delete visible[name]);
    const required: unknown = tool.inputSchema.required;
    const schema: Record<string, unknown> = { ...tool.inputSchema, properties: visible };
    if (Array.isArray(required)) schema.required = required.filter((name: unknown) => !HIDDEN_PROPERTIES.includes(String(name)));
    return { ...tool, inputSchema: schema };
}
