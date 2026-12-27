import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ToolManifestItem } from '../api/mcp-client.js';

export interface ManifestKey {
    cliVersion: string;
    env: string;
    apiUrl: string;
    clientId: string;
    scope?: string;
}

export interface ManifestEntry {
    key: ManifestKey;
    fetchedAt: number;
    tools: ToolManifestItem[];
}

export interface StoredCompany {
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
