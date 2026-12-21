// Smoke of the real OS keychain (CI only: macOS `security`, Linux Secret Service). Uses the built dist and a temp
// config dir, so the keychain item is unique to this run and is removed at the end.
import assert from 'node:assert/strict';
import console from 'node:console';
import process from 'node:process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultVault } from '../dist/auth/keychain.js';
import { FILE_STORAGE, SessionStore } from '../dist/auth/session-store.js';

const dir = await mkdtemp(join(tmpdir(), 'zoppy-keychain-smoke-'));
const vault = defaultVault(dir, process.env);
assert.ok(vault, `sem keychain para ${process.platform}`);
const data = { activeEnv: 'prod', sessions: { prod: { env: 'prod', accessToken: 'smoke-token' } } };
try {
    const writer = new SessionStore(dir, 'machine-secret-que-nao-abre', vault);
    await writer.write(data);
    assert.notEqual(writer.storage, FILE_STORAGE, 'a chave caiu no fallback do arquivo');
    const file = JSON.parse(await readFile(join(dir, 'credentials.enc'), 'utf8'));
    assert.equal(file.key, 'keychain');
    assert.ok(!JSON.stringify(file).includes('smoke-token'), 'token em claro no arquivo');

    const reader = new SessionStore(dir, 'outra-maquina', defaultVault(dir, process.env));
    assert.deepEqual(await reader.read(), data);

    await reader.remove();
    assert.equal(await defaultVault(dir, process.env).get(), undefined, 'o item ficou no keychain');
    console.log(`keychain ok: ${writer.storage}`);
} finally {
    await defaultVault(dir, process.env)
        .remove()
        .catch(() => undefined);
    await rm(dir, { recursive: true, force: true });
}
