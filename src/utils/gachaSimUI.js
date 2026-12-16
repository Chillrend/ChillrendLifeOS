const crypto = require('node:crypto');
const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');

const SESSION_TTL_MS = 60 * 60 * 1000; // 1 hour ephemeral pull session
const MAX_SESSION_PULLS = 2500;

/**
 * Creates an ephemeral in-memory session store with automatic TTL cleanup.
 */
function createSessionStore(ttlMs = SESSION_TTL_MS) {
    const sessions = new Map();

    function createSession(userId, state) {
        const id = crypto.randomBytes(6).toString('hex');
        const now = Date.now();
        const session = {
            id,
            userId,
            createdAt: now,
            expiresAt: now + ttlMs,
            revision: 0,
            original: { ...state },
            current: { ...state },
            rollStats: { total: 0, wins: 0, losses: 0 },
        };

        const timer = setTimeout(() => {
            sessions.delete(id);
        }, ttlMs);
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

    return { sessions, createSession, getActiveSession };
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
 * Formats one strategy milestone line showing either surplus or pulls + currency needed.
 */
function formatMilestoneGap(label, targetPulls, currentPulls, leftoverCurrency, currencyPerPull, currencyName) {
    const diff = targetPulls - currentPulls;
    if (diff <= 0) {
        const surplus = Math.abs(diff);
        const surplusText = surplus > 0 ? ` (+${surplus.toLocaleString('en-US')} surplus)` : '';
        return `• **${label} (${targetPulls.toLocaleString('en-US')}):** ✅ Covered${surplusText}`;
    }

    const currencyNeeded = Math.max(0, diff * currencyPerPull - leftoverCurrency);
    return `• **${label} (${targetPulls.toLocaleString('en-US')}):** Need **+${diff.toLocaleString('en-US')}** pulls (${currencyNeeded.toLocaleString('en-US')} ${currencyName})`;
}

/**
 * Builds the shared verdict sentence based on simulation odds.
 */
function buildVerdictLine(result, totalPulls) {
    const { successRate, meanLeftoverOnSuccess, hardGuarantee } = result;
    const leftoverRounded = Math.round(meanLeftoverOnSuccess);

    if (totalPulls >= hardGuarantee || result.successCount === result.iterations) {
        return `Locked in — guaranteed even in the absolute worst case (avg ~${leftoverRounded.toLocaleString('en-US')} pulls left over).`;
    }
    if (successRate >= 90) {
        return `Very strong odds — expect ~${leftoverRounded.toLocaleString('en-US')} pulls left over if you hit your target.`;
    }
    if (successRate >= 75) {
        return `Safe zone — solid odds (expect ~${leftoverRounded.toLocaleString('en-US')} leftover on success).`;
    }
    if (successRate >= 50) {
        return 'Coin-flip territory — consider saving up to the Safe (75%) mark before pulling.';
    }
    return 'Risky budget — keep saving unless you are okay settling for a partial target.';
}

/**
 * Builds the interactive button row for an active (or disabled) simulation session.
 */
function buildSessionButtons({ buttonPrefix, session, totalPulls, isUnchanged, disabled = false }) {
    const { id, current } = session;
    const atCap = totalPulls >= MAX_SESSION_PULLS;

    return new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`${buttonPrefix}:roll:${id}`)
            .setLabel('🎲 Roll It!')
            .setStyle(ButtonStyle.Success)
            .setDisabled(disabled),
        new ButtonBuilder()
            .setCustomId(`${buttonPrefix}:add10:${id}`)
            .setLabel('+10 Pulls')
            .setStyle(ButtonStyle.Primary)
            .setDisabled(disabled || atCap),
        new ButtonBuilder()
            .setCustomId(`${buttonPrefix}:add50:${id}`)
            .setLabel('+50 Pulls')
            .setStyle(ButtonStyle.Primary)
            .setDisabled(disabled || atCap),
        new ButtonBuilder()
            .setCustomId(`${buttonPrefix}:cashback:${id}`)
            .setLabel(`Cashback: ${current.cashback ? 'ON' : 'OFF'}`)
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(disabled),
        new ButtonBuilder()
            .setCustomId(`${buttonPrefix}:reset:${id}`)
            .setLabel('↺ Reset')
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(disabled || isUnchanged)
    );
}

/**
 * Builds disabled buttons for an expired message when the session is gone from memory.
 */
function buildExpiredButtons(buttonPrefix, sessionId) {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`${buttonPrefix}:roll:${sessionId}`)
            .setLabel('🎲 Session Expired')
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(true)
    );
}

/**
 * Creates a reusable Discord button interaction handler for gacha simulator sessions.
 */
function createSimComponentHandler({
    buttonPrefix,
    commandName,
    getActiveSession,
    getTotalPulls,
    addPulls,
    buildSimulationPayload,
    runLiveRoll,
    buildLiveRollEmbed,
}) {
    return async function handleComponent(interaction) {
        const parts = interaction.customId.split(':');
        if (parts.length !== 3 || parts[0] !== buttonPrefix) return;

        const [, action, sessionId] = parts;
        const session = getActiveSession(sessionId);

        if (!session) {
            try {
                await interaction.update({ components: [buildExpiredButtons(buttonPrefix, sessionId)] });
                await interaction.followUp({
                    content: `⏳ This pull session has expired (sessions last 1 hour). Run \`/${commandName}\` again to start a fresh session!`,
                    ephemeral: true,
                });
            } catch {
                if (!interaction.replied && !interaction.deferred) {
                    await interaction.reply({
                        content: `⏳ This pull session has expired (sessions last 1 hour). Run \`/${commandName}\` again to start a fresh session!`,
                        ephemeral: true,
                    });
                }
            }
            return;
        }

        // Handle "Roll It!" (runs 1 live trial with current session state — open to anyone in the channel)
        if (action === 'roll') {
            const rollResult = runLiveRoll(session);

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
                content: `⛔ Only the user who ran \`/${commandName}\` can adjust this session. Run \`/${commandName}\` to start your own!`,
                ephemeral: true,
            });
            return;
        }

        const currentTotalPulls = getTotalPulls(session.current);

        if (action === 'add10') {
            const add = Math.min(10, Math.max(0, MAX_SESSION_PULLS - currentTotalPulls));
            addPulls(session.current, add);
        } else if (action === 'add50') {
            const add = Math.min(50, Math.max(0, MAX_SESSION_PULLS - currentTotalPulls));
            addPulls(session.current, add);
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
    };
}

module.exports = {
    SESSION_TTL_MS,
    MAX_SESSION_PULLS,
    createSessionStore,
    formatSuccessRate,
    buildProgressBar,
    getEmbedColor,
    formatMilestoneGap,
    buildVerdictLine,
    buildSessionButtons,
    buildExpiredButtons,
    createSimComponentHandler,
};
