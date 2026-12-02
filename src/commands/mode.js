import { SlashCommandBuilder } from 'discord.js';
import { getSettings, setSetting } from '../db.js';
import { buildModeEmbed, updateModeMessage } from '../mode.js';
import { EPHEMERAL, resolvePostChannel } from '../utils.js';
import { TEXT_CHANNELS } from './tableau.js';

export default {
  data: new SlashCommandBuilder()
    .setName('mode')
    .setDescription('Statut du groupe : 🟢 mode vente ou 🔴 mode réappro (ventes interdites)')
    .addSubcommand(sc => sc.setName('salon').setDescription('Poste le statut dans un salon (mis à jour tout seul)')
      .addChannelOption(o => o.setName('salon').setDescription('Salon (défaut : ici)').addChannelTypes(...TEXT_CHANNELS))
      .addStringOption(o => o.setName('id').setDescription('…ou l\'identifiant du salon')))
    .addSubcommand(sc => sc.setName('voir').setDescription('Affiche le statut actuel (visible par toi seul)'))
    .addSubcommand(sc => sc.setName('duree').setDescription('Combien de temps quelqu\'un reste « en vente » après avoir pris de la drogue')
      .addIntegerOption(o => o.setName('heures').setDescription('Heures (défaut 3)').setRequired(true).setMinValue(1).setMaxValue(24))),

  async execute(interaction) {
    const gid = interaction.guildId;
    const sub = interaction.options.getSubcommand();

    if (sub === 'voir') return interaction.reply({ embeds: [buildModeEmbed(gid)], ...EPHEMERAL });

    if (sub === 'duree') {
      const hours = interaction.options.getInteger('heures');
      setSetting(gid, 'mode_sale_hours', hours);
      await updateModeMessage(interaction.client, gid).catch(() => {});
      return interaction.reply({ content: `✅ Un membre reste **🛒 en vente** pendant **${hours} h** après avoir pris de la drogue (sauf s'il la rend avant).`, ...EPHEMERAL });
    }

    const here = !interaction.options.getChannel('salon') && !interaction.options.getString('id');
    const channel = here ? interaction.channel : await resolvePostChannel(interaction);
    if (!channel) return;
    const old = getSettings(gid).mode_message;
    const message = await channel.send({ embeds: [buildModeEmbed(gid)] });
    setSetting(gid, 'mode_message', { channelId: channel.id, messageId: message.id });
    // L'ancien message n'est plus suivi : on le supprime s'il existe encore
    if (old && old.messageId !== message.id) {
      const oldCh = await interaction.client.channels.fetch(old.channelId).catch(() => null);
      await oldCh?.messages.delete(old.messageId).catch(() => {});
    }
    return interaction.reply({
      content: `✅ Statut posté dans ${channel}. Il passe tout seul en **🔴 mode réappro** dès qu'une réappro est détectée (300 en 15 min) ou lancée avec \`/reappro lancer\`, puis revient en **🟢 mode vente** quand elle se termine.`,
      ...EPHEMERAL,
    });
  },
};
