require('dotenv').config();
const {
    REST,
    Routes,
    ApplicationIntegrationType,
    InteractionContextType,
} = require('discord.js');
const fs = require('node:fs');
const path = require('node:path');

const isDev = process.env.NODE_ENV === 'development';
const isGuild = process.argv.includes('--guild');
const isClear = process.argv.includes('--clear');

const commands = [];
const summary = { public: [], private: [] };

const foldersPath = path.join(__dirname, 'commands');
const commandFolders = fs.readdirSync(foldersPath);

for (const folder of commandFolders) {
    const commandsPath = path.join(foldersPath, folder);
    const commandFiles = fs.readdirSync(commandsPath).filter(file => file.endsWith('.js'));

    for (const file of commandFiles) {
        const filePath = path.join(commandsPath, file);
        const command = require(filePath);
        if ('data' in command && 'execute' in command) {
            const isPublic = command.access === 'public';

            // In production --guild deploys, only push public commands to the guild
            if (isGuild && !isDev && !isPublic) {
                continue;
            }

            const commandData = command.data.toJSON();

            if (isGuild) {
                // Guild-scoped commands do not accept global integration_types / contexts
                delete commandData.integration_types;
                delete commandData.contexts;

                if (isDev) {
                    commandData.name = `dev-${commandData.name}`;
                }
            } else if (isPublic) {
                // Public commands: visible in guilds (GuildInstall) and DMs (UserInstall / BotDM)
                commandData.integration_types = [
                    ApplicationIntegrationType.GuildInstall,
                    ApplicationIntegrationType.UserInstall,
                ];
                commandData.contexts = [
                    InteractionContextType.Guild,
                    InteractionContextType.BotDM,
                ];
            } else {
                // Private DM commands: UserInstall + BotDM ONLY.
                // Combined with "Public Bot = OFF", only the owner who user-installed the app sees these in DMs.
                commandData.integration_types = [
                    ApplicationIntegrationType.UserInstall,
                ];
                commandData.contexts = [
                    InteractionContextType.BotDM,
                ];
            }

            commands.push(commandData);
            (isPublic ? summary.public : summary.private).push(`/${commandData.name}`);
        } else {
            console.log(`[WARNING] The command at ${filePath} is missing a required "data" or "execute" property.`);
        }
    }
}

const rest = new REST().setToken(process.env.DISCORD_TOKEN);

(async () => {
    try {
        const route = isGuild
            ? Routes.applicationGuildCommands(process.env.DISCORD_CLIENT_ID, process.env.DISCORD_GUILD_ID)
            : Routes.applicationCommands(process.env.DISCORD_CLIENT_ID);

        if (isClear) {
            console.log(`Clearing ${isGuild ? 'guild' : 'global'} application (/) commands.`);
            await rest.put(route, { body: [] });
            console.log('Successfully cleared application (/) commands.');
        } else {
            console.log(`Started refreshing ${commands.length} ${isGuild ? 'guild' : 'global'} application (/) commands.`);
            console.log(`  Public (${summary.public.length}):  ${summary.public.join(', ') || 'none'}`);
            console.log(`  Private (${summary.private.length}): ${summary.private.join(', ') || 'none'}`);

            const data = await rest.put(route, { body: commands });
            console.log(`Successfully reloaded ${data.length} application (/) commands.`);
        }
    } catch (error) {
        console.error(error);
    }
})();
