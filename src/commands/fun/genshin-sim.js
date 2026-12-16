const {
    SlashCommandBuilder,
    EmbedBuilder,
    AttachmentBuilder,
} = require('discord.js');
const { runSimulation, simulateSingleSession } = require('../../services/genshinSimulator');
const { renderProbabilityChart } = require('../../utils/gachaChartRenderer');
const {
    SESSION_TTL_MS,
    createSessionStore,
    formatSuccessRate,
    buildProgressBar,
    getEmbedColor,
    formatMilestoneGap,
    buildVerdictLine,
    buildSessionButtons,
    createSimComponentHandler,
} = require('../../utils/gachaSimUI');

const PRIMOGEMS_PER_PULL = 160;
const BUTTON_PREFIX = 'genshin_sim';

const { sessions, createSession, getActiveSession } = createSessionStore(SESSION_TTL_MS);

function getTotalPulls(state) {
    return state.fates + Math.floor(state.primogems / PRIMOGEMS_PER_PULL);
}

function isSameState(a, b) {
    return a.fates === b.fates &&
        a.primogems === b.primogems &&
        a.cashback === b.cashback;
}

/**
 * Formats single- or dual-banner target strings, e.g.:
 * - "C0", "C2R1", "R1"
 * - "C0 + C0", "C2R1 + C0", "C0R1 + C0R1", "R1 + R1"
 */
function formatTargetLabel(targetChar1, targetChar2, targetWeapon1, targetWeapon2) {
    const slot1 = [];
    if (targetChar1 >= 0) slot1.push(`C${targetChar1}`);
    if (targetWeapon1 > 0) slot1.push(`R${targetWeapon1}`);

    const slot2 = [];
    if (targetChar2 >= 0) slot2.push(`C${targetChar2}`);
    if (targetWeapon2 > 0) slot2.push(`R${targetWeapon2}`);

    const parts = [];
    if (slot1.length > 0) parts.push(slot1.join(''));
    if (slot2.length > 0) parts.push(slot2.join(''));
    return parts.join(' + ');
}

/**
 * Builds an actionable verdict and Genshin-specific pull-order advice.
 */
function buildStrategyAdvice(result, totalPulls, state) {
    const verdict = buildVerdictLine(result, totalPulls);
    const { targetChar1, targetChar2, targetWeapon1, targetWeapon2 } = state;

    const hasChars = targetChar1 >= 0 || targetChar2 >= 0;
    const hasBothChars = targetChar1 >= 0 && targetChar2 >= 0;
    const hasWeapons = targetWeapon1 > 0 || targetWeapon2 > 0;
    const hasBothWeapons = targetWeapon1 > 0 && targetWeapon2 > 0;

    let orderTip = '';
    if (hasBothChars && hasBothWeapons) {
        orderTip = '\n*Tip: Secure both **C0** characters first, then pull the shared Weapon Banner (getting either signature builds your Fate Point for the other!).*';
    } else if (hasChars && hasBothWeapons) {
        orderTip = '\n*Tip: Secure your character(s) first; on the shared Weapon Banner, an off-path signature counts as your 2nd weapon AND grants +1 Fate Point.*';
    } else if (hasChars && hasWeapons) {
        orderTip = '\n*Tip: Secure **C0** first—remember Weapon Epitomized Path Fate Points expire when the banner ends, so only commit with enough fates to finish.*';
    } else if (hasBothChars) {
        orderTip = '\n*Tip: Pull your higher-priority **C0** character first since pity, guarantee, and Capturing Radiance carry seamlessly to the second banner.*';
    } else if (hasBothWeapons) {
        orderTip = '\n*Tip: Chart the weapon you want more refinements of—any off-path drop of the other featured weapon saves pulls AND gives +1 Fate Point.*';
    }

    return `${verdict}${orderTip}`;
}

/**
 * Runs the 1,000,000-trial simulation, renders the CDF chart, and builds the complete Discord payload.
 */
function buildSimulationPayload(session) {
    const {
        fates,
        primogems,
        targetChar1,
        targetChar2,
        targetWeapon1,
        targetWeapon2,
        charPity,
        charGuaranteed,
        radianceCounter,
        weaponPity,
        weaponGuaranteed,
        fatePoints,
        cashback,
    } = session.current;

    const primoPulls = Math.floor(primogems / PRIMOGEMS_PER_PULL);
    const leftoverPrimos = primogems % PRIMOGEMS_PER_PULL;
    const totalPulls = fates + primoPulls;

    const result = runSimulation({
        pulls: totalPulls,
        targetChar1,
        targetChar2,
        targetWeapon1,
        targetWeapon2,
        charPity,
        charGuaranteed,
        radianceCounter,
        weaponPity,
        weaponGuaranteed,
        fatePoints,
        cashback,
    });

    const targetLabel = formatTargetLabel(targetChar1, targetChar2, targetWeapon1, targetWeapon2);
    const rateText = formatSuccessRate(result.successCount, result.iterations, result.successRate);
    const progressBar = buildProgressBar(result.successRate);
    const embedColor = getEmbedColor(result.successRate);
    const { p50, p75, p90, p99 } = result.percentiles;

    let budgetBreakdown = '';
    if (primogems > 0) {
        const parts = [];
        if (fates > 0) parts.push(`${fates.toLocaleString('en-US')} fates`);
        parts.push(`${primogems.toLocaleString('en-US')} primogems → ${primoPulls.toLocaleString('en-US')} pulls`);
        budgetBreakdown = `\n*(${parts.join(' + ')})*`;
    }

    const benchmarksLines = [
        `• **Mean:** ${result.mean.toFixed(1)} pulls`,
        `• **Median (50%):** ${p50} pulls`,
        `• **Safe (75%):** ${p75} pulls`,
        `• **Unlucky (90%):** ${p90} pulls`,
        `• **Worst-Case Realistic (99%):** ${p99} pulls`,
        `• **Hard Guarantee (100%):** ${result.hardGuarantee} pulls`,
    ];

    const meanTarget = Math.ceil(result.mean);
    const strategyAdvice = buildStrategyAdvice(result, totalPulls, session.current);
    const expiresUnix = Math.floor(session.expiresAt / 1000);
    const strategyLines = [
        strategyAdvice,
        '',
        formatMilestoneGap('To Average', meanTarget, totalPulls, leftoverPrimos, PRIMOGEMS_PER_PULL, 'Primogems'),
        formatMilestoneGap('To Safe 75%', p75, totalPulls, leftoverPrimos, PRIMOGEMS_PER_PULL, 'Primogems'),
        formatMilestoneGap('To Unlucky 90%', p90, totalPulls, leftoverPrimos, PRIMOGEMS_PER_PULL, 'Primogems'),
        formatMilestoneGap('To Hard Guarantee', result.hardGuarantee, totalPulls, leftoverPrimos, PRIMOGEMS_PER_PULL, 'Primogems'),
        '',
        `*Interactive session expires <t:${expiresUnix}:R>.*`,
    ];

    const charStatus = charGuaranteed ? 'Guaranteed' : `50/50, CR:${radianceCounter}/3`;
    const weaponStatus = fatePoints > 0
        ? `FP:1/1`
        : (weaponGuaranteed ? 'Featured 50/50, FP:0/1' : '75/25, FP:0/1');
    const footerParts = [];
    if (targetChar1 >= 0 || targetChar2 >= 0) {
        footerParts.push(`Char Pity: ${charPity} (${charStatus})`);
    }
    if (targetWeapon1 > 0 || targetWeapon2 > 0) {
        footerParts.push(`Weapon Pity: ${weaponPity} (${weaponStatus})`);
    }
    footerParts.push(`Cashback: ${cashback ? 'ON' : 'OFF'}`);
    footerParts.push(`${result.iterations.toLocaleString('en-US')} sims`);

    const chartFileName = `genshin-curve-${session.id}-${session.revision}.png`;
    const pngBuffer = renderProbabilityChart({
        cdf: result.cdf,
        userPulls: totalPulls,
        successRate: result.successRate,
        targetLabel,
        accentColor: embedColor,
        percentiles: result.percentiles,
    });
    const chartAttachment = new AttachmentBuilder(pngBuffer, { name: chartFileName });

    const embed = new EmbedBuilder()
        .setTitle(`✨ Genshin Wish Simulation — ${targetLabel}`)
        .setColor(embedColor)
        .addFields(
            {
                name: 'Success Rate',
                value: `**${rateText}** chance to hit **${targetLabel}** with **${totalPulls.toLocaleString('en-US')}** pulls${budgetBreakdown}\n\`${progressBar} ${rateText}\``,
                inline: false,
            },
            {
                name: 'Pull Benchmarks',
                value: benchmarksLines.join('\n'),
                inline: false,
            },
            {
                name: 'Strategy & Pulls Needed',
                value: strategyLines.join('\n'),
                inline: false,
            }
        )
        .setImage(`attachment://${chartFileName}`)
        .setFooter({ text: footerParts.join(' • ') });

    return {
        embeds: [embed],
        files: [chartAttachment],
        attachments: [],
        components: [
            buildSessionButtons({
                buttonPrefix: BUTTON_PREFIX,
                session,
                totalPulls,
                isUnchanged: isSameState(session.current, session.original),
            }),
        ],
    };
}

/**
 * Formats the embed for a single live pull-by-pull Genshin Wish trial ("Roll It!").
 */
function buildLiveRollEmbed(session, rollResult) {
    const { targetChar1, targetChar2, targetWeapon1, targetWeapon2, cashback } = session.current;
    const targetLabel = formatTargetLabel(targetChar1, targetChar2, targetWeapon1, targetWeapon2);

    const cashbackNote = cashback && rollResult.cashbackFatesEarned > 0
        ? ` (+${rollResult.cashbackFatesEarned} from Starglitter)`
        : '';

    let summary;
    if (rollResult.success) {
        summary = [
            `Hit **${targetLabel}** in **${rollResult.totalPullsSpent.toLocaleString('en-US')}** gross pulls${cashbackNote}!`,
            `• **Fates Left Over:** ${rollResult.fatesRemaining.toLocaleString('en-US')}`,
        ].join('\n');
    } else {
        const progressParts = [];
        const hasBothChars = rollResult.char1CopiesNeeded > 0 && rollResult.char2CopiesNeeded > 0;
        const hasBothWeapons = rollResult.weapon1CopiesNeeded > 0 && rollResult.weapon2CopiesNeeded > 0;

        if (rollResult.char1CopiesNeeded > 0) {
            const prefix = hasBothChars ? 'Char 1' : 'Char';
            progressParts.push(
                rollResult.char1Copies > 0
                    ? `${prefix} **C${rollResult.char1Copies - 1}** (${rollResult.char1Copies}/${rollResult.char1CopiesNeeded})`
                    : `${prefix} **0/${rollResult.char1CopiesNeeded}**`
            );
        }
        if (rollResult.char2CopiesNeeded > 0) {
            const prefix = hasBothChars ? 'Char 2' : 'Char';
            progressParts.push(
                rollResult.char2Copies > 0
                    ? `${prefix} **C${rollResult.char2Copies - 1}** (${rollResult.char2Copies}/${rollResult.char2CopiesNeeded})`
                    : `${prefix} **0/${rollResult.char2CopiesNeeded}**`
            );
        }
        if (rollResult.weapon1CopiesNeeded > 0) {
            const prefix = hasBothWeapons ? 'Weapon 1' : 'Weapon';
            progressParts.push(
                rollResult.weapon1Copies > 0
                    ? `${prefix} **R${rollResult.weapon1Copies}** (${rollResult.weapon1Copies}/${rollResult.weapon1CopiesNeeded})`
                    : `${prefix} **0/${rollResult.weapon1CopiesNeeded}**`
            );
        }
        if (rollResult.weapon2CopiesNeeded > 0) {
            const prefix = hasBothWeapons ? 'Weapon 2' : 'Weapon';
            progressParts.push(
                rollResult.weapon2Copies > 0
                    ? `${prefix} **R${rollResult.weapon2Copies}** (${rollResult.weapon2Copies}/${rollResult.weapon2CopiesNeeded})`
                    : `${prefix} **0/${rollResult.weapon2CopiesNeeded}**`
            );
        }

        const stuckOnChar = rollResult.char1Copies < rollResult.char1CopiesNeeded ||
            rollResult.char2Copies < rollResult.char2CopiesNeeded;
        const endingPityText = stuckOnChar
            ? `Char Pity **${rollResult.endingCharPity}** (${rollResult.endingCharGuaranteed ? 'Guaranteed' : `50/50, CR ${rollResult.endingRadiance}/3`})`
            : `Weapon Pity **${rollResult.endingWeaponPity}** (${rollResult.endingFatePoints > 0 ? 'Fate Point 1/1' : (rollResult.endingWeaponGuaranteed ? 'Featured 50/50' : '75/25')})`;

        summary = [
            `Ran out after **${rollResult.totalPullsSpent.toLocaleString('en-US')}** gross pulls${cashbackNote}.`,
            `• **Progress:** ${progressParts.join(' • ')}`,
            `• **Ending State:** ${endingPityText}`,
        ].join('\n');
    }

    const outcomeTagMap = {
        radiance: ' [✨ Capturing Radiance!]',
        guaranteed: ' [Guaranteed]',
        won_50_50: ' [Won 50/50]',
        lost_50_50: ' [Lost 50/50]',
        fate_point: ' [Epitomized Path]',
        won_featured_50_50: ' [Won Featured 50/50]',
        won_37_5: ' [Won 37.5%]',
        off_path_wanted: ' [Off-Path Hit! +1 FP]',
        off_path_miss: ' [Off-Path, +1 FP]',
        lost_75_25: ' [Lost 75/25, +1 FP]',
    };

    let logText;
    if (rollResult.events.length === 0) {
        logText = '*No 5★ drops pulled within budget.*';
    } else {
        const maxDisplay = 14;
        const lines = rollResult.events.slice(0, maxDisplay).map((ev, idx) => {
            const icon = ev.outcome === 'radiance' ? '🌟' : (ev.wanted ? '⭐' : '❌');
            const tag = outcomeTagMap[ev.outcome] || '';
            return `${idx + 1}. Pull #${ev.pullNumber} (Pity ${ev.pity}) — ${icon} **${ev.label}**${tag}`;
        });
        if (rollResult.events.length > maxDisplay) {
            lines.push(`*…and ${rollResult.events.length - maxDisplay} more 5★ drop(s)*`);
        }
        logText = lines.join('\n');
    }

    const { total, wins, losses } = session.rollStats;
    return new EmbedBuilder()
        .setTitle(`🎲 Live Wish Result — ${rollResult.success ? `🎉 Hit ${targetLabel}!` : `💀 Missed ${targetLabel}`}`)
        .setColor(rollResult.success ? 0x2ECC71 : 0xE74C3C)
        .addFields(
            { name: 'Outcome', value: summary, inline: false },
            { name: `5★ Wish Log (${rollResult.events.length})`, value: logText, inline: false }
        )
        .setFooter({
            text: `Session Roll #${total} (${wins}W / ${losses}L) • Starting Budget: ${rollResult.startingPulls} pulls • Cashback: ${cashback ? 'ON' : 'OFF'}`,
        });
}

const handleComponent = createSimComponentHandler({
    buttonPrefix: BUTTON_PREFIX,
    commandName: 'genshin-sim',
    getActiveSession,
    getTotalPulls,
    addPulls: (state, amount) => {
        state.fates += amount;
    },
    buildSimulationPayload,
    runLiveRoll: (session) => simulateSingleSession({
        pulls: getTotalPulls(session.current),
        targetChar1: session.current.targetChar1,
        targetChar2: session.current.targetChar2,
        targetWeapon1: session.current.targetWeapon1,
        targetWeapon2: session.current.targetWeapon2,
        charPity: session.current.charPity,
        charGuaranteed: session.current.charGuaranteed,
        radianceCounter: session.current.radianceCounter,
        weaponPity: session.current.weaponPity,
        weaponGuaranteed: session.current.weaponGuaranteed,
        fatePoints: session.current.fatePoints,
        cashback: session.current.cashback,
    }),
    buildLiveRollEmbed,
});

module.exports = {
    access: 'public',
    BUTTON_PREFIX,
    SESSION_TTL_MS,
    sessions,
    data: new SlashCommandBuilder()
        .setName('genshin-sim')
        .setDescription('Run a 1,000,000-iteration Monte Carlo Wish simulation for Genshin Impact (v5.0+ rules).')
        .addIntegerOption(option =>
            option.setName('pulls')
                .setDescription('Available Intertwined Fates (0-2000). Added to primogems.')
                .setRequired(false)
                .setMinValue(0)
                .setMaxValue(2000))
        .addIntegerOption(option =>
            option.setName('primogems')
                .setDescription('Available Primogems (160 = 1 pull). Added to pulls.')
                .setRequired(false)
                .setMinValue(0)
                .setMaxValue(320000))
        .addIntegerOption(option =>
            option.setName('target_char1')
                .setDescription('Char 1 Constellation (-1 = skip, 0 = C0, 2 = C2, up to 6). Default: 0.')
                .setRequired(false)
                .setMinValue(-1)
                .setMaxValue(6))
        .addIntegerOption(option =>
            option.setName('target_char2')
                .setDescription('2nd featured Char Constellation in same phase (-1 = skip, 0 = C0..6). Default: -1.')
                .setRequired(false)
                .setMinValue(-1)
                .setMaxValue(6))
        .addIntegerOption(option =>
            option.setName('target_weapon1')
                .setDescription('Signature Weapon 1 refinement (0 = skip, 1 = R1, up to 5). Default: 0.')
                .setRequired(false)
                .setMinValue(0)
                .setMaxValue(5))
        .addIntegerOption(option =>
            option.setName('target_weapon2')
                .setDescription('2nd featured Weapon refinement on same banner (0 = skip, 1 = R1..5). Default: 0.')
                .setRequired(false)
                .setMinValue(0)
                .setMaxValue(5))
        .addIntegerOption(option =>
            option.setName('char_pity')
                .setDescription('Current Character Event Wish pity (0-89). Default: 0.')
                .setRequired(false)
                .setMinValue(0)
                .setMaxValue(89))
        .addBooleanOption(option =>
            option.setName('char_guaranteed')
                .setDescription('Whether the next 5★ character is guaranteed featured. Default: false.')
                .setRequired(false))
        .addIntegerOption(option =>
            option.setName('radiance_counter')
                .setDescription('Capturing Radiance counter (0-3; 3 = next 50/50 guaranteed). Default: 1.')
                .setRequired(false)
                .setMinValue(0)
                .setMaxValue(3))
        .addIntegerOption(option =>
            option.setName('weapon_pity')
                .setDescription('Current Weapon Event Wish pity (0-79). Default: 0.')
                .setRequired(false)
                .setMinValue(0)
                .setMaxValue(79))
        .addBooleanOption(option =>
            option.setName('weapon_guaranteed')
                .setDescription('Whether next 5★ weapon is guaranteed featured (50/50 after Standard). Default: false.')
                .setRequired(false))
        .addIntegerOption(option =>
            option.setName('fate_points')
                .setDescription('Current Epitomized Path Fate Points (0 or 1). Default: 0.')
                .setRequired(false)
                .setMinValue(0)
                .setMaxValue(1))
        .addBooleanOption(option =>
            option.setName('cashback')
                .setDescription('Include Masterless Starglitter cashback (5 = 1 Fate). Default: true.')
                .setRequired(false)),

    async execute(interaction) {
        await interaction.deferReply();

        try {
            const fates = interaction.options.getInteger('pulls') ?? 0;
            const primogems = interaction.options.getInteger('primogems') ?? 0;
            const totalPulls = fates + Math.floor(primogems / PRIMOGEMS_PER_PULL);

            const targetChar1 = interaction.options.getInteger('target_char1') ?? 0;
            const targetChar2 = interaction.options.getInteger('target_char2') ?? -1;
            const targetWeapon1 = interaction.options.getInteger('target_weapon1') ?? 0;
            const targetWeapon2 = interaction.options.getInteger('target_weapon2') ?? 0;
            const charPity = interaction.options.getInteger('char_pity') ?? 0;
            const charGuaranteed = interaction.options.getBoolean('char_guaranteed') ?? false;
            const radianceCounter = interaction.options.getInteger('radiance_counter') ?? 1;
            const weaponPity = interaction.options.getInteger('weapon_pity') ?? 0;
            const weaponGuaranteed = interaction.options.getBoolean('weapon_guaranteed') ?? false;
            const fatePoints = interaction.options.getInteger('fate_points') ?? 0;
            const cashback = interaction.options.getBoolean('cashback') ?? true;

            if (totalPulls < 1) {
                return await interaction.editReply({
                    content: '⚠️ You need at least **1 pull** to simulate. Provide `pulls` (fates) or at least `160` `primogems`.',
                });
            }

            if (targetChar1 === -1 && targetChar2 === -1 && targetWeapon1 === 0 && targetWeapon2 === 0) {
                return await interaction.editReply({
                    content: '⚠️ Nothing to simulate! Set `target_char1`/`target_char2` to `0`+, or `target_weapon1`/`target_weapon2` to `1`+.',
                });
            }

            const session = createSession(interaction.user.id, {
                fates,
                primogems,
                targetChar1,
                targetChar2,
                targetWeapon1,
                targetWeapon2,
                charPity,
                charGuaranteed,
                radianceCounter,
                weaponPity,
                weaponGuaranteed,
                fatePoints,
                cashback,
            });

            const payload = buildSimulationPayload(session);
            await interaction.editReply(payload);
        } catch (error) {
            console.error('Genshin Sim Command Error:', error);
            await interaction.editReply({ content: `❌ Simulation failed: ${error.message}` });
        }
    },

    handleComponent,
};
