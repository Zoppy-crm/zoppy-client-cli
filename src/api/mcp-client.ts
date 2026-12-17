import { SessionManager } from '../auth/session-manager.js';
import { Session } from '../auth/session-store.js';
import { CliError, ExitCode } from '../output/exit-codes.js';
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

/** What the server sends with 409 CONFIRMATION_REQUIRED: repeating the same call with this id executes it. */
export interface ConfirmationChallenge {
    confirmationId: string;
    summary?: string;
    impact?: string;
    effect?: string;
    expiresAt?: string;
}

const CONFIRMATION_REQUIRED = 'CONFIRMATION_REQUIRED';

export class ConfirmationRequiredError extends CliError {
    public constructor(
        public readonly challenge: ConfirmationChallenge,
        body: unknown
    ) {
        super('Esta ação precisa de confirmação explícita.', ExitCode.Forbidden, body);
        this.name = 'ConfirmationRequiredError';
    }
}

export class McpClient {
    public constructor(private readonly sessions: SessionManager) {}

    public async listTools(): Promise<ToolManifestItem[]> {
        const response: HttpResponse = await this.authorized('GET', '/api/mcp/tools');
        if (response.status !== 200) failFromResponse(response, 'Falha ao ler o catálogo de tools');
        return response.body as ToolManifestItem[];
    }

    public async callTool(name: string, args: Record<string, unknown>, confirmationId?: string): Promise<ToolCallResult> {
        const body: Record<string, unknown> = confirmationId ? { arguments: args, confirmationId } : { arguments: args };
        const response: HttpResponse = await this.authorized('POST', `/api/mcp/tools/${encodeURIComponent(name)}`, body);
        if (response.status === 409) {
            const challenge: ConfirmationChallenge | undefined = challengeOf(response.body);
            if (challenge) throw new ConfirmationRequiredError(challenge, response.body);
        }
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

function challengeOf(body: unknown): ConfirmationChallenge | undefined {
    const record: Record<string, unknown> = (body ?? {}) as Record<string, unknown>;
    if (record.errorType !== CONFIRMATION_REQUIRED) return undefined;
    const details: Record<string, unknown> = (record.details ?? {}) as Record<string, unknown>;
    if (typeof details.confirmationId !== 'string' || details.confirmationId.length === 0) return undefined;
    const text = (value: unknown): string | undefined => (typeof value === 'string' && value.length > 0 ? value : undefined);
    return {
        confirmationId: details.confirmationId,
        summary: text(details.summary),
        impact: text(details.impact),
        effect: text(details.effect),
        expiresAt: text(details.expiresAt)
    };
}
