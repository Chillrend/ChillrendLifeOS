const crypto = require('node:crypto');

const DEFAULT_ITERATIONS = 1_000_000;
const INV_2_32 = 2.3283064365386963e-10;

/**
 * Returns the exact 5-Star / S-Rank probability at a given 1-based pity pull number.
 */
function getFiveStarRate(pityPull, config) {
    if (pityPull < config.softPityStart) return config.baseRate;
    if (pityPull < config.hardPity) {
        return Math.min(1, config.baseRate + (pityPull - config.softPityStart + 1) * config.softPityStep);
    }
    return 1.0;
}

/**
 * Returns the first 1-based pity pull number where the 5-Star / S-Rank rate reaches 100%.
 * (For Genshin weapon banner this is 77 even though official hard pity is 80.)
 */
function getEffectiveHardPity(config) {
    for (let pull = 1; pull <= config.hardPity; pull++) {
        if (getFiveStarRate(pull, config) >= 1.0) return pull;
    }
    return config.hardPity;
}

/**
 * Returns the exact 4-Star / A-Rank probability at a given 1-based pity pull number.
 */
function getFourStarRate(pityPull, config) {
    const hardPity = config.fourStarHardPity || 10;
    const softPityStart = config.fourStarSoftPityStart || hardPity;
    const softPityStep = config.fourStarSoftPityStep || 0;
    if (pityPull >= hardPity) return 1.0;
    if (pityPull >= softPityStart && softPityStep > 0) {
        return Math.min(1, config.fourStarBaseRate + (pityPull - softPityStart + 1) * softPityStep);
    }
    return config.fourStarBaseRate;
}

/**
 * Builds a Vose Alias table for O(1) exact discrete sampling.
 * @param {Float64Array} probs
 */
function buildAliasTable(probs) {
    const n = probs.length;
    const prob = new Float64Array(n);
    const alias = new Uint16Array(n);
    const scaled = new Float64Array(n);
    const small = [];
    const large = [];

    let sum = 0;
    for (let i = 0; i < n; i++) sum += probs[i];

    for (let i = 0; i < n; i++) {
        scaled[i] = (probs[i] / sum) * n;
        if (scaled[i] < 1) small.push(i);
        else large.push(i);
    }

    while (small.length > 0 && large.length > 0) {
        const l = small.pop();
        const g = large.pop();
        prob[l] = scaled[l];
        alias[l] = g;
        scaled[g] = scaled[g] + scaled[l] - 1;
        if (scaled[g] < 1) small.push(g);
        else large.push(g);
    }

    while (large.length > 0) prob[large.pop()] = 1;
    while (small.length > 0) prob[small.pop()] = 1;

    return { n, prob, alias };
}

/**
 * Precomputes exact per-pity 5-Star / S-Rank pull-count distributions (for pity 0..hardPity-1).
 * Sampling table[p] returns an index idx in [0, hardPity - p - 1], corresponding to k = idx + 1 pulls.
 */
function buildFiveStarTables(config) {
    const { hardPity } = config;
    const rates = new Float64Array(hardPity + 1);
    for (let pull = 1; pull <= hardPity; pull++) {
        rates[pull] = getFiveStarRate(pull, config);
    }

    const tables = new Array(hardPity);
    for (let pity = 0; pity < hardPity; pity++) {
        const len = hardPity - pity;
        const probs = new Float64Array(len);
        let survival = 1.0;

        for (let k = 1; k <= len; k++) {
            const rate = rates[pity + k];
            probs[k - 1] = survival * rate;
            survival *= (1 - rate);
        }

        tables[pity] = buildAliasTable(probs);
    }

    return tables;
}

/**
 * Precomputes exact stochastic 4-Star / A-Rank cashback distributions for m = 0..hardPity-1
 * non-5-Star pulls under 10-pull 4-Star pity.
 *
 * @param {Object} params
 * @param {number} params.fourStarBaseRate
 * @param {number} [params.fourStarSoftPityStart=10]
 * @param {number} [params.fourStarSoftPityStep=0]
 * @param {number} [params.fourStarHardPity=10]
 * @param {number} params.fourStarMaxRate - Share of 4-Star drops yielding maxReward (C6/M6) vs dupReward
 * @param {number} params.dupReward - Cashback currency for normal 4-Star dup/weapon
 * @param {number} params.maxReward - Cashback currency for already-maxed (C6/M6) 4-Star character
 * @param {number} params.hardPity - 5-Star hard pity (determines max non-5-Star pulls m)
 * @param {number} [params.unitGcd=1] - GCD of dupReward and maxReward to keep DP state compact
 */
function buildFourStarCashbackTables({
    fourStarBaseRate,
    fourStarSoftPityStart = 10,
    fourStarSoftPityStep = 0,
    fourStarHardPity = 10,
    fourStarMaxRate,
    dupReward,
    maxReward,
    hardPity,
    unitGcd = 1,
}) {
    const maxM = hardPity - 1;
    const rateConfig = {
        fourStarBaseRate,
        fourStarSoftPityStart,
        fourStarSoftPityStep,
        fourStarHardPity,
    };

    // Stationary distribution of 4-Star pity (0..fourStarHardPity-1)
    const pi = new Float64Array(fourStarHardPity);
    let survival = 1.0;
    let piSum = 0;
    for (let p = 0; p < fourStarHardPity; p++) {
        pi[p] = survival;
        piSum += survival;
        survival *= (1 - getFourStarRate(p + 1, rateConfig));
    }
    for (let p = 0; p < fourStarHardPity; p++) pi[p] /= piSum;

    const dupUnits = dupReward / unitGcd;
    const maxUnitsPerHit = maxReward / unitGcd;

    const tables = new Array(maxM + 1);
    tables[0] = {
        n: 1,
        prob: new Float64Array([1]),
        alias: new Uint16Array([0]),
        values: new Uint16Array([0]),
    };

    let maxUnits = 0;
    let state = Array.from({ length: fourStarHardPity }, () => new Float64Array(1));
    for (let p = 0; p < fourStarHardPity; p++) state[p][0] = pi[p];

    for (let m = 1; m <= maxM; m++) {
        const nextMaxUnits = m * maxUnitsPerHit;
        const nextState = Array.from({ length: fourStarHardPity }, () => new Float64Array(nextMaxUnits + 1));

        for (let p = 0; p < fourStarHardPity; p++) {
            const row = state[p];
            const fourProb = getFourStarRate(p + 1, rateConfig);
            const missProb = 1.0 - fourProb;
            const pDup = fourProb * (1 - fourStarMaxRate);
            const pMax = fourProb * fourStarMaxRate;

            for (let u = 0; u <= maxUnits; u++) {
                const probVal = row[u];
                if (probVal < 1e-12) continue;

                if (missProb > 0 && p + 1 < fourStarHardPity) {
                    nextState[p + 1][u] += probVal * missProb;
                }

                nextState[0][u + dupUnits] += probVal * pDup;
                nextState[0][u + maxUnitsPerHit] += probVal * pMax;
            }
        }

        state = nextState;
        maxUnits = nextMaxUnits;

        const marginal = new Float64Array(maxUnits + 1);
        let minU = maxUnits;
        let hiU = 0;
        for (let u = 0; u <= maxUnits; u++) {
            let s = 0;
            for (let p = 0; p < fourStarHardPity; p++) s += state[p][u];
            marginal[u] = s;
            if (s > 1e-10) {
                if (u < minU) minU = u;
                if (u > hiU) hiU = u;
            }
        }

        const len = hiU - minU + 1;
        const probs = new Float64Array(len);
        const values = new Uint16Array(len);
        for (let i = 0; i < len; i++) {
            probs[i] = marginal[minU + i];
            values[i] = (minU + i) * unitGcd;
        }

        const aliasTable = buildAliasTable(probs);
        aliasTable.values = values;
        tables[m] = aliasTable;
    }

    return tables;
}

/**
 * Generates four 32-bit unsigned seeds for sfc32.
 * @param {number[]|undefined} seed
 */
function createSeed(seed) {
    if (Array.isArray(seed) && seed.length === 4) {
        return seed.map(v => v >>> 0);
    }
    const buf = crypto.randomBytes(16);
    return [
        buf.readUInt32LE(0),
        buf.readUInt32LE(4),
        buf.readUInt32LE(8),
        buf.readUInt32LE(12),
    ];
}

/**
 * Computes histogram, CDF curve, and percentiles in O(N) over a Uint16Array of pull results.
 */
function summarizeSimulationResults({
    results,
    pulls,
    successCount,
    sumNetPulls,
    sumGrossPulls,
    sumLeftoverOnSuccess,
    maxPulls,
    hardGuarantee,
    iterations,
    elapsedMs,
}) {
    const histogram = new Uint32Array(maxPulls + 1);
    for (let i = 0; i < iterations; i++) {
        histogram[results[i]]++;
    }

    const cdf = new Float32Array(maxPulls + 1);
    let runningCount = 0;
    for (let v = 0; v <= maxPulls; v++) {
        runningCount += histogram[v];
        cdf[v] = (runningCount / iterations) * 100;
    }

    const getPercentile = (fraction) => {
        const threshold = Math.ceil(iterations * fraction);
        let cumulative = 0;
        for (let v = 0; v <= maxPulls; v++) {
            cumulative += histogram[v];
            if (cumulative >= threshold) return v;
        }
        return maxPulls;
    };

    return {
        iterations,
        pulls,
        successCount,
        successRate: (successCount / iterations) * 100,
        mean: sumNetPulls / iterations,
        meanGross: sumGrossPulls / iterations,
        meanLeftoverOnSuccess: successCount > 0 ? sumLeftoverOnSuccess / successCount : 0,
        hardGuarantee,
        maxPulls,
        cdf,
        percentiles: {
            p50: getPercentile(0.50),
            p75: getPercentile(0.75),
            p90: getPercentile(0.90),
            p99: getPercentile(0.99),
        },
        elapsedMs,
    };
}

module.exports = {
    DEFAULT_ITERATIONS,
    INV_2_32,
    getFiveStarRate,
    getEffectiveHardPity,
    getFourStarRate,
    buildAliasTable,
    buildFiveStarTables,
    buildFourStarCashbackTables,
    createSeed,
    summarizeSimulationResults,
};
