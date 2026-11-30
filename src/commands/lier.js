import { SlashCommandBuilder } from 'discord.js';
import { getLinks, removeLink, searchPlayers, setLink } from '../db.js';
import { EPHEMERAL } from '../utils.js';

export default {
  data: new SlashCommandBuilder()
    .setName('lier')
    .setDescription('Lie un nom RP (des logs du coffre) à un compte Discord')
    .addSubcommand(sc => sc
      .setName('ajouter')
      .setDescription('Lie un nom RP à un membre Discord')
      .addStringOption(o => o.setName('nom').setDescription('Nom RP tel que dans les logs').setRequired(true).setAutocomplete(true))
      .addUserOption(o => o.setName('membre').setDescription('Compte Discord').setRequired(true)))
    .addSubcommand(sc => sc
      .setName('retirer')
      .setDescription('Supprime le lien d\'un nom RP')
      .addStringOption(o => o.setName('nom').setDescription('Nom RP').setRequired(true).setAutocomplete(true)))
    .addSubcommand(sc => sc.setName('liste').setDescription('Liste des noms RP liés')),

  async autocomplete(interaction) {
    const q = interaction.options.getFocused();
    await interaction.respond(searchPlayers(interaction.guildId, q).map(n => ({ name: n, value: n })));
  },

  async execute(interaction) {
    const gid = interaction.guildId;
    const sub = interaction.options.getSubcommand();

    if (sub === 'ajouter') {
      const name = interaction.options.getString('nom').trim();
      const user = interaction.options.getUser('membre');
      setLink(gid, name, user.id);
      return interaction.reply({ content: `🔗 **${name}** ↔ <@${user.id}>`, allowedMentions: { parse: [] }, ...EPHEMERAL });
    }
    if (sub === 'retirer') {
      const name = interaction.options.getString('nom').trim();
      return interaction.reply({ content: removeLink(gid, name) ? `🔗 Lien de **${name}** supprimé.` : `❌ **${name}** n'est lié à personne.`, ...EPHEMERAL });
    }

    // Noms RP vus dans les logs mais pas encore liés
    const links = getLinks(gid);
    const unlinked = searchPlayers(gid, '').filter(n => !links.has(n.toLowerCase()));
    const lines = [...links].map(([name, id]) => `🔗 **${name}** ↔ <@${id}>`);
    return interaction.reply({
      content: [
        `**Noms RP liés (${links.size})**`,
        ...(lines.length ? lines : ['*aucun*']),
        unlinked.length ? `\n**Pas encore liés :** ${unlinked.map(n => `\`${n}\``).join(', ')}` : '',
      ].join('\n').slice(0, 2000),
      allowedMentions: { parse: [] },
      ...EPHEMERAL,
    });
  },
};
