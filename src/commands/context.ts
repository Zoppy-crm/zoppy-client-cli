import { McpClient } from '../api/mcp-client.js';
import { SessionManager } from '../auth/session-manager.js';
import { SessionStore } from '../auth/session-store.js';
import { cacheDir, configDir } from '../config/paths.js';
import { requestedSessionName } from '../config/environments.js';
import { ManifestCache } from '../manifest/manifest-cache.js';
import { ManifestService } from '../manifest/manifest-service.js';
import { OutputOptions, resolveJsonMode } from '../output/output.js';

export interface GlobalOptions {
    json?: boolean;
    env?: string;
}

export interface CommandContext {
    output: OutputOptions;
    store: SessionStore;
    sessions: SessionManager;
    mcp: McpClient;
    manifest: ManifestService;
    requestedEnv: string | undefined;
}

export function buildContext(options: GlobalOptions, env: NodeJS.ProcessEnv = process.env): CommandContext {
    const store: SessionStore = new SessionStore(configDir(env));
    const requestedEnv: string | undefined = requestedSessionName(options.env, env);
    const sessions: SessionManager = new SessionManager(store, requestedEnv);
    const mcp: McpClient = new McpClient(sessions);
    const manifest: ManifestService = new ManifestService(new ManifestCache(cacheDir(env)), mcp, sessions);
    return { output: { json: resolveJsonMode(options.json) }, store, sessions, mcp, manifest, requestedEnv };
}
