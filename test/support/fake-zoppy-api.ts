import { createHash, randomBytes } from 'node:crypto';
import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';

/**
 * Stand-in for the zoppy-api OAuth + MCP HTTP surface, following the contract documented in zoppy-api
 * (src/application/oauth/client-integration.md and src/access/http/mcp/http-access.md): PKCE S256 verified on /token,
 * loopback redirect matched ignoring the port, rotated refresh tokens with replay = grant revoked, silent /revoke.
 */
export interface FakeTool {
    name: string;
    domain: string;
    cliPath: string;
    effect: 'read' | 'draft' | 'live' | 'irreversible';
    description: string;
    inputSchema: Record<string, unknown>;
}

interface Grant {
    clientId: string;
    revoked: boolean;
    refreshTokens: Map<string, boolean>;
}

export interface FakeZoppyApi {
    url: string;
    resource: string;
    calls: Array<{ name: string; args: unknown }>;
    tokenRequests: Array<Record<string, string>>;
    revoked: string[];
    /** Makes every access token issued so far invalid, as an early expiry or a server-side revocation would. */
    expireAccessTokens(): void;
    revokeAllGrants(): void;
    grantRevoked(): boolean;
    close(): Promise<void>;
}

const TOOLS: FakeTool[] = [
    {
        name: 'whoami',
        domain: 'conta',
        cliPath: 'account.whoami',
        effect: 'read',
        description: 'Usuário e empresa ativa.',
        inputSchema: { type: 'object', properties: {} }
    },
    {
        name: 'list',
        domain: 'outras',
        cliPath: 'resources.list',
        effect: 'read',
        description: 'Lista recursos.',
        inputSchema: { type: 'object', properties: { resource: { type: 'string' } }, required: ['resource'] }
    },
    {
        name: 'create_segment',
        domain: 'segmentos',
        cliPath: 'segments.create',
        effect: 'draft',
        description: 'Cria rascunho de segmento.',
        inputSchema: { type: 'object' }
    },
    {
        name: 'accept_opportunity',
        domain: 'cerebro',
        cliPath: 'brain.opportunities.accept',
        effect: 'irreversible',
        description: 'Aceita uma oportunidade.',
        inputSchema: { type: 'object' }
    },
    ...['invalid_tool', 'forbidden_tool', 'conflict_tool', 'broken_tool'].map((name: string): FakeTool => ({
        name,
        domain: 'testes',
        cliPath: `tests.${name.replace('_tool', '')}`,
        effect: 'read',
        description: 'Responde com erro simulado.',
        inputSchema: { type: 'object' }
    }))
];

export async function startFakeZoppyApi(options: { accessTtlSeconds?: number } = {}): Promise<FakeZoppyApi> {
    const resource = 'http://localhost:3000/mcp';
    const clients = new Map<string, string[]>();
    const codes = new Map<string, { clientId: string; redirectUri: string; challenge: string; resource: string }>();
    const accessTokens = new Map<string, Grant>();
    const grants: Grant[] = [];
    const calls: Array<{ name: string; args: unknown }> = [];
    const tokenRequests: Array<Record<string, string>> = [];
    const revoked: string[] = [];
    let base = '';

    const issue = (grant: Grant): Record<string, unknown> => {
        const access = `zoauth_${randomBytes(12).toString('hex')}`;
        const refresh = randomBytes(16).toString('hex');
        accessTokens.set(access, grant);
        grant.refreshTokens.set(refresh, false);
        return {
            access_token: access,
            refresh_token: refresh,
            token_type: 'Bearer',
            expires_in: options.accessTtlSeconds ?? 900,
            scope: 'mcp:operate segments:read'
        };
    };

    const server: Server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
        const url = new URL(req.url ?? '/', base);
        const body = await readBody(req);
        const send = (status: number, payload?: unknown, headers: Record<string, string> = {}): void => {
            res.writeHead(status, { 'content-type': 'application/json', ...headers });
            res.end(payload === undefined ? '' : JSON.stringify(payload));
        };

        if (url.pathname === '/.well-known/oauth-authorization-server') {
            return send(200, {
                issuer: base,
                authorization_endpoint: `${base}/api/oauth/authorize`,
                token_endpoint: `${base}/api/oauth/token`,
                registration_endpoint: `${base}/api/oauth/register`,
                revocation_endpoint: `${base}/api/oauth/revoke`,
                code_challenge_methods_supported: ['S256'],
                scopes_supported: ['mcp:operate', 'segments:read', 'segments:write']
            });
        }
        if (url.pathname === '/api/oauth/register' && req.method === 'POST') {
            const json = JSON.parse(body) as { client_name: string; redirect_uris: string[] };
            const clientId = `dcr_${randomBytes(6).toString('hex')}`;
            clients.set(clientId, json.redirect_uris);
            return send(201, { client_id: clientId, client_name: json.client_name, redirect_uris: json.redirect_uris });
        }
        if (url.pathname === '/api/oauth/authorize') {
            const q = url.searchParams;
            const registered = clients.get(q.get('client_id') ?? '');
            const redirectUri = q.get('redirect_uri') ?? '';
            if (!registered || !registered.some((uri: string) => loopbackMatches(uri, redirectUri)))
                return send(400, { error: 'invalid_request' });
            if (q.get('code_challenge_method') !== 'S256' || !q.get('code_challenge') || q.get('resource') !== resource)
                return send(400, { error: 'invalid_request' });
            const code = randomBytes(8).toString('hex');
            codes.set(code, {
                clientId: q.get('client_id') as string,
                redirectUri,
                challenge: q.get('code_challenge') as string,
                resource
            });
            return send(302, undefined, { location: `${redirectUri}?code=${code}&state=${encodeURIComponent(q.get('state') ?? '')}` });
        }
        if (url.pathname === '/api/oauth/token' && req.method === 'POST') {
            const form = Object.fromEntries(new URLSearchParams(body));
            tokenRequests.push(form);
            if (form.grant_type === 'authorization_code') {
                const entry = codes.get(form.code ?? '');
                codes.delete(form.code ?? '');
                const verified =
                    entry &&
                    createHash('sha256')
                        .update(form.code_verifier ?? '')
                        .digest('base64url') === entry.challenge;
                if (
                    !entry ||
                    !verified ||
                    entry.redirectUri !== form.redirect_uri ||
                    entry.clientId !== form.client_id ||
                    form.resource !== entry.resource
                ) {
                    return send(400, { error: 'invalid_grant' });
                }
                const grant: Grant = { clientId: entry.clientId, revoked: false, refreshTokens: new Map() };
                grants.push(grant);
                return send(200, issue(grant));
            }
            if (form.grant_type === 'refresh_token') {
                const grant = grants.find((g: Grant) => g.refreshTokens.has(form.refresh_token ?? ''));
                if (!grant || grant.revoked || grant.clientId !== form.client_id) return send(400, { error: 'invalid_grant' });
                if (grant.refreshTokens.get(form.refresh_token as string)) {
                    grant.revoked = true;
                    return send(400, { error: 'invalid_grant', error_description: 'refresh token replay' });
                }
                grant.refreshTokens.set(form.refresh_token as string, true);
                return send(200, issue(grant));
            }
            return send(400, { error: 'unsupported_grant_type' });
        }
        if (url.pathname === '/api/oauth/revoke' && req.method === 'POST') {
            const form = Object.fromEntries(new URLSearchParams(body));
            revoked.push(form.token ?? '');
            const grant = grants.find((g: Grant) => g.refreshTokens.has(form.token ?? ''));
            if (grant) grant.revoked = true;
            return send(200);
        }
        if (url.pathname.startsWith('/api/mcp/')) {
            const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
            const grant = accessTokens.get(token);
            if (!grant || grant.revoked) return send(401, { error: 'invalid_token' });
            if (url.pathname === '/api/mcp/tools' && req.method === 'GET') return send(200, TOOLS);
            const name = decodeURIComponent(url.pathname.replace('/api/mcp/tools/', ''));
            const args = (JSON.parse(body || '{}') as { arguments?: unknown }).arguments ?? {};
            calls.push({ name, args });
            return answerTool(name, args, send);
        }
        send(404, { message: 'not found' });
    });

    await new Promise<void>((resolve: () => void) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return {
        url: base,
        resource,
        calls,
        tokenRequests,
        revoked,
        expireAccessTokens: (): void => accessTokens.clear(),
        revokeAllGrants: (): void => grants.forEach((g: Grant) => (g.revoked = true)),
        grantRevoked: (): boolean => grants.some((g: Grant) => g.revoked),
        close: (): Promise<void> =>
            new Promise<void>((resolve: () => void) => {
                server.closeAllConnections();
                server.close(() => resolve());
            })
    };
}

const ACTIVE_COMPANY = { id: 'c0ffee00-0000-4000-8000-000000000001', name: 'Loja Exemplo' };

function answerTool(name: string, args: unknown, send: (status: number, payload?: unknown) => void): void {
    if (name === 'whoami') {
        return send(200, {
            data: {
                user: { id: 'u-1', name: 'Maria Silva', email: 'maria@example.test', role: 'ADMIN' },
                company: { ...ACTIVE_COMPANY, url: null }
            },
            activeCompany: ACTIVE_COMPANY
        });
    }
    const failures: Record<string, number> = { forbidden_tool: 403, conflict_tool: 409, broken_tool: 500, invalid_tool: 422 };
    const status = failures[name];
    if (status) {
        return send(status, {
            title: 'Erro',
            message: `Falha simulada ${status}.`,
            errorType: 'MCP',
            statusCode: status,
            details: { problems: [{ item: 'resource', message: 'valor inválido', expected: 'segments' }] }
        });
    }
    if (!TOOLS.some((tool: FakeTool) => tool.name === name)) {
        return send(404, { title: 'Tool não encontrada', message: `Tool ${name} não existe.`, errorType: 'MCP', statusCode: 404 });
    }
    send(200, { data: { echo: args }, activeCompany: ACTIVE_COMPANY });
}

function loopbackMatches(registered: string, requested: string): boolean {
    const a = new URL(registered);
    const b = new URL(requested);
    return (
        a.protocol === b.protocol &&
        a.hostname === b.hostname &&
        a.pathname === b.pathname &&
        ['127.0.0.1', 'localhost'].includes(b.hostname)
    );
}

function readBody(req: IncomingMessage): Promise<string> {
    return new Promise<string>((resolve: (body: string) => void) => {
        const chunks: Buffer[] = [];
        req.on('data', (chunk: Buffer) => chunks.push(chunk));
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });
}
