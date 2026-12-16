const {
    DEFAULT_ITERATIONS,
    INV_2_32,
    getFiveStarRate,
    getEffectiveHardPity,
    getFourStarRate,
    buildFiveStarTables,
    buildFourStarCashbackTables,
    createSeed,
    summarizeSimulationResults,
} = require('./gachaEngine');

// Genshin Impact (v5.0+) Wish banner constants
const CHAR_CONFIG = {
    baseRate: 0.006,          // 0.6%
    softPityStart: 74,        // +6%/pull starting at pull 74
    softPityStep: 0.06,
    hardPity: 90,             // 100% at pull 90
    featuredRate: 0.5,        // 50/50 (boosted to ~55% consolidated via Capturing Radiance)
    fourStarBaseRate: 0.051,  // 5.1% base 4-Star rate
    fourStarSoftPityStart: 9, // 56.1% at pull 9, 100% at pull 10
    fourStarSoftPityStep: 0.51,
    fourStarHardPity: 10,
    fourStarC6Rate: 0.35,     // Share of 4-Star drops yielding 5 Starglitter (C6) vs 2 Starglitter
};

const WEAPON_CONFIG = {
    baseRate: 0.007,          // 0.7%
    softPityStart: 63,        // +7%/pull starting at pull 63 (reaches 100% at pull 77)
    softPityStep: 0.07,
    hardPity: 80,             // Official hard pity 80 (effective 100% cap at pull 77)
    featuredRate: 0.75,       // 75/25 featured split evenly (37.5% Weapon 1 / 37.5% Weapon 2 / 25% Standard)
    fourStarBaseRate: 0.06,   // 6.0% base 4-Star rate
    fourStarSoftPityStart: 9, // 66.0% at pull 9, 100% at pull 10
    fourStarSoftPityStep: 0.60,
    fourStarHardPity: 10,
    fourStarC6Rate: 0.08,     // Mostly 4-Star weapons (2 Starglitter), occasional C6 4-Star character (5)
};

// Capturing Radiance (v5.0+): counter 0..3 (default 1).
// At counter 2, a lost 50/50 has a 10% rescue chance (gives exact ~55.0% consolidated 50/50 rate).
// At counter 3, Capturing Radiance is 100% guaranteed to override a loss and resets counter to 1.
const RADIANCE_RESCUE_AT_2 = 0.10;

const STARGLITTER_PER_FATE = 5;
const STARGLITTER_4STAR_DUP = 2;
const STARGLITTER_4STAR_C6 = 5;
const STARGLITTER_5STAR_DUP = 10;

const WEAPON_EFFECTIVE_HARD_PITY = getEffectiveHardPity(WEAPON_CONFIG); // 77

// Precompute tables once at module load (~12 ms)
const CHAR_5STAR_TABLES = buildFiveStarTables(CHAR_CONFIG);
const WEAPON_5STAR_TABLES = buildFiveStarTables(WEAPON_CONFIG);
const CHAR_4STAR_CASHBACK_TABLES = buildFourStarCashbackTables({
    fourStarBaseRate: CHAR_CONFIG.fourStarBaseRate,
    fourStarSoftPityStart: CHAR_CONFIG.fourStarSoftPityStart,
    fourStarSoftPityStep: CHAR_CONFIG.fourStarSoftPityStep,
    fourStarHardPity: CHAR_CONFIG.fourStarHardPity,
    fourStarMaxRate: CHAR_CONFIG.fourStarC6Rate,
    dupReward: STARGLITTER_4STAR_DUP,
    maxReward: STARGLITTER_4STAR_C6,
    hardPity: CHAR_CONFIG.hardPity,
    unitGcd: 1,
});
const WEAPON_4STAR_CASHBACK_TABLES = buildFourStarCashbackTables({
    fourStarBaseRate: WEAPON_CONFIG.fourStarBaseRate,
    fourStarSoftPityStart: WEAPON_CONFIG.fourStarSoftPityStart,
    fourStarSoftPityStep: WEAPON_CONFIG.fourStarSoftPityStep,
    fourStarHardPity: WEAPON_CONFIG.fourStarHardPity,
    fourStarMaxRate: WEAPON_CONFIG.fourStarC6Rate,
    dupReward: STARGLITTER_4STAR_DUP,
    maxReward: STARGLITTER_4STAR_C6,
    hardPity: WEAPON_CONFIG.hardPity,
    unitGcd: 1,
});

/**
 * Computes the exact worst-case (100% guarantee, zero cashback) pull count,
 * accounting for Capturing Radiance's counter-3 ceiling and 1-Fate-Point Epitomized Path.
 */
function computeHardGuarantee({
    char1CopiesNeeded,
    char2CopiesNeeded,
    targetWeapon1,
    targetWeapon2,
    charPity,
    charGuaranteed,
    radianceCounter,
    weaponPity,
    weaponGuaranteed,
    fatePoints,
}) {
    let total = 0;

    // 1. Character phase worst case (lose every non-guaranteed 50/50 unless radianceCounter === 3)
    const totalCharCopies = char1CopiesNeeded + char2CopiesNeeded;
    if (totalCharCopies > 0) {
        let copies = 0;
        let guaranteed = charGuaranteed;
        let rad = radianceCounter;
        let isFirst = true;

        while (copies < totalCharCopies) {
            total += isFirst ? (CHAR_CONFIG.hardPity - charPity) : CHAR_CONFIG.hardPity;
            isFirst = false;

            if (guaranteed) {
                copies++;
                guaranteed = false;
            } else if (rad >= 3) {
                // Capturing Radiance guaranteed override
                copies++;
                rad = 1;
            } else {
                // Worst case: lose 50/50
                rad++;
                guaranteed = true;
            }
        }
    }

    // 2. Weapon phase worst case (1-Fate-Point Epitomized Path; worst loss is always off-banner Standard)
    const totalWeaponCopies = targetWeapon1 + targetWeapon2;
    if (totalWeaponCopies > 0) {
        let remaining = totalWeaponCopies;
        let fp = fatePoints;
        let isFirst = true;

        // Note: weaponGuaranteed (50/50 featured) still allows losing to the wrong featured weapon
        // when targeting a single weapon; when targeting both, worst case if weaponGuaranteed=true is
        // hitting the other weapon (1 copy + 1 FP), which is strictly better than Standard.
        // We compute exact worst-case across both single- and dual-weapon targets:
        let rem1 = targetWeapon1;
        let rem2 = targetWeapon2;
        let charted = rem1 > 0 ? 1 : 2;
        let guarFeatured = weaponGuaranteed;

        while (remaining > 0) {
            if (charted === 1 && rem1 === 0) {
                charted = 2;
                fp = 0;
            } else if (charted === 2 && rem2 === 0) {
                charted = 1;
                fp = 0;
            } else if (fp === 0 && rem1 > 0 && rem2 > 0 && charted === 1 && rem2 > rem1) {
                charted = 2;
            }

            const pullsForNext = isFirst
                ? Math.max(1, WEAPON_EFFECTIVE_HARD_PITY - weaponPity)
                : WEAPON_EFFECTIVE_HARD_PITY;
            total += pullsForNext;
            isFirst = false;

            if (fp >= 1) {
                if (charted === 1) rem1--;
                else rem2--;
                remaining--;
                fp = 0;
                guarFeatured = false;
            } else if (guarFeatured) {
                // Featured guaranteed: must hit either charted or other featured weapon
                const otherWanted = charted === 1 ? rem2 > 0 : rem1 > 0;
                if (otherWanted) {
                    // Either weapon counts! Worst branch: hit charted (fp stays 0) rather than other (fp=1)
                    if (charted === 1) rem1--;
                    else rem2--;
                    remaining--;
                    fp = 0;
                } else {
                    // Other featured weapon is unwanted → worst case: lose 50/50 to it, gain 1 FP
                    fp = 1;
                }
                guarFeatured = false;
            } else {
                // Worst case: lose 75/25 to Standard 5★ → 0 copies, +1 FP, featured guaranteed next
                fp = 1;
                guarFeatured = true;
            }
        }
    }

    return total;
}

/**
 * Runs a Monte Carlo gacha simulation for Genshin Impact (v5.0+ rules).
 *
 * @param {Object} options
 * @param {number} options.pulls - Available Intertwined Fates (1..2500)
 * @param {number} [options.targetChar1=0] - Char 1 Constellation (-1 = skip, 0 = C0, ..., 6 = C6)
 * @param {number} [options.targetChar2=-1] - Char 2 Constellation in same phase (-1 = skip, 0 = C0, ..., 6 = C6)
 * @param {number} [options.targetWeapon1=0] - Weapon 1 Refinement (0 = skip, 1 = R1, ..., 5 = R5)
 * @param {number} [options.targetWeapon2=0] - Weapon 2 Refinement on same shared banner (0 = skip, 1 = R1, ..., 5 = R5)
 * @param {number} [options.charPity=0] - Current Character Event Wish pity (0..89)
 * @param {boolean} [options.charGuaranteed=false] - Whether next 5-Star character is guaranteed featured
 * @param {number} [options.radianceCounter=1] - Current Capturing Radiance counter (0..3; 3 = next 50/50 guaranteed CR)
 * @param {number} [options.weaponPity=0] - Current Weapon Event Wish pity (0..79)
 * @param {boolean} [options.weaponGuaranteed=false] - Whether next 5-Star weapon is guaranteed featured (50/50)
 * @param {number} [options.fatePoints=0] - Current Epitomized Path Fate Points (0 or 1, on Weapon 1 if wanted else Weapon 2)
 * @param {boolean} [options.cashback=true] - Include Masterless Starglitter cashback (5 = 1 Fate)
 * @param {number} [options.iterations=1000000] - Number of Monte Carlo trials
 * @param {number[]} [options.seed] - Optional 4-element uint32 seed for deterministic runs
 * @returns {Object} Simulation statistics
 */
function runSimulation({
    pulls,
    targetChar1 = 0,
    targetChar2 = -1,
    targetWeapon1 = 0,
    targetWeapon2 = 0,
    charPity = 0,
    charGuaranteed = false,
    radianceCounter = 1,
    weaponPity = 0,
    weaponGuaranteed = false,
    fatePoints = 0,
    cashback = true,
    iterations = DEFAULT_ITERATIONS,
    seed,
}) {
    const char1CopiesNeeded = targetChar1 >= 0 ? targetChar1 + 1 : 0;
    const char2CopiesNeeded = targetChar2 >= 0 ? targetChar2 + 1 : 0;
    const totalCharCopies = char1CopiesNeeded + char2CopiesNeeded;
    const weapon1CopiesNeeded = targetWeapon1 > 0 ? targetWeapon1 : 0;
    const weapon2CopiesNeeded = targetWeapon2 > 0 ? targetWeapon2 : 0;
    const totalWeaponCopies = weapon1CopiesNeeded + weapon2CopiesNeeded;

    if (totalCharCopies === 0 && totalWeaponCopies === 0) {
        throw new Error('At least one target must be selected (character >= 0 or weapon >= 1).');
    }

    const t0 = performance.now();

    // Fast 128-bit sfc32 PRNG (inlined state variables for V8 performance)
    const initialSeed = createSeed(seed);
    let s0 = initialSeed[0] | 0;
    let s1 = initialSeed[1] | 0;
    let s2 = initialSeed[2] | 0;
    let s3 = initialSeed[3] | 0;

    for (let i = 0; i < 12; i++) {
        const t = (s0 + s1) | 0;
        s0 = s1 ^ (s1 >>> 9);
        s1 = (s2 + (s2 << 3)) | 0;
        s2 = (s2 << 21) | (s2 >>> 11);
        s3 = (s3 + 1) | 0;
        s2 = (s2 + ((t + s3) | 0)) | 0;
    }

    const results = new Uint16Array(iterations);

    const charFirstTable = CHAR_5STAR_TABLES[charPity];
    const charZeroTable = CHAR_5STAR_TABLES[0];
    const weaponFirstTable = WEAPON_5STAR_TABLES[weaponPity];
    const weaponZeroTable = WEAPON_5STAR_TABLES[0];

    const hardGuarantee = computeHardGuarantee({
        char1CopiesNeeded,
        char2CopiesNeeded,
        targetWeapon1: weapon1CopiesNeeded,
        targetWeapon2: weapon2CopiesNeeded,
        charPity,
        charGuaranteed,
        radianceCounter,
        weaponPity,
        weaponGuaranteed,
        fatePoints,
    });

    let successCount = 0;
    let sumNetPulls = 0;
    let sumGrossPulls = 0;
    let sumLeftoverOnSuccess = 0;
    let maxPulls = 0;

    for (let i = 0; i < iterations; i++) {
        let grossPulls = 0;
        let starglitter = 0;
        let peakNeeded = 0;

        // 1. Character Event Wish (Char 1 then Char 2 on shared pity/guarantee/radiance)
        if (totalCharCopies > 0) {
            let char1Got = 0;
            let char2Got = 0;
            let guaranteed = charGuaranteed;
            let rad = radianceCounter;
            let isFirst = true;

            while (char1Got < char1CopiesNeeded || char2Got < char2CopiesNeeded) {
                const pullingChar1 = char1Got < char1CopiesNeeded;
                const sTable = isFirst ? charFirstTable : charZeroTable;
                isFirst = false;

                // Inline sfc32 draw #1: sample pulls until next 5-Star character
                let t = (s0 + s1) | 0;
                s0 = s1 ^ (s1 >>> 9);
                s1 = (s2 + (s2 << 3)) | 0;
                s2 = (s2 << 21) | (s2 >>> 11);
                s3 = (s3 + 1) | 0;
                let r = (t + s3) | 0;
                s2 = (s2 + r) | 0;

                const u1 = ((r >>> 0) * INV_2_32) * sTable.n;
                const idx1 = u1 | 0;
                const pullsThis5Star = ((u1 - idx1 < sTable.prob[idx1]) ? idx1 : sTable.alias[idx1]) + 1;

                if (cashback && pullsThis5Star > 1) {
                    // Inline sfc32 draw #2: sample 4-Star Starglitter earned before this 5-Star
                    t = (s0 + s1) | 0;
                    s0 = s1 ^ (s1 >>> 9);
                    s1 = (s2 + (s2 << 3)) | 0;
                    s2 = (s2 << 21) | (s2 >>> 11);
                    s3 = (s3 + 1) | 0;
                    r = (t + s3) | 0;
                    s2 = (s2 + r) | 0;

                    const sgTable = CHAR_4STAR_CASHBACK_TABLES[pullsThis5Star - 1];
                    const u2 = ((r >>> 0) * INV_2_32) * sgTable.n;
                    const idx2 = u2 | 0;
                    starglitter += sgTable.values[(u2 - idx2 < sgTable.prob[idx2]) ? idx2 : sgTable.alias[idx2]];
                }

                grossPulls += pullsThis5Star;

                if (cashback) {
                    const neededNow = grossPulls - ((starglitter / STARGLITTER_PER_FATE) | 0);
                    if (neededNow > peakNeeded) peakNeeded = neededNow;
                }

                // Resolve featured win / Capturing Radiance / 50-50 loss
                let wonFeatured = false;
                if (guaranteed) {
                    wonFeatured = true;
                    guaranteed = false;
                } else if (rad >= 3) {
                    // Guaranteed Capturing Radiance
                    wonFeatured = true;
                    rad = 1;
                } else {
                    t = (s0 + s1) | 0;
                    s0 = s1 ^ (s1 >>> 9);
                    s1 = (s2 + (s2 << 3)) | 0;
                    s2 = (s2 << 21) | (s2 >>> 11);
                    s3 = (s3 + 1) | 0;
                    r = (t + s3) | 0;
                    s2 = (s2 + r) | 0;
                    const roll = (r >>> 0) * INV_2_32;

                    if (roll < CHAR_CONFIG.featuredRate) {
                        // Natural 50/50 win
                        wonFeatured = true;
                        if (rad > 0) rad--;
                    } else if (rad === 2 && roll < CHAR_CONFIG.featuredRate + (1 - CHAR_CONFIG.featuredRate) * RADIANCE_RESCUE_AT_2) {
                        // Capturing Radiance rescue at counter 2
                        wonFeatured = true;
                        rad = 1;
                    } else {
                        // Lost 50/50 to Standard 5-Star
                        wonFeatured = false;
                        rad++;
                        guaranteed = true;
                    }
                }

                if (wonFeatured) {
                    if (pullingChar1) {
                        if (cashback && char1Got > 0) starglitter += STARGLITTER_5STAR_DUP; // C1+ duplicate
                        char1Got++;
                    } else {
                        if (cashback && char2Got > 0) starglitter += STARGLITTER_5STAR_DUP; // C1+ duplicate
                        char2Got++;
                    }
                } else if (cashback) {
                    starglitter += STARGLITTER_5STAR_DUP; // Standard 5-Star duplicate
                }
            }
        }

        // 2. Weapon Event Wish (Shared Epitome Invocation banner with 1-Fate-Point Epitomized Path)
        if (totalWeaponCopies > 0) {
            let rem1 = weapon1CopiesNeeded;
            let rem2 = weapon2CopiesNeeded;
            let fp = fatePoints;
            let guarFeatured = weaponGuaranteed;
            // Respect user's active Fate Point on Weapon 1 if wanted; otherwise chart the larger target
            let charted = rem1 > 0
                ? (fp > 0 ? 1 : (rem2 > rem1 ? 2 : 1))
                : 2;
            let isFirst = true;

            while (rem1 > 0 || rem2 > 0) {
                // Switch Epitomized Path if charted weapon is complete (resets Fate Points to 0)
                if (charted === 1 && rem1 === 0) {
                    charted = 2;
                    fp = 0;
                } else if (charted === 2 && rem2 === 0) {
                    charted = 1;
                    fp = 0;
                } else if (fp === 0 && rem1 > 0 && rem2 > 0) {
                    // Free optimization when fp === 0: keep charted on whichever still needs more copies
                    if (charted === 1 && rem2 > rem1) charted = 2;
                    else if (charted === 2 && rem1 > rem2) charted = 1;
                }

                const sTable = isFirst ? weaponFirstTable : weaponZeroTable;
                isFirst = false;

                // Inline sfc32 draw #1: sample pulls until next 5-Star weapon
                let t = (s0 + s1) | 0;
                s0 = s1 ^ (s1 >>> 9);
                s1 = (s2 + (s2 << 3)) | 0;
                s2 = (s2 << 21) | (s2 >>> 11);
                s3 = (s3 + 1) | 0;
                let r = (t + s3) | 0;
                s2 = (s2 + r) | 0;

                const u1 = ((r >>> 0) * INV_2_32) * sTable.n;
                const idx1 = u1 | 0;
                const pullsThis5Star = ((u1 - idx1 < sTable.prob[idx1]) ? idx1 : sTable.alias[idx1]) + 1;

                if (cashback && pullsThis5Star > 1) {
                    // Inline sfc32 draw #2: sample 4-Star Starglitter earned before this 5-Star
                    t = (s0 + s1) | 0;
                    s0 = s1 ^ (s1 >>> 9);
                    s1 = (s2 + (s2 << 3)) | 0;
                    s2 = (s2 << 21) | (s2 >>> 11);
                    s3 = (s3 + 1) | 0;
                    r = (t + s3) | 0;
                    s2 = (s2 + r) | 0;

                    const sgTable = WEAPON_4STAR_CASHBACK_TABLES[pullsThis5Star - 1];
                    const u2 = ((r >>> 0) * INV_2_32) * sgTable.n;
                    const idx2 = u2 | 0;
                    starglitter += sgTable.values[(u2 - idx2 < sgTable.prob[idx2]) ? idx2 : sgTable.alias[idx2]];
                }

                grossPulls += pullsThis5Star;

                if (cashback) {
                    const neededNow = grossPulls - ((starglitter / STARGLITTER_PER_FATE) | 0);
                    if (neededNow > peakNeeded) peakNeeded = neededNow;
                    starglitter += STARGLITTER_5STAR_DUP; // Every 5-Star weapon grants 10 Starglitter
                }

                if (fp >= 1) {
                    // Epitomized Path 100% guarantees charted weapon
                    if (charted === 1) rem1--;
                    else rem2--;
                    fp = 0;
                    guarFeatured = false;
                } else {
                    t = (s0 + s1) | 0;
                    s0 = s1 ^ (s1 >>> 9);
                    s1 = (s2 + (s2 << 3)) | 0;
                    s2 = (s2 << 21) | (s2 >>> 11);
                    s3 = (s3 + 1) | 0;
                    r = (t + s3) | 0;
                    s2 = (s2 + r) | 0;
                    const roll = (r >>> 0) * INV_2_32;

                    if (guarFeatured) {
                        // 50% charted weapon, 50% other featured weapon
                        guarFeatured = false;
                        if (roll < 0.5) {
                            if (charted === 1) rem1--;
                            else rem2--;
                            fp = 0;
                        } else {
                            // Uncharted featured weapon: counts if wanted AND grants +1 Fate Point!
                            if (charted === 1 && rem2 > 0) rem2--;
                            else if (charted === 2 && rem1 > 0) rem1--;
                            fp = 1;
                        }
                    } else {
                        // 37.5% charted, 37.5% other featured, 25% standard 5-Star
                        if (roll < 0.375) {
                            if (charted === 1) rem1--;
                            else rem2--;
                            fp = 0;
                        } else if (roll < 0.75) {
                            // Uncharted featured weapon: counts if wanted AND grants +1 Fate Point!
                            if (charted === 1 && rem2 > 0) rem2--;
                            else if (charted === 2 && rem1 > 0) rem1--;
                            fp = 1;
                        } else {
                            // Off-banner Standard 5-Star: +1 Fate Point AND next 5-Star is guaranteed featured
                            fp = 1;
                            guarFeatured = true;
                        }
                    }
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
 * Simulates one live pull-by-pull Genshin Wish session with the user's exact budget.
 * Stops when all targets are reached or when all Fates (including Starglitter cashback) run out.
 */
function simulateSingleSession({
    pulls,
    targetChar1 = 0,
    targetChar2 = -1,
    targetWeapon1 = 0,
    targetWeapon2 = 0,
    charPity = 0,
    charGuaranteed = false,
    radianceCounter = 1,
    weaponPity = 0,
    weaponGuaranteed = false,
    fatePoints = 0,
    cashback = true,
}) {
    const char1CopiesNeeded = targetChar1 >= 0 ? targetChar1 + 1 : 0;
    const char2CopiesNeeded = targetChar2 >= 0 ? targetChar2 + 1 : 0;
    const weapon1CopiesNeeded = targetWeapon1 > 0 ? targetWeapon1 : 0;
    const weapon2CopiesNeeded = targetWeapon2 > 0 ? targetWeapon2 : 0;

    if (char1CopiesNeeded + char2CopiesNeeded + weapon1CopiesNeeded + weapon2CopiesNeeded === 0) {
        throw new Error('At least one target must be selected.');
    }

    let fatesRemaining = pulls;
    let totalPullsSpent = 0;
    let starglitter = 0;
    let totalStarglitterEarned = 0;
    let cashbackFatesEarned = 0;

    let char1Copies = 0;
    let char2Copies = 0;
    let curCharPity = charPity;
    let curCharGuaranteed = charGuaranteed;
    let curRadiance = radianceCounter;
    let char4StarPity = 0;

    let weapon1Copies = 0;
    let weapon2Copies = 0;
    let curWeaponPity = weaponPity;
    let curWeaponGuaranteed = weaponGuaranteed;
    let curFatePoints = fatePoints;
    let weapon4StarPity = 0;

    const hasBothChars = char1CopiesNeeded > 0 && char2CopiesNeeded > 0;
    const hasBothWeapons = weapon1CopiesNeeded > 0 && weapon2CopiesNeeded > 0;

    let charted = weapon1CopiesNeeded > 0
        ? (curFatePoints > 0 ? 1 : (weapon2CopiesNeeded > weapon1CopiesNeeded ? 2 : 1))
        : 2;

    const events = [];

    const addStarglitter = (amount) => {
        if (!cashback || amount <= 0) return;
        starglitter += amount;
        totalStarglitterEarned += amount;
        while (starglitter >= STARGLITTER_PER_FATE) {
            starglitter -= STARGLITTER_PER_FATE;
            fatesRemaining++;
            cashbackFatesEarned++;
        }
    };

    // 1. Pull Character Event Wish (Char 1 then Char 2)
    while ((char1Copies < char1CopiesNeeded || char2Copies < char2CopiesNeeded) && fatesRemaining > 0) {
        const pullingChar1 = char1Copies < char1CopiesNeeded;
        fatesRemaining--;
        totalPullsSpent++;
        curCharPity++;
        char4StarPity++;

        const fiveRate = getFiveStarRate(curCharPity, CHAR_CONFIG);
        if (Math.random() < fiveRate) {
            const hitPity = curCharPity;
            curCharPity = 0;
            const wasGuaranteed = curCharGuaranteed;

            let wonFeatured = false;
            let triggeredRadiance = false;

            if (wasGuaranteed) {
                wonFeatured = true;
                curCharGuaranteed = false;
            } else if (curRadiance >= 3) {
                wonFeatured = true;
                triggeredRadiance = true;
                curRadiance = 1;
            } else {
                const roll = Math.random();
                if (roll < CHAR_CONFIG.featuredRate) {
                    wonFeatured = true;
                    if (curRadiance > 0) curRadiance--;
                } else if (curRadiance === 2 && roll < CHAR_CONFIG.featuredRate + (1 - CHAR_CONFIG.featuredRate) * RADIANCE_RESCUE_AT_2) {
                    wonFeatured = true;
                    triggeredRadiance = true;
                    curRadiance = 1;
                } else {
                    wonFeatured = false;
                    curRadiance++;
                    curCharGuaranteed = true;
                }
            }

            if (wonFeatured) {
                const charName = hasBothChars
                    ? (pullingChar1 ? 'Featured Char 1' : 'Featured Char 2')
                    : 'Featured Character';
                const constellationHit = pullingChar1 ? char1Copies : char2Copies;
                if (constellationHit > 0) addStarglitter(STARGLITTER_5STAR_DUP);
                if (pullingChar1) char1Copies++;
                else char2Copies++;

                events.push({
                    pullNumber: totalPullsSpent,
                    pity: hitPity,
                    channel: 'character',
                    outcome: triggeredRadiance ? 'radiance' : (wasGuaranteed ? 'guaranteed' : 'won_50_50'),
                    wanted: true,
                    label: `${charName} (C${constellationHit})`,
                });
            } else {
                addStarglitter(STARGLITTER_5STAR_DUP);
                events.push({
                    pullNumber: totalPullsSpent,
                    pity: hitPity,
                    channel: 'character',
                    outcome: 'lost_50_50',
                    wanted: false,
                    label: 'Standard 5★ Character',
                });
            }
        } else {
            const fourRate = getFourStarRate(char4StarPity, CHAR_CONFIG);
            if (Math.random() < fourRate) {
                char4StarPity = 0;
                const sg = Math.random() < CHAR_CONFIG.fourStarC6Rate ? STARGLITTER_4STAR_C6 : STARGLITTER_4STAR_DUP;
                addStarglitter(sg);
            }
        }
    }

    // 2. Pull Weapon Event Wish once character targets are complete
    const charsDone = char1Copies >= char1CopiesNeeded && char2Copies >= char2CopiesNeeded;
    while (charsDone && (weapon1Copies < weapon1CopiesNeeded || weapon2Copies < weapon2CopiesNeeded) && fatesRemaining > 0) {
        const rem1 = weapon1CopiesNeeded - weapon1Copies;
        const rem2 = weapon2CopiesNeeded - weapon2Copies;

        if (charted === 1 && rem1 === 0) {
            charted = 2;
            curFatePoints = 0;
        } else if (charted === 2 && rem2 === 0) {
            charted = 1;
            curFatePoints = 0;
        } else if (curFatePoints === 0 && rem1 > 0 && rem2 > 0) {
            if (charted === 1 && rem2 > rem1) charted = 2;
            else if (charted === 2 && rem1 > rem2) charted = 1;
        }

        fatesRemaining--;
        totalPullsSpent++;
        curWeaponPity++;
        weapon4StarPity++;

        const fiveRate = getFiveStarRate(curWeaponPity, WEAPON_CONFIG);
        if (Math.random() < fiveRate) {
            const hitPity = curWeaponPity;
            curWeaponPity = 0;

            addStarglitter(STARGLITTER_5STAR_DUP); // Every 5-Star weapon grants 10 Starglitter

            const nameForWeapon = (slot) => {
                if (!hasBothWeapons) {
                    const wantedSlot = weapon1CopiesNeeded > 0 ? 1 : 2;
                    return slot === wantedSlot ? 'Signature Weapon' : 'Other Featured Weapon';
                }
                return slot === 1 ? 'Signature Weapon 1' : 'Signature Weapon 2';
            };

            if (curFatePoints >= 1) {
                curFatePoints = 0;
                curWeaponGuaranteed = false;
                const ref = charted === 1 ? ++weapon1Copies : ++weapon2Copies;
                events.push({
                    pullNumber: totalPullsSpent,
                    pity: hitPity,
                    channel: 'weapon',
                    outcome: 'fate_point',
                    wanted: true,
                    label: `${nameForWeapon(charted)} (R${ref})`,
                });
            } else {
                const roll = Math.random();
                const wasGuarFeatured = curWeaponGuaranteed;
                const hitCharted = wasGuarFeatured ? (roll < 0.5) : (roll < 0.375);
                const hitOtherFeatured = wasGuarFeatured ? (roll >= 0.5) : (roll >= 0.375 && roll < 0.75);

                if (hitCharted) {
                    curWeaponGuaranteed = false;
                    curFatePoints = 0;
                    const ref = charted === 1 ? ++weapon1Copies : ++weapon2Copies;
                    events.push({
                        pullNumber: totalPullsSpent,
                        pity: hitPity,
                        channel: 'weapon',
                        outcome: wasGuarFeatured ? 'won_featured_50_50' : 'won_37_5',
                        wanted: true,
                        label: `${nameForWeapon(charted)} (R${ref})`,
                    });
                } else if (hitOtherFeatured) {
                    curWeaponGuaranteed = false;
                    curFatePoints = 1;
                    const otherSlot = charted === 1 ? 2 : 1;
                    const otherWanted = otherSlot === 1 ? (weapon1Copies < weapon1CopiesNeeded) : (weapon2Copies < weapon2CopiesNeeded);

                    if (otherWanted) {
                        const ref = otherSlot === 1 ? ++weapon1Copies : ++weapon2Copies;
                        events.push({
                            pullNumber: totalPullsSpent,
                            pity: hitPity,
                            channel: 'weapon',
                            outcome: 'off_path_wanted',
                            wanted: true,
                            label: `${nameForWeapon(otherSlot)} (R${ref})`,
                        });
                    } else {
                        events.push({
                            pullNumber: totalPullsSpent,
                            pity: hitPity,
                            channel: 'weapon',
                            outcome: 'off_path_miss',
                            wanted: false,
                            label: nameForWeapon(otherSlot),
                        });
                    }
                } else {
                    curWeaponGuaranteed = true;
                    curFatePoints = 1;
                    events.push({
                        pullNumber: totalPullsSpent,
                        pity: hitPity,
                        channel: 'weapon',
                        outcome: 'lost_75_25',
                        wanted: false,
                        label: 'Standard 5★ Weapon',
                    });
                }
            }
        } else {
            const fourRate = getFourStarRate(weapon4StarPity, WEAPON_CONFIG);
            if (Math.random() < fourRate) {
                weapon4StarPity = 0;
                const sg = Math.random() < WEAPON_CONFIG.fourStarC6Rate ? STARGLITTER_4STAR_C6 : STARGLITTER_4STAR_DUP;
                addStarglitter(sg);
            }
        }
    }

    const success = char1Copies >= char1CopiesNeeded &&
        char2Copies >= char2CopiesNeeded &&
        weapon1Copies >= weapon1CopiesNeeded &&
        weapon2Copies >= weapon2CopiesNeeded;

    return {
        success,
        startingPulls: pulls,
        totalPullsSpent,
        fatesRemaining,
        cashbackFatesEarned,
        remainingStarglitter: starglitter,
        totalStarglitterEarned,
        char1Copies,
        char1CopiesNeeded,
        char2Copies,
        char2CopiesNeeded,
        weapon1Copies,
        weapon1CopiesNeeded,
        weapon2Copies,
        weapon2CopiesNeeded,
        endingCharPity: curCharPity,
        endingCharGuaranteed: curCharGuaranteed,
        endingRadiance: curRadiance,
        endingWeaponPity: curWeaponPity,
        endingWeaponGuaranteed: curWeaponGuaranteed,
        endingFatePoints: curFatePoints,
        events,
    };
}

module.exports = {
    DEFAULT_ITERATIONS,
    CHAR_CONFIG,
    WEAPON_CONFIG,
    WEAPON_EFFECTIVE_HARD_PITY,
    runSimulation,
    simulateSingleSession,
};
