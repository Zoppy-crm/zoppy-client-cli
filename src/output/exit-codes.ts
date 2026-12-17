export enum ExitCode {
    Ok = 0,
    Generic = 1,
    InvalidArgument = 2,
    Unauthenticated = 3,
    Forbidden = 4,
    NotFound = 5,
    Conflict = 6,
    Transient = 7,
    /** Ctrl+C on a command that follows work on the server (`--watch`, poll): the work goes on there. */
    Interrupted = 130
}

export class CliError extends Error {
    public constructor(
        message: string,
        public readonly exitCode: ExitCode,
        public readonly details?: unknown
    ) {
        super(message);
        this.name = 'CliError';
    }
}

export function exitCodeForStatus(status: number): ExitCode {
    if (status === 400 || status === 413 || status === 422) return ExitCode.InvalidArgument;
    if (status === 401) return ExitCode.Unauthenticated;
    if (status === 403) return ExitCode.Forbidden;
    if (status === 404) return ExitCode.NotFound;
    if (status === 409) return ExitCode.Conflict;
    if (status === 429 || status >= 500) return ExitCode.Transient;
    return ExitCode.Generic;
}
