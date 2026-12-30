import { buildEntityDossier } from './scoring.js';
import { lookupGleif } from './sources/gleif.js';
import { lookupOpenFda } from './sources/openfda.js';
import { loadSecTickersCache, lookupSecEdgar } from './sources/sec_edgar.js';
import { lookupUsaspending } from './sources/usaspending.js';

export const ALL_SOURCES = ['gleif', 'sec_edgar', 'usaspending', 'openfda'];
export const FREE_TIER_MAX_ENTITIES = 5;

export function buildQueryQueue(input = {}) {
    const queue = [];
    const seen = new Set();

    const add = (raw, queryType) => {
        const val = String(raw ?? '').trim();
        if (!val) return;
        const key = `${queryType}:${val.toLowerCase()}`;
        if (seen.has(key)) return;
        seen.add(key);
        queue.push({ query: val, queryType });
    };

    for (const name of input.entityNames ?? []) add(name, 'name');
    for (const lei of input.leis ?? []) add(lei, 'lei');
    for (const cik of input.ciks ?? []) add(cik, 'cik');

    return queue;
}

export async function runPipeline(input = {}, deps = {}) {
    const {
        onResult = async () => {},
        onCharge = async () => ({ eventChargeLimitReached: false }),
        log = { info: () => {}, warning: () => {} },
        fetchImpl = globalThis.fetch,
        isPayingUser = true,
        concurrency = 2,
    } = deps;

    const requestedSources = Array.isArray(input.sources) && input.sources.length
        ? input.sources.filter((s) => ALL_SOURCES.includes(s))
        : [...ALL_SOURCES];
    const maxMatches = Math.min(10, Math.max(1, Number(input.maxMatchesPerSource ?? 3)));
    const includeRecentFilings = input.includeRecentFilings !== false;
    const includeRecallFlags = input.includeRecallFlags !== false;

    const requestedCap = Math.min(500, Math.max(1, Number(input.maxEntities ?? 25)));
    const effectiveCap = isPayingUser ? requestedCap : Math.min(requestedCap, FREE_TIER_MAX_ENTITIES);

    const fullQueue = buildQueryQueue(input);
    if (fullQueue.length === 0) {
        log.info('No entityNames, leis, or ciks supplied. Exiting cleanly with zero dossier charges.');
        return {
            totalRequested: 0,
            totalProcessed: 0,
            totalMatched: 0,
            duplicatesSkipped: 0,
            charges: { 'entity-dossier': 0, 'deep-regulatory-check': 0 },
            results: [],
            stoppedEarly: false,
        };
    }
    const queue = fullQueue.slice(0, effectiveCap);

    if (!isPayingUser && fullQueue.length > effectiveCap) {
        log.info(`Free-plan run capped at ${FREE_TIER_MAX_ENTITIES} entities (received ${fullQueue.length}). Upgrade to a paid Apify plan to process up to 500 entities per run.`);
    }

    let secTickersCache = null;
    if (requestedSources.includes('sec_edgar') && queue.some((item) => item.queryType !== 'cik')) {
        try {
            secTickersCache = await loadSecTickersCache({ fetchImpl });
        } catch (err) {
            log.warning(`SEC ticker index preload failed; continuing with per-source error tracking: ${err.message}`);
        }
    }

    const results = [];
    const charges = { 'entity-dossier': 0, 'deep-regulatory-check': 0 };
    const seenResolved = new Set();
    let duplicatesSkipped = 0;
    let stopEarly = false;

    const processOne = async (item) => {
        if (stopEarly) return;
        const sourceResults = {};
        const sourceErrors = {};

        const tasks = [];
        const addTask = (sourceName, fn) => {
            tasks.push(
                fn()
                    .then((res) => { sourceResults[sourceName] = res; })
                    .catch((err) => { sourceErrors[sourceName] = String(err?.message ?? err).slice(0, 200); })
            );
        };

        if (requestedSources.includes('gleif')) {
            addTask('gleif', () => lookupGleif(item.query, {
                queryType: item.queryType === 'lei' ? 'lei' : 'name',
                maxMatches,
                fetchImpl,
            }));
        }

        if (requestedSources.includes('sec_edgar') && item.queryType !== 'lei') {
            addTask('sec_edgar', () => lookupSecEdgar(item.query, {
                queryType: item.queryType === 'cik' ? 'cik' : 'name',
                includeRecentFilings,
                maxMatches,
                tickersCache: secTickersCache,
                fetchImpl,
            }));
        }

        // USAspending & OpenFDA lookup by legal name; if query was LEI/CIK, run after GLEIF/SEC resolves below
        if (item.queryType === 'name') {
            if (requestedSources.includes('usaspending')) {
                addTask('usaspending', () => lookupUsaspending(item.query, { maxMatches, fetchImpl }));
            }
            if (requestedSources.includes('openfda') && includeRecallFlags) {
                addTask('openfda', () => lookupOpenFda(item.query, { maxMatches, fetchImpl }));
            }
        }

        await Promise.all(tasks);

        // Secondary enrichment when queried by LEI or CIK and a legal name was discovered
        if (item.queryType !== 'name') {
            const resolvedName = sourceResults.gleif?.best?.legalName ?? sourceResults.sec_edgar?.best?.entityName ?? null;
            if (resolvedName) {
                const extraTasks = [];
                if (requestedSources.includes('usaspending') && !sourceResults.usaspending) {
                    extraTasks.push(
                        lookupUsaspending(resolvedName, { maxMatches, fetchImpl })
                            .then((res) => { sourceResults.usaspending = res; })
                            .catch((err) => { sourceErrors.usaspending = String(err?.message ?? err).slice(0, 200); })
                    );
                }
                if (requestedSources.includes('openfda') && includeRecallFlags && !sourceResults.openfda) {
                    extraTasks.push(
                        lookupOpenFda(resolvedName, { maxMatches, fetchImpl })
                            .then((res) => { sourceResults.openfda = res; })
                            .catch((err) => { sourceErrors.openfda = String(err?.message ?? err).slice(0, 200); })
                    );
                }
                await Promise.all(extraTasks);
            }
        }

        const dossier = buildEntityDossier({
            query: item.query,
            queryType: item.queryType,
            sourcesChecked: requestedSources,
            sourceResults,
            sourceErrors,
        });

        const leiKey = dossier.identifiers?.lei ? `lei:${String(dossier.identifiers.lei).toUpperCase()}` : null;
        const cikNorm = dossier.identifiers?.cik ? String(dossier.identifiers.cik).replace(/^0+/, '') : '';
        const cikKey = cikNorm ? `cik:${cikNorm}` : null;
        if ((leiKey && seenResolved.has(leiKey)) || (cikKey && seenResolved.has(cikKey))) {
            duplicatesSkipped += 1;
            log.info(`Skipping duplicate resolved entity for query="${item.query}" (${leiKey ?? cikKey}).`);
            return;
        }
        if (leiKey) seenResolved.add(leiKey);
        if (cikKey) seenResolved.add(cikKey);

        await onResult(dossier);
        results.push(dossier);

        if (dossier.matched) {
            const r1 = await onCharge('entity-dossier', 1);
            charges['entity-dossier'] += 1;
            if (r1?.eventChargeLimitReached) {
                stopEarly = true;
                return;
            }
            const hasSecDeep = !sourceErrors.sec_edgar && (dossier.registries.secEdgar?.recentFilings?.length ?? 0) > 0;
            const hasFdaDeep = !sourceErrors.openfda && (dossier.registries.openfda?.recentRecalls?.length ?? 0) > 0;
            if ((hasSecDeep && includeRecentFilings) || (hasFdaDeep && includeRecallFlags)) {
                const r2 = await onCharge('deep-regulatory-check', 1);
                charges['deep-regulatory-check'] += 1;
                if (r2?.eventChargeLimitReached) {
                    stopEarly = true;
                }
            }
        }
    };

    const hasMixedQueryTypes = new Set(queue.map((x) => x.queryType)).size > 1;
    const workerCount = hasMixedQueryTypes ? 1 : Math.max(1, Math.min(concurrency, queue.length || 1));
    let cursor = 0;
    const workers = Array.from({ length: workerCount }, async () => {
        while (cursor < queue.length && !stopEarly) {
            const idx = cursor++;
            await processOne(queue[idx]);
        }
    });
    await Promise.all(workers);

    return {
        totalRequested: fullQueue.length,
        totalProcessed: results.length,
        totalMatched: results.filter((r) => r.matched).length,
        duplicatesSkipped,
        charges,
        results,
        stoppedEarly: stopEarly,
    };
}
