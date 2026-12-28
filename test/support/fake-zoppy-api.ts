import { createHash, randomBytes } from 'node:crypto';
import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';

export interface FakeTool {
    name: string;
    domain: string;
    cliPath: string;
    effect: 'read' | 'draft' | 'live' | 'irreversible';
    description: string;
    inputSchema: Record<string, unknown>;
    alwaysConfirms?: boolean;
    challenge?: { summary?: string; impact?: string; effect?: string };
}

interface Grant {
    clientId: string;
    revoked: boolean;
    refreshTokens: Map<string, boolean>;
}

export interface FakeCall {
    name: string;
    args: unknown;
    confirmationId?: string;
}

export type JobOutcome = 'READY' | 'FAILED';

export interface FakeOptions {
    accessTtlSeconds?: number;
    serverMaxBytes?: number;
    ticketMaxBytes?: number;
    slowTools?: string[];
    hangingTools?: string[];
    toolsWithoutData?: string[];
    persona?: 'ADMIN' | 'GLOBAL';
    mapping?: 'READY' | 'FAILED' | 'ANALYZING';
    job?: JobOutcome;
    jobBornFinished?: boolean;
    omitScope?: boolean;
    revocationFailure?: string;
}

export interface ReplacedAnswer {
    path: string;
    body: string;
    onlyConfirmed?: boolean;
    spendsRefreshToken?: boolean;
}

export interface FakeZoppyApi {
    url: string;
    resource: string;
    calls: FakeCall[];
    manifestReads(): number;
    addTool(tool: FakeTool): void;
    removeTool(name: string): void;
    staleConfirmations(): void;
    uploads: FakeUpload[];
    hangingCalls(): number;
    replaceAnswer(answer: ReplacedAnswer | undefined): void;
    replacedAnswers(): number;
    tokenRequests: Array<Record<string, string>>;
    revoked: string[];
    expireAccessTokens(): void;
    revokeAllGrants(): void;
    grantRevoked(): boolean;
    close(): Promise<void>;
}

export interface FakeUpload {
    authorization: string;
    fileName: string | undefined;
    content: string;
    status: number;
}

const fakeTool = (
    name: string,
    domain: string,
    cliPath: string,
    effect: FakeTool['effect'],
    properties: Record<string, unknown>,
    required: string[] = []
): FakeTool => ({
    name,
    domain,
    cliPath,
    effect,
    description: `${name} (simulada).`,
    inputSchema: { type: 'object', properties, required }
});

const WORK_TOOLS: FakeTool[] = [
    fakeTool(
        'start_task',
        'tasks',
        'tasks.start',
        'draft',
        { kind: { type: 'string', enum: ['analyst', 'campaign'] }, brief: { type: 'string' } },
        ['kind', 'brief']
    ),
    fakeTool('get_task', 'tasks', 'tasks.get', 'read', { taskId: { type: 'string' } }, ['taskId']),
    fakeTool('pause_task', 'tasks', 'tasks.pause', 'draft', { taskId: { type: 'string' } }, ['taskId']),
    fakeTool('resume_task', 'tasks', 'tasks.resume', 'draft', { taskId: { type: 'string' }, answer: { type: 'string' } }, ['taskId']),
    fakeTool('cancel_task', 'tasks', 'tasks.cancel', 'draft', { taskId: { type: 'string' } }, ['taskId']),
    fakeTool('generate_campaign', 'campanhas', 'campaigns.generate', 'draft', { goal: { type: 'string' } }),
    fakeTool('poll', 'jobs', 'jobs.poll', 'read', { job: { type: 'string' }, requestId: { type: 'string' } }, ['job', 'requestId']),
    fakeTool('request_upload_url', 'imports', 'imports.upload-url', 'draft', {}),
    fakeTool('get_import_mapping', 'imports', 'imports.mapping.get', 'read', { draftId: { type: 'string' } }, ['draftId']),
    fakeTool('list_recipes', 'roteiros', 'recipes.list', 'read', {}),
    fakeTool('load_recipe', 'roteiros', 'recipes.load', 'read', { recipe: { type: 'string' } }, ['recipe'])
];

export const TASK_QUESTION = { text: 'Qual público usar?', options: ['Clientes "VIP"', 'Novos'] };

export const RECIPES = [
    { key: 'black-friday', name: 'Black Friday', whenToUse: 'Planejar ações de Black Friday.', content: '1. Olhe o ano passado.' },
    { key: '../Natal Ação', name: 'Natal', whenToUse: 'Planejar ações de "Natal".', content: '1. Defina o prazo de entrega.' }
];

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

const COMPANY_TOOLS: FakeTool[] = [
    {
        name: 'list_my_companies',
        domain: 'conta',
        cliPath: 'account.companies.list',
        effect: 'read',
        description: 'Lista empresas que o operador pode assumir.',
        inputSchema: { type: 'object', properties: { searchText: { type: 'string' }, page: { type: 'integer' } } }
    },
    {
        name: 'assume_company',
        domain: 'conta',
        cliPath: 'account.companies.assume',
        effect: 'live',
        description: 'Assume uma empresa.',
        inputSchema: { type: 'object', properties: { companyId: { type: 'string' } }, required: ['companyId'] }
    }
];

const DYNAMIC_TOOL: FakeTool = {
    name: 'update_workflow',
    domain: 'workflows',
    cliPath: 'workflows.update',
    effect: 'draft',
    description: 'Edita um workflow.',
    inputSchema: {
        type: 'object',
        properties: { id: { type: 'string' }, name: { type: 'string' }, confirmationId: { type: 'string' } },
        required: ['id']
    }
};

const isSensitive = (tool: FakeTool): boolean => tool.effect === 'live' || tool.effect === 'irreversible';

const serverConfirms = (tool: FakeTool): boolean => tool.alwaysConfirms ?? isSensitive(tool);

const manifestItemOf = (tool: FakeTool): Record<string, unknown> => {
    const alwaysConfirms: boolean = serverConfirms(tool);
    const inputSchema: Record<string, unknown> = alwaysConfirms
        ? {
              ...tool.inputSchema,
              properties: { ...(tool.inputSchema.properties as Record<string, unknown> | undefined), confirmationId: { type: 'string' } }
          }
        : tool.inputSchema;
    return {
        name: tool.name,
        domain: tool.domain,
        cliPath: tool.cliPath,
        effect: tool.effect,
        description: tool.description,
        inputSchema,
        alwaysConfirms
    };
};

const COMPANIES = [
    { id: 'c0ffee00-0000-4000-8000-000000000001', name: 'Loja Exemplo' },
    { id: 'c0ffee00-0000-4000-8000-000000000002', name: 'Outra Loja' }
];

export async function startFakeZoppyApi(options: FakeOptions = {}): Promise<FakeZoppyApi> {
    const resource = 'http://localhost:3000/mcp';
    const clients = new Map<string, string[]>();
    const codes = new Map<string, { clientId: string; redirectUri: string; challenge: string; resource: string }>();
    const accessTokens = new Map<string, Grant>();
    const grants: Grant[] = [];
    const calls: FakeCall[] = [];
    const persona: 'ADMIN' | 'GLOBAL' = options.persona ?? 'ADMIN';
    const tools: FakeTool[] = [...TOOLS, DYNAMIC_TOOL, ...WORK_TOOLS, ...(persona === 'GLOBAL' ? COMPANY_TOOLS : [])];
    const work: WorkState = {
        tasks: new Map(),
        polls: 0,
        tickets: new Set(),
        mappingReads: 0,
        hanging: 0,
        mapping: options.mapping ?? 'READY',
        job: options.job ?? 'READY',
        jobBornFinished: options.jobBornFinished === true
    };
    const uploads: FakeUpload[] = [];
    const maxBytes: number = 25 * 1024 * 1024;
    let activeCompany: { id: string; name: string } | null = persona === 'GLOBAL' ? null : ACTIVE_COMPANY;
    let manifestReads = 0;
    let stale = false;
    let replacement: ReplacedAnswer | undefined;
    let replacedAnswers = 0;
    let challenges = 0;
    const pending = new Map<string, string>();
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
            ...(options.omitScope ? {} : { scope: 'mcp:operate segments:read' })
        };
    };

    const spendRefreshToken = (token: string): void =>
        void grants.find((grant: Grant) => grant.refreshTokens.has(token))?.refreshTokens.set(token, true);

    const server: Server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
        const url = new URL(req.url ?? '/', base);
        const body = await readBody(req);
        const send = (status: number, payload?: unknown, headers: Record<string, string> = {}): void => {
            res.writeHead(status, { 'content-type': 'application/json', ...headers });
            res.end(payload === undefined ? '' : JSON.stringify(payload));
        };

        if (replacement?.path === url.pathname && (!replacement.onlyConfirmed || body.includes('"confirmationId"'))) {
            replacedAnswers += 1;
            if (replacement.spendsRefreshToken) spendRefreshToken(new URLSearchParams(body).get('refresh_token') ?? '');
            res.writeHead(200);
            return void res.end(replacement.body);
        }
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
            if (options.revocationFailure) return send(400, { message: options.revocationFailure.replace('{token}', form.token ?? '') });
            revoked.push(form.token ?? '');
            const grant = grants.find((g: Grant) => g.refreshTokens.has(form.token ?? ''));
            if (grant) grant.revoked = true;
            return send(200);
        }
        if (url.pathname === '/api/mcp/imports/upload' && req.method === 'POST') {
            const authorization: string = req.headers.authorization ?? '';
            const fileName: string | undefined = body.match(/name="file"; filename="([^"]+)"/)?.[1];
            const content: string = body.split('\r\n\r\n')[1]?.split('\r\n--')[0] ?? '';
            const ticket: string = authorization.replace(/^Ticket /, '');
            const status: number = !work.tickets.delete(ticket)
                ? 401
                : Buffer.byteLength(content) > (options.serverMaxBytes ?? maxBytes)
                  ? 413
                  : !/\.(csv|xlsx)$/i.test(fileName ?? '')
                    ? 422
                    : 202;
            uploads.push({ authorization, fileName, content, status });
            if (status === 202) return send(202, { draftId: 'draft-1' });
            return send(status, { title: 'Erro', message: `Envio recusado (${status}).`, errorType: 'MCP_IMPORT', statusCode: status });
        }
        if (url.pathname.startsWith('/api/mcp/')) {
            const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
            const grant = accessTokens.get(token);
            if (!grant || grant.revoked) return send(401, { error: 'invalid_token' });
            const visible = (): FakeTool[] =>
                activeCompany ? tools : tools.filter((tool: FakeTool) => tool.domain === 'conta' || tool.name === 'whoami');
            if (url.pathname === '/api/mcp/tools' && req.method === 'GET') {
                manifestReads += 1;
                return send(200, visible().map(manifestItemOf));
            }
            const name = decodeURIComponent(url.pathname.replace('/api/mcp/tools/', ''));
            const parsed = JSON.parse(body || '{}') as { arguments?: Record<string, unknown>; confirmationId?: string };
            const args = parsed.arguments ?? {};
            calls.push({ name, args, ...(parsed.confirmationId ? { confirmationId: parsed.confirmationId } : {}) });
            const tool = visible().find((item: FakeTool) => item.name === name);
            if (!tool) {
                return send(404, {
                    title: 'Tool não encontrada',
                    message: `Tool ${name} não existe.`,
                    errorType: 'MCP_TOOL_NOT_FOUND',
                    statusCode: 404
                });
            }
            if (serverConfirms(tool) || (tool.name === 'update_workflow' && args.id === 'wf-ativo')) {
                const fingerprint = JSON.stringify([name, args]);
                const id = parsed.confirmationId;
                if (!id || pending.get(id) !== fingerprint || stale) {
                    const confirmationId = `conf-${(challenges += 1)}`;
                    pending.set(confirmationId, fingerprint);
                    const challenge = tool.challenge;
                    return send(409, {
                        title: 'Confirmação necessária',
                        message: 'Esta ação precisa de confirmação.',
                        errorType: 'CONFIRMATION_REQUIRED',
                        statusCode: 409,
                        details: {
                            problems: [],
                            confirmationId,
                            expiresAt: new Date(Date.now() + 600_000).toISOString(),
                            summary:
                                challenge?.summary ??
                                (tool.name === 'update_workflow' ? 'Editar o workflow ativo "Boas-vindas"' : `Executar ${tool.name}`),
                            impact:
                                challenge?.impact ??
                                (tool.name === 'update_workflow' ? 'Muda o fluxo de 120 clientes em andamento.' : undefined),
                            toolName: tool.name,
                            effect: challenge?.effect ?? (tool.name === 'update_workflow' ? 'live' : tool.effect)
                        }
                    });
                }
                pending.delete(id);
            }
            if (name === 'list_my_companies') return send(200, { data: { data: COMPANIES, total: COMPANIES.length }, activeCompany });
            if (options.hangingTools?.includes(name)) return void (work.hanging += 1);
            if (options.toolsWithoutData?.includes(name)) return send(200, { activeCompany });
            if (options.slowTools?.includes(name)) return send(200, { data: STILL_WRITING, activeCompany });
            if (name === 'assume_company') {
                const company = COMPANIES.find((item) => item.id === args.companyId);
                if (!company)
                    return send(404, { title: 'Erro', message: 'Empresa não encontrada.', errorType: 'NOT_FOUND', statusCode: 404 });
                activeCompany = company;
                return send(200, { data: company, activeCompany });
            }
            if (WORK_TOOLS.some((item: FakeTool) => item.name === name)) {
                const ticketMax: number = options.ticketMaxBytes ?? maxBytes;
                return answerWork(
                    work,
                    name,
                    args as Record<string, unknown>,
                    `${base}/api/mcp/imports/upload`,
                    ticketMax,
                    activeCompany,
                    send
                );
            }
            return answerTool(name, args, activeCompany, send);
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
        manifestReads: (): number => manifestReads,
        addTool: (tool: FakeTool): void => void tools.push(tool),
        removeTool: (name: string): void =>
            void tools.splice(
                tools.findIndex((tool: FakeTool) => tool.name === name),
                1
            ),
        staleConfirmations: (): void => void (stale = true),
        uploads,
        hangingCalls: (): number => work.hanging,
        replaceAnswer: (answer: ReplacedAnswer | undefined): void => void (replacement = answer),
        replacedAnswers: (): number => replacedAnswers,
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

export const STILL_WRITING = {
    status: 'PROCESSING',
    message: 'A alteração não terminou em 50s, continua no servidor e ainda pode concluir ou falhar.',
    nextStep: 'Não repita o comando: ele pode gravar ou enviar duas vezes. Aguarde e confira o estado atual antes de tentar de novo.'
};

function answerTool(
    name: string,
    args: unknown,
    activeCompany: { id: string; name: string } | null,
    send: (status: number, payload?: unknown) => void
): void {
    if (name === 'whoami') {
        return send(200, {
            data: {
                user: { id: 'u-1', name: 'Maria Silva', email: 'maria@example.test', role: 'ADMIN' },
                company: activeCompany ? { ...activeCompany, url: null } : null
            },
            activeCompany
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
    if (JSON.stringify(args ?? {}).includes('lenta')) return send(200, { data: STILL_WRITING, activeCompany });
    send(200, { data: { echo: args }, activeCompany });
}

interface FakeTask {
    brief: string;
    reads: number;
    answer?: string;
}

interface WorkState {
    tasks: Map<string, FakeTask>;
    polls: number;
    tickets: Set<string>;
    mappingReads: number;
    hanging: number;
    mapping: 'READY' | 'FAILED' | 'ANALYZING';
    job: JobOutcome;
    jobBornFinished: boolean;
}

function finishedJob(outcome: JobOutcome, requestId: unknown): Record<string, unknown> {
    if (outcome === 'FAILED') return { status: outcome, requestId, reason: 'A geração não encontrou público.' };
    return { status: outcome, requestId, result: { campaignId: 'camp-1', name: 'Volta às aulas' } };
}

const TASK_STEPS = ['Lendo as vendas do mês', 'Comparando com o mês anterior'];

function answerWork(
    work: WorkState,
    name: string,
    args: Record<string, unknown>,
    uploadUrl: string,
    ticketMaxBytes: number,
    activeCompany: { id: string; name: string } | null,
    send: (status: number, payload?: unknown) => void
): void {
    const reply = (data: unknown, extra: Record<string, unknown> = {}): void => send(200, { data, activeCompany, ...extra });
    if (name === 'start_task') {
        const id = `7a5c0000-0000-4000-8000-00000000000${work.tasks.size + 1}`;
        work.tasks.set(id, { brief: String(args.brief ?? ''), reads: 0 });
        return reply({ task: { id, kind: args.kind, status: 'queued', statusLabel: 'na fila', progress: null } });
    }
    if (name === 'get_task' || name === 'pause_task' || name === 'cancel_task' || name === 'resume_task') {
        const task = work.tasks.get(String(args.taskId));
        if (!task) return send(404, { title: 'Erro', message: 'Tarefa não encontrada.', errorType: 'NOT_FOUND', statusCode: 404 });
        if (name === 'get_task' && task.brief.includes('travada') && task.reads >= 1) return void (work.hanging += 1);
        if (name === 'resume_task' && isAwaitingAnswer(task) && !args.answer)
            return send(422, {
                title: 'Erro',
                message: 'A tarefa espera uma resposta.',
                errorType: 'COPILOT_TASK_ANSWER_REJECTED',
                statusCode: 422
            });
        if (name === 'resume_task') task.answer = args.answer as string | undefined;
        return reply({ task: taskView(String(args.taskId), task, name) });
    }
    if (name === 'generate_campaign') {
        if (work.jobBornFinished) return reply(finishedJob(work.job, 'req-1'));
        return reply(
            { status: 'PROCESSING', requestId: 'req-1' },
            { poll: { tool: 'poll', arguments: { job: 'campaign', requestId: 'req-1' } } }
        );
    }
    if (name === 'poll') {
        work.polls += 1;
        if (work.polls < 3) return reply({ status: 'PROCESSING', requestId: args.requestId });
        return reply(finishedJob(work.job, args.requestId));
    }
    if (name === 'list_recipes')
        return reply({ recipes: RECIPES.map(({ key, name: title, whenToUse }) => ({ key, name: title, whenToUse })) });
    if (name === 'load_recipe') {
        const recipe = RECIPES.find((item) => item.key === args.recipe);
        if (!recipe)
            return send(422, { title: 'Erro', message: 'Roteiro não encontrado.', errorType: 'RECIPE_NOT_FOUND', statusCode: 422 });
        return reply({ recipe: { key: recipe.key, name: recipe.name, content: recipe.content } });
    }
    if (name === 'request_upload_url') {
        const ticket = `tkt_${randomBytes(12).toString('hex')}`;
        work.tickets.add(ticket);
        return reply({
            uploadUrl,
            ticket,
            expiresAt: new Date(Date.now() + 600_000).toISOString(),
            maxBytes: ticketMaxBytes,
            acceptedExtensions: ['csv', 'xlsx'],
            curl: `curl -X POST '${uploadUrl}' -H 'Authorization: Ticket ${ticket}' -F 'file=@<arquivo>'`,
            next: 'get_import_mapping'
        });
    }
    work.mappingReads += 1;
    const status: string = work.mappingReads > 1 ? work.mapping : 'ANALYZING';
    const ready: boolean = status === 'READY';
    return reply({
        draftId: args.draftId,
        status,
        fileName: 'clientes.csv',
        mappingText: ready ? 'nome → Nome · email → E-mail' : null,
        columnsToReview: ready ? ['telefone'] : [],
        message: ready ? 'Confirme as colunas de columnsToReview.' : 'Ainda analisando.'
    });
}

function isAwaitingAnswer(task: FakeTask): boolean {
    return task.brief.includes('perguntar') && task.reads > 3 && !task.answer;
}

function taskView(id: string, task: FakeTask, action: string): Record<string, unknown> {
    if (action === 'pause_task') return { id, status: 'paused', statusLabel: 'pausada', progress: null };
    if (action === 'cancel_task') return { id, status: 'canceled', statusLabel: 'cancelada', progress: null };
    if (action === 'resume_task')
        return { id, status: 'queued', statusLabel: 'na fila', progress: null, pauseReason: null, question: null };
    task.reads += 1;
    const running = (step: number): Record<string, unknown> => ({
        id,
        status: 'running',
        statusLabel: 'rodando',
        progress: { step, toolName: 'query_metrics', text: TASK_STEPS[step - 1] ?? 'Trabalhando' }
    });
    if (task.brief.includes('lenta')) return running(1);
    if (task.reads === 1) return { id, status: 'queued', statusLabel: 'na fila', progress: null };
    if (task.reads <= 3) return running(task.reads - 1);
    if (isAwaitingAnswer(task))
        return {
            id,
            status: 'paused',
            statusLabel: 'esperando resposta',
            progress: null,
            pauseReason: 'awaiting_answer',
            question: TASK_QUESTION
        };
    if (task.brief.includes('falhar'))
        return { id, status: 'failed', statusLabel: 'falhou', progress: null, failureReason: 'Sem dados de vendas.' };
    return {
        id,
        status: 'completed',
        statusLabel: 'concluída',
        progress: null,
        summary: { text: 'Vendas subiram 12% no mês.', aggregates: [], ids: [] }
    };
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
