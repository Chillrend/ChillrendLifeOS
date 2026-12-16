const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const fs = require('node:fs');
const path = require('node:path');

module.exports = {
    access: 'public',
    data: new SlashCommandBuilder()
        .setName('command')
        .setDescription('Lists available commands.'),
    async execute(interaction) {
        const isOwner = interaction.user.id === process.env.OWNER_ID;
        const showPrivate = isOwner && !interaction.inGuild();

        const embed = new EmbedBuilder()
            .setTitle(showPrivate ? 'Available Commands (All)' : 'Available Commands')
            .setColor('#0099ff');

        const foldersPath = path.join(__dirname, '..');
        const commandFolders = fs.readdirSync(foldersPath);

        for (const folder of commandFolders) {
            const commandsPath = path.join(foldersPath, folder);
            const commandFiles = fs.readdirSync(commandsPath).filter(file => file.endsWith('.js'));

            const visibleCommands = [];
            for (const file of commandFiles) {
                const command = require(path.join(commandsPath, file));
                if (!command?.data) continue;
                const isPublic = command.access === 'public';
                if (!showPrivate && !isPublic) continue;

                const scopeTag = showPrivate && !isPublic ? ' *(DM only)*' : '';
                visibleCommands.push(`\`/${command.data.name}\` - ${command.data.description}${scopeTag}`);
            }

            if (visibleCommands.length > 0) {
                embed.addFields({
                    name: folder.charAt(0).toUpperCase() + folder.slice(1),
                    value: visibleCommands.join('\n'),
                });
            }
        }

        await interaction.reply({ embeds: [embed] });
    },
};
