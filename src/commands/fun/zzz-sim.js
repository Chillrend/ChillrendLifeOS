const crypto = require('node:crypto');
const {
    SlashCommandBuilder,
    EmbedBuilder,
    AttachmentBuilder,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
} = require('discord.js');
const { runSimulation, simulateSingleSession } = require('../../services/zzzSimulator');
const { renderProbabilityChart } = require('../../utils/zzzChartRenderer');

const POLYCHROMES_PER_PULL = 160;
const SESSION_TTL_MS = 60 * 60 * 1000; // 1 hour ephemeral pull session
const MAX_SESSION_PULLS = 2500;
const BUTTON_PREFIX = 'zzz_sim';

// Ephemeral in-memory session store (cleared automatically after 1 hour or on bot restart)
const sessions = new Map();

function createSession(userId, state) {
    const id = crypto.randomBytes(6).toString('hex');
    const now = Date.now();
    const session = {
        id,
        userId,
        createdAt: now,
        expiresAt: now + SESSION_TTL_MS,
        revision: 0,
        original: { ...state },
        current: { ...state },
        rollStats: { total: 0, wins: 0, losses: 0 },
    };

    const timer = setTimeout(() => {
        sessions.delete(id);
    }, SESSION_TTL_MS);
    if (typeof timer.unref === 'function') timer.unref();
    session.timer = timer;

    sessions.set(id, session);
    return session;
}

function getActiveSession(sessionId) {
    const session = sessions.get(sessionId);
    if (!session) return null;
    if (Date.now() > session.expiresAt) {
        clearTimeout(session.timer);
        sessions.delete(sessionId);
        return null;
    }
    return session;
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
 * Formats the exact success rate percentage without falsely rounding rare outcomes to 0% or 100%.
 */
function formatSuccessRate(successCount, iterations, successRate) {
    if (successCount === iterations) return '100.00%';
    if (successCount === 0) return '0.00%';
    if (successRate < 0.01) return '<0.01%';
    if (successRate > 99.99) return '>99.99%';
    return `${successRate.toFixed(2)}%`;
}

/**
 * Builds a 20-character ASCII progress bar for a 0..100 percentage.
 */
function buildProgressBar(percent, width = 20) {
    const clamped = Math.max(0, Math.min(100, percent));
    const filled = Math.round((clamped / 100) * width);
    const empty = width - filled;
    return `[${'#'.repeat(filled)}${'-'.repeat(empty)}]`;
}

/**
 * Picks an embed color matching the outcome likelihood.
 */
function getEmbedColor(successRate) {
    if (successRate >= 90) return 0x2ECC71; // Green
    if (successRate >= 75) return 0x1ABC9C; // Teal
    if (successRate >= 50) return 0xF1C40F; // Gold
    if (successRate >= 25) return 0xE67E22; // Orange
    return 0xE74C3C;                        // Red
}

/**
 * Formats one strategy milestone line showing either surplus or pulls + polychromes needed.
 */
function formatMilestoneGap(label, targetPulls, currentPulls, leftoverPolychromes) {
    const diff = targetPulls - currentPulls;
    if (diff <= 0) {
        const surplus = Math.abs(diff);
        const surplusText = surplus > 0 ? ` (+${surplus.toLocaleString('en-US')} surplus)` : '';
        return `• **${label} (${targetPulls.toLocaleString('en-US')}):** ✅ Covered${surplusText}`;
    }

    const polyNeeded = Math.max(0, diff * POLYCHROMES_PER_PULL - leftoverPolychromes);
    return `• **${label} (${targetPulls.toLocaleString('en-US')}):** Need **+${diff.toLocaleString('en-US')}** pulls (${polyNeeded.toLocaleString('en-US')} Polychromes)`;
}

/**
 * Builds an actionable verdict and pull-order note for the user's budget and target.
 */
function buildStrategyAdvice(result, totalPulls, targetMindscape, targetWengine) {
    const { successRate, meanLeftoverOnSuccess, hardGuarantee } = result;
    const leftoverRounded = Math.round(meanLeftoverOnSuccess);

    let verdict;
    if (totalPulls >= hardGuarantee || result.successCount === result.iterations) {
        verdict = `Locked in — guaranteed even in the absolute worst case (avg ~${leftoverRounded.toLocaleString('en-US')} pulls left over).`;
    } else if (successRate >= 90) {
        verdict = `Very strong odds — expect ~${leftoverRounded.toLocaleString('en-US')} pulls left over if you hit your target.`;
    } else if (successRate >= 75) {
        verdict = `Safe zone — solid odds (expect ~${leftoverRounded.toLocaleString('en-US')} leftover on success).`;
    } else if (successRate >= 50) {
        verdict = 'Coin-flip territory — consider saving up to the Safe (75%) mark before pulling.';
    } else {
        verdict = 'Risky budget — keep saving unless you are okay settling for a partial target.';
    }

    let orderTip = '';
    if (targetMindscape === 0 && targetWengine > 0) {
        orderTip = '\n*Tip: Secure **M0** first before pulling on the W-Engine Channel.*';
    } else if (targetMindscape > 0 && targetWengine > 0) {
        orderTip = '\n*Tip: Pull **M0** first, then weigh **W1** (75/25 odds, lower pity) vs. **M1+** if you run low.*';
    }

    return `${verdict}${orderTip}`;
}

/**
 * Builds the interactive button row for an active (or expired) simulation session.
 */
function buildSessionButtons(session, disabled = false) {
    const { id, current, original } = session;
    const totalPulls = current.tapes + Math.floor(current.polychromes / POLYCHROMES_PER_PULL);
    const atCap = totalPulls >= MAX_SESSION_PULLS;
    const unchanged = isSameState(current, original);

    return new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`${BUTTON_PREFIX}:roll:${id}`)
            .setLabel('🎲 Roll It!')
            .setStyle(ButtonStyle.Success)
            .setDisabled(disabled),
        new ButtonBuilder()
            .setCustomId(`${BUTTON_PREFIX}:add10:${id}`)
            .setLabel('+10 Pulls')
            .setStyle(ButtonStyle.Primary)
            .setDisabled(disabled || atCap),
        new ButtonBuilder()
            .setCustomId(`${BUTTON_PREFIX}:add50:${id}`)
            .setLabel('+50 Pulls')
            .setStyle(ButtonStyle.Primary)
            .setDisabled(disabled || atCap),
        new ButtonBuilder()
            .setCustomId(`${BUTTON_PREFIX}:cashback:${id}`)
            .setLabel(`Cashback: ${current.cashback ? 'ON' : 'OFF'}`)
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(disabled),
        new ButtonBuilder()
            .setCustomId(`${BUTTON_PREFIX}:reset:${id}`)
            .setLabel('↺ Reset')
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(disabled || unchanged)
    );
}

/**
 * Builds disabled buttons for an expired message when session is gone from memory.
 */
function buildExpiredButtons(sessionId) {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`${BUTTON_PREFIX}:roll:${sessionId}`)
            .setLabel('🎲 Session Expired')
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(true)
    );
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
        formatMilestoneGap('To Average', meanTarget, totalPulls, leftoverPolychromes),
        formatMilestoneGap('To Safe 75%', p75, totalPulls, leftoverPolychromes),
        formatMilestoneGap('To Unlucky 90%', p90, totalPulls, leftoverPolychromes),
        formatMilestoneGap('To Hard Guarantee', result.hardGuarantee, totalPulls, leftoverPolychromes),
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
        components: [buildSessionButtons(session)],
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

module.exports = {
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

    async handleComponent(interaction) {
        const parts = interaction.customId.split(':');
        if (parts.length !== 3 || parts[0] !== BUTTON_PREFIX) return;

        const [, action, sessionId] = parts;
        const session = getActiveSession(sessionId);

        if (!session) {
            try {
                await interaction.update({ components: [buildExpiredButtons(sessionId)] });
                await interaction.followUp({
                    content: '⏳ This pull session has expired (sessions last 1 hour). Run `/zzz-sim` again to start a fresh session!',
                    ephemeral: true,
                });
            } catch {
                if (!interaction.replied && !interaction.deferred) {
                    await interaction.reply({
                        content: '⏳ This pull session has expired (sessions last 1 hour). Run `/zzz-sim` again to start a fresh session!',
                        ephemeral: true,
                    });
                }
            }
            return;
        }

        // Handle "Roll It!" (runs 1 live trial with current session state)
        if (action === 'roll') {
            const totalPulls = session.current.tapes + Math.floor(session.current.polychromes / POLYCHROMES_PER_PULL);
            const rollResult = simulateSingleSession({
                pulls: totalPulls,
                targetMindscape: session.current.targetMindscape,
                targetWengine: session.current.targetWengine,
                agentPity: session.current.agentPity,
                agentGuaranteed: session.current.agentGuaranteed,
                wenginePity: session.current.wenginePity,
                wengineGuaranteed: session.current.wengineGuaranteed,
                cashback: session.current.cashback,
            });

            session.rollStats.total++;
            if (rollResult.success) session.rollStats.wins++;
            else session.rollStats.losses++;

            const rollEmbed = buildLiveRollEmbed(session, rollResult);
            await interaction.reply({ embeds: [rollEmbed] });
            return;
        }

        // Only the session owner can mutate budget/settings in-place
        if (interaction.user.id !== session.userId) {
            await interaction.reply({
                content: '⛔ Only the user who ran `/zzz-sim` can adjust this session. Run `/zzz-sim` to start your own!',
                ephemeral: true,
            });
            return;
        }

        const currentTotalPulls = session.current.tapes + Math.floor(session.current.polychromes / POLYCHROMES_PER_PULL);

        if (action === 'add10') {
            const add = Math.min(10, Math.max(0, MAX_SESSION_PULLS - currentTotalPulls));
            session.current.tapes += add;
        } else if (action === 'add50') {
            const add = Math.min(50, Math.max(0, MAX_SESSION_PULLS - currentTotalPulls));
            session.current.tapes += add;
        } else if (action === 'cashback') {
            session.current.cashback = !session.current.cashback;
        } else if (action === 'reset') {
            session.current = { ...session.original };
        } else {
            return;
        }

        session.revision++;
        await interaction.deferUpdate();
        const payload = buildSimulationPayload(session);
        await interaction.editReply(payload);
    },
};
