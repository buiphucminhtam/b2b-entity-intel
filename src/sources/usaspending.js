import { fetchJsonWithRetry, normalizeCompanyName } from '../http.js';

const AWARDS_URL = 'https://api.usaspending.gov/api/v2/search/spending_by_award/';

function dateRangeLastYears(years = 5) {
    const now = new Date();
    const start = new Date(now);
    start.setUTCFullYear(now.getUTCFullYear() - years);
    return {
        start_date: start.toISOString().slice(0, 10),
        end_date: now.toISOString().slice(0, 10),
    };
}

export async function lookupUsaspending(query, options = {}) {
    const { maxMatches = 3, fetchImpl } = options;
    const searchName = normalizeCompanyName(query) || String(query ?? '').trim();
    if (!searchName || searchName.length < 2) {
        return { matched: false, awardCount: 0, totalAwardAmountUsd: 0, topAgencies: [], sampleAwards: [], citationUrl: null };
    }

    const timePeriod = dateRangeLastYears(5);
    const body = {
        fields: [
            'Award ID',
            'Recipient Name',
            'Award Amount',
            'Awarding Agency',
            'Start Date',
        ],
        filters: {
            recipient_search_text: [searchName],
            award_type_codes: ['A', 'B', 'C', 'D'],
            time_period: [timePeriod],
        },
        limit: Math.max(5, Math.min(20, maxMatches * 5)),
        page: 1,
        sort: 'Award Amount',
        order: 'desc',
    };

    const { status, data } = await fetchJsonWithRetry(AWARDS_URL, {
        method: 'POST',
        body,
        fetchImpl,
        timeoutMs: 15000,
    });

    const rows = (status === 200 && Array.isArray(data?.results)) ? data.results : [];
    if (!rows.length) {
        return { matched: false, awardCount: 0, totalAwardAmountUsd: 0, topAgencies: [], sampleAwards: [], citationUrl: null };
    }

    const agencyTotals = new Map();
    let totalAmount = 0;
    let latestDate = null;

    const sampleAwards = rows.map((row) => {
        const amt = Number(row['Award Amount'] ?? 0) || 0;
        const agency = row['Awarding Agency'] ?? 'Unknown';
        const startDate = row['Start Date'] ?? null;
        totalAmount += amt;
        agencyTotals.set(agency, (agencyTotals.get(agency) ?? 0) + amt);
        if (startDate && (!latestDate || startDate > latestDate)) {
            latestDate = startDate;
        }
        const genId = row.generated_internal_id ?? null;
        return {
            awardId: row['Award ID'] ?? null,
            recipientName: row['Recipient Name'] ?? null,
            awardAmountUsd: Math.round(amt * 100) / 100,
            awardingAgency: agency,
            startDate,
            url: genId ? `https://www.usaspending.gov/award/${encodeURIComponent(genId)}` : 'https://www.usaspending.gov/search',
        };
    });

    const topAgencies = [...agencyTotals.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([agency, amount]) => ({ agency, totalAmountUsd: Math.round(amount * 100) / 100 }));

    return {
        matched: true,
        awardCount: rows.length,
        totalAwardAmountUsd: Math.round(totalAmount * 100) / 100,
        topAgencies,
        latestAwardDate: latestDate,
        window: timePeriod,
        sampleAwards: sampleAwards.slice(0, Math.min(5, maxMatches + 2)),
        citationUrl: sampleAwards[0].url,
    };
}
