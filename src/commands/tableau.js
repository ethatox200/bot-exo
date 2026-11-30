import { SlashCommandBuilder, PermissionFlagsBits, ChannelType } from 'discord.js';
import { setSetting } from '../db.js';
import { dashboardEmbeds } from '../dashboard.js';
import { EPHEMERAL, resolvePostChannel } from '../utils.js';

export const TEXT_CHANNELS = [
  ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildVoice,
  ChannelType.PublicThread, ChannelType.PrivateThread, ChannelType.AnnouncementThread,
];

export default {
  data: new SlashCommandBuilder()
    .setName('tableau')
    .setDescription('Poste le tableau des ventes/salaires, mis à jour automatiquement')
    .addChannelOption(o => o.setName('salon').setDescription('Salon où afficher le tableau').addChannelTypes(...TEXT_CHANNELS))
    .addStringOption(o => o.setName('id').setDescription('…ou l\'identifiant du salon (clic droit → Copier l\'identifiant)')),

  async execute(interaction) {
    const channel = await resolvePostChannel(interaction);
    if (!channel) return;

    const message = await channel.send({ embeds: dashboardEmbeds(interaction.guildId) });
    setSetting(interaction.guildId, 'dashboard', { channelId: channel.id, messageId: message.id });
    return interaction.reply({
      content: `✅ Tableau posté dans ${channel}. Il se mettra à jour à chaque nouveau log.\n*(Astuce : épingle le message. Pour le déplacer, relance \`/tableau\` ailleurs.)*`,
      ...EPHEMERAL,
    });
  },
};
