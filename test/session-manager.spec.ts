import { describe, expect, it } from 'vitest';
import { SessionManager } from '../src/auth/session-manager.js';
import { Session, SessionStore, StoreData } from '../src/auth/session-store.js';

const session = (env: string): Session => ({ env, accessToken: `token-${env}`, accessExpiresAt: Date.now() + 3_600_000 }) as Session;

function managerWith(requestedEnv?: string): { sessions: SessionManager; data: StoreData } {
    const data: StoreData = { activeEnv: 'prod', sessions: { prod: session('prod'), dev: session('dev') } };
    const store = { read: async () => data } as unknown as SessionStore;
    return { sessions: new SessionManager(store, requestedEnv), data };
}

describe('SessionManager', () => {
    it('SM1 login em outro terminal no meio do comando não troca o ambiente do comando', async () => {
        const { sessions, data } = managerWith();
        const first = await sessions.current();
        data.activeEnv = 'dev';

        const later = await sessions.accessToken();

        expect([first.env, later.session.env, later.token]).toEqual(['prod', 'prod', 'token-prod']);
    });

    it('SM2 ambiente pedido na linha de comando vale mais que o ativo', async () => {
        const { sessions } = managerWith('dev');

        expect((await sessions.current()).env).toBe('dev');
    });
});
