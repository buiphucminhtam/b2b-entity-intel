import { cleanBasicName, fetchJsonWithRetry, normalizeCompanyName } from '../http.js';

const TICKERS_URL = 'https://www.sec.gov/files/company_tickers.json';
const SUBMISSIONS_BASE = 'https://data.sec.gov/submissions';

function padCik(cik) {
    return String(cik ?? '').replace(/\D/g, '').padStart(10, '0');
}

function scoreSecEntry(entry, query) {
    const qRaw = String(query ?? '').trim();
    const qUpper = qRaw.toUpperCase();
    const qBasic = cleanBasicName(qRaw);
    const qNorm = normalizeCompanyName(qRaw);
    const tBasic = cleanBasicName(entry.title);
    const tNorm = normalizeCompanyName(entry.title);
    let score = 0;

    if (entry.ticker && qUpper === entry.ticker.toUpperCase()) score += 110;
    if (tBasic === qBasic && qBasic) score += 100;
    else if (tNorm === qNorm && qNorm) score += 88;
    else if (qNorm && tNorm.startsWith(qNorm + ' ')) score += 62;
    else if (qNorm && qNorm.length >= 4 && tNorm.includes(qNorm)) score += 45;
    else return -1;

    score -= Math.min(20, Math.abs(tBasic.length - qBasic.length) * 0.5);
    return score;
}

export async function loadSecTickersCache(options = {}) {
    const { fetchImpl } = options;
    const { data } = await fetchJsonWithRetry(TICKERS_URL, { fetchImpl, timeoutMs: 15000 });
    if (!data || typeof data !== 'object') return [];
    return Object.values(data);
}

function extractRecentFilings(recent, cikPadded, limit = 5) {
    if (!recent || !Array.isArray(recent.form)) return [];
    const cikNum = String(Number(cikPadded));
    const filings = [];
    for (let i = 0; i < Math.min(recent.form.length, 40) && filings.length < limit; i++) {
        const form = recent.form[i];
        const accession = recent.accessionNumber?.[i] ?? '';
        const accessionNoDash = accession.replace(/-/g, '');
        const primaryDoc = recent.primaryDocument?.[i] ?? '';
        filings.push({
            form,
            filingDate: recent.filingDate?.[i] ?? null,
            reportDate: recent.reportDate?.[i] ?? null,
            accessionNumber: accession || null,
            url: (accessionNoDash && primaryDoc)
                ? `https://www.sec.gov/Archives/edgar/data/${cikNum}/${accessionNoDash}/${primaryDoc}`
                : `https://www.sec.gov/edgar/browse/?CIK=${cikPadded}`,
        });
    }
    return filings;
}

export async function lookupSecEdgar(query, options = {}) {
    const {
        queryType = 'name',
        includeRecentFilings = true,
        maxMatches = 3,
        tickersCache = null,
        fetchImpl,
    } = options;

    let candidates = [];
    if (queryType === 'cik') {
        const padded = padCik(query);
        if (padded !== '0000000000') {
            candidates = [{ cik_str: padded, ticker: null, title: query }];
        }
    } else {
        const tickers = Array.isArray(tickersCache) ? tickersCache : await loadSecTickersCache({ fetchImpl });
        candidates = tickers
            .map((entry) => ({ entry, score: scoreSecEntry(entry, query) }))
            .filter((x) => x.score >= 45)
            .sort((a, b) => b.score - a.score)
            .slice(0, maxMatches)
            .map((x) => x.entry);
    }

    if (!candidates.length) {
        return { matched: false, matches: [], best: null, citationUrl: null };
    }

    const top = candidates[0];
    const cik = padCik(top.cik_str);
    const subUrl = `${SUBMISSIONS_BASE}/CIK${cik}.json`;
    const { status, data } = await fetchJsonWithRetry(subUrl, { fetchImpl });
    if (status === 404 || !data) {
        return { matched: false, matches: [], best: null, citationUrl: null };
    }

    const filings = includeRecentFilings ? extractRecentFilings(data.filings?.recent, cik, 5) : [];
    const browseUrl = `https://www.sec.gov/edgar/browse/?CIK=${cik}`;
    const best = {
        cik,
        entityName: data.name ?? top.title ?? null,
        tickers: Array.isArray(data.tickers) ? data.tickers : (top.ticker ? [top.ticker] : []),
        exchanges: Array.isArray(data.exchanges) ? data.exchanges : [],
        sic: data.sic ?? null,
        sicDescription: data.sicDescription ?? null,
        stateOfIncorporation: data.stateOfIncorporation ?? null,
        ein: data.ein ?? null,
        entityType: data.entityType ?? null,
        recentFilings: filings,
        url: browseUrl,
    };

    return {
        matched: true,
        best,
        matches: [
            best,
            ...candidates.slice(1).map((c) => ({
                cik: padCik(c.cik_str),
                entityName: c.title,
                tickers: c.ticker ? [c.ticker] : [],
                url: `https://www.sec.gov/edgar/browse/?CIK=${padCik(c.cik_str)}`,
            })),
        ],
        citationUrl: browseUrl,
    };
}
