import { McpClient } from '../api/mcp-client.js';
import { SessionManager } from '../auth/session-manager.js';
import { defaultVault } from '../auth/keychain.js';
import { SessionStore } from '../auth/session-store.js';
import { cacheDir, configDir } from '../config/paths.js';
import { requestedSessionName } from '../config/environments.js';
import { ManifestCache } from '../manifest/manifest-cache.js';
import { ManifestService } from '../manifest/manifest-service.js';
import { OutputOptions, parseFields, resolveJsonMode } from '../output/output.js';

export interface GlobalOptions {
    json?: boolean;
    env?: string;
    fields?: string;
    quiet?: boolean;
    verbose?: boolean;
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
    const store: SessionStore = new SessionStore(configDir(env), undefined, defaultVault(configDir(env), env));
    const requestedEnv: string | undefined = requestedSessionName(options.env, env);
    const sessions: SessionManager = new SessionManager(store, requestedEnv);
    const mcp: McpClient = new McpClient(sessions);
    const manifest: ManifestService = new ManifestService(new ManifestCache(cacheDir(env)), mcp, sessions);
    return { output: outputOptions(options), store, sessions, mcp, manifest, requestedEnv };
}

export function withOptions(ctx: CommandContext, options: GlobalOptions, env: NodeJS.ProcessEnv = process.env): CommandContext {
    if (requestedSessionName(options.env, env) !== ctx.requestedEnv) return buildContext(options, env);
    return { ...ctx, output: outputOptions(options) };
}

function outputOptions(options: GlobalOptions): OutputOptions {
    return { json: resolveJsonMode(options.json), fields: parseFields(options.fields), quiet: options.quiet === true };
}
