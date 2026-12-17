import { describe, expect, it } from 'vitest';
import { challengeFor, createPkcePair } from '../src/auth/pkce.js';

describe('PKCE S256', () => {
    it('E15 challenge do vetor do RFC 7636 (apêndice B)', () => {
        expect(challengeFor('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
    });

    it('E16 verifier novo a cada login, com 43 caracteres base64url (mínimo do RFC)', () => {
        const first = createPkcePair();
        const second = createPkcePair();

        expect(first.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(first.verifier).not.toBe(second.verifier);
        expect(first.challenge).toBe(challengeFor(first.verifier));
    });
});
