import { McpClient, ToolManifestItem } from '../api/mcp-client.js';
import { SessionManager } from '../auth/session-manager.js';
import { Session } from '../auth/session-store.js';
import { CLI_VERSION } from '../config/version.js';
import { CliError, ExitCode } from '../output/exit-codes.js';
import { printInfo } from '../output/output.js';
import { ManifestCache, ManifestEntry, ManifestKey, StoredCompany } from './manifest-cache.js';

/** A cached catalog older than this is refetched even when nothing else changed. */
export interface ActiveCompany {
    id: string;
    name: string;
}

export const MANIFEST_TTL_MS: number = 60 * 60 * 1000;

/** Server-side confirmation handle: the CLI fills it on its own, it is never a flag or a schema field for the user. */
const HIDDEN_PROPERTIES: readonly string[] = ['confirmationId'];

/**
 * The catalog the CLI builds commands from. Cached per environment and dropped when the environment, the login
 * (client and scope), the CLI version or the active company change, when it gets old, and when the server says a
 * tool does not exist. A name or path the cache does not know triggers one refetch, so a tool published on the
 * server works without a new CLI release.
 */
export class ManifestService {
    private cacheFailureReported = false;

    public constructor(
        private readonly cache: ManifestCache,
        private readonly mcp: McpClient,
        private readonly sessions: SessionManager,
        private readonly now: () => number = Date.now,
        private readonly warn: (message: string) => void = printInfo
    ) {}

    /** Cached tools only, without network or login prompts; used to show the dynamic commands in the help. */
    public async cachedTools(): Promise<ToolManifestItem[] | undefined> {
        try {
            const session: Session = await this.sessions.current();
            const entry: ManifestEntry | undefined = await this.cache.read(session.env);
            return entry && this.isFresh(entry, keyOf(session)) ? entry.tools : undefined;
        } catch {
            return undefined;
        }
    }

    public async tools(options: { refresh?: boolean } = {}): Promise<ToolManifestItem[]> {
        const session: Session = await this.sessions.current();
        const key: ManifestKey = keyOf(session);
        if (!options.refresh) {
            const entry: ManifestEntry | undefined = await this.cache.read(session.env);
            if (entry && this.isFresh(entry, key)) return entry.tools;
        }
        const tools: ToolManifestItem[] = (await this.mcp.listTools()).map(withoutHiddenProperties);
        await this.maintainCache(() => this.cache.write(session.env, { key, fetchedAt: this.now(), tools }));
        return tools;
    }

    /** Looks a tool up by name, refetching once before giving up with exit 5. */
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

    /** Logout: the catalog of a session that no longer exists is not kept around. */
    public async forget(env: string): Promise<void> {
        await this.maintainCache(() => this.cache.forget(env));
    }

    public async invalidate(): Promise<void> {
        await this.maintainCache(async () => this.cache.remove((await this.sessions.current()).env));
    }

    /** Every tool response carries the active company; a different one than the last seen drops the catalog. */
    public async observeCompany(company: ActiveCompany | null): Promise<void> {
        await this.maintainCache(() => this.recordCompany(company));
    }

    /** Last active company seen with this login, without network: null when none, undefined when not seen yet. */
    public async activeCompany(): Promise<ActiveCompany | null | undefined> {
        try {
            const seen: StoredCompany | undefined = await this.storedCompany(await this.sessions.current());
            if (!seen) return undefined;
            return seen.id === null ? null : { id: seen.id, name: seen.name ?? seen.id };
        } catch {
            return undefined;
        }
    }

    private async recordCompany(company: ActiveCompany | null): Promise<void> {
        const session: Session = await this.sessions.current();
        const seen: StoredCompany | undefined = await this.storedCompany(session);
        const id: string | null = company?.id ?? null;
        const name: string | null = company?.name ?? null;
        if (seen && seen.id !== id) await this.cache.remove(session.env);
        if (seen?.id === id && seen.name === name) return;
        await this.cache.writeCompany(session.env, { clientId: session.clientId, id, name });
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

    private isFresh(entry: ManifestEntry, key: ManifestKey): boolean {
        return sameKey(entry.key, key) && this.now() - entry.fetchedAt < MANIFEST_TTL_MS && Array.isArray(entry.tools);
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
