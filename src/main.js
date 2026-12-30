import { Actor, log } from 'apify';
import { runPipeline } from './pipeline.js';

await Actor.init();

const input = (await Actor.getInput()) ?? {
    entityNames: ['Apple Inc', 'Pfizer Inc'],
    sources: ['gleif', 'sec_edgar', 'usaspending', 'openfda'],
    includeRecentFilings: true,
    includeRecallFlags: true,
};

const isPayingEnv = process.env.APIFY_USER_IS_PAYING;
const isPayingUser = isPayingEnv === undefined ? true : isPayingEnv !== '0';

const safeCharge = async (eventName, count) => {
    try {
        if (typeof Actor.charge === 'function') {
            return await Actor.charge({ eventName, count });
        }
    } catch (err) {
        log.warning(`Charge skipped locally for ${eventName}: ${err.message}`);
    }
    return { eventChargeLimitReached: false };
};

const summary = await runPipeline(input, {
    isPayingUser,
    log,
    onResult: async (dossier) => {
        await Actor.pushData(dossier);
    },
    onCharge: safeCharge,
});

await Actor.setValue('SUMMARY', {
    totalRequested: summary.totalRequested,
    totalProcessed: summary.totalProcessed,
    totalMatched: summary.totalMatched,
    charges: summary.charges,
    stoppedEarly: summary.stoppedEarly,
    completedAt: new Date().toISOString(),
});

log.info(`Completed: processed=${summary.totalProcessed}, matched=${summary.totalMatched}, charges=${JSON.stringify(summary.charges)}`);

await Actor.exit();
