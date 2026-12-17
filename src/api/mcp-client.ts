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

export interface ToolCallResult {
    data: unknown;
    activeCompany: { id: string; name: string } | null;
    poll?: { tool: string; arguments: Record<string, unknown> };
}

export class McpClient {
    public constructor(private readonly sessions: SessionManager) {}

    public async listTools(): Promise<ToolManifestItem[]> {
        const response: HttpResponse = await this.authorized('GET', '/api/mcp/tools');
        if (response.status !== 200) failFromResponse(response, 'Falha ao ler o catálogo de tools');
        return response.body as ToolManifestItem[];
    }

    public async callTool(name: string, args: Record<string, unknown>): Promise<ToolCallResult> {
        const response: HttpResponse = await this.authorized('POST', `/api/mcp/tools/${encodeURIComponent(name)}`, { arguments: args });
        if (response.status !== 200) failFromResponse(response, `Falha ao chamar ${name}`);
        return response.body as ToolCallResult;
    }

    /** One transparent retry after a 401: the access token may have been revoked or expired early on the server. */
    private async authorized(method: string, path: string, json?: unknown): Promise<HttpResponse> {
        const first: { session: Session; token: string } = await this.sessions.accessToken();
        const response: HttpResponse = await this.send(first, method, path, json);
        if (response.status !== 401) return response;
        const renewed: { session: Session; token: string } = await this.sessions.refresh(first.token);
        return this.send(renewed, method, path, json);
    }

    private send(auth: { session: Session; token: string }, method: string, path: string, json?: unknown): Promise<HttpResponse> {
        return request(`${auth.session.apiUrl}${path}`, { method, headers: { authorization: `Bearer ${auth.token}` }, json });
    }
}
