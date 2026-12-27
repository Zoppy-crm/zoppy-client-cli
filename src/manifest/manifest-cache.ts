import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ToolManifestItem } from '../api/mcp-client.js';

/** What the cached manifest was fetched for. Any difference means the server could answer a different catalog. */
export interface ManifestKey {
    cliVersion: string;
    env: string;
    apiUrl: string;
    /** A new login registers a new client, so this also changes with the user. */
    clientId: string;
    scope?: string;
}

export interface ManifestEntry {
    key: ManifestKey;
    fetchedAt: number;
    tools: ToolManifestItem[];
}

/**
 * Active company last seen in a tool response, kept apart from the catalog so a refetch (TTL, company switch, unknown
 * tool) does not lose it: the confirmation prompt shows it right after `company use`.
 */
export interface StoredCompany {
    /** Login it was seen with; a new login (new client) does not inherit the previous user's company. */
    clientId: string;
    id: string | null;
    name: string | null;
}

interface CacheFile {
    v: 1;
    entries: Record<string, ManifestEntry>;
    companies?: Record<string, StoredCompany>;
}

const FILE_NAME = 'manifest.json';

/** `~/.cache/zoppy/manifest.json`, one entry per environment. Last writer wins: every entry can be refetched. */
export class ManifestCache {
    public constructor(private readonly dir: string) {}

    public async read(env: string): Promise<ManifestEntry | undefined> {
        return (await this.load()).entries[env];
    }

    public async write(env: string, entry: ManifestEntry): Promise<void> {
        const file: CacheFile = await this.load();
        file.entries[env] = entry;
        await this.save(file);
    }

    /** Drops the catalog only; the active company stays. */
    public async remove(env: string): Promise<void> {
        const file: CacheFile = await this.load();
        if (!(env in file.entries)) return;
        delete file.entries[env];
        await this.save(file);
    }

    public async readCompany(env: string): Promise<StoredCompany | undefined> {
        return (await this.load()).companies?.[env];
    }

    public async writeCompany(env: string, company: StoredCompany): Promise<void> {
        const file: CacheFile = await this.load();
        file.companies = { ...file.companies, [env]: company };
        await this.save(file);
    }

    /** Logout: neither the catalog nor the company of that session stays behind. */
    public async forget(env: string): Promise<void> {
        const file: CacheFile = await this.load();
        if (!(env in file.entries) && !(env in (file.companies ?? {}))) return;
        delete file.entries[env];
        delete file.companies?.[env];
        await this.save(file);
    }

    private async load(): Promise<CacheFile> {
        try {
            const parsed: CacheFile = JSON.parse(await readFile(join(this.dir, FILE_NAME), 'utf8')) as CacheFile;
            return parsed?.v === 1 && typeof parsed.entries === 'object' && parsed.entries !== null ? parsed : empty();
        } catch {
            return empty();
        }
    }

    private async save(file: CacheFile): Promise<void> {
        await mkdir(this.dir, { recursive: true, mode: 0o700 });
        const target: string = join(this.dir, FILE_NAME);
        const temp: string = `${target}.${process.pid}.${Date.now()}.tmp`;
        await writeFile(temp, JSON.stringify(file), { mode: 0o600 });
        await chmod(temp, 0o600);
        await rename(temp, target);
    }
}

function empty(): CacheFile {
    return { v: 1, entries: {} };
}
