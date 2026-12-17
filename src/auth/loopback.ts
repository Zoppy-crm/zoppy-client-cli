import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';
import { CliError, ExitCode } from '../output/exit-codes.js';

export interface LoopbackReceiver {
    redirectUri: string;
    /** Resolves with the authorization code once the browser comes back with the expected state. */
    waitForCode(): Promise<string>;
    close(): void;
}

const CALLBACK_PATH = '/callback';

export async function startLoopbackReceiver(expectedState: string, timeoutMs: number): Promise<LoopbackReceiver> {
    let settle: { resolve: (code: string) => void; reject: (error: Error) => void } | undefined;
    const result: Promise<string> = new Promise<string>((resolve: (code: string) => void, reject: (error: Error) => void) => {
        settle = { resolve, reject };
    });
    const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => handle(req, res, expectedState, settle));
    await new Promise<void>((resolve: () => void) => server.listen(0, '127.0.0.1', resolve));
    const port: number = (server.address() as AddressInfo).port;
    const timer: NodeJS.Timeout = setTimeout(
        () => settle?.reject(new CliError('Tempo esgotado esperando a autorização no navegador.', ExitCode.Unauthenticated)),
        timeoutMs
    );
    const close = (): void => {
        clearTimeout(timer);
        server.close();
        server.closeAllConnections();
    };
    return {
        redirectUri: `http://127.0.0.1:${port}${CALLBACK_PATH}`,
        waitForCode: async (): Promise<string> => {
            try {
                return await result;
            } finally {
                close();
            }
        },
        close
    };
}

function handle(
    req: IncomingMessage,
    res: ServerResponse,
    expectedState: string,
    settle: { resolve: (code: string) => void; reject: (error: Error) => void } | undefined
): void {
    const url: URL = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname !== CALLBACK_PATH) {
        res.writeHead(404).end();
        return;
    }
    const state: string | null = url.searchParams.get('state');
    const code: string | null = url.searchParams.get('code');
    const error: string | null = url.searchParams.get('error');
    if (state !== expectedState) {
        reply(res, 400, 'Resposta de autorização inválida. Volte ao terminal e rode "zoppy login" de novo.');
        return;
    }
    if (error || !code) {
        reply(res, 400, 'Autorização não concedida. Você pode fechar esta aba.');
        settle?.reject(
            new CliError(`Autorização recusada: ${url.searchParams.get('error_description') ?? error ?? 'sem código'}`, ExitCode.Forbidden)
        );
        return;
    }
    reply(res, 200, 'Pronto! A Zoppy CLI está conectada. Você pode fechar esta aba e voltar ao terminal.');
    settle?.resolve(code);
}

function reply(res: ServerResponse, status: number, message: string): void {
    res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', connection: 'close' });
    res.end(`<!doctype html><meta charset="utf-8"><title>Zoppy CLI</title><p style="font-family:sans-serif">${message}</p>`);
}
