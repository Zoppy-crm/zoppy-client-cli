import { failFromResponse, HttpResponse, isFilledText, recordOf, request } from '../api/http.js';
import { CliError, ExitCode } from '../output/exit-codes.js';

export const CLIENT_NAME = 'zoppy-cli';
export const REGISTERED_REDIRECT_URI = 'http://127.0.0.1/callback';

export interface TokenResponse {
    access_token: string;
    refresh_token: string;
    token_type: string;
    expires_in: number;
    scope?: string;
}

export class OAuthInvalidGrantError extends CliError {
    public constructor(message: string, details?: unknown) {
        super(message, ExitCode.Unauthenticated, details);
    }
}

export async function registerClient(registrationEndpoint: string): Promise<string> {
    const response: HttpResponse = await request(registrationEndpoint, {
        json: { client_name: CLIENT_NAME, redirect_uris: [REGISTERED_REDIRECT_URI], token_endpoint_auth_method: 'none' }
    });
    if (response.status !== 201 && response.status !== 200) failFromResponse(response, 'Registro do cliente OAuth recusado');
    const clientId: unknown = recordOf(response.body).client_id;
    if (typeof clientId !== 'string') throw new CliError('Registro do cliente OAuth sem client_id.', ExitCode.Generic);
    return clientId;
}

export async function exchangeCode(
    tokenEndpoint: string,
    params: { clientId: string; code: string; redirectUri: string; verifier: string; resource: string }
): Promise<TokenResponse> {
    return tokenRequest(tokenEndpoint, {
        grant_type: 'authorization_code',
        client_id: params.clientId,
        code: params.code,
        redirect_uri: params.redirectUri,
        code_verifier: params.verifier,
        resource: params.resource
    });
}

export async function refreshTokens(tokenEndpoint: string, params: { clientId: string; refreshToken: string }): Promise<TokenResponse> {
    return tokenRequest(tokenEndpoint, { grant_type: 'refresh_token', client_id: params.clientId, refresh_token: params.refreshToken });
}

export async function revokeToken(revocationEndpoint: string, params: { clientId: string; token: string }): Promise<void> {
    const response: HttpResponse = await request(revocationEndpoint, { form: { client_id: params.clientId, token: params.token } });
    if (response.status !== 200) failFromResponse(response, 'Revogação recusada');
}

async function tokenRequest(tokenEndpoint: string, form: Record<string, string>): Promise<TokenResponse> {
    const response: HttpResponse = await request(tokenEndpoint, { form });
    if (response.status === 200) return tokensOf(response.body);
    const error: unknown = (response.body as { error?: unknown } | undefined)?.error;
    if (error === 'invalid_grant' || error === 'invalid_client') {
        throw new OAuthInvalidGrantError('Sessão expirada ou revogada. Rode "zoppy login".', response.body);
    }
    failFromResponse(response, 'Troca de token recusada');
}

function tokensOf(body: unknown): TokenResponse {
    const { access_token, refresh_token, expires_in, scope }: Record<string, unknown> = recordOf(body);
    const hasTokens: boolean = isFilledText(access_token) && isFilledText(refresh_token) && typeof expires_in === 'number';
    if (hasTokens && (scope === undefined || typeof scope === 'string')) return body as TokenResponse;
    throw new CliError(
        'O servidor de login respondeu sem os dados da sessão; a sessão guardada não mudou. Tente de novo em instantes.',
        ExitCode.Transient
    );
}
