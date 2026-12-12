import { SlashCommandBuilder } from 'discord.js';
import { getSettings, searchPlayers, setSetting } from '../db.js';
import { buildModeEmbed, setPlayerMode, updateModeMessage } from '../mode.js';
import { EPHEMERAL, resolvePostChannel, time } from '../utils.js';
import { TEXT_CHANNELS } from './tableau.js';

export default {
  data: new SlashCommandBuilder()
    .setName('mode')
    .setDescription('Statut du groupe : 🟢 mode vente ou 🔴 mode réappro (ventes interdites)')
    .addSubcommand(sc => sc.setName('salon').setDescription('Poste le statut dans un salon (mis à jour tout seul)')
      .addChannelOption(o => o.setName('salon').setDescription('Salon (défaut : ici)').addChannelTypes(...TEXT_CHANNELS))
      .addStringOption(o => o.setName('id').setDescription('…ou l\'identifiant du salon')))
    .addSubcommand(sc => sc.setName('joueur').setDescription('Passe un membre en mode réappro ou en mode vente')
      .addStringOption(o => o.setName('nom').setDescription('Nom RP').setRequired(true).setAutocomplete(true))
      .addStringOption(o => o.setName('statut').setDescription('Nouveau mode').setRequired(true).addChoices(
        { name: '📦 Réappro (ses dépôts de drogue ne comptent pas dans les ventes)', value: 'reappro' },
        { name: '🛒 Vente (fin de sa réappro)', value: 'vente' }))
      .addIntegerOption(o => o.setName('duree').setDescription('Durée de la réappro en minutes (30 max)').setMinValue(5).setMaxValue(30)))
    .addSubcommand(sc => sc.setName('pings').setDescription('Salon où envoyer les pings de changement de mode (jamais dans le salon du statut)')
      .addChannelOption(o => o.setName('salon').setDescription('Salon (défaut : salon des alertes)').addChannelTypes(...TEXT_CHANNELS))
      .addStringOption(o => o.setName('id').setDescription('…ou l\'identifiant du salon')))
    .addSubcommand(sc => sc.setName('voir').setDescription('Affiche le statut actuel (visible par toi seul)'))
    .addSubcommand(sc => sc.setName('duree').setDescription('Combien de temps quelqu\'un reste « en vente » après avoir pris de la drogue')
      .addIntegerOption(o => o.setName('heures').setDescription('Heures (défaut 3)').setRequired(true).setMinValue(1).setMaxValue(24))),

  async autocomplete(interaction) {
    await interaction.respond(searchPlayers(interaction.guildId, interaction.options.getFocused()).map(n => ({ name: n, value: n })));
  },

  async execute(interaction) {
    const gid = interaction.guildId;
    const sub = interaction.options.getSubcommand();

    if (sub === 'voir') return interaction.reply({ embeds: [buildModeEmbed(gid, Date.now(), interaction.guild)], ...EPHEMERAL });

    if (sub === 'joueur') {
      const name = interaction.options.getString('nom').trim();
      if (interaction.options.getString('statut') === 'reappro') {
        const minutes = interaction.options.getInteger('duree') ?? 30;
        const { id, end } = setPlayerMode(gid, name, 'reappro', interaction.user.id, minutes);
        await updateModeMessage(interaction.client, gid).catch(() => {});
        return interaction.reply({ content: `📦 **${name}** passe en **mode réappro** jusqu'à ${time(end, 't')} (réappro #${id}).
Ses dépôts de drogue pendant ce temps comptent en **réappro** (pas dans ses ventes).` });
      }
      const { ended } = setPlayerMode(gid, name, 'vente', interaction.user.id);
      await updateModeMessage(interaction.client, gid).catch(() => {});
      return interaction.reply({ content: ended
        ? `🛒 **${name}** repasse en **mode vente** : ses prochains dépôts comptent de nouveau normalement.`
        : `ℹ️ **${name}** n'avait pas de réappro déclarée en cours.
-# Une réappro détectée toute seule (300 en 15 min) se termine avec \`/reappro terminer\`.`, ...(ended ? {} : EPHEMERAL) });
    }

    if (sub === 'pings') {
      const useDefault = !interaction.options.getChannel('salon') && !interaction.options.getString('id');
      const ch = useDefault ? null : await resolvePostChannel(interaction); // salon OU id
      if (!useDefault && !ch) return;
      if (ch && ch.id === getSettings(gid).mode_message?.channelId) {
        return interaction.reply({ content: '❌ Pas dans le salon du statut : il doit rester propre. Choisis un autre salon.', ...EPHEMERAL });
      }
      setSetting(gid, 'mode_ping_channel', ch?.id ?? null);
      return interaction.reply({ content: ch ? `✅ Les pings de changement de mode iront dans ${ch}.` : '✅ Les pings de changement de mode iront dans le **salon des alertes**.', ...EPHEMERAL });
    }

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
    const message = await channel.send({ embeds: [buildModeEmbed(gid, Date.now(), interaction.guild)] });
    setSetting(gid, 'mode_message', { channelId: channel.id, messageId: message.id });
    // L'ancien message n'est plus suivi : on le supprime s'il existe encore
    if (old && old.messageId !== message.id) {
      const oldCh = await interaction.client.channels.fetch(old.channelId).catch(() => null);
      await oldCh?.messages.delete(old.messageId).catch(() => {});
    }
    return interaction.reply({
      content: `✅ Statut posté dans ${channel}. Le salon reste propre : tout autre message y est supprimé, et les pings vont dans le salon des alertes (\`/mode pings\` pour changer). Il passe tout seul en **🔴 mode réappro** dès qu'une réappro est détectée (300 en 15 min) ou lancée avec \`/reappro lancer\`, puis revient en **🟢 mode vente** quand elle se termine.`,
      ...EPHEMERAL,
    });
  },
};
