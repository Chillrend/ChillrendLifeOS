const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const { runSimulation } = require('../../services/zzzSimulator');

const POLYCHROMES_PER_PULL = 160;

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

module.exports = {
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
            const polychromePulls = Math.floor(polychromes / POLYCHROMES_PER_PULL);
            const totalPulls = tapes + polychromePulls;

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
            ];

            const agentStatus = agentGuaranteed ? 'Guaranteed' : '50/50';
            const wengineStatus = wengineGuaranteed ? 'Guaranteed' : '75/25';
            const footerText = [
                `Agent Pity: ${agentPity} (${agentStatus})`,
                `W-Engine Pity: ${wenginePity} (${wengineStatus})`,
                `Cashback: ${cashback ? 'ON' : 'OFF'}`,
                `${result.iterations.toLocaleString('en-US')} sims`,
            ].join(' • ');

            const embed = new EmbedBuilder()
                .setTitle(`🎰 ZZZ Gacha Simulation — ${targetLabel}`)
                .setColor(getEmbedColor(result.successRate))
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
                    }
                )
                .setFooter({ text: footerText });

            await interaction.editReply({ embeds: [embed] });
        } catch (error) {
            console.error('ZZZ Sim Command Error:', error);
            await interaction.editReply({ content: `❌ Simulation failed: ${error.message}` });
        }
    },
};
