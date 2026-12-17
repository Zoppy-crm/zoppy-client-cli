import { InvalidArgumentError, Option } from 'commander';
import { parseArgValue } from '../commands/arguments.js';

/** A top-level input property exposed as a flag; `attribute` is where commander puts the parsed value. */
export interface SchemaFlag {
    property: string;
    attribute: string;
    option: Option;
}

type JsonSchema = Record<string, unknown>;

/** Flags every generated command already owns, plus the global ones; a property with one of these names stays reachable by --arg (as does a `no*` property). */
export const RESERVED_FLAGS: ReadonlySet<string> = new Set([
    'input',
    'arg',
    'yes',
    'json',
    'env',
    'fields',
    'quiet',
    'verbose',
    'help',
    'version'
]);

/**
 * One flag per top-level property of the tool's input schema: `segmentId` becomes `--segment-id`, typed by the schema
 * (number, boolean, enum, repeatable array, JSON for objects). Required properties are not enforced here, since they may
 * come from --input; the server validates and answers with exit 2.
 */
export function flagsForSchema(schema: JsonSchema | undefined): SchemaFlag[] {
    const properties: unknown = schema?.properties;
    if (typeof properties !== 'object' || properties === null) return [];
    const required: Set<string> = new Set(Array.isArray(schema?.required) ? schema.required.map(String) : []);
    const taken: Set<string> = new Set(RESERVED_FLAGS);
    const flags: SchemaFlag[] = [];
    for (const [property, raw] of Object.entries(properties as Record<string, unknown>)) {
        const name: string = flagName(property);
        if (!/^[a-z][a-z0-9-]*$/.test(name) || isNegation(name) || taken.has(name)) continue;
        taken.add(name);
        const option: Option = buildOption(name, (raw ?? {}) as JsonSchema, required.has(property));
        flags.push({ property, attribute: option.attributeName(), option });
    }
    return flags;
}

/** commander reads `--no-x` as the negation of `--x`; such a property would not land under its own name. */
function isNegation(name: string): boolean {
    return name === 'no' || name.startsWith('no-');
}

export function flagName(property: string): string {
    return property
        .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
        .replace(/_/g, '-')
        .toLowerCase();
}

function buildOption(name: string, schema: JsonSchema, required: boolean): Option {
    const type: string | undefined = primaryType(schema);
    const description: string = [schema.description, required ? '(obrigatório)' : undefined].filter(Boolean).join(' ');
    if (type === 'boolean') return new Option(`--${name} [true|false]`, description).argParser(parseBoolean);
    const option: Option = new Option(`--${name} <${type ?? 'valor'}>`, description);
    const choices: string[] | undefined = stringEnum(schema);
    if (choices) return option.choices(choices);
    if (type === 'number' || type === 'integer') return option.argParser(type === 'integer' ? parseInteger : parseNumber);
    if (type === 'string') return option;
    if (type === 'array') return option.argParser(appendItems);
    return option.argParser((value: string) => parseArgValue(value));
}

/** `["string","null"]` and `anyOf: [{type:"string"},{type:"null"}]` both read as string. */
function primaryType(schema: JsonSchema): string | undefined {
    const declared: unknown = schema.type;
    const candidates: unknown[] = Array.isArray(declared)
        ? declared
        : declared !== undefined
          ? [declared]
          : ((schema.anyOf ?? schema.oneOf ?? []) as JsonSchema[]).map((item: JsonSchema) => item?.type);
    const types: string[] = candidates.filter((item: unknown): item is string => typeof item === 'string' && item !== 'null');
    return new Set(types).size === 1 ? types[0] : undefined;
}

function stringEnum(schema: JsonSchema): string[] | undefined {
    const values: unknown = schema.enum;
    if (!Array.isArray(values) || values.length === 0) return undefined;
    return values.every((value: unknown) => typeof value === 'string') ? (values as string[]) : undefined;
}

function parseBoolean(value: string): boolean {
    if (value === 'true') return true;
    if (value === 'false') return false;
    throw new InvalidArgumentError('use true ou false.');
}

function parseNumber(value: string): number {
    const parsed: number = Number(value);
    if (value.trim() === '' || Number.isNaN(parsed)) throw new InvalidArgumentError('esperado um número.');
    return parsed;
}

function parseInteger(value: string): number {
    const parsed: number = parseNumber(value);
    if (!Number.isInteger(parsed)) throw new InvalidArgumentError('esperado um inteiro.');
    return parsed;
}

/** Repeat the flag for each item; a JSON array value adds all of its items. */
function appendItems(value: string, previous: unknown): unknown[] {
    const parsed: unknown = parseArgValue(value);
    const items: unknown[] = Array.isArray(parsed) ? parsed : [parsed];
    return [...(Array.isArray(previous) ? previous : []), ...items];
}
