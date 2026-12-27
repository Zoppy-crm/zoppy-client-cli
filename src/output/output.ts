import { redactText } from './redact.js';

export interface OutputOptions {
    json: boolean;
    /** `--fields a,b.c`: only these paths of the data reach stdout (a path through a list applies to each item). */
    fields?: string[];
    /** `--quiet`: no progress on stderr; errors and warnings still go out. */
    quiet?: boolean;
}

export interface OutputStreams {
    stdout: NodeJS.WritableStream;
    stderr: NodeJS.WritableStream;
}

const defaultStreams: OutputStreams = { stdout: process.stdout, stderr: process.stderr };

export function resolveJsonMode(flag: boolean | undefined, isTty: boolean | undefined = process.stdout.isTTY): boolean {
    if (flag === true) return true;
    return isTty !== true;
}

export function printData(
    data: unknown,
    options: OutputOptions,
    render: (data: unknown) => string,
    streams: OutputStreams = defaultStreams
): void {
    const fields: string[] | undefined = options.fields;
    const shown: unknown = fields ? projectFields(data, fields) : data;
    const text: string = options.json ? JSON.stringify(shown, null, 2) : fields ? renderValue(shown) : render(data);
    streams.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
}

/** Progress of a long command (watch, poll, upload): stderr only, silenced by --quiet so stdout stays pure data. */
export function printProgress(message: string, options: OutputOptions, streams: OutputStreams = defaultStreams): void {
    if (options.quiet) return;
    streams.stderr.write(`${redactText(message)}\n`);
}

/** `--fields` value: comma-separated paths, blanks dropped. */
export function parseFields(value: string | undefined): string[] | undefined {
    if (value === undefined) return undefined;
    const fields: string[] = value
        .split(',')
        .map((field: string) => field.trim())
        .filter((field: string) => field.length > 0);
    return fields.length > 0 ? fields : undefined;
}

/**
 * Keeps only the given dotted paths, preserving the shape: `--fields id,task.status` on `{id, task: {status, ...}}`
 * gives `{id, task: {status}}`. A list on the way maps the rest of the path over its items; missing paths are left out.
 */
export function projectFields(data: unknown, fields: string[]): unknown {
    if (Array.isArray(data)) return data.map((item: unknown) => projectFields(item, fields));
    if (typeof data !== 'object' || data === null) return data;
    const record: Record<string, unknown> = data as Record<string, unknown>;
    const nested: Map<string, string[]> = new Map();
    fields.forEach((field: string) => {
        const [head, ...rest] = field.split('.') as [string, ...string[]];
        const tails: string[] = nested.get(head) ?? [];
        nested.set(head, rest.length > 0 && tails[0] !== '' ? [...tails, rest.join('.')] : ['']);
    });
    const projected: Record<string, unknown> = {};
    nested.forEach((tails: string[], key: string) => {
        if (!(key in record)) return;
        projected[key] = tails[0] === '' ? record[key] : projectFields(record[key], tails);
    });
    return projected;
}

export function printInfo(message: string, streams: OutputStreams = defaultStreams): void {
    streams.stderr.write(`${redactText(message)}\n`);
}

export function renderTable(rows: Array<Record<string, string>>, columns: Array<{ key: string; title: string }>): string {
    if (rows.length === 0) return '(nenhum item)';
    const widths: number[] = columns.map((column: { key: string; title: string }) =>
        Math.max(column.title.length, ...rows.map((row: Record<string, string>) => (row[column.key] ?? '').length))
    );
    const line = (values: string[]): string =>
        values
            .map((value: string, index: number) => value.padEnd(widths[index] ?? 0))
            .join('  ')
            .trimEnd();
    const header: string = line(columns.map((column: { key: string; title: string }) => column.title));
    const body: string[] = rows.map((row: Record<string, string>) =>
        line(columns.map((column: { key: string; title: string }) => row[column.key] ?? ''))
    );
    return [header, ...body].join('\n');
}

export function renderValue(data: unknown): string {
    if (typeof data === 'string') return data;
    return JSON.stringify(data, null, 2);
}
