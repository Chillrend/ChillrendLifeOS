require('dotenv').config();
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { Client, Collection, GatewayIntentBits, EmbedBuilder } = require('discord.js');
const express = require('express');
const crypto = require('crypto');
const actualService = require('./services/actualService');
const db = require('./db/database');
const timesheetRoutes = require('./routes/timesheet');
const vncDisplayService = require('./services/vncDisplayService');

// --- Configuration ---
const PORT = process.env.PORT || 3000;
const app = express();
app.set('trust proxy', 1);
const server = http.createServer(app);
const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent] });
const isDev = process.env.NODE_ENV === 'development';

// Setup Express view engine and parser middleware
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, '../views'));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

client.commands = new Collection();
const foldersPath = path.join(__dirname, 'commands');
const commandFolders = fs.readdirSync(foldersPath);

for (const folder of commandFolders) {
    const commandsPath = path.join(foldersPath, folder);
    const commandFiles = fs.readdirSync(commandsPath).filter(file => file.endsWith('.js'));
    for (const file of commandFiles) {
        const filePath = path.join(commandsPath, file);
        const command = require(filePath);
        if ('data' in command && 'execute' in command) {
            client.commands.set(command.data.name, command);
        } else {
            console.log(`[WARNING] The command at ${filePath} is missing a required "data" or "execute" property.`);
        }
    }
}

// Helper to generate secure validation tokens
const generateToken = (id) => {
  return crypto
    .createHmac('sha256', process.env.DISCORD_CLIENT_SECRET || 'fallback_secret')
    .update(id)
    .digest('hex');
};

// --- Security Helpers ---
const isOwner = (interaction) => {
    return interaction.user.id === process.env.OWNER_ID;
};

const isPublicCommand = (command) => {
    return command?.access === 'public';
};

// Public interactive button prefixes mapped to their owning command
const PUBLIC_COMPONENT_ROUTES = [
    { prefix: 'zzz_sim:', commandName: 'zzz-sim' },
    { prefix: 'genshin_sim:', commandName: 'genshin-sim' },
];

// --- Discord Events ---
client.once('ready', () => {
    console.log(`Logged in as ${client.user.tag}`);
    // Initialize the automated task cron job scheduler
    require('./jobs/scheduler')(client);
});

client.on('interactionCreate', async interaction => {
    // 1. Handle Slash Commands & Autocomplete (per-command access control)
    if (interaction.isChatInputCommand() || interaction.isAutocomplete()) {
        let commandName = interaction.commandName;
        if (isDev && commandName.startsWith('dev-')) commandName = commandName.slice(4);

        const command = client.commands.get(commandName);
        if (!command) return;

        if (!isPublicCommand(command)) {
            if (!isOwner(interaction)) {
                if (interaction.isRepliable()) {
                    return interaction.reply({ content: '⛔ Private command. Access denied.', ephemeral: true });
                }
                return;
            }

            if (!isDev && interaction.inGuild()) {
                if (interaction.isRepliable()) {
                    return interaction.reply({ content: '⛔ This private command is only available in DMs.', ephemeral: true });
                }
                return;
            }
        }

        try {
            if (interaction.isAutocomplete()) await command.autocomplete(interaction);
            else await command.execute(interaction);
        } catch (error) {
            console.error(error);
            if (interaction.isRepliable()) {
                const msg = { content: 'Error executing command!', ephemeral: true };
                interaction.replied || interaction.deferred ? await interaction.followUp(msg) : await interaction.reply(msg);
            }
        }
        return;
    }

    // 2. Handle Public Simulator Interactive Buttons (open to guild members; mutation actions check session.userId)
    if (interaction.isButton()) {
        const publicRoute = PUBLIC_COMPONENT_ROUTES.find(r => interaction.customId.startsWith(r.prefix));
        if (publicRoute) {
            const command = client.commands.get(publicRoute.commandName);
            if (!command) return;

            try {
                await command.handleComponent(interaction);
            } catch (error) {
                console.error(`${publicRoute.commandName} Component Error:`, error);
            }
            return;
        }
    }

    // 3. All remaining interactive components (Finance approvals, Quick Action dashboard, etc.) are strictly owner-only
    if (!isOwner(interaction)) {
        if (interaction.isRepliable()) {
            return interaction.reply({ content: '⛔ Private bot action. Access denied.', ephemeral: true });
        }
        return;
    }

    // 4. Handle Transaction Action Buttons (Accept, Deny, Modify)
    if (interaction.isButton() && interaction.customId.startsWith('tx_')) {
        const parts = interaction.customId.split('_');
        const action = parts[1]; // accept, deny, modify
        const txnId = parts.slice(2).join('_');

        const txn = db.getTransaction(txnId);
        if (!txn) {
            return interaction.reply({ content: '❌ Transaction not found.', ephemeral: true });
        }

        if (txn.status !== 'pending') {
            return interaction.reply({ content: `⚠️ This transaction has already been processed (Status: ${txn.status}).`, ephemeral: true });
        }

        if (action === 'accept') {
            await interaction.deferUpdate();
            try {
                // Log to Actual Budget using our flexible centralized helper
                await actualService.init();
                await actualService.createActualTransaction(txn.payload);

                db.updateTransactionStatus(txnId, 'accepted');

                const embed = EmbedBuilder.from(interaction.message.embeds[0])
                    .setColor(0x00FF00) // Green
                    .setTitle('✅ Transaction Accepted & Logged')
                    .setDescription('This transaction has been approved and logged to Actual Budget.');

                await interaction.editReply({ embeds: [embed], components: [] });

            } catch (error) {
                console.error('Accept Error:', error);
                await interaction.followUp({ content: `❌ Error logging transaction: ${error.message}`, ephemeral: true });
            } finally {
                await actualService.shutdown();
            }

        } else if (action === 'deny') {
            await interaction.deferUpdate();
            db.updateTransactionStatus(txnId, 'denied');

            const embed = EmbedBuilder.from(interaction.message.embeds[0])
                .setColor(0xFF0000) // Red
                .setTitle('❌ Transaction Denied')
                .setDescription('This transaction was denied and logged internally in the database.');

            await interaction.editReply({ embeds: [embed], components: [] });

        } else if (action === 'modify') {
            const token = generateToken(txnId);
            const url = `${process.env.APP_BASE_URL || 'http://localhost:3000'}/finance/modify?id=${txnId}&token=${token}`;

            await interaction.reply({
                content: `✏️ Click the link below to modify this transaction in your browser:\n[Modify Transaction](${url})`,
                ephemeral: true
            });
        }
        return;
    }

    // 5. Handle dashboard components (Quick Action, select menu & buttons)
    if (interaction.isButton() || interaction.isStringSelectMenu()) {
        // Exclude buttons managed by local awaitMessageComponent flows
        if (interaction.customId === 'answer_grill_question') return;
        
        const command = client.commands.get('quick-action');
        if (!command) return;

        try {
            await command.handleComponent(interaction);
        } catch (error) {
            console.error('Component Error:', error);
        }
    }
});

client.on('error', (error) => {
    console.error('Discord client encountered an error:', error.message);
});

// --- Register Express Routes ---
app.use('/', require('./routes/finance')(client));
app.use('/', timesheetRoutes.router);

// Attach authenticated WebSocket proxy for live noVNC timesheet sessions
timesheetRoutes.attachWebSocketProxy(server);

server.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});

client.login(process.env.DISCORD_TOKEN);

// --- Fatal Error Handling (clean up child Xvfb/VNC processes & exit for Docker restart) ---
let isShuttingDown = false;
async function handleFatalError(label, error) {
    console.error(`[Fatal] ${label}:`, error);
    if (isShuttingDown) return;
    isShuttingDown = true;

    try {
        await Promise.race([
            vncDisplayService.stopAll().catch(() => {}),
            new Promise(resolve => setTimeout(resolve, 3000))
        ]);
    } finally {
        process.exit(1);
    }
}

process.on('unhandledRejection', (reason) => {
    handleFatalError('Unhandled Rejection', reason);
});

process.on('uncaughtException', (error) => {
    handleFatalError('Uncaught Exception', error);
});
