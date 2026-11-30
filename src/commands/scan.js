import { SlashCommandBuilder, PermissionFlagsBits } from 'discord.js';
import { getSettings } from '../db.js';
import { parseMessage, recordMessage, unparsedActionLines } from '../parser.js';
import { EPHEMERAL, fmt } from '../utils.js';

export default {
  data: new SlashCommandBuilder()
    .setName('scan')
    .setDescription('Relit le salon des logs : ajoute ce qui manque et vérifie que tout est compris')
    .addIntegerOption(o => o.setName('jours').setDescription('Combien de jours en arrière (défaut : 7)').setMinValue(1).setMaxValue(90)),

  async execute(interaction) {
    const s = getSettings(interaction.guildId);
    if (!s.log_channel) return interaction.reply({ content: '❌ Définis d\'abord le salon avec `/config salon`.', ...EPHEMERAL });

    const channel = await interaction.guild.channels.fetch(s.log_channel).catch(() => null);
    if (!channel) return interaction.reply({ content: '❌ Salon des logs introuvable.', ...EPHEMERAL });

    const perms = channel.permissionsFor(interaction.guild.members.me);
    if (!perms?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory])) {
      return interaction.reply({
        content: `❌ Le bot n'a pas accès à ${channel}. Donne au rôle **MBC** : **Voir le salon** + **Voir les anciens messages**.`,
        ...EPHEMERAL,
      });
    }

    await interaction.deferReply(EPHEMERAL);
    const since = Date.now() - (interaction.options.getInteger('jours') ?? 7) * 86_400_000;

    let before;
    let read = 0;
    let added = 0;
    let actions = 0;
    const unknown = [];
    scan: while (true) {
      const batch = await channel.messages.fetch({ limit: 100, before });
      if (!batch.size) break;
      for (const msg of batch.values()) {
        if (msg.createdTimestamp < since) break scan;
        read++;
        actions += parseMessage(msg).length;
        added += recordMessage(msg).length;
        unknown.push(...unparsedActionLines(msg));
      }
      before = batch.last().id;
      if (read % 1000 < 100) await interaction.editReply(`⏳ ${fmt(read)} messages lus…`);
    }

    return interaction.editReply([
      `✅ **Vérification terminée** : ${fmt(read)} messages · **${fmt(actions)} actions** lues`,
      added ? `➕ **${fmt(added)}** action(s) qui manquaient ont été ajoutées.` : '👍 Aucune action manquante : tout était déjà enregistré.',
      unknown.length
        ? `⚠️ **${unknown.length} ligne(s) au format inconnu, non comptées** :\n${[...new Set(unknown)].slice(0, 10).map(l => `\`${l.slice(0, 120)}\``).join('\n')}`
        : '✅ Toutes les lignes ont été comprises.',
    ].join('\n').slice(0, 2000));
  },
};
