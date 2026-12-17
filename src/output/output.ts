export interface OutputOptions {
    json: boolean;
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
    const text: string = options.json ? JSON.stringify(data, null, 2) : render(data);
    streams.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
}

export function printInfo(message: string, streams: OutputStreams = defaultStreams): void {
    streams.stderr.write(`${message}\n`);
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
