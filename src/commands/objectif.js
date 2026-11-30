import { SlashCommandBuilder } from 'discord.js';
import { getSettings, setSetting } from '../db.js';
import { computeStats } from '../stats.js';
import { goalLines } from '../goals.js';
import { EPHEMERAL } from '../utils.js';

export default {
  data: new SlashCommandBuilder()
    .setName('objectif')
    .setDescription('Objectifs de la semaine (barre de progression dans le tableau)')
    .addSubcommand(sc => sc.setName('ventes').setDescription('Objectif de drogues vendues par semaine')
      .addIntegerOption(o => o.setName('quantite').setDescription('Ex : 2000 (0 = retirer)').setRequired(true).setMinValue(0)))
    .addSubcommand(sc => sc.setName('argent').setDescription('Objectif d\'argent sale ramené par semaine')
      .addIntegerOption(o => o.setName('montant').setDescription('Ex : 500000 (0 = retirer)').setRequired(true).setMinValue(0)))
    .addSubcommand(sc => sc.setName('voir').setDescription('Progression actuelle')),

  async execute(interaction) {
    const gid = interaction.guildId;
    const sub = interaction.options.getSubcommand();
    const goals = { ...(getSettings(gid).goals ?? {}) };
    if (sub === 'ventes') goals.sales = interaction.options.getInteger('quantite') || null;
    if (sub === 'argent') goals.money = interaction.options.getInteger('montant') || null;
    if (sub !== 'voir') setSetting(gid, 'goals', goals);

    const { players } = computeStats(gid);
    const lines = goalLines(gid, {
      sold: players.reduce((s, p) => s + p.totalSold, 0),
      cash: players.reduce((s, p) => s + p.cashIn, 0),
    });
    return interaction.reply({
      content: lines.length ? `🎯 **Objectifs de la semaine**\n${lines.join('\n')}` : '🎯 Aucun objectif. Utilise `/objectif ventes` ou `/objectif argent`.',
      ...EPHEMERAL,
    });
  },
};
