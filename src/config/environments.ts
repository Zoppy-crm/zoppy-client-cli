import { CliError, ExitCode } from '../output/exit-codes.js';

/** Public environments selectable with --env. Internal ones are reached through ZOPPY_MCP_URL. */
export const ENVIRONMENTS = ['prod'] as const;
/** Session name used when ZOPPY_API_URL + ZOPPY_MCP_RESOURCE point the CLI at a server with no MCP edge (local api). */
export const CUSTOM_ENV = 'custom';

const MCP_HOSTS: Record<(typeof ENVIRONMENTS)[number], string> = {
    prod: 'https://mcp.zoppy.com.br'
};

export interface EnvironmentTarget {
    /** Session name: `prod`, the host of ZOPPY_MCP_URL, or `custom`. */
    name: string;
    /** Protected Resource Metadata (RFC 9728) of the MCP edge, which names the resource and the authorization server. */
    resourceMetadataUrl?: string;
    /** Explicit pair, used when there is no MCP edge to discover from (local api). */
    apiUrl?: string;
    resource?: string;
}

/**
 * Which server the command talks to. Environment variables win over --env:
 * ZOPPY_API_URL + ZOPPY_MCP_RESOURCE (explicit, no discovery), then ZOPPY_MCP_URL (any MCP edge, discovered).
 */
export function resolveEnvironment(requested: string | undefined, env: NodeJS.ProcessEnv = process.env): EnvironmentTarget {
    if (env.ZOPPY_API_URL && env.ZOPPY_MCP_RESOURCE) {
        return { name: CUSTOM_ENV, apiUrl: stripTrailingSlash(env.ZOPPY_API_URL), resource: env.ZOPPY_MCP_RESOURCE };
    }
    if (env.ZOPPY_MCP_URL) {
        const origin: URL = parseUrl(env.ZOPPY_MCP_URL, 'ZOPPY_MCP_URL');
        return { name: origin.host, resourceMetadataUrl: `${origin.origin}/.well-known/oauth-protected-resource/mcp` };
    }
    const name: string = requested ?? 'prod';
    if (!isPublicEnvironment(name)) {
        throw new CliError(`Ambiente desconhecido: ${name}. Use um destes: ${ENVIRONMENTS.join(', ')}.`, ExitCode.InvalidArgument);
    }
    return { name, resourceMetadataUrl: `${MCP_HOSTS[name]}/.well-known/oauth-protected-resource/mcp` };
}

/**
 * The remote MCP endpoint an agent connects to (`zoppy agent setup`): ZOPPY_MCP_URL as given, the resource of a local
 * api (ZOPPY_API_URL + ZOPPY_MCP_RESOURCE), or the public host of the environment.
 */
export function mcpServerUrl(requested: string | undefined, env: NodeJS.ProcessEnv = process.env): string {
    const target: EnvironmentTarget = resolveEnvironment(requested, env);
    if (target.resource) return target.resource;
    if (env.ZOPPY_MCP_URL) return env.ZOPPY_MCP_URL;
    return `${MCP_HOSTS[target.name as (typeof ENVIRONMENTS)[number]]}/mcp`;
}

/** Session the command reads: the one the environment variables or --env name, else the active one (undefined). */
export function requestedSessionName(requested: string | undefined, env: NodeJS.ProcessEnv = process.env): string | undefined {
    if ((env.ZOPPY_API_URL && env.ZOPPY_MCP_RESOURCE) || env.ZOPPY_MCP_URL) return resolveEnvironment(requested, env).name;
    return requested;
}

export function stripTrailingSlash(url: string): string {
    return url.replace(/\/+$/, '');
}

function parseUrl(value: string, variable: string): URL {
    try {
        return new URL(value);
    } catch {
        throw new CliError(`${variable} não é uma URL válida: ${value}`, ExitCode.InvalidArgument);
    }
}

function isPublicEnvironment(name: string): name is (typeof ENVIRONMENTS)[number] {
    return (ENVIRONMENTS as readonly string[]).includes(name);
}
