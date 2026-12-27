const REDACTED = '[redacted]';

/**
 * Keys whose values are credentials anywhere they show up: OAuth forms and responses, upload tickets, PKCE, and the
 * server's confirmationId (whoever holds it can complete a live action already summarized to the user).
 */
const SECRET_KEY = /token|secret|password|ticket|verifier|^code$|authorization|curl|confirmationid/i;
const ERROR_SECRET_KEY = /token|secret|password|^(?:upload_?)?ticket$|verifier|authorization|curl|confirmationid/i;
const AUTHORIZATION_HEADER = /\b(authorization["']?\s*[:=]\s*["']?)(?:((?:bearer|basic|ticket)\s+)[^\s"']+|[^\s"']+(?:\s+[^\s"']+)?)/gi;
const BEARER_CREDENTIAL = /\b(bearer)\s+[^\s"']+/gi;
const UPLOAD_TICKET = /\b(ticket)\s+[\w-]{20,}/gi;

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
export function redactValue(value: unknown, secretKey: RegExp = SECRET_KEY): unknown {
    if (Array.isArray(value)) return value.map((item: unknown) => redactValue(item, secretKey));
    if (typeof value === 'string') return redactText(value);
    if (typeof value !== 'object' || value === null) return value;
    return Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(([key, item]: [string, unknown]) => [
            key,
            secretKey.test(key) ? REDACTED : redactValue(item, secretKey)
        ])
    );
}

export function redactErrorDetails(details: unknown): unknown {
    return redactValue(details, ERROR_SECRET_KEY);
}

export function redactText(text: string): string {
    return text
        .replace(AUTHORIZATION_HEADER, `$1$2${REDACTED}`)
        .replace(BEARER_CREDENTIAL, `$1 ${REDACTED}`)
        .replace(UPLOAD_TICKET, `$1 ${REDACTED}`);
}

/** Query strings carry `code`/`state` on the OAuth redirect and could carry a token; same rule as bodies. */
export function redactUrl(url: string): string {
    const parsed: URL = new URL(url);
    parsed.searchParams.forEach((_value: string, key: string) => {
        if (SECRET_KEY.test(key)) parsed.searchParams.set(key, REDACTED);
    });
    return parsed.toString();
}
