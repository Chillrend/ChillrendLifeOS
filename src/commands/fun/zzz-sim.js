const {
    SlashCommandBuilder,
    EmbedBuilder,
    AttachmentBuilder,
} = require('discord.js');
const { runSimulation, simulateSingleSession } = require('../../services/zzzSimulator');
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

const POLYCHROMES_PER_PULL = 160;
const BUTTON_PREFIX = 'zzz_sim';

const { sessions, createSession, getActiveSession } = createSessionStore(SESSION_TTL_MS);

function getTotalPulls(state) {
    return state.tapes + Math.floor(state.polychromes / POLYCHROMES_PER_PULL);
}

function isSameState(a, b) {
    return a.tapes === b.tapes &&
        a.polychromes === b.polychromes &&
        a.cashback === b.cashback;
}

/**
 * Formats the target string, e.g. "M0", "M2W1", or "W1".
 */
function formatTargetLabel(targetMindscape, targetWengine) {
    const parts = [];
    if (targetMindscape >= 0) parts.push(`M${targetMindscape}`);
    if (targetWengine > 0) parts.push(`W${targetWengine}`);
    return parts.join('');
}

/**
 * Builds an actionable verdict and pull-order note for the user's budget and target.
 */
function buildStrategyAdvice(result, totalPulls, targetMindscape, targetWengine) {
    const verdict = buildVerdictLine(result, totalPulls);

    let orderTip = '';
    if (targetMindscape === 0 && targetWengine > 0) {
        orderTip = '\n*Tip: Secure **M0** first before pulling on the W-Engine Channel.*';
    } else if (targetMindscape > 0 && targetWengine > 0) {
        orderTip = '\n*Tip: Pull **M0** first, then weigh **W1** (75/25 odds, lower pity) vs. **M1+** if you run low.*';
    }

    return `${verdict}${orderTip}`;
}

/**
 * Runs the 1,000,000-trial simulation, renders the CDF chart, and builds the complete Discord payload.
 */
function buildSimulationPayload(session) {
    const {
        tapes,
        polychromes,
        targetMindscape,
        targetWengine,
        agentPity,
        agentGuaranteed,
        wenginePity,
        wengineGuaranteed,
        cashback,
    } = session.current;

    const polychromePulls = Math.floor(polychromes / POLYCHROMES_PER_PULL);
    const leftoverPolychromes = polychromes % POLYCHROMES_PER_PULL;
    const totalPulls = tapes + polychromePulls;

    const result = runSimulation({
        pulls: totalPulls,
        targetMindscape,
        targetWengine,
        agentPity,
        agentGuaranteed,
        wenginePity,
        wengineGuaranteed,
        cashback,
    });

    const targetLabel = formatTargetLabel(targetMindscape, targetWengine);
    const rateText = formatSuccessRate(result.successCount, result.iterations, result.successRate);
    const progressBar = buildProgressBar(result.successRate);
    const embedColor = getEmbedColor(result.successRate);
    const { p50, p75, p90, p99 } = result.percentiles;

    let budgetBreakdown = '';
    if (polychromes > 0) {
        const parts = [];
        if (tapes > 0) parts.push(`${tapes.toLocaleString('en-US')} tapes`);
        parts.push(`${polychromes.toLocaleString('en-US')} polychromes → ${polychromePulls.toLocaleString('en-US')} pulls`);
        budgetBreakdown = `\n*(${parts.join(' + ')})*`;
    }

    const benchmarksLines = [
        `• **Mean:** ${result.mean.toFixed(1)} pulls`,
        `• **Median (50%):** ${p50} pulls`,
        `• **Safe (75%):** ${p75} pulls`,
        `• **Unlucky (90%):** ${p90} pulls`,
        `• **Worst-Case Realistic (99%):** ${p99} pulls`,
        `• **Hard Pity (100%):** ${result.hardGuarantee} pulls`,
    ];

    const meanTarget = Math.ceil(result.mean);
    const strategyAdvice = buildStrategyAdvice(result, totalPulls, targetMindscape, targetWengine);
    const expiresUnix = Math.floor(session.expiresAt / 1000);
    const strategyLines = [
        strategyAdvice,
        '',
        formatMilestoneGap('To Average', meanTarget, totalPulls, leftoverPolychromes, POLYCHROMES_PER_PULL, 'Polychromes'),
        formatMilestoneGap('To Safe 75%', p75, totalPulls, leftoverPolychromes, POLYCHROMES_PER_PULL, 'Polychromes'),
        formatMilestoneGap('To Unlucky 90%', p90, totalPulls, leftoverPolychromes, POLYCHROMES_PER_PULL, 'Polychromes'),
        formatMilestoneGap('To Hard Guarantee', result.hardGuarantee, totalPulls, leftoverPolychromes, POLYCHROMES_PER_PULL, 'Polychromes'),
        '',
        `*Interactive session expires <t:${expiresUnix}:R>.*`,
    ];

    const agentStatus = agentGuaranteed ? 'Guaranteed' : '50/50';
    const wengineStatus = wengineGuaranteed ? 'Guaranteed' : '75/25';
    const footerText = [
        `Agent Pity: ${agentPity} (${agentStatus})`,
        `W-Engine Pity: ${wenginePity} (${wengineStatus})`,
        `Cashback: ${cashback ? 'ON' : 'OFF'}`,
        `${result.iterations.toLocaleString('en-US')} sims`,
    ].join(' • ');

    const chartFileName = `zzz-curve-${session.id}-${session.revision}.png`;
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
        .setTitle(`🎰 ZZZ Gacha Simulation — ${targetLabel}`)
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
        .setFooter({ text: footerText });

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
 * Formats the embed for a single live pull-by-pull gacha trial ("Roll It!").
 */
function buildLiveRollEmbed(session, rollResult) {
    const { targetMindscape, targetWengine, cashback } = session.current;
    const targetLabel = formatTargetLabel(targetMindscape, targetWengine);

    const cashbackNote = cashback && rollResult.cashbackTapesEarned > 0
        ? ` (+${rollResult.cashbackTapesEarned} from cashback)`
        : '';

    let summary;
    if (rollResult.success) {
        summary = [
            `Hit **${targetLabel}** in **${rollResult.totalPullsSpent.toLocaleString('en-US')}** gross pulls${cashbackNote}!`,
            `• **Tapes Left Over:** ${rollResult.tapesRemaining.toLocaleString('en-US')}`,
        ].join('\n');
    } else {
        const progressParts = [];
        if (rollResult.agentCopiesNeeded > 0) {
            progressParts.push(
                rollResult.agentCopies > 0
                    ? `Agent **M${rollResult.agentCopies - 1}** (${rollResult.agentCopies}/${rollResult.agentCopiesNeeded})`
                    : `Agent **0/${rollResult.agentCopiesNeeded}**`
            );
        }
        if (rollResult.wengineCopiesNeeded > 0) {
            progressParts.push(
                rollResult.wengineCopies > 0
                    ? `W-Engine **W${rollResult.wengineCopies}** (${rollResult.wengineCopies}/${rollResult.wengineCopiesNeeded})`
                    : `W-Engine **0/${rollResult.wengineCopiesNeeded}**`
            );
        }

        const stuckOnAgent = rollResult.agentCopies < rollResult.agentCopiesNeeded;
        const endingPityText = stuckOnAgent
            ? `Agent Pity **${rollResult.endingAgentPity}** (${rollResult.endingAgentGuaranteed ? 'Guaranteed' : '50/50'})`
            : `W-Engine Pity **${rollResult.endingWenginePity}** (${rollResult.endingWengineGuaranteed ? 'Guaranteed' : '75/25'})`;

        summary = [
            `Ran out after **${rollResult.totalPullsSpent.toLocaleString('en-US')}** gross pulls${cashbackNote}.`,
            `• **Progress:** ${progressParts.join(' • ')}`,
            `• **Ending State:** ${endingPityText}`,
        ].join('\n');
    }

    let logText;
    if (rollResult.events.length === 0) {
        logText = '*No S-Ranks pulled within budget.*';
    } else {
        const maxDisplay = 14;
        const lines = rollResult.events.slice(0, maxDisplay).map((ev, idx) => {
            const icon = ev.featured ? '⭐' : '❌';
            const tag = ev.featured
                ? (ev.wasGuaranteed ? ' [Guaranteed]' : (ev.channel === 'agent' ? ' [Won 50/50]' : ' [Won 75/25]'))
                : (ev.channel === 'agent' ? ' [Lost 50/50]' : ' [Lost 75/25]');
            return `${idx + 1}. Pull #${ev.pullNumber} (Pity ${ev.pity}) — ${icon} **${ev.label}**${tag}`;
        });
        if (rollResult.events.length > maxDisplay) {
            lines.push(`*…and ${rollResult.events.length - maxDisplay} more S-Rank(s)*`);
        }
        logText = lines.join('\n');
    }

    const { total, wins, losses } = session.rollStats;
    return new EmbedBuilder()
        .setTitle(`🎲 Live Pull Result — ${rollResult.success ? `🎉 Hit ${targetLabel}!` : `💀 Missed ${targetLabel}`}`)
        .setColor(rollResult.success ? 0x2ECC71 : 0xE74C3C)
        .addFields(
            { name: 'Outcome', value: summary, inline: false },
            { name: `S-Rank Log (${rollResult.events.length})`, value: logText, inline: false }
        )
        .setFooter({
            text: `Session Roll #${total} (${wins}W / ${losses}L) • Starting Budget: ${rollResult.startingPulls} pulls • Cashback: ${cashback ? 'ON' : 'OFF'}`,
        });
}

const handleComponent = createSimComponentHandler({
    buttonPrefix: BUTTON_PREFIX,
    commandName: 'zzz-sim',
    getActiveSession,
    getTotalPulls,
    addPulls: (state, amount) => {
        state.tapes += amount;
    },
    buildSimulationPayload,
    runLiveRoll: (session) => simulateSingleSession({
        pulls: getTotalPulls(session.current),
        targetMindscape: session.current.targetMindscape,
        targetWengine: session.current.targetWengine,
        agentPity: session.current.agentPity,
        agentGuaranteed: session.current.agentGuaranteed,
        wenginePity: session.current.wenginePity,
        wengineGuaranteed: session.current.wengineGuaranteed,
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
        .setName('zzz-sim')
        .setDescription('Run a 1,000,000-iteration Monte Carlo gacha simulation for Zenless Zone Zero.')
        .addIntegerOption(option =>
            option.setName('pulls')
                .setDescription('Available Encrypted Master Tapes (0-2000). Added to polychromes.')
                .setRequired(false)
                .setMinValue(0)
                .setMaxValue(2000))
        .addIntegerOption(option =>
            option.setName('polychromes')
                .setDescription('Available Polychromes (160 = 1 pull). Added to pulls.')
                .setRequired(false)
                .setMinValue(0)
                .setMaxValue(320000))
        .addIntegerOption(option =>
            option.setName('target_mindscape')
                .setDescription('Target agent Mindscape (-1 = skip, 0 = M0, 2 = M2, up to 6). Default: 0.')
                .setRequired(false)
                .setMinValue(-1)
                .setMaxValue(6))
        .addIntegerOption(option =>
            option.setName('target_wengine')
                .setDescription('Target signature W-Engine refinements (0 = skip, 1 = W1, up to 5). Default: 0.')
                .setRequired(false)
                .setMinValue(0)
                .setMaxValue(5))
        .addIntegerOption(option =>
            option.setName('agent_pity')
                .setDescription('Current Exclusive Channel pity (0-89). Default: 0.')
                .setRequired(false)
                .setMinValue(0)
                .setMaxValue(89))
        .addBooleanOption(option =>
            option.setName('agent_guaranteed')
                .setDescription('Whether the next S-Rank agent is guaranteed. Default: false.')
                .setRequired(false))
        .addIntegerOption(option =>
            option.setName('wengine_pity')
                .setDescription('Current W-Engine Channel pity (0-79). Default: 0.')
                .setRequired(false)
                .setMinValue(0)
                .setMaxValue(79))
        .addBooleanOption(option =>
            option.setName('wengine_guaranteed')
                .setDescription('Whether the next S-Rank W-Engine is guaranteed. Default: false.')
                .setRequired(false))
        .addBooleanOption(option =>
            option.setName('cashback')
                .setDescription('Include ~10% Residual Signal cashback from A/S-Rank duplicates. Default: true.')
                .setRequired(false)),

    async execute(interaction) {
        await interaction.deferReply();

        try {
            const tapes = interaction.options.getInteger('pulls') ?? 0;
            const polychromes = interaction.options.getInteger('polychromes') ?? 0;
            const totalPulls = tapes + Math.floor(polychromes / POLYCHROMES_PER_PULL);

            const targetMindscape = interaction.options.getInteger('target_mindscape') ?? 0;
            const targetWengine = interaction.options.getInteger('target_wengine') ?? 0;
            const agentPity = interaction.options.getInteger('agent_pity') ?? 0;
            const agentGuaranteed = interaction.options.getBoolean('agent_guaranteed') ?? false;
            const wenginePity = interaction.options.getInteger('wengine_pity') ?? 0;
            const wengineGuaranteed = interaction.options.getBoolean('wengine_guaranteed') ?? false;
            const cashback = interaction.options.getBoolean('cashback') ?? true;

            if (totalPulls < 1) {
                return await interaction.editReply({
                    content: '⚠️ You need at least **1 pull** to simulate. Provide `pulls` (tapes) or at least `160` `polychromes`.',
                });
            }

            if (targetMindscape === -1 && targetWengine === 0) {
                return await interaction.editReply({
                    content: '⚠️ Nothing to simulate! Set `target_mindscape` to `0` or higher, or `target_wengine` to `1` or higher.',
                });
            }

            const session = createSession(interaction.user.id, {
                tapes,
                polychromes,
                targetMindscape,
                targetWengine,
                agentPity,
                agentGuaranteed,
                wenginePity,
                wengineGuaranteed,
                cashback,
            });

            const payload = buildSimulationPayload(session);
            await interaction.editReply(payload);
        } catch (error) {
            console.error('ZZZ Sim Command Error:', error);
            await interaction.editReply({ content: `❌ Simulation failed: ${error.message}` });
        }
    },

    handleComponent,
};
