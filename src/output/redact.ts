const REDACTED = '[redacted]';

/**
 * Keys whose values are credentials anywhere they show up: OAuth forms and responses, upload tickets, PKCE, and the
 * server's confirmationId (whoever holds it can complete a live action already summarized to the user).
 */
const SECRET_KEY = /token(?!_?type)|secret|password|^(?:upload_?)?ticket$|verifier|^code$|authorization|curl|confirmation_?id/i;
const ERROR_SECRET_KEY = /token(?!_?type)|secret|password|^(?:upload_?)?ticket$|verifier|authorization|curl|confirmation_?id/i;
const OAUTH_FORM_CREDENTIAL_FIELD = /(?:token|secret|verifier)$|^code$/i;
const CREDENTIAL_FIELD = /(?:token|secret|password|verifier|confirmation_?id)$|^(?:upload_?)?ticket$|^authorization$/i;
const ANY_SCHEME = /^\S+\s+/;
const KNOWN_SCHEME = /^(?:bearer|basic|ticket)\s+/i;
const MIN_CREDENTIAL_LENGTH = 8;
const seenCredentials: Set<string> = new Set();
const QUOTED_AUTHORIZATION =
    /(?<prefix>\bauthorization\\*["']?\s*[:=]\s*(?<open>\\*["']))(?<scheme>(?:bearer|basic|ticket)\s+)?(?:(?!(?<!\\)\k<open>)[^\r\n])+/gi;
const AUTHORIZATION_LINE = /(?<prefix>\bauthorization\\*["']?[ \t]*[:=][ \t]*)(?<scheme>(?:bearer|basic|ticket)[ \t]+)?[^\s"'\\][^\r\n]*/gi;
const QUOTED_SECRET =
    /(?<prefix>(?:token|secret|password|verifier|confirmation_?id|(?<![\w-])(?:upload_?)?ticket)\\*["']?\s*[:=]\s*(?<open>\\*["']))(?:(?!(?<!\\)\k<open>)[^\r\n])+/gi;
const PLAIN_SECRET =
    /(?<prefix>(?:token|secret|password|verifier|confirmation_?id|(?<![\w-])(?:upload_?)?ticket)\\*["']?\s*[:=]\s*)[^\s"'\\&][^&\r\n]*/gi;
const BEARER_CREDENTIAL = /\b(?<prefix>bearer(?:\\*["']?\s*[:=]\s*|\s+)\\*["']?)[^\s"'\\]+/gi;
const OAUTH_CODE_PARAMETER = /(?<prefix>[?&]code=)[^&\s"']+/gi;
const UPLOAD_TICKET = /\b(ticket)\s+(?:(?=[\w-]*\d)(?=[\w-]*[a-z])[\w-]{6,}|tkt_[\w-]+|[\w-]{20,})/gi;

export function rememberSentCredentials(headers: Record<string, string>, sent: { form?: unknown; json?: unknown }): void {
    rememberFields(headers, CREDENTIAL_FIELD);
    rememberFields(sent.form, OAUTH_FORM_CREDENTIAL_FIELD);
    rememberFields(sent.json, CREDENTIAL_FIELD);
}

export function rememberReceivedCredentials(body: unknown): void {
    rememberFields(body, CREDENTIAL_FIELD);
}

function rememberFields(value: unknown, field: RegExp): void {
    if (typeof value !== 'object' || value === null) return;
    for (const [key, item] of Object.entries(value)) {
        if (typeof item === 'string' && field.test(key)) rememberCredential(credentialOf(key, item));
        else rememberFields(item, field);
    }
}

function credentialOf(key: string, value: string): string {
    return value.trim().replace(key.toLowerCase() === 'authorization' ? ANY_SCHEME : KNOWN_SCHEME, '');
}

function rememberCredential(credential: string): void {
    if (credential.length >= MIN_CREDENTIAL_LENGTH) seenCredentials.add(credential);
}

function maskSeenCredentials(text: string): string {
    return [...seenCredentials]
        .sort((left: string, right: string) => right.length - left.length)
        .reduce((masked: string, credential: string) => masked.replaceAll(credential, REDACTED), text);
}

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
            redactText(key),
            secretKey.test(key) ? REDACTED : redactValue(item, secretKey)
        ])
    );
}

export function redactErrorDetails(details: unknown): unknown {
    return redactValue(details, ERROR_SECRET_KEY);
}

export function redactText(text: string): string {
    return maskSeenCredentials(text)
        .replace(QUOTED_AUTHORIZATION, `$<prefix>$<scheme>${REDACTED}`)
        .replace(AUTHORIZATION_LINE, `$<prefix>$<scheme>${REDACTED}`)
        .replace(QUOTED_SECRET, `$<prefix>${REDACTED}`)
        .replace(PLAIN_SECRET, `$<prefix>${REDACTED}`)
        .replace(BEARER_CREDENTIAL, `$<prefix>${REDACTED}`)
        .replace(OAUTH_CODE_PARAMETER, `$<prefix>${REDACTED}`)
        .replace(UPLOAD_TICKET, `$1 ${REDACTED}`);
}

/** Query strings carry `code`/`state` on the OAuth redirect and could carry a token; same rule as bodies. */
export function redactUrl(url: string): string {
    const parsed: URL = new URL(url);
    parsed.searchParams.forEach((_value: string, key: string) => {
        if (SECRET_KEY.test(key)) parsed.searchParams.set(key, REDACTED);
    });
    return maskSeenCredentials(parsed.toString());
}
