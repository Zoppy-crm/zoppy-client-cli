import { SessionManager } from '../auth/session-manager.js';
import { Session } from '../auth/session-store.js';
import { failFromResponse, HttpResponse, request } from './http.js';

export type ToolEffect = 'read' | 'draft' | 'live' | 'irreversible';

export interface ToolManifestItem {
    name: string;
    domain: string;
    cliPath: string;
    effect: ToolEffect;
    description: string;
    inputSchema: Record<string, unknown>;
    annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
}

interface Authorization {
    session: Session;
    token: string;
}

export interface ToolCallResult {
    data: unknown;
    activeCompany: { id: string; name: string } | null;
    poll?: { tool: string; arguments: Record<string, unknown> };
}

/** Tool calls run outside the session lock and some (metrics, AI drafts) take a while on the server. */
const TOOL_CALL_TIMEOUT_MS = 120_000;

export class McpClient {
    public constructor(private readonly sessions: SessionManager) {}

    public async listTools(): Promise<ToolManifestItem[]> {
        const response: HttpResponse = await this.authorized('GET', '/api/mcp/tools');
        if (response.status !== 200) failFromResponse(response, 'Falha ao ler o catálogo de tools');
        return response.body as ToolManifestItem[];
    }

    public async callTool(name: string, args: Record<string, unknown>): Promise<ToolCallResult> {
        const path: string = `/api/mcp/tools/${encodeURIComponent(name)}`;
        const response: HttpResponse = await this.authorized('POST', path, { arguments: args }, TOOL_CALL_TIMEOUT_MS);
        if (response.status !== 200) failFromResponse(response, `Falha ao chamar ${name}`);
        return response.body as ToolCallResult;
    }

    /** One transparent retry after a 401: the access token may have been revoked or expired early on the server. */
    private async authorized(method: string, path: string, json?: unknown, timeoutMs?: number): Promise<HttpResponse> {
        const first: Authorization = await this.sessions.accessToken();
        const response: HttpResponse = await this.send(first, { method, path, json, timeoutMs });
        if (response.status !== 401) return response;
        const renewed: Authorization = await this.sessions.refresh(first.token);
        return this.send(renewed, { method, path, json, timeoutMs });
    }

    private send(auth: Authorization, call: { method: string; path: string; json?: unknown; timeoutMs?: number }): Promise<HttpResponse> {
        return request(`${auth.session.apiUrl}${call.path}`, {
            method: call.method,
            headers: { authorization: `Bearer ${auth.token}` },
            json: call.json,
            timeoutMs: call.timeoutMs
        });
    }
}
