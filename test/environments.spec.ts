import { describe, expect, it } from 'vitest';
import { requestedSessionName, resolveEnvironment } from '../src/config/environments.js';

describe('resolveEnvironment', () => {
    it('E29 padrão é prod, descoberto pelo MCP público', () => {
        expect(resolveEnvironment(undefined, {})).toEqual({
            name: 'prod',
            resourceMetadataUrl: 'https://mcp.zoppy.com.br/.well-known/oauth-protected-resource/mcp'
        });
    });

    it('E30 ambiente interno vem de ZOPPY_MCP_URL, e a sessão leva o host como nome', () => {
        const env = { ZOPPY_MCP_URL: 'https://mcp-staging.example.test/mcp' };

        expect(resolveEnvironment(undefined, env)).toEqual({
            name: 'mcp-staging.example.test',
            resourceMetadataUrl: 'https://mcp-staging.example.test/.well-known/oauth-protected-resource/mcp'
        });
        expect(requestedSessionName(undefined, env)).toBe('mcp-staging.example.test');
    });

    it('E31 --env aceita só prod', () => {
        expect(() => resolveEnvironment('staging', {})).toThrow('Use um destes: prod.');
    });
});
