import { McpClient } from '../api/mcp-client.js';
import { SessionManager } from '../auth/session-manager.js';
import { SessionStore } from '../auth/session-store.js';
import { configDir } from '../config/paths.js';
import { requestedSessionName } from '../config/environments.js';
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
    requestedEnv: string | undefined;
}

export function buildContext(options: GlobalOptions, env: NodeJS.ProcessEnv = process.env): CommandContext {
    const store: SessionStore = new SessionStore(configDir(env));
    const requestedEnv: string | undefined = requestedSessionName(options.env, env);
    const sessions: SessionManager = new SessionManager(store, requestedEnv);
    return { output: { json: resolveJsonMode(options.json) }, store, sessions, mcp: new McpClient(sessions), requestedEnv };
}
