import { CliError, ExitCode } from '../output/exit-codes.js';

export const ENVIRONMENTS = ['prod'] as const;
export const CUSTOM_ENV = 'custom';

const MCP_HOSTS: Record<(typeof ENVIRONMENTS)[number], string> = {
    prod: 'https://mcp.zoppy.com.br'
};

export interface EnvironmentTarget {
    name: string;
    resourceMetadataUrl?: string;
    apiUrl?: string;
    resource?: string;
}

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

export function mcpServerUrl(requested: string | undefined, env: NodeJS.ProcessEnv = process.env): string {
    const target: EnvironmentTarget = resolveEnvironment(requested, env);
    if (target.resource) return target.resource;
    if (env.ZOPPY_MCP_URL) return env.ZOPPY_MCP_URL;
    return `${MCP_HOSTS[target.name as (typeof ENVIRONMENTS)[number]]}/mcp`;
}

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
