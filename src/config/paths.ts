import { homedir } from 'node:os';
import { join } from 'node:path';

export function configDir(env: NodeJS.ProcessEnv = process.env): string {
    if (env.ZOPPY_CONFIG_DIR) return env.ZOPPY_CONFIG_DIR;
    const base: string = env.XDG_CONFIG_HOME || join(homedir(), '.config');
    return join(base, 'zoppy');
}

export function cacheDir(env: NodeJS.ProcessEnv = process.env): string {
    if (env.ZOPPY_CACHE_DIR) return env.ZOPPY_CACHE_DIR;
    const base: string = env.XDG_CACHE_HOME || join(homedir(), '.cache');
    return join(base, 'zoppy');
}
