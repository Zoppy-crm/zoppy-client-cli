const REDACTED = '[redacted]';

/**
 * Keys whose values are credentials anywhere they show up: OAuth forms and responses, upload tickets, PKCE, and the
 * server's confirmationId (whoever holds it can complete a live action already summarized to the user).
 */
const SECRET_KEY = /token|secret|password|ticket|verifier|^code$|authorization|curl|confirmationid/i;

/** `Authorization: Bearer x` / `Ticket x` keep the scheme so the log still says which credential went out. */
export function redactHeaders(headers: Record<string, string>): Record<string, string> {
    return Object.fromEntries(
        Object.entries(headers).map(([name, value]: [string, string]) => {
            if (name.toLowerCase() !== 'authorization') return [name, value];
            const scheme: string = value.split(' ')[0] ?? '';
            return [name, scheme && scheme !== value ? `${scheme} ${REDACTED}` : REDACTED];
        })
    );
}

/** Deep copy with every secret-looking key replaced; strings that look like a bearer header are masked too. */
export function redactValue(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(redactValue);
    if (typeof value === 'string') return value.replace(/\b(Bearer|Ticket)\s+\S+/g, `$1 ${REDACTED}`);
    if (typeof value !== 'object' || value === null) return value;
    return Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(([key, item]: [string, unknown]) => [
            key,
            SECRET_KEY.test(key) ? REDACTED : redactValue(item)
        ])
    );
}

/** Query strings carry `code`/`state` on the OAuth redirect and could carry a token; same rule as bodies. */
export function redactUrl(url: string): string {
    const parsed: URL = new URL(url);
    parsed.searchParams.forEach((_value: string, key: string) => {
        if (SECRET_KEY.test(key)) parsed.searchParams.set(key, REDACTED);
    });
    return parsed.toString();
}
