import { afterEach, describe, expect, it } from 'vitest';
import { buildArguments } from '../src/commands/arguments.js';

const LEAK = 'vazouParaTodos';

describe('--arg com nome do protótipo', () => {
    afterEach(() => {
        Reflect.deleteProperty(Object.prototype, LEAK);
    });

    it.each([
        '__proto__=x',
        '__proto__={"a":1}',
        `__proto__.${LEAK}=1`,
        `filter.__proto__.${LEAK}=1`,
        'filter.__proto__={"a":1}',
        `constructor.__proto__.${LEAK}=1`
    ])('A1 %s: recusa com erro de uso e não mexe no protótipo', async (pair: string) => {
        const outcome: unknown = await buildArguments(undefined, [pair]).catch((error: unknown) => error);

        expect(({} as Record<string, unknown>)[LEAK]).toBeUndefined();
        expect(outcome).toMatchObject({ message: '--arg não aceita "__proto__" na chave.', exitCode: 2 });
    });

    it.each<[string, Record<string, unknown>]>([
        ['constructor=x', { constructor: 'x' }],
        ['prototype=x', { prototype: 'x' }],
        [`constructor.prototype.${LEAK}=1`, { constructor: { prototype: { [LEAK]: 1 } } }],
        ['nome=__proto__', { nome: '__proto__' }]
    ])('A2 %s: chega à tool como dado comum', async (pair: string, expected: Record<string, unknown>) => {
        const args: Record<string, unknown> = await buildArguments(undefined, [pair]);

        expect(JSON.stringify(args)).toBe(JSON.stringify(expected));
        expect(({} as Record<string, unknown>)[LEAK]).toBeUndefined();
        expect(Object.keys(Object.prototype)).toEqual([]);
    });
});
