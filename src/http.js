export const DEFAULT_USER_AGENT = 'B2BEntityIntel/1.0 (https://apify.com/store)';

export function normalizeCompanyName(name) {
    return String(name ?? '')
        .toLowerCase()
        .replace(/[.,/#!$%^&*;:{}=\-_`~()'"\[\]]/g, ' ')
        .replace(/\b(?:incorporated|inc|corp|corporation|ltd|limited|llc|plc|lp|llp|co|company|holdings|group|ag|sa|nv|bv|gmbh)\b/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

export function cleanBasicName(name) {
    return String(name ?? '')
        .toLowerCase()
        .replace(/[.,'"()]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

export async function fetchJsonWithRetry(url, options = {}) {
    const {
        method = 'GET',
        body = undefined,
        headers = {},
        timeoutMs = 12000,
        retries = 2,
        fetchImpl = globalThis.fetch,
    } = options;

    const reqHeaders = {
        'User-Agent': DEFAULT_USER_AGENT,
        Accept: 'application/json',
        ...headers,
    };
    let reqBody;
    if (body !== undefined) {
        reqBody = JSON.stringify(body);
        if (!reqHeaders['Content-Type']) {
            reqHeaders['Content-Type'] = 'application/json';
        }
    }

    let lastError;
    for (let attempt = 0; attempt <= retries; attempt++) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const resp = await fetchImpl(url, {
                method,
                headers: reqHeaders,
                body: reqBody,
                signal: controller.signal,
            });
            clearTimeout(timer);

            if (resp.status === 404) {
                return { status: 404, data: null };
            }

            if ((resp.status === 429 || resp.status >= 500) && attempt < retries) {
                await new Promise((resolve) => setTimeout(resolve, 600 * (attempt + 1)));
                continue;
            }

            if (!resp.ok) {
                const text = await resp.text().catch(() => '');
                throw new Error(`HTTP ${resp.status} for ${url}: ${text.slice(0, 160)}`);
            }

            const data = await resp.json();
            return { status: resp.status, data };
        } catch (err) {
            clearTimeout(timer);
            lastError = err;
            const retryable = err?.name === 'AbortError' || /fetch failed|ECONNRESET|ETIMEDOUT/i.test(String(err?.message));
            if (retryable && attempt < retries) {
                await new Promise((resolve) => setTimeout(resolve, 600 * (attempt + 1)));
                continue;
            }
            throw err;
        }
    }
    throw lastError ?? new Error(`Failed request for ${url}`);
}
