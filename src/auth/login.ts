import { EnvironmentTarget } from '../config/environments.js';
import { printInfo } from '../output/output.js';
import { openBrowser } from './browser.js';
import { discover, DiscoveredServer } from './discovery.js';
import { startLoopbackReceiver, LoopbackReceiver } from './loopback.js';
import { exchangeCode, registerClient, TokenResponse } from './oauth-client.js';
import { createPkcePair, createState, PkcePair } from './pkce.js';
import { emptyStore, Session, SessionStore, StoreData, UnreadableStoreError } from './session-store.js';

const LOGIN_TIMEOUT_MS = 5 * 60_000;

export async function login(target: EnvironmentTarget, store: SessionStore): Promise<Session> {
    const server: DiscoveredServer = await discover(target);
    // A fresh registration per login: a cached client id deleted on the server would strand the user on the consent page.
    const clientId: string = await registerClient(server.metadata.registration_endpoint);
    const tokens: TokenResponse = await authorize(server, clientId);
    const session: Session = {
        env: target.name,
        apiUrl: server.apiUrl,
        resource: server.resource,
        clientId,
        tokenEndpoint: server.metadata.token_endpoint,
        revocationEndpoint: server.metadata.revocation_endpoint ?? `${server.apiUrl}/api/oauth/revoke`,
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token,
        accessExpiresAt: Date.now() + tokens.expires_in * 1000,
        scope: tokens.scope ?? requestedScope(server)
    };
    await store.withLock(async () => {
        const data: StoreData = await readOrStartOver(store);
        data.sessions[target.name] = session;
        data.activeEnv = target.name;
        await store.write(data);
    });
    return session;
}

/** A store this machine cannot open holds nothing usable: the fresh login replaces it, saying so. */
async function readOrStartOver(store: SessionStore): Promise<StoreData> {
    try {
        return await store.read();
    } catch (error) {
        if (!(error instanceof UnreadableStoreError)) throw error;
        printInfo(`Aviso: ${store.filePath} não abre nesta máquina e foi substituído; sessões de outros ambientes precisam de novo login.`);
        return emptyStore();
    }
}

async function authorize(server: DiscoveredServer, clientId: string): Promise<TokenResponse> {
    const pkce: PkcePair = createPkcePair();
    const state: string = createState();
    const receiver: LoopbackReceiver = await startLoopbackReceiver(state, LOGIN_TIMEOUT_MS);
    try {
        const url: string = buildAuthorizeUrl(server, clientId, receiver.redirectUri, pkce.challenge, state);
        printInfo(`Abrindo o navegador para autorizar a Zoppy CLI. Se não abrir, acesse:\n${url}`);
        openBrowser(url);
        const code: string = await receiver.waitForCode();
        return await exchangeCode(server.metadata.token_endpoint, {
            clientId,
            code,
            redirectUri: receiver.redirectUri,
            verifier: pkce.verifier,
            resource: server.resource
        });
    } finally {
        receiver.close();
    }
}

function requestedScope(server: DiscoveredServer): string {
    return (server.metadata.scopes_supported ?? ['mcp:operate']).join(' ');
}

export function buildAuthorizeUrl(
    server: DiscoveredServer,
    clientId: string,
    redirectUri: string,
    challenge: string,
    state: string
): string {
    const url: URL = new URL(server.metadata.authorization_endpoint);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('code_challenge', challenge);
    url.searchParams.set('code_challenge_method', 'S256');
    url.searchParams.set('scope', requestedScope(server));
    url.searchParams.set('resource', server.resource);
    url.searchParams.set('state', state);
    return url.toString();
}
