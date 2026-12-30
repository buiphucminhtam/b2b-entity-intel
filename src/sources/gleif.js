import { cleanBasicName, fetchJsonWithRetry, normalizeCompanyName } from '../http.js';

const GLEIF_BASE = 'https://api.gleif.org/api/v1/lei-records';

function formatAddress(addr) {
    if (!addr) return null;
    const parts = [
        ...(Array.isArray(addr.addressLines) ? addr.addressLines : []),
        addr.city,
        addr.region,
        addr.postalCode,
        addr.country,
    ].filter(Boolean);
    return parts.length ? parts.join(', ') : null;
}

function scoreGleifCandidate(rec, query) {
    const legalName = rec?.attributes?.entity?.legalName?.name ?? '';
    const qBasic = cleanBasicName(query);
    const nBasic = cleanBasicName(legalName);
    const qNorm = normalizeCompanyName(query);
    const nNorm = normalizeCompanyName(legalName);
    let score = 0;
    if (nBasic === qBasic && qBasic) score += 100;
    else if (nNorm === qNorm && qNorm) score += 85;
    else if (qNorm && nNorm.startsWith(qNorm)) score += 60;
    else if (qNorm && nNorm.includes(qNorm)) score += 40;
    if (rec?.attributes?.entity?.status === 'ACTIVE') score += 12;
    if (rec?.attributes?.registration?.status === 'ISSUED') score += 8;
    // Prefer shorter closer names on ties
    score -= Math.min(20, Math.abs(nBasic.length - qBasic.length) * 0.5);
    return score;
}

function mapGleifRecord(rec) {
    const attrs = rec?.attributes ?? {};
    const entity = attrs.entity ?? {};
    const reg = attrs.registration ?? {};
    const lei = rec?.id ?? attrs.lei ?? null;
    return {
        lei,
        legalName: entity.legalName?.name ?? null,
        status: entity.status ?? null,
        jurisdiction: entity.jurisdiction ?? null,
        category: entity.category ?? null,
        legalAddress: formatAddress(entity.legalAddress),
        headquartersAddress: formatAddress(entity.headquartersAddress),
        registrationStatus: reg.status ?? null,
        initialRegistrationDate: reg.initialRegistrationDate ?? null,
        nextRenewalDate: reg.nextRenewalDate ?? null,
        managingLou: reg.managingLou ?? null,
        url: lei ? `https://search.gleif.org/#/record/${encodeURIComponent(lei)}` : GLEIF_BASE,
    };
}

export async function lookupGleif(query, options = {}) {
    const { queryType = 'name', maxMatches = 3, fetchImpl } = options;
    const url = queryType === 'lei'
        ? `${GLEIF_BASE}/${encodeURIComponent(query.trim().toUpperCase())}`
        : `${GLEIF_BASE}?filter[entity.legalName]=${encodeURIComponent(query.trim())}&page[size]=${Math.max(5, maxMatches * 2)}`;

    const { status, data } = await fetchJsonWithRetry(url, { fetchImpl });
    if (status === 404 || !data) {
        return { matched: false, matches: [], best: null, citationUrl: url };
    }

    const rawRecords = Array.isArray(data.data) ? data.data : (data.data ? [data.data] : []);
    if (!rawRecords.length) {
        return { matched: false, matches: [], best: null, citationUrl: url };
    }

    const ranked = queryType === 'lei'
        ? rawRecords
        : [...rawRecords].sort((a, b) => scoreGleifCandidate(b, query) - scoreGleifCandidate(a, query));

    const matches = ranked.slice(0, maxMatches).map(mapGleifRecord);
    const best = matches[0];
    return {
        matched: true,
        matches,
        best,
        citationUrl: best.url,
    };
}
