import { createHash, randomBytes } from 'node:crypto';

export interface PkcePair {
    verifier: string;
    challenge: string;
}

export function createPkcePair(): PkcePair {
    const verifier: string = randomBytes(32).toString('base64url');
    return { verifier, challenge: challengeFor(verifier) };
}

export function challengeFor(verifier: string): string {
    return createHash('sha256').update(verifier).digest('base64url');
}

export function createState(): string {
    return randomBytes(16).toString('base64url');
}
