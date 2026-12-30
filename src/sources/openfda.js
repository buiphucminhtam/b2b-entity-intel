import { fetchJsonWithRetry, normalizeCompanyName } from '../http.js';

const ENDPOINTS = [
    { category: 'drug', url: 'https://api.fda.gov/drug/enforcement.json' },
    { category: 'device', url: 'https://api.fda.gov/device/enforcement.json' },
    { category: 'food', url: 'https://api.fda.gov/food/enforcement.json' },
];

export async function lookupOpenFda(query, options = {}) {
    const { maxMatches = 3, fetchImpl } = options;
    const term = normalizeCompanyName(query) || String(query ?? '').trim();
    if (!term || term.length < 2) {
        return { matched: false, totalEnforcements: 0, classICount: 0, recentRecalls: [], citationUrl: null };
    }

    const encodedSearch = encodeURIComponent(`recalling_firm:"${term.replace(/"/g, '')}"`);
    const limit = Math.max(3, Math.min(10, maxMatches + 2));

    let totalEnforcements = 0;
    let classICount = 0;
    const recentRecalls = [];
    const matchedCategories = [];

    for (const ep of ENDPOINTS) {
        const url = `${ep.url}?search=${encodedSearch}&limit=${limit}`;
        try {
            const { status, data } = await fetchJsonWithRetry(url, { fetchImpl, timeoutMs: 12000, retries: 1 });
            if (status === 404 || !data) continue;
            const total = Number(data?.meta?.results?.total ?? 0);
            const results = Array.isArray(data?.results) ? data.results : [];
            if (total > 0 || results.length > 0) {
                matchedCategories.push(ep.category);
                totalEnforcements += total;
                for (const r of results) {
                    const cls = String(r.classification ?? '');
                    if (cls === 'Class I') classICount += 1;
                    recentRecalls.push({
                        category: ep.category,
                        recallNumber: r.recall_number ?? null,
                        recallingFirm: r.recalling_firm ?? null,
                        classification: cls || null,
                        status: r.status ?? null,
                        reportDate: r.report_date ?? null,
                        reasonForRecall: String(r.reason_for_recall ?? '').slice(0, 240),
                    });
                }
            }
        } catch (err) {
            // OpenFDA can occasionally return 400 on unusual characters; treat single-category failure softly
            if (/HTTP 404/.test(String(err?.message))) continue;
            throw err;
        }
    }

    recentRecalls.sort((a, b) => String(b.reportDate ?? '').localeCompare(String(a.reportDate ?? '')));
    const matched = totalEnforcements > 0;
    return {
        matched,
        totalEnforcements,
        classICount,
        categoriesMatched: matchedCategories,
        recentRecalls: recentRecalls.slice(0, 5),
        citationUrl: matched ? `https://api.fda.gov/${matchedCategories[0]}/enforcement.json?search=${encodedSearch}&limit=${limit}` : null,
    };
}
