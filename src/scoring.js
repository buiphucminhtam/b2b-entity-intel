/**
 * Deterministic rollup and risk scoring across official public registry results.
 */

export function buildEntityDossier({
    query,
    queryType,
    sourcesChecked,
    sourceResults,
    sourceErrors,
    fetchedAt = new Date().toISOString(),
}) {
    const gleif = sourceResults.gleif ?? null;
    const sec = sourceResults.sec_edgar ?? null;
    const usa = sourceResults.usaspending ?? null;
    const fda = sourceResults.openfda ?? null;

    const sourcesMatched = [];
    if (gleif?.matched) sourcesMatched.push('gleif');
    if (sec?.matched) sourcesMatched.push('sec_edgar');
    if (usa?.matched) sourcesMatched.push('usaspending');
    if (fda?.matched) sourcesMatched.push('openfda');

    const matched = sourcesMatched.length > 0;

    const canonicalName =
        gleif?.best?.legalName ??
        sec?.best?.entityName ??
        usa?.sampleAwards?.[0]?.recipientName ??
        fda?.recentRecalls?.[0]?.recallingFirm ??
        null;

    const identifiers = {
        lei: gleif?.best?.lei ?? null,
        cik: sec?.best?.cik ?? null,
        tickers: sec?.best?.tickers ?? [],
        ein: sec?.best?.ein ?? null,
    };

    const jurisdiction =
        gleif?.best?.jurisdiction ??
        sec?.best?.stateOfIncorporation ??
        null;

    const entityStatus = gleif?.best?.status ?? (sec?.matched ? 'SEC_REPORTING' : null);

    const statusFor = (name, result) => {
        if (sourceErrors[name]) return 'error';
        if (!sourcesChecked.includes(name) || !result) return 'skipped';
        return result.matched ? 'ok' : 'no_match';
    };
    const sourceStatus = {
        gleif: statusFor('gleif', gleif),
        sec_edgar: statusFor('sec_edgar', sec),
        usaspending: statusFor('usaspending', usa),
        openfda: statusFor('openfda', fda),
    };

    const federalAwardTotalUsd = sourceStatus.usaspending === 'ok'
        ? usa.totalAwardAmountUsd
        : (sourceStatus.usaspending === 'no_match' ? 0 : null);
    const fdaEnforcementCount = sourceStatus.openfda === 'ok'
        ? fda.totalEnforcements
        : (sourceStatus.openfda === 'no_match' ? 0 : null);
    const fdaClassICount = sourceStatus.openfda === 'ok' ? fda.classICount : 0;

    // Completeness score (0-100) reflecting authoritative identity verification
    let completenessScore = 0;
    if (canonicalName) completenessScore += 15;
    if (identifiers.lei) completenessScore += 25;
    if (identifiers.cik) completenessScore += 25;
    if (jurisdiction) completenessScore += 10;
    if (usa?.matched) completenessScore += 10;
    if (fda && !sourceErrors.openfda) completenessScore += 10;
    if (gleif?.best?.registrationStatus === 'ISSUED') completenessScore += 5;
    completenessScore = Math.min(100, completenessScore);

    // Deterministic explainable risk flags & risk score (0-100, higher = riskier)
    const riskFlags = [];
    let riskScore = 0;

    if (!matched) {
        riskFlags.push('NO_REGISTRY_MATCH');
        riskScore = 50;
    } else {
        if (gleif?.best?.status && gleif.best.status !== 'ACTIVE') {
            riskFlags.push(`INACTIVE_ENTITY:${gleif.best.status}`);
            riskScore += 45;
        }
        if (gleif?.best?.registrationStatus && gleif.best.registrationStatus !== 'ISSUED') {
            riskFlags.push(`LEI_REGISTRATION_${gleif.best.registrationStatus}`);
            riskScore += 20;
        }
        if (fdaClassICount > 0) {
            riskFlags.push(`FDA_CLASS_I_RECALL_SIGNAL:${fdaClassICount}`);
            riskScore += 30;
        } else if (fdaEnforcementCount > 0) {
            riskFlags.push(`FDA_ENFORCEMENT_HISTORY:${fdaEnforcementCount}`);
            riskScore += 12;
        }
        if (Object.keys(sourceErrors).length > 0) {
            riskFlags.push('PARTIAL_SOURCE_ERROR');
            riskScore += 10;
        }
    }
    riskScore = Math.min(100, riskScore);

    let riskLevel = 'LOW';
    if (!matched) {
        riskLevel = Object.keys(sourceErrors).length > 0 ? 'INCOMPLETE' : 'UNVERIFIED';
    } else if (riskScore >= 50) {
        riskLevel = 'HIGH';
    } else if (riskScore >= 20) {
        riskLevel = 'MEDIUM';
    } else if (Object.keys(sourceErrors).length > 0) {
        riskLevel = 'INCOMPLETE';
    }

    const citations = [];
    if (gleif?.citationUrl) citations.push({ source: 'gleif', url: gleif.citationUrl });
    if (sec?.citationUrl) citations.push({ source: 'sec_edgar', url: sec.citationUrl });
    if (usa?.citationUrl) citations.push({ source: 'usaspending', url: usa.citationUrl });
    if (fda?.citationUrl) citations.push({ source: 'openfda', url: fda.citationUrl });

    const hasDeepRegulatoryData = Boolean(
        (sec?.best?.recentFilings?.length ?? 0) > 0 || (fda?.recentRecalls?.length ?? 0) > 0
    );

    return {
        query,
        queryType,
        matched,
        canonicalName,
        identifiers,
        jurisdiction,
        entityStatus,
        riskLevel,
        riskScore,
        completenessScore,
        federalAwardTotalUsd,
        fdaEnforcementCount,
        sourcesChecked,
        sourcesMatched,
        sourceStatus,
        sourceErrors,
        signals: {
            isPublicCompany: Boolean(sec?.matched && (sec?.best?.tickers?.length ?? 0) > 0),
            hasActiveLei: Boolean(gleif?.best?.status === 'ACTIVE' && gleif?.best?.registrationStatus === 'ISSUED'),
            hasFederalContracts: Boolean(usa?.matched),
            federalAwardTotalUsd,
            fdaEnforcementCount,
            fdaClassICount,
            hasDeepRegulatoryData,
        },
        riskFlags,
        registries: {
            gleif: gleif?.best ?? null,
            secEdgar: sec?.best ?? null,
            usaspending: usa?.matched ? {
                awardCount: usa.awardCount,
                totalAwardAmountUsd: usa.totalAwardAmountUsd,
                topAgencies: usa.topAgencies,
                latestAwardDate: usa.latestAwardDate,
                window: usa.window,
                sampleAwards: usa.sampleAwards,
            } : null,
            openfda: fda?.matched ? {
                totalEnforcements: fda.totalEnforcements,
                classICount: fda.classICount,
                categoriesMatched: fda.categoriesMatched,
                recentRecalls: fda.recentRecalls,
            } : null,
        },
        citations,
        fetchedAt,
    };
}
