import { ENVIRONMENTS } from '../config/environments.js';
import { CliError, ExitCode } from '../output/exit-codes.js';
import { refreshTokens, TokenResponse } from './oauth-client.js';
import { Session, SessionStore, StoreData } from './session-store.js';

const EXPIRY_SKEW_MS = 30_000;

export class SessionManager {
    private env: string | undefined;
    private clientId: string | undefined;

    public constructor(
        private readonly store: SessionStore,
        private readonly requestedEnv: string | undefined
    ) {
        this.env = requestedEnv;
    }

    public async current(): Promise<Session> {
        const data: StoreData = await this.store.read();
        return this.pick(data);
    }

    public async accessToken(): Promise<{ session: Session; token: string }> {
        const session: Session = await this.current();
        if (session.accessExpiresAt - EXPIRY_SKEW_MS > Date.now()) return { session, token: session.accessToken };
        return this.refresh(session.accessToken);
    }

    public async refresh(staleAccessToken: string): Promise<{ session: Session; token: string }> {
        return this.store.withLock(async () => {
            const data: StoreData = await this.store.read();
            const session: Session = this.pick(data);
            if (session.accessToken !== staleAccessToken && session.accessExpiresAt - EXPIRY_SKEW_MS > Date.now()) {
                return { session, token: session.accessToken };
            }
            const tokens: TokenResponse = await refreshTokens(session.tokenEndpoint, {
                clientId: session.clientId,
                refreshToken: session.refreshToken
            });
            const renewed: Session = {
                ...session,
                accessToken: tokens.access_token,
                refreshToken: tokens.refresh_token,
                accessExpiresAt: Date.now() + tokens.expires_in * 1000,
                scope: tokens.scope ?? session.scope
            };
            data.sessions[renewed.env] = renewed;
            await this.store.write(data);
            return { session: renewed, token: renewed.accessToken };
        });
    }

    private pick(data: StoreData): Session {
        const env: string | undefined = this.env ?? data.activeEnv;
        const session: Session | undefined = env ? data.sessions[env] : undefined;
        if (!session) {
            const hint: string =
                this.requestedEnv && (ENVIRONMENTS as readonly string[]).includes(this.requestedEnv) ? ` --env ${this.requestedEnv}` : '';
            throw new CliError(`Você não está autenticado${env ? ` em ${env}` : ''}. Rode "zoppy login${hint}".`, ExitCode.Unauthenticated);
        }
        if (this.clientId !== undefined && this.clientId !== session.clientId) {
            throw new CliError(
                'O login mudou em outro terminal e este comando parou. Confira o estado atual antes de repetir.',
                ExitCode.Conflict
            );
        }
        this.env = env;
        this.clientId = session.clientId;
        return session;
    }
}
