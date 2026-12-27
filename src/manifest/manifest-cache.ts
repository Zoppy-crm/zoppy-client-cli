import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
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
    companyId?: string | null;
    fetchedAt: number;
    tools: ToolManifestItem[];
}

export interface StoredCompany {
    clientId: string;
    id: string | null;
    name: string | null;
}

export class ManifestCache {
    public constructor(private readonly dir: string) {}

    public async read(env: string): Promise<ManifestEntry | undefined> {
        return this.load<ManifestEntry>(this.catalogFile(env));
    }

    public async write(env: string, entry: ManifestEntry): Promise<void> {
        await this.save(this.catalogFile(env), entry);
    }

    public async remove(env: string): Promise<void> {
        await rm(this.catalogFile(env), { force: true });
    }

    public async readCompany(env: string): Promise<StoredCompany | undefined> {
        return this.load<StoredCompany>(this.companyFile(env));
    }

    public async writeCompany(env: string, company: StoredCompany): Promise<void> {
        await this.save(this.companyFile(env), company);
    }

    public async forget(env: string): Promise<void> {
        await rm(this.companyFile(env), { force: true });
        await this.remove(env);
    }

    private catalogFile(env: string): string {
        return join(this.dir, `manifest-${encodeURIComponent(env)}.json`);
    }

    private companyFile(env: string): string {
        return join(this.dir, `company-${encodeURIComponent(env)}.json`);
    }

    private async load<T>(file: string): Promise<T | undefined> {
        try {
            return (JSON.parse(await readFile(file, 'utf8')) as T | null) ?? undefined;
        } catch {
            return undefined;
        }
    }

    private async save(file: string, value: ManifestEntry | StoredCompany): Promise<void> {
        await mkdir(this.dir, { recursive: true, mode: 0o700 });
        const temp: string = `${file}.${process.pid}.${Date.now()}.tmp`;
        await writeFile(temp, JSON.stringify(value), { mode: 0o600 });
        await chmod(temp, 0o600);
        await rename(temp, file);
    }
}
