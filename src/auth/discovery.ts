import { failFromResponse, HttpResponse, request } from '../api/http.js';
import { EnvironmentTarget, stripTrailingSlash } from '../config/environments.js';
import { CliError, ExitCode } from '../output/exit-codes.js';

export interface AuthorizationServerMetadata {
    issuer: string;
    authorization_endpoint: string;
    token_endpoint: string;
    registration_endpoint: string;
    revocation_endpoint?: string;
    scopes_supported?: string[];
    code_challenge_methods_supported?: string[];
}

export interface DiscoveredServer {
    apiUrl: string;
    resource: string;
    metadata: AuthorizationServerMetadata;
}

export async function discover(target: EnvironmentTarget): Promise<DiscoveredServer> {
    const { apiUrl, resource } = await resolveResource(target);
    const response: HttpResponse = await request(`${apiUrl}/.well-known/oauth-authorization-server`);
    if (response.status !== 200) failFromResponse(response, 'Servidor de autorização não respondeu a descoberta');
    const metadata: AuthorizationServerMetadata = response.body as AuthorizationServerMetadata;
    if (!metadata.code_challenge_methods_supported?.includes('S256')) {
        throw new CliError('O servidor de autorização não oferece PKCE S256.', ExitCode.Generic);
    }
    return { apiUrl, resource, metadata };
}

async function resolveResource(target: EnvironmentTarget): Promise<{ apiUrl: string; resource: string }> {
    if (target.apiUrl && target.resource) return { apiUrl: target.apiUrl, resource: target.resource };
    if (!target.resourceMetadataUrl) throw new CliError('Ambiente sem endereço de descoberta.', ExitCode.InvalidArgument);
    const response: HttpResponse = await request(target.resourceMetadataUrl);
    if (response.status !== 200) failFromResponse(response, 'O MCP do ambiente não respondeu a descoberta');
    const body: { resource?: string; authorization_servers?: string[] } = response.body as {
        resource?: string;
        authorization_servers?: string[];
    };
    const authorizationServer: string | undefined = body.authorization_servers?.[0];
    if (!body.resource || !authorizationServer) throw new CliError('Metadados do recurso MCP incompletos.', ExitCode.Generic);
    return { apiUrl: stripTrailingSlash(authorizationServer), resource: body.resource };
}
