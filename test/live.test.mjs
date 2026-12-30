import assert from 'node:assert/strict';
import test from 'node:test';
import { runPipeline } from '../src/pipeline.js';

test('live smoke test fuses real public data for Apple Inc and Pfizer Inc', async () => {
    const charges = [];
    const summary = await runPipeline(
        {
            entityNames: ['Apple Inc', 'Pfizer Inc'],
            sources: ['gleif', 'sec_edgar', 'usaspending', 'openfda'],
            maxMatchesPerSource: 3,
            includeRecentFilings: true,
            includeRecallFlags: true,
        },
        {
            onCharge: async (eventName, count) => {
                charges.push({ eventName, count });
                return { eventChargeLimitReached: false };
            },
        }
    );

    assert.equal(summary.totalProcessed, 2);
    assert.equal(summary.totalMatched, 2);

    const apple = summary.results.find((r) => r.query === 'Apple Inc');
    const pfizer = summary.results.find((r) => r.query === 'Pfizer Inc');

    assert.ok(apple, 'Apple Inc dossier missing');
    assert.equal(apple.identifiers.lei, 'HWUPKR0MPOU8FGXBT394');
    assert.equal(apple.identifiers.cik, '0000320193');
    assert.ok(apple.citations.length >= 2);
    assert.ok(apple.completenessScore >= 60);

    assert.ok(pfizer, 'Pfizer Inc dossier missing');
    assert.ok(pfizer.identifiers.cik, 'Pfizer CIK missing');
    assert.ok(pfizer.sourcesMatched.includes('usaspending'), 'Pfizer USAspending missing');
    assert.ok(pfizer.federalAwardTotalUsd > 1_000_000, 'Pfizer awards should be > $1M');
    assert.ok(pfizer.fdaEnforcementCount > 0, 'Pfizer FDA enforcements should be > 0');

    assert.ok(charges.some((c) => c.eventName === 'entity-dossier'));
    assert.ok(charges.some((c) => c.eventName === 'deep-regulatory-check'));
});
