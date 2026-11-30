import { SlashCommandBuilder, PermissionFlagsBits } from 'discord.js';
import { buildReport } from '../report.js';
import { sendPages } from '../utils.js';

export default {
  data: new SlashCommandBuilder()
    .setName('bilan')
    .setDescription('Bilan détaillé de la période en cours (ventes, salaires, argent sale)'),

  async execute(interaction) {
    await interaction.deferReply();
    return sendPages(interaction, buildReport(interaction.guildId, '📊 Bilan en cours'));
  },
};
