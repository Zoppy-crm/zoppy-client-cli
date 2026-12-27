import { login } from '../auth/login.js';
import { revokeToken } from '../auth/oauth-client.js';
import { scopesOf, Session, StoreData, UnreadableStoreError } from '../auth/session-store.js';
import { resolveEnvironment } from '../config/environments.js';
import { CliError } from '../output/exit-codes.js';
import { printData, printInfo } from '../output/output.js';
import { CommandContext } from './context.js';

export async function loginCommand(ctx: CommandContext, envName: string | undefined): Promise<void> {
    const session: Session = await login(resolveEnvironment(envName), ctx.store);
    printData(
        {
            env: session.env,
            apiUrl: session.apiUrl,
            scopes: scopesOf(session),
            accessExpiresAt: new Date(session.accessExpiresAt).toISOString(),
            storage: ctx.store.storage
        },
        ctx.output,
        () => `Conectado em ${session.env} (${session.apiUrl}). Sessão guardada em: ${ctx.store.storage}.`
    );
}

export async function logoutCommand(ctx: CommandContext): Promise<void> {
    try {
        await logoutSession(ctx);
    } catch (error) {
        if (!(error instanceof UnreadableStoreError)) throw error;
        // Nothing in it can be read, so nothing can be revoked: the grant expires on the server by itself.
        await ctx.store.withLock(() => ctx.store.remove());
        printData(
            { loggedOut: true, revoked: false, storeRemoved: true },
            ctx.output,
            () => `Credenciais ilegíveis removidas (${ctx.store.filePath}).`
        );
    }
}

async function logoutSession(ctx: CommandContext): Promise<void> {
    const removed: Session | undefined = await ctx.store.withLock(async () => {
        const data: StoreData = await ctx.store.read();
        const env: string | undefined = ctx.requestedEnv ?? data.activeEnv;
        const session: Session | undefined = env ? data.sessions[env] : undefined;
        if (!session || !env) return undefined;
        delete data.sessions[env];
        if (data.activeEnv === env) data.activeEnv = Object.keys(data.sessions)[0];
        // The last session out takes the file and its keychain key with it.
        if (Object.keys(data.sessions).length === 0) await ctx.store.remove();
        else await ctx.store.write(data);
        return session;
    });
    if (!removed) {
        printData({ loggedOut: false }, ctx.output, () => 'Nenhuma sessão ativa.');
        return;
    }
    await ctx.manifest.forget(removed.env);
    const revoked: boolean = await revokeQuietly(removed);
    printData({ loggedOut: true, env: removed.env, revoked }, ctx.output, () => `Sessão de ${removed.env} encerrada.`);
}

export async function whoamiCommand(ctx: CommandContext): Promise<void> {
    const result = await ctx.mcp.callTool('whoami', {});
    await ctx.manifest.observeCompany(result.activeCompany);
    const session: Session = await ctx.sessions.current();
    const data: Record<string, unknown> = (result.data ?? {}) as Record<string, unknown>;
    const view: Record<string, unknown> = {
        ...data,
        activeCompany: result.activeCompany,
        env: session.env,
        apiUrl: session.apiUrl,
        scopes: scopesOf(session)
    };
    printData(view, ctx.output, () => renderWhoami(data, session));
}

/** Local logout always happens; a server that cannot be reached only leaves the grant to expire on its own (7 days). */
async function revokeQuietly(session: Session): Promise<boolean> {
    try {
        await revokeToken(session.revocationEndpoint, { clientId: session.clientId, token: session.refreshToken });
        return true;
    } catch (error) {
        printInfo(`Aviso: não foi possível revogar a sessão no servidor (${error instanceof CliError ? error.message : String(error)}).`);
        return false;
    }
}

function renderWhoami(data: Record<string, unknown>, session: Session): string {
    const user: Record<string, unknown> = (data.user ?? {}) as Record<string, unknown>;
    const company: Record<string, unknown> | null = (data.company ?? null) as Record<string, unknown> | null;
    const companyText: string = company ? `${String(company.name)} (${String(company.id)})` : 'nenhuma selecionada';
    return [
        `Usuário: ${String(user.name ?? '')} <${String(user.email ?? '')}> (${String(user.role ?? '')})`,
        `Empresa: ${companyText}`,
        `Ambiente: ${session.env} (${session.apiUrl})`,
        `Escopos: ${scopesOf(session).join(' ')}`
    ].join('\n');
}
