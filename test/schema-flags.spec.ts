import { Command } from 'commander';
import { describe, expect, it } from 'vitest';
import { flagName, flagsForSchema, SchemaFlag } from '../src/manifest/schema-flags.js';

const parse = (schema: Record<string, unknown>, args: string[]): Record<string, unknown> => {
    const flags: SchemaFlag[] = flagsForSchema(schema);
    const command: Command = new Command('x').exitOverride().configureOutput({ outputError: () => undefined });
    flags.forEach((flag: SchemaFlag) => command.addOption(flag.option));
    command.parse(args, { from: 'user' });
    const options: Record<string, unknown> = command.opts();
    return Object.fromEntries(
        flags
            .filter((flag: SchemaFlag) => options[flag.attribute] !== undefined)
            .map((flag: SchemaFlag) => [flag.property, options[flag.attribute]])
    );
};

describe('flagsForSchema', () => {
    it('S1 nomes viram kebab-case e voltam para a propriedade original', () => {
        expect([flagName('segmentId'), flagName('page_size'), flagName('id')]).toEqual(['segment-id', 'page-size', 'id']);
        expect(
            parse({ properties: { segmentId: { type: 'string' }, page_size: { type: 'integer' } } }, [
                '--segment-id',
                's-1',
                '--page-size',
                '20'
            ])
        ).toEqual({
            segmentId: 's-1',
            page_size: 20
        });
    });

    it('S2 tipos: boolean sem valor é true, array repete e aceita JSON, objeto é JSON, string fica crua, nullable usa o tipo não nulo', () => {
        const schema = {
            properties: {
                active: { type: 'boolean' },
                tags: { type: 'array' },
                filter: { type: 'object' },
                code: { type: 'string' },
                note: { type: ['string', 'null'] }
            }
        };

        expect(
            parse(schema, ['--active', '--tags', 'a', '--tags', '["b","c"]', '--filter', '{"x":1}', '--code', '007', '--note', '42'])
        ).toEqual({
            active: true,
            tags: ['a', 'b', 'c'],
            filter: { x: 1 },
            code: '007',
            note: '42'
        });
    });

    it('S3 enum recusa valor fora da lista e inteiro recusa fração (erro do commander, exit 2 na CLI)', () => {
        const schema = { properties: { status: { type: 'string', enum: ['active', 'paused'] }, page: { type: 'integer' } } };

        expect(() => parse(schema, ['--status', 'apagado'])).toThrow();
        expect(() => parse(schema, ['--page', '1.5'])).toThrow();
        expect(parse(schema, ['--status', 'paused'])).toEqual({ status: 'paused' });
    });

    it('S4 propriedades com nome reservado (input, yes, json...) ou inválido como flag ficam só no --arg', () => {
        const flags = flagsForSchema({ properties: { input: {}, yes: {}, json: {}, 'a.b': {}, ok: {} } });

        expect(flags.map((flag: SchemaFlag) => flag.property)).toEqual(['ok']);
    });

    it('S5 propriedade no* (que o commander leria como negação) fica só no --arg', () => {
        const flags = flagsForSchema({ properties: { noReply: { type: 'boolean' }, no: {}, notes: { type: 'string' } } });

        expect(flags.map((flag: SchemaFlag) => flag.property)).toEqual(['notes']);
    });
});
