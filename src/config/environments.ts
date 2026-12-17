import { CliError, ExitCode } from '../output/exit-codes.js';

export const ENVIRONMENTS = ['prod', 'staging', 'mirror', 'dev'] as const;
/** Session name used when ZOPPY_API_URL + ZOPPY_MCP_RESOURCE point the CLI at a server outside the known environments. */
export const CUSTOM_ENV = 'custom';
export type EnvironmentName = (typeof ENVIRONMENTS)[number] | typeof CUSTOM_ENV;

const MCP_HOSTS: Record<(typeof ENVIRONMENTS)[number], string> = {
    prod: 'https://mcp.zoppy.com.br',
    staging: 'https://mcp-staging.zoppy.com.br',
    mirror: 'https://mcp-mirror.zoppy.com.br',
    dev: 'https://mcp-dev.zoppy.com.br'
};

export interface EnvironmentTarget {
    name: EnvironmentName;
    /** Protected Resource Metadata (RFC 9728) of the MCP edge, which names the resource and the authorization server. */
    resourceMetadataUrl?: string;
    /** Explicit pair, used when there is no MCP edge to discover from (local api). */
    apiUrl?: string;
    resource?: string;
}

export function resolveEnvironment(requested: string | undefined, env: NodeJS.ProcessEnv = process.env): EnvironmentTarget {
    if (env.ZOPPY_API_URL && env.ZOPPY_MCP_RESOURCE) {
        return { name: CUSTOM_ENV, apiUrl: stripTrailingSlash(env.ZOPPY_API_URL), resource: env.ZOPPY_MCP_RESOURCE };
    }
    const name: string = requested ?? 'prod';
    if (!isKnownEnvironment(name)) {
        throw new CliError(`Ambiente desconhecido: ${name}. Use um destes: ${ENVIRONMENTS.join(', ')}.`, ExitCode.InvalidArgument);
    }
    return { name, resourceMetadataUrl: `${MCP_HOSTS[name]}/.well-known/oauth-protected-resource/mcp` };
}

export function stripTrailingSlash(url: string): string {
    return url.replace(/\/+$/, '');
}

function isKnownEnvironment(name: string): name is (typeof ENVIRONMENTS)[number] {
    return (ENVIRONMENTS as readonly string[]).includes(name);
}
