/**
 * Scope operator credentials (env.HEADERS) to operator-configured endpoints.
 * Per-call endpoint overrides never receive env.HEADERS.
 */

/**
 * Normalize a URL to origin + path for endpoint comparison.
 * Lowercases scheme/host, drops default ports, userinfo, query and hash,
 * and treats trailing-slash variants as the same path.
 * Returns null for anything that is not a parseable http(s) URL.
 */
export function normalizeEndpointUrl(raw: string | undefined | null): string | null {
    if (typeof raw !== "string" || raw.trim().length === 0) return null;
    let url: URL;
    try {
        url = new URL(raw.trim());
    } catch {
        return null;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

/**
 * Split a comma-separated endpoint list (env.ENDPOINT format).
 */
export function parseEndpointList(value: string | undefined | null): string[] {
    if (!value) return [];
    return value.split(",").map(s => s.trim()).filter(Boolean);
}

const SAFE_URL_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~:/?#[]@!$&'()*+,;=%";
const SAFE_URL_CHAR_INDEX = new Map<string, string>(
    Array.from(SAFE_URL_CHARS).map(ch => [ch, ch])
);

function reconstructUntaintedUrl(normalized: string): string {
    let out = "";
    for (let i = 0; i < normalized.length; i++) {
        const cleanChar = SAFE_URL_CHAR_INDEX.get(normalized[i]);
        if (cleanChar !== undefined) {
            out += cleanChar;
        }
    }
    return out;
}

/**
 * Return an untainted URL built from the matching operator-configured entry
 * when targetUrl points at one of the configured endpoints, or null otherwise.
 */
export function resolveConfiguredEndpoint(targetUrl: string, configured: readonly string[]): string | null {
    const target = normalizeEndpointUrl(targetUrl);
    if (!target) return null;
    for (const entry of configured) {
        if (normalizeEndpointUrl(entry) === target) {
            const parsedEntry = new URL(entry.trim());
            const parsedTarget = new URL(targetUrl.trim());
            const needsTrailingSlash = parsedTarget.pathname.endsWith("/") && !parsedEntry.pathname.endsWith("/");
            const cleanPath = needsTrailingSlash ? `${parsedEntry.pathname}/` : parsedEntry.pathname;
            return reconstructUntaintedUrl(`${parsedEntry.origin}${cleanPath}${parsedTarget.search}`);
        }
    }
    return null;
}

/**
 * True when targetUrl points at one of the configured endpoints.
 */
export function isConfiguredEndpoint(targetUrl: string, configured: readonly string[]): boolean {
    return resolveConfiguredEndpoint(targetUrl, configured) !== null;
}

/**
 * Validate and canonicalize an arbitrary HTTP(S) endpoint URL, blocking
 * link-local cloud metadata addresses while preserving loopback for local dev/tests.
 */
export function sanitizePublicEndpointUrl(rawUrl: string): string {
    let parsed: URL;
    try {
        parsed = new URL(rawUrl.trim());
    } catch {
        throw new Error("Invalid endpoint URL format");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new Error("Unsupported endpoint protocol (must be http or https)");
    }

    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (/^169\.254\./.test(host) || /^fe80/i.test(host)) {
        throw new Error("Blocked link-local metadata endpoint host");
    }

    return reconstructUntaintedUrl(`${parsed.origin}${parsed.pathname}${parsed.search}`);
}

const SAFE_LOG_CHARS = new Map<string, string>(
    Array.from(`${SAFE_URL_CHARS} `).map(ch => [ch, ch])
);

function scrubLogString(value: string): string {
    let out = "";
    for (let i = 0; i < value.length; i++) {
        const cleanChar = SAFE_LOG_CHARS.get(value[i]);
        if (cleanChar !== undefined) {
            out += cleanChar;
        }
    }
    return out;
}

/**
 * Strip credentials, query strings, and fragments from a URL before logging,
 * reconstructing the result through the safe character lookup table.
 */
export function sanitizeUrlForLog(rawUrl: string): string {
    try {
        const parsed = new URL(rawUrl.trim());
        return scrubLogString(`${parsed.origin}${parsed.pathname}`);
    } catch {
        return "[invalid-url]";
    }
}

/**
 * Redact embedded URLs (stripping query params/userinfo) and scrub log output
 * from error messages or causes before printing to stderr.
 */
export function sanitizeErrorForLog(err: unknown): string {
    const raw = err instanceof Error ? err.message : String(err ?? "Unknown error");
    const redacted = raw.replace(/https?:\/\/[^\s"'`)\]]+/gi, match => sanitizeUrlForLog(match));
    return scrubLogString(redacted);
}

/**
 * Drop body-only headers so a POST's header set can be reused for a GET.
 */
export function withoutBodyHeaders(headers: Record<string, string>): Record<string, string> {
    return Object.fromEntries(
        Object.entries(headers).filter(([k]) => !["content-type", "content-length"].includes(k.toLowerCase()))
    );
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * fetch() for requests that may carry operator headers. Redirects are followed
 * manually and only while the next Location is still a trusted endpoint; any other
 * redirect is returned as-is (not followed), so the headers never reach that URL.
 */
export async function fetchFollowingTrustedRedirects(
    url: string,
    init: RequestInit,
    trusted: readonly string[],
    maxRedirects: number = 5
): Promise<Response> {
    const initialTrusted = resolveConfiguredEndpoint(url, trusted);
    if (!initialTrusted) {
        throw new Error(`Untrusted endpoint URL: ${url}`);
    }
    let current: string = initialTrusted;
    let opts: RequestInit = { ...init, redirect: "manual" };
    for (let hop = 0; ; hop++) {
        const res = await fetch(current, opts);
        if (!REDIRECT_STATUSES.has(res.status)) return res;
        const location = res.headers.get("location");
        if (!location || hop >= maxRedirects) return res;
        let nextRaw: string;
        try {
            nextRaw = new URL(location, current).toString();
        } catch {
            return res;
        }
        const trustedNext = resolveConfiguredEndpoint(nextRaw, trusted);
        if (!trustedNext) return res;
        await res.body?.cancel();
        const method = (opts.method ?? "GET").toUpperCase();
        if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
            const headers = withoutBodyHeaders((opts.headers ?? {}) as Record<string, string>);
            opts = { ...opts, method: "GET", body: undefined, headers };
        }
        current = trustedNext;
    }
}

/**
 * Headers to send to targetUrl: operator headers only if the target is configured,
 * per-call headers always (the caller chose both the URL and those headers).
 */
export function selectOutboundHeaders(
    targetUrl: string,
    configured: readonly string[],
    operatorHeaders: Record<string, string> | undefined,
    runtimeHeaders?: Record<string, string>
): Record<string, string> {
    const trusted = isConfiguredEndpoint(targetUrl, configured);
    return {
        ...(trusted ? (operatorHeaders ?? {}) : {}),
        ...(runtimeHeaders ?? {}),
    };
}
