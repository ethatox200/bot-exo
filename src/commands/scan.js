import { SlashCommandBuilder, PermissionFlagsBits } from 'discord.js';
import { getCoffres } from '../db.js';
import { parseMessage, recordMessage, unparsedActionLines } from '../parser.js';
import { EPHEMERAL, fmt } from '../utils.js';

export default {
  data: new SlashCommandBuilder()
    .setName('scan')
    .setDescription('Relit les salons des logs : ajoute ce qui manque et vérifie que tout est compris')
    .addIntegerOption(o => o.setName('jours').setDescription('Combien de jours en arrière (défaut : 7)').setMinValue(1).setMaxValue(90)),

  async execute(interaction) {
    // 📦 Tous les salons de logs (coffre principal + autres coffres)
    const coffres = getCoffres(interaction.guildId);
    if (!coffres.length) return interaction.reply({ content: '❌ Définis d\'abord le salon avec `/config salon`.', ...EPHEMERAL });

    const channels = [];
    for (const coffre of coffres) {
      const channel = await interaction.guild.channels.fetch(coffre.id).catch(() => null);
      if (!channel) return interaction.reply({ content: `❌ Salon des logs « ${coffre.name} » introuvable.`, ...EPHEMERAL });
      const perms = channel.permissionsFor(interaction.guild.members.me);
      if (!perms?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory])) {
        return interaction.reply({
          content: `❌ Le bot n'a pas accès à ${channel}. Donne au rôle **MBC** : **Voir le salon** + **Voir les anciens messages**.`,
          ...EPHEMERAL,
        });
      }
      channels.push({ coffre, channel });
    }

    await interaction.deferReply(EPHEMERAL);
    const since = Date.now() - (interaction.options.getInteger('jours') ?? 7) * 86_400_000;

    let read = 0;
    let added = 0;
    let actions = 0;
    const unknown = [];
    const perCoffre = [];
    for (const { coffre, channel } of channels) {
      let before;
      let coffreActions = 0;
      scan: while (true) {
        const batch = await channel.messages.fetch({ limit: 100, before });
        if (!batch.size) break;
        for (const msg of batch.values()) {
          if (msg.createdTimestamp < since) break scan;
          read++;
          const n = parseMessage(msg).length;
          actions += n;
          coffreActions += n;
          added += recordMessage(msg).length;
          unknown.push(...unparsedActionLines(msg));
        }
        before = batch.last().id;
        if (read % 1000 < 100) await interaction.editReply(`⏳ ${fmt(read)} messages lus…`);
      }
      perCoffre.push(`• ${coffre.name} (<#${coffre.id}>) : **${fmt(coffreActions)}** actions`);
    }

    return interaction.editReply([
      `✅ **Vérification terminée** : ${fmt(read)} messages · **${fmt(actions)} actions** lues`,
      ...(channels.length > 1 ? perCoffre : []),
      added ? `➕ **${fmt(added)}** action(s) qui manquaient ont été ajoutées.` : '👍 Aucune action manquante : tout était déjà enregistré.',
      unknown.length
        ? `⚠️ **${unknown.length} ligne(s) au format inconnu, non comptées** :\n${[...new Set(unknown)].slice(0, 10).map(l => `\`${l.slice(0, 120)}\``).join('\n')}`
        : '✅ Toutes les lignes ont été comprises.',
    ].join('\n').slice(0, 2000));
  },
};
