const {
    DEFAULT_ITERATIONS,
    INV_2_32,
    getFiveStarRate,
    buildFiveStarTables,
    buildFourStarCashbackTables,
    createSeed,
    summarizeSimulationResults,
} = require('./gachaEngine');

// Zenless Zone Zero channel constants
const AGENT_CONFIG = {
    baseRate: 0.006,       // 0.6%
    softPityStart: 74,     // +6%/pull starting at pull 74
    softPityStep: 0.06,
    hardPity: 90,          // 100% at pull 90
    featuredRate: 0.5,     // 50/50
    aRankBaseRate: 0.094,  // 9.4% base A-Rank rate with 10-pull hard pity
    aRankM6Rate: 0.35,     // Share of A-Rank drops yielding 20 signals (M6 Agent) vs 8 signals
};

const WENGINE_CONFIG = {
    baseRate: 0.01,        // 1.0%
    softPityStart: 64,     // +6%/pull starting at pull 64
    softPityStep: 0.06,
    hardPity: 80,          // 100% at pull 80
    featuredRate: 0.75,    // 75/25
    aRankBaseRate: 0.15,   // 15.0% base A-Rank rate with 10-pull hard pity
    aRankM6Rate: 0.0625,   // Share of A-Rank drops yielding 20 signals (M6 Agent) vs 8 signals
};

const SIGNALS_PER_TAPE = 20;
const SIGNALS_A_RANK_DUP = 8;
const SIGNALS_A_RANK_M6 = 20;
const SIGNALS_S_RANK_DUP = 40;

// Precompute tables once at module load (~10 ms)
const AGENT_S_TABLES = buildFiveStarTables(AGENT_CONFIG);
const WENGINE_S_TABLES = buildFiveStarTables(WENGINE_CONFIG);
const AGENT_A_SIGNAL_TABLES = buildFourStarCashbackTables({
    fourStarBaseRate: AGENT_CONFIG.aRankBaseRate,
    fourStarMaxRate: AGENT_CONFIG.aRankM6Rate,
    dupReward: SIGNALS_A_RANK_DUP,
    maxReward: SIGNALS_A_RANK_M6,
    hardPity: AGENT_CONFIG.hardPity,
    unitGcd: 4,
});
const WENGINE_A_SIGNAL_TABLES = buildFourStarCashbackTables({
    fourStarBaseRate: WENGINE_CONFIG.aRankBaseRate,
    fourStarMaxRate: WENGINE_CONFIG.aRankM6Rate,
    dupReward: SIGNALS_A_RANK_DUP,
    maxReward: SIGNALS_A_RANK_M6,
    hardPity: WENGINE_CONFIG.hardPity,
    unitGcd: 4,
});

/**
 * Runs a Monte Carlo gacha simulation for Zenless Zone Zero.
 *
 * @param {Object} options
 * @param {number} options.pulls - Available Encrypted Master Tapes (1..2000)
 * @param {number} [options.targetMindscape=0] - Target agent Mindscape (-1 = skip, 0 = M0, ..., 6 = M6)
 * @param {number} [options.targetWengine=0] - Target signature W-Engine refinements (0 = skip, 1 = W1, ..., 5 = W5)
 * @param {number} [options.agentPity=0] - Current Exclusive Channel pity (0..89)
 * @param {boolean} [options.agentGuaranteed=false] - Whether next S-Rank agent is guaranteed
 * @param {number} [options.wenginePity=0] - Current W-Engine Channel pity (0..79)
 * @param {boolean} [options.wengineGuaranteed=false] - Whether next S-Rank W-Engine is guaranteed
 * @param {boolean} [options.cashback=true] - Include Residual Signal cashback (20 signals = 1 tape)
 * @param {number} [options.iterations=1000000] - Number of Monte Carlo trials
 * @param {number[]} [options.seed] - Optional 4-element uint32 seed for deterministic runs
 * @returns {Object} Simulation statistics
 */
function runSimulation({
    pulls,
    targetMindscape = 0,
    targetWengine = 0,
    agentPity = 0,
    agentGuaranteed = false,
    wenginePity = 0,
    wengineGuaranteed = false,
    cashback = true,
    iterations = DEFAULT_ITERATIONS,
    seed,
}) {
    const agentCopiesNeeded = targetMindscape >= 0 ? targetMindscape + 1 : 0;
    const wengineCopiesNeeded = targetWengine > 0 ? targetWengine : 0;

    if (agentCopiesNeeded === 0 && wengineCopiesNeeded === 0) {
        throw new Error('At least one target must be selected (target_mindscape >= 0 or target_wengine >= 1).');
    }

    const t0 = performance.now();

    // Fast 128-bit sfc32 PRNG (inlined state variables for V8 performance)
    const initialSeed = createSeed(seed);
    let s0 = initialSeed[0] | 0;
    let s1 = initialSeed[1] | 0;
    let s2 = initialSeed[2] | 0;
    let s3 = initialSeed[3] | 0;

    // Warm up PRNG state
    for (let i = 0; i < 12; i++) {
        const t = (s0 + s1) | 0;
        s0 = s1 ^ (s1 >>> 9);
        s1 = (s2 + (s2 << 3)) | 0;
        s2 = (s2 << 21) | (s2 >>> 11);
        s3 = (s3 + 1) | 0;
        s2 = (s2 + ((t + s3) | 0)) | 0;
    }

    const results = new Uint16Array(iterations);

    const agentFirstTable = AGENT_S_TABLES[agentPity];
    const agentZeroTable = AGENT_S_TABLES[0];
    const wengineFirstTable = WENGINE_S_TABLES[wenginePity];
    const wengineZeroTable = WENGINE_S_TABLES[0];

    let hardGuarantee = 0;
    if (agentCopiesNeeded > 0) {
        const firstCopyMax = (AGENT_CONFIG.hardPity - agentPity) + (agentGuaranteed ? 0 : AGENT_CONFIG.hardPity);
        hardGuarantee += firstCopyMax + (agentCopiesNeeded - 1) * (AGENT_CONFIG.hardPity * 2);
    }
    if (wengineCopiesNeeded > 0) {
        const firstCopyMax = (WENGINE_CONFIG.hardPity - wenginePity) + (wengineGuaranteed ? 0 : WENGINE_CONFIG.hardPity);
        hardGuarantee += firstCopyMax + (wengineCopiesNeeded - 1) * (WENGINE_CONFIG.hardPity * 2);
    }

    let successCount = 0;
    let sumNetPulls = 0;
    let sumGrossPulls = 0;
    let sumLeftoverOnSuccess = 0;
    let maxPulls = 0;

    for (let i = 0; i < iterations; i++) {
        let grossPulls = 0;
        let signals = 0;
        let peakNeeded = 0;

        // 1. Exclusive Channel (Agent)
        if (agentCopiesNeeded > 0) {
            let copies = 0;
            let guaranteed = agentGuaranteed;
            let isFirst = true;

            while (copies < agentCopiesNeeded) {
                const sTable = isFirst ? agentFirstTable : agentZeroTable;
                isFirst = false;

                // Inline sfc32 draw #1: sample pulls until next S-Rank
                let t = (s0 + s1) | 0;
                s0 = s1 ^ (s1 >>> 9);
                s1 = (s2 + (s2 << 3)) | 0;
                s2 = (s2 << 21) | (s2 >>> 11);
                s3 = (s3 + 1) | 0;
                let r = (t + s3) | 0;
                s2 = (s2 + r) | 0;

                const u1 = ((r >>> 0) * INV_2_32) * sTable.n;
                const idx1 = u1 | 0;
                const pullsThisSRank = ((u1 - idx1 < sTable.prob[idx1]) ? idx1 : sTable.alias[idx1]) + 1;

                if (cashback && pullsThisSRank > 1) {
                    // Inline sfc32 draw #2: sample A-Rank Residual Signals earned before this S-Rank
                    t = (s0 + s1) | 0;
                    s0 = s1 ^ (s1 >>> 9);
                    s1 = (s2 + (s2 << 3)) | 0;
                    s2 = (s2 << 21) | (s2 >>> 11);
                    s3 = (s3 + 1) | 0;
                    r = (t + s3) | 0;
                    s2 = (s2 + r) | 0;

                    const sigTable = AGENT_A_SIGNAL_TABLES[pullsThisSRank - 1];
                    const u2 = ((r >>> 0) * INV_2_32) * sigTable.n;
                    const idx2 = u2 | 0;
                    signals += sigTable.values[(u2 - idx2 < sigTable.prob[idx2]) ? idx2 : sigTable.alias[idx2]];
                }

                grossPulls += pullsThisSRank;

                if (cashback) {
                    const neededNow = grossPulls - ((signals / SIGNALS_PER_TAPE) | 0);
                    if (neededNow > peakNeeded) peakNeeded = neededNow;
                }

                // 50/50 featured check
                let wonFeatured;
                if (guaranteed) {
                    wonFeatured = true;
                } else {
                    t = (s0 + s1) | 0;
                    s0 = s1 ^ (s1 >>> 9);
                    s1 = (s2 + (s2 << 3)) | 0;
                    s2 = (s2 << 21) | (s2 >>> 11);
                    s3 = (s3 + 1) | 0;
                    r = (t + s3) | 0;
                    s2 = (s2 + r) | 0;
                    wonFeatured = ((r >>> 0) * INV_2_32) < AGENT_CONFIG.featuredRate;
                }

                if (wonFeatured) {
                    if (cashback && copies > 0) {
                        signals += SIGNALS_S_RANK_DUP; // Featured S-Rank duplicate (M1+)
                    }
                    copies++;
                    guaranteed = false;
                } else {
                    if (cashback) {
                        signals += SIGNALS_S_RANK_DUP; // Standard S-Rank duplicate on lost 50/50
                    }
                    guaranteed = true;
                }
            }
        }

        // 2. W-Engine Channel
        if (wengineCopiesNeeded > 0) {
            let copies = 0;
            let guaranteed = wengineGuaranteed;
            let isFirst = true;

            while (copies < wengineCopiesNeeded) {
                const sTable = isFirst ? wengineFirstTable : wengineZeroTable;
                isFirst = false;

                // Inline sfc32 draw #1: sample pulls until next S-Rank W-Engine
                let t = (s0 + s1) | 0;
                s0 = s1 ^ (s1 >>> 9);
                s1 = (s2 + (s2 << 3)) | 0;
                s2 = (s2 << 21) | (s2 >>> 11);
                s3 = (s3 + 1) | 0;
                let r = (t + s3) | 0;
                s2 = (s2 + r) | 0;

                const u1 = ((r >>> 0) * INV_2_32) * sTable.n;
                const idx1 = u1 | 0;
                const pullsThisSRank = ((u1 - idx1 < sTable.prob[idx1]) ? idx1 : sTable.alias[idx1]) + 1;

                if (cashback && pullsThisSRank > 1) {
                    // Inline sfc32 draw #2: sample A-Rank Residual Signals earned before this S-Rank
                    t = (s0 + s1) | 0;
                    s0 = s1 ^ (s1 >>> 9);
                    s1 = (s2 + (s2 << 3)) | 0;
                    s2 = (s2 << 21) | (s2 >>> 11);
                    s3 = (s3 + 1) | 0;
                    r = (t + s3) | 0;
                    s2 = (s2 + r) | 0;

                    const sigTable = WENGINE_A_SIGNAL_TABLES[pullsThisSRank - 1];
                    const u2 = ((r >>> 0) * INV_2_32) * sigTable.n;
                    const idx2 = u2 | 0;
                    signals += sigTable.values[(u2 - idx2 < sigTable.prob[idx2]) ? idx2 : sigTable.alias[idx2]];
                }

                grossPulls += pullsThisSRank;

                if (cashback) {
                    const neededNow = grossPulls - ((signals / SIGNALS_PER_TAPE) | 0);
                    if (neededNow > peakNeeded) peakNeeded = neededNow;
                    signals += SIGNALS_S_RANK_DUP; // Every S-Rank W-Engine grants 40 Residual Signals
                }

                // 75/25 featured check
                let wonFeatured;
                if (guaranteed) {
                    wonFeatured = true;
                } else {
                    t = (s0 + s1) | 0;
                    s0 = s1 ^ (s1 >>> 9);
                    s1 = (s2 + (s2 << 3)) | 0;
                    s2 = (s2 << 21) | (s2 >>> 11);
                    s3 = (s3 + 1) | 0;
                    r = (t + s3) | 0;
                    s2 = (s2 + r) | 0;
                    wonFeatured = ((r >>> 0) * INV_2_32) < WENGINE_CONFIG.featuredRate;
                }

                if (wonFeatured) {
                    copies++;
                    guaranteed = false;
                } else {
                    guaranteed = true;
                }
            }
        }

        const pullsNeeded = cashback ? peakNeeded : grossPulls;
        results[i] = pullsNeeded;
        sumNetPulls += pullsNeeded;
        sumGrossPulls += grossPulls;
        if (pullsNeeded <= pulls) {
            successCount++;
            sumLeftoverOnSuccess += (pulls - pullsNeeded);
        }
        if (pullsNeeded > maxPulls) maxPulls = pullsNeeded;
    }

    return summarizeSimulationResults({
        results,
        pulls,
        successCount,
        sumNetPulls,
        sumGrossPulls,
        sumLeftoverOnSuccess,
        maxPulls,
        hardGuarantee,
        iterations,
        elapsedMs: performance.now() - t0,
    });
}

/**
 * Simulates one live pull-by-pull gacha session with the user's exact budget.
 * Stops when the target is reached or when all tapes (including converted cashback) run out.
 */
function simulateSingleSession({
    pulls,
    targetMindscape = 0,
    targetWengine = 0,
    agentPity = 0,
    agentGuaranteed = false,
    wenginePity = 0,
    wengineGuaranteed = false,
    cashback = true,
}) {
    const agentCopiesNeeded = targetMindscape >= 0 ? targetMindscape + 1 : 0;
    const wengineCopiesNeeded = targetWengine > 0 ? targetWengine : 0;

    if (agentCopiesNeeded === 0 && wengineCopiesNeeded === 0) {
        throw new Error('At least one target must be selected.');
    }

    let tapesRemaining = pulls;
    let totalPullsSpent = 0;
    let signals = 0;
    let totalSignalsEarned = 0;
    let cashbackTapesEarned = 0;

    let agentCopies = 0;
    let curAgentPity = agentPity;
    let curAgentGuaranteed = agentGuaranteed;
    let agentARankPity = 0;

    let wengineCopies = 0;
    let curWenginePity = wenginePity;
    let curWengineGuaranteed = wengineGuaranteed;
    let wengineARankPity = 0;

    const events = [];

    const addSignals = (amount) => {
        if (!cashback || amount <= 0) return;
        signals += amount;
        totalSignalsEarned += amount;
        while (signals >= SIGNALS_PER_TAPE) {
            signals -= SIGNALS_PER_TAPE;
            tapesRemaining++;
            cashbackTapesEarned++;
        }
    };

    // 1. Pull Exclusive Channel until agentCopies === agentCopiesNeeded or out of tapes
    while (agentCopies < agentCopiesNeeded && tapesRemaining > 0) {
        tapesRemaining--;
        totalPullsSpent++;
        curAgentPity++;
        agentARankPity++;

        const sRate = getFiveStarRate(curAgentPity, AGENT_CONFIG);
        if (Math.random() < sRate) {
            const hitPity = curAgentPity;
            curAgentPity = 0;
            const wasGuaranteed = curAgentGuaranteed;
            const wonFeatured = wasGuaranteed || Math.random() < AGENT_CONFIG.featuredRate;

            if (wonFeatured) {
                const mindscapeHit = agentCopies; // 0 = M0, 1 = M1, ...
                if (agentCopies > 0) addSignals(SIGNALS_S_RANK_DUP);
                agentCopies++;
                curAgentGuaranteed = false;
                events.push({
                    pullNumber: totalPullsSpent,
                    pity: hitPity,
                    channel: 'agent',
                    featured: true,
                    wasGuaranteed,
                    label: `Featured Agent (M${mindscapeHit})`,
                });
            } else {
                addSignals(SIGNALS_S_RANK_DUP);
                curAgentGuaranteed = true;
                events.push({
                    pullNumber: totalPullsSpent,
                    pity: hitPity,
                    channel: 'agent',
                    featured: false,
                    wasGuaranteed: false,
                    label: 'Standard S-Rank Agent',
                });
            }
        } else {
            const aRate = agentARankPity >= 10 ? 1.0 : AGENT_CONFIG.aRankBaseRate;
            if (Math.random() < aRate) {
                agentARankPity = 0;
                const sig = Math.random() < AGENT_CONFIG.aRankM6Rate ? SIGNALS_A_RANK_M6 : SIGNALS_A_RANK_DUP;
                addSignals(sig);
            }
        }
    }

    // 2. Pull W-Engine Channel once agent target is satisfied
    while (agentCopies >= agentCopiesNeeded && wengineCopies < wengineCopiesNeeded && tapesRemaining > 0) {
        tapesRemaining--;
        totalPullsSpent++;
        curWenginePity++;
        wengineARankPity++;

        const sRate = getFiveStarRate(curWenginePity, WENGINE_CONFIG);
        if (Math.random() < sRate) {
            const hitPity = curWenginePity;
            curWenginePity = 0;
            const wasGuaranteed = curWengineGuaranteed;
            const wonFeatured = wasGuaranteed || Math.random() < WENGINE_CONFIG.featuredRate;

            addSignals(SIGNALS_S_RANK_DUP); // Every S-Rank W-Engine grants 40 Residual Signals

            if (wonFeatured) {
                wengineCopies++;
                curWengineGuaranteed = false;
                events.push({
                    pullNumber: totalPullsSpent,
                    pity: hitPity,
                    channel: 'wengine',
                    featured: true,
                    wasGuaranteed,
                    label: `Signature W-Engine (W${wengineCopies})`,
                });
            } else {
                curWengineGuaranteed = true;
                events.push({
                    pullNumber: totalPullsSpent,
                    pity: hitPity,
                    channel: 'wengine',
                    featured: false,
                    wasGuaranteed: false,
                    label: 'Standard S-Rank W-Engine',
                });
            }
        } else {
            const aRate = wengineARankPity >= 10 ? 1.0 : WENGINE_CONFIG.aRankBaseRate;
            if (Math.random() < aRate) {
                wengineARankPity = 0;
                const sig = Math.random() < WENGINE_CONFIG.aRankM6Rate ? SIGNALS_A_RANK_M6 : SIGNALS_A_RANK_DUP;
                addSignals(sig);
            }
        }
    }

    const success = agentCopies >= agentCopiesNeeded && wengineCopies >= wengineCopiesNeeded;

    return {
        success,
        startingPulls: pulls,
        totalPullsSpent,
        tapesRemaining,
        cashbackTapesEarned,
        remainingSignals: signals,
        totalSignalsEarned,
        agentCopies,
        agentCopiesNeeded,
        wengineCopies,
        wengineCopiesNeeded,
        endingAgentPity: curAgentPity,
        endingAgentGuaranteed: curAgentGuaranteed,
        endingWenginePity: curWenginePity,
        endingWengineGuaranteed: curWengineGuaranteed,
        events,
    };
}

module.exports = {
    DEFAULT_ITERATIONS,
    AGENT_CONFIG,
    WENGINE_CONFIG,
    runSimulation,
    simulateSingleSession,
};
