import assert from 'node:assert/strict';
import test from 'node:test';
import { buildQueryQueue, FREE_TIER_MAX_ENTITIES, runPipeline } from '../src/pipeline.js';
import { buildEntityDossier } from '../src/scoring.js';
import { normalizeCompanyName } from '../src/http.js';

test('normalizeCompanyName strips legal suffixes and punctuation', () => {
    assert.equal(normalizeCompanyName('Apple, Inc.'), 'apple');
    assert.equal(normalizeCompanyName('PFIZER INCORPORATED'), 'pfizer');
    assert.equal(normalizeCompanyName('Acme Robotics LLC'), 'acme robotics');
});

test('buildQueryQueue deduplicates mixed name/lei/cik queries', () => {
    const q = buildQueryQueue({
        entityNames: ['Apple Inc', 'apple inc', '  Pfizer Inc  '],
        leis: ['HWUPKR0MPOU8FGXBT394', 'hwupkr0mpou8fgxbt394'],
        ciks: ['320193'],
    });
    assert.equal(q.length, 4);
    assert.deepEqual(q.map((x) => x.queryType), ['name', 'name', 'lei', 'cik']);
});

test('buildEntityDossier computes deterministic risk flags and completeness', () => {
    const dossier = buildEntityDossier({
        query: 'Risky Pharma Inc',
        queryType: 'name',
        sourcesChecked: ['gleif', 'sec_edgar', 'usaspending', 'openfda'],
        sourceResults: {
            gleif: {
                matched: true,
                best: {
                    lei: 'TEST1234567890123456',
                    legalName: 'Risky Pharma Inc.',
                    status: 'INACTIVE',
                    registrationStatus: 'LAPSED',
                    jurisdiction: 'US-DE',
                },
                citationUrl: 'https://search.gleif.org/#/record/TEST1234567890123456',
            },
            openfda: {
                matched: true,
                totalEnforcements: 3,
                classICount: 1,
                categoriesMatched: ['drug'],
                recentRecalls: [{ recallNumber: 'D-001', classification: 'Class I' }],
                citationUrl: 'https://api.fda.gov/drug/enforcement.json',
            },
        },
        sourceErrors: {},
    });
    assert.equal(dossier.matched, true);
    assert.equal(dossier.riskLevel, 'HIGH');
    assert.ok(dossier.riskScore >= 90);
    assert.ok(dossier.riskFlags.includes('INACTIVE_ENTITY:INACTIVE'));
    assert.ok(dossier.riskFlags.includes('LEI_REGISTRATION_LAPSED'));
    assert.ok(dossier.riskFlags.includes('FDA_CLASS_I_RECALL_SIGNAL:1'));
    assert.equal(dossier.citations.length, 2);
});

test('runPipeline charges $0 on unmatched entity and enforces free-tier cap', async () => {
    const mockFetch = async (url) => {
        const u = String(url);
        if (u.includes('company_tickers.json')) {
            return {
                ok: true,
                status: 200,
                json: async () => ({}),
            };
        }
        return { ok: false, status: 404, json: async () => null, text: async () => '' };
    };

    const charges = [];
    const results = [];
    const summary = await runPipeline(
        {
            entityNames: ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7'],
            sources: ['gleif', 'sec_edgar', 'usaspending', 'openfda'],
        },
        {
            fetchImpl: mockFetch,
            isPayingUser: false,
            onResult: async (r) => results.push(r),
            onCharge: async (eventName, count) => {
                charges.push({ eventName, count });
                return { eventChargeLimitReached: false };
            },
        }
    );

    assert.equal(summary.totalProcessed, FREE_TIER_MAX_ENTITIES);
    assert.equal(summary.totalMatched, 0);
    assert.equal(charges.length, 0);
    assert.equal(results.every((r) => r.riskLevel === 'UNVERIFIED'), true);
});

test('runPipeline survives partial source outage and charges matched dossier once', async () => {
    const mockFetch = async (url) => {
        const u = String(url);
        if (u.includes('api.gleif.org')) {
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    data: [{
                        id: 'HWUPKR0MPOU8FGXBT394',
                        attributes: {
                            entity: {
                                legalName: { name: 'Apple Inc.' },
                                status: 'ACTIVE',
                                jurisdiction: 'US-CA',
                            },
                            registration: { status: 'ISSUED' },
                        },
                    }],
                }),
            };
        }
        if (u.includes('company_tickers.json')) {
            return { ok: false, status: 503, text: async () => 'Service Unavailable' };
        }
        if (u.includes('api.usaspending.gov')) {
            return { ok: true, status: 200, json: async () => ({ results: [] }) };
        }
        if (u.includes('api.fda.gov')) {
            return { ok: false, status: 404, json: async () => null };
        }
        return { ok: false, status: 404, json: async () => null };
    };

    const charges = [];
    const summary = await runPipeline(
        { entityNames: ['Apple Inc'] },
        {
            fetchImpl: mockFetch,
            onCharge: async (eventName, count) => {
                charges.push({ eventName, count });
                return { eventChargeLimitReached: false };
            },
        }
    );

    assert.equal(summary.totalMatched, 1);
    assert.equal(summary.results[0].identifiers.lei, 'HWUPKR0MPOU8FGXBT394');
    assert.ok(summary.results[0].sourceErrors.sec_edgar);
    assert.equal(summary.results[0].sourceStatus.sec_edgar, 'error');
    assert.equal(summary.results[0].riskLevel, 'INCOMPLETE');
    assert.deepEqual(charges, [{ eventName: 'entity-dossier', count: 1 }]);
});

test('runPipeline exits with zero rows and zero charges on empty input', async () => {
    const charges = [];
    const summary = await runPipeline({}, {
        fetchImpl: async () => { throw new Error('Should not fetch on empty input'); },
        onCharge: async (eventName, count) => { charges.push({ eventName, count }); return { eventChargeLimitReached: false }; },
    });
    assert.equal(summary.totalRequested, 0);
    assert.equal(summary.totalProcessed, 0);
    assert.equal(charges.length, 0);
});

test('runPipeline LEI-only query produces exactly one dossier and marks OpenFDA outage null/INCOMPLETE', async () => {
    const mockFetch = async (url) => {
        const u = String(url);
        if (u.includes('api.gleif.org')) {
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    data: [{
                        id: 'HWUPKR0MPOU8FGXBT394',
                        attributes: {
                            entity: { legalName: { name: 'Apple Inc.' }, status: 'ACTIVE', jurisdiction: 'US-CA' },
                            registration: { status: 'ISSUED' },
                        },
                    }],
                }),
            };
        }
        if (u.includes('api.usaspending.gov')) {
            return { ok: true, status: 200, json: async () => ({ results: [] }) };
        }
        if (u.includes('api.fda.gov')) {
            return { ok: false, status: 500, text: async () => 'FDA Down' };
        }
        return { ok: false, status: 404, json: async () => null };
    };
    const charges = [];
    const summary = await runPipeline(
        { leis: ['HWUPKR0MPOU8FGXBT394'] },
        {
            fetchImpl: mockFetch,
            onCharge: async (eventName, count) => { charges.push({ eventName, count }); return { eventChargeLimitReached: false }; },
        }
    );
    assert.equal(summary.totalProcessed, 1);
    assert.equal(summary.results[0].fdaEnforcementCount, null);
    assert.equal(summary.results[0].sourceStatus.openfda, 'error');
    assert.equal(summary.results[0].riskLevel, 'INCOMPLETE');
    assert.deepEqual(charges, [{ eventName: 'entity-dossier', count: 1 }]);
});

test('runPipeline deduplicates name, LEI, and CIK resolving to the same entity', async () => {
    const mockFetch = async (url) => {
        const u = String(url);
        if (u.includes('api.gleif.org')) {
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    data: [{
                        id: 'HWUPKR0MPOU8FGXBT394',
                        attributes: {
                            entity: { legalName: { name: 'Apple Inc.' }, status: 'ACTIVE', jurisdiction: 'US-CA' },
                            registration: { status: 'ISSUED' },
                        },
                    }],
                }),
            };
        }
        if (u.includes('company_tickers.json')) {
            return {
                ok: true,
                status: 200,
                json: async () => ({ 0: { cik_str: 320193, ticker: 'AAPL', title: 'Apple Inc.' } }),
            };
        }
        if (u.includes('data.sec.gov/submissions/')) {
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    cik: '0000320193',
                    name: 'Apple Inc.',
                    tickers: ['AAPL'],
                    exchanges: ['Nasdaq'],
                    filings: { recent: { form: [], filingDate: [], accessionNumber: [], primaryDocument: [] } },
                }),
            };
        }
        if (u.includes('api.usaspending.gov')) {
            return { ok: true, status: 200, json: async () => ({ results: [] }) };
        }
        return { ok: false, status: 404, json: async () => null };
    };
    const charges = [];
    const results = [];
    const summary = await runPipeline(
        {
            entityNames: ['Apple Inc'],
            leis: ['HWUPKR0MPOU8FGXBT394'],
            ciks: ['0000320193'],
            includeRecallFlags: false,
        },
        {
            fetchImpl: mockFetch,
            onResult: async (r) => results.push(r),
            onCharge: async (eventName, count) => { charges.push({ eventName, count }); return { eventChargeLimitReached: false }; },
        }
    );
    assert.equal(summary.totalProcessed, 1);
    assert.equal(summary.duplicatesSkipped, 2);
    assert.equal(results.length, 1);
    assert.deepEqual(charges, [{ eventName: 'entity-dossier', count: 1 }]);
});
