import { readFileSync } from 'node:fs';

interface PackageJson {
    version: string;
}

const pkg: PackageJson = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as PackageJson;

export const CLI_VERSION: string = pkg.version;

export function userAgent(): string {
    return `zoppy-cli/${CLI_VERSION} (${process.platform}/${process.arch})`;
}
