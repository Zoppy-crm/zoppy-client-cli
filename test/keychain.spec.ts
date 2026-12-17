import { describe, expect, it } from 'vitest';
import { CommandResult, defaultVault, MacKeychain, SecretServiceVault, VaultUnavailableError } from '../src/auth/keychain.js';

interface Recorded {
    command: string;
    args: string[];
    input?: string;
}

/** Answers each command with the next result and records how it was called. */
function fakeRunner(results: CommandResult[]): { run: (c: string, a: string[], i?: string) => Promise<CommandResult>; calls: Recorded[] } {
    const calls: Recorded[] = [];
    return {
        calls,
        run: async (command: string, args: string[], input?: string): Promise<CommandResult> => {
            calls.push({ command, args, input });
            return results.shift() as CommandResult;
        }
    };
}

const ok = (stdout = ''): CommandResult => ({ code: 0, stdout, stderr: '' });

describe('keychain do sistema', () => {
    it('KC1 Linux: secret-tool recebe a chave no stdin, nunca como argumento; item ausente é undefined', async () => {
        const { run, calls } = fakeRunner([ok(), { code: 1, stdout: '', stderr: '' }, ok('abc123\n')]);
        const vault = new SecretServiceVault('/home/ana/.config/zoppy', run);

        await vault.set('abc123');
        const missing: string | undefined = await vault.get();
        const found: string | undefined = await vault.get();

        expect(calls[0]).toEqual({
            command: 'secret-tool',
            args: ['store', '--label=Zoppy CLI', 'service', 'zoppy-cli', 'account', '/home/ana/.config/zoppy'],
            input: 'abc123'
        });
        expect(missing).toBeUndefined();
        expect(found).toBe('abc123');
    });

    it('KC2 Linux sem Secret Service (sem D-Bus): indisponível, para o store cair no arquivo', async () => {
        const { run } = fakeRunner([{ code: 1, stdout: '', stderr: 'Cannot autolaunch D-Bus without X11 $DISPLAY' }]);

        await expect(new SecretServiceVault('/cfg', run).get()).rejects.toBeInstanceOf(VaultUnavailableError);
    });

    it('KC3 macOS: a chave vai pelo stdin do security -i (nunca no ps), com -U; 44 é item ausente; outro erro é indisponível', async () => {
        const { run, calls } = fakeRunner([
            ok(),
            { code: 44, stdout: '', stderr: 'could not be found' },
            { code: 51, stdout: '', stderr: 'User interaction is not allowed.' }
        ]);
        const vault = new MacKeychain('/Users/ana/.config/zoppy', run);

        await vault.set('abc123');

        expect(calls[0]?.args).toEqual(['-i']);
        expect(calls[0]?.input).toBe('add-generic-password -U -s "zoppy-cli" -a "/Users/ana/.config/zoppy" -l "Zoppy CLI" -w "abc123"\n');
        expect(await vault.get()).toBeUndefined();
        await expect(vault.get()).rejects.toBeInstanceOf(VaultUnavailableError);
    });

    it('KC5 macOS: comando do security -i que falha (erro no stderr, mesmo com exit 0) é indisponível; aspas no caminho escapadas', async () => {
        const { run, calls } = fakeRunner([{ code: 0, stdout: '', stderr: 'add-generic-password: User interaction is not allowed.' }]);

        await expect(new MacKeychain('/Users/a"b\\c', run).set('abc123')).rejects.toBeInstanceOf(VaultUnavailableError);
        expect(calls[0]?.input).toContain('-a "/Users/a\\"b\\\\c"');
    });

    it('KC4 escolha: macOS e Linux têm keychain; outro sistema ou ZOPPY_NO_KEYCHAIN=1 ficam só com o arquivo', () => {
        expect(defaultVault('/cfg', {}, 'darwin')).toBeInstanceOf(MacKeychain);
        expect(defaultVault('/cfg', {}, 'linux')).toBeInstanceOf(SecretServiceVault);
        expect(defaultVault('/cfg', {}, 'win32')).toBeNull();
        expect(defaultVault('/cfg', { ZOPPY_NO_KEYCHAIN: '1' }, 'linux')).toBeNull();
    });
});
