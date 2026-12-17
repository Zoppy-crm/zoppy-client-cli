import { describe, expect, it } from 'vitest';
import { skillNames } from '../src/commands/skills.js';

describe('nomes das skills', () => {
    it('SK1 chaves que viram o mesmo nome ganham sufixo estável do hash da chave; as outras ficam como estão', () => {
        const keys: string[] = ['natal-acao', '../Natal Ação', 'black-friday', `${'a'.repeat(70)}-1`, `${'a'.repeat(70)}-2`];

        const names: string[] = skillNames(keys);

        expect(names[2]).toBe('zoppy-black-friday');
        expect(names[0]).toMatch(/^zoppy-natal-acao-[0-9a-f]{6}$/);
        expect(names[1]).toMatch(/^zoppy-natal-acao-[0-9a-f]{6}$/);
        expect(names[0]).not.toBe(names[1]);
        expect(new Set(names).size).toBe(keys.length);
        expect(names.every((name: string) => name.length <= 64 && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(name))).toBe(true);
        expect(skillNames(keys)).toEqual(names);
    });
});
