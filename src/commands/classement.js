import { SlashCommandBuilder } from 'discord.js';
import { getSettings, searchPlayers, setSetting } from '../db.js';
import { logAction } from '../audit.js';
import { EPHEMERAL } from '../utils.js';

/**
 * 🚫 Retirer un joueur du classement (tableau, bilan, récaps, salaires).
 * Ses logs restent enregistrés et le stock du coffre ne change pas : on peut le remettre à tout moment.
 */
export default {
  data: new SlashCommandBuilder()
    .setName('classement')
    .setDescription('Retire / remet un joueur dans le classement (tableau, bilan, salaires)')
    .addSubcommand(sc => sc.setName('retirer').setDescription('Retire un joueur du classement (ex : a quitté le groupe, compte test)')
      .addStringOption(o => o.setName('joueur').setDescription('Nom RP').setRequired(true).setAutocomplete(true)))
    .addSubcommand(sc => sc.setName('remettre').setDescription('Remet un joueur dans le classement')
      .addStringOption(o => o.setName('joueur').setDescription('Nom RP').setRequired(true).setAutocomplete(true)))
    .addSubcommand(sc => sc.setName('liste').setDescription('Joueurs retirés du classement')),

  async autocomplete(interaction) {
    const sub = interaction.options.getSubcommand();
    const q = interaction.options.getFocused().toLowerCase();
    const list = sub === 'remettre'
      ? (getSettings(interaction.guildId).hidden_players ?? []).filter(n => n.toLowerCase().includes(q))
      : searchPlayers(interaction.guildId, q);
    await interaction.respond(list.slice(0, 25).map(n => ({ name: n.slice(0, 100), value: n.slice(0, 100) })));
  },

  async execute(interaction) {
    const gid = interaction.guildId;
    const sub = interaction.options.getSubcommand();
    const hidden = getSettings(gid).hidden_players ?? [];

    if (sub === 'liste') {
      return interaction.reply({
        content: hidden.length ? `🚫 **Retirés du classement** :\n${hidden.map(n => `• ${n}`).join('\n')}`.slice(0, 2000) : 'Personne n\'est retiré du classement.',
        allowedMentions: { parse: [] },
        ...EPHEMERAL,
      });
    }

    const input = interaction.options.getString('joueur').trim();
    const exists = (n) => n.toLowerCase() === input.toLowerCase();

    if (sub === 'retirer') {
      if (hidden.some(exists)) return interaction.reply({ content: `**${input}** est déjà retiré du classement.`, ...EPHEMERAL });
      const name = searchPlayers(gid, input).find(exists) ?? input;
      setSetting(gid, 'hidden_players', [...hidden, name]);
      logAction(interaction.client, gid, interaction.user, `a retiré **${name}** du classement`, 0xe74c3c).catch(() => {});
      return interaction.reply({
        content: `🚫 **${name}** est retiré du classement (tableau, bilan, récaps, salaires).\n-# Ses logs restent enregistrés. Pour le remettre : \`/classement remettre joueur:${name}\``,
        allowedMentions: { parse: [] },
      });
    }

    if (!hidden.some(exists)) return interaction.reply({ content: `**${input}** n'est pas retiré du classement.`, ...EPHEMERAL });
    setSetting(gid, 'hidden_players', hidden.filter(n => !exists(n)));
    logAction(interaction.client, gid, interaction.user, `a remis **${input}** dans le classement`, 0x2ecc71).catch(() => {});
    return interaction.reply({ content: `✅ **${input}** est de nouveau dans le classement.`, allowedMentions: { parse: [] } });
  },
};
