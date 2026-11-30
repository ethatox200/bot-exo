import { SlashCommandBuilder, PermissionFlagsBits } from 'discord.js';
import { getSettings, setSetting } from '../db.js';
import { savePeriod } from '../weekly.js';
import { buildReport } from '../report.js';
import { sendPages } from '../utils.js';

export default {
  data: new SlashCommandBuilder()
    .setName('nouvelle-periode')
    .setDescription('Clôture la période : affiche le bilan final puis remet les compteurs à zéro'),

  async execute(interaction) {
    await interaction.deferReply();
    const now = Date.now();
    const report = buildReport(interaction.guildId, '🧾 Bilan final (clôture manuelle)', { until: now });
    savePeriod(interaction.guildId, getSettings(interaction.guildId).period_start, now);
    setSetting(interaction.guildId, 'period_start', now);
    await sendPages(interaction, report);
    await interaction.followUp('🔄 Nouvelle période démarrée, les compteurs repartent à zéro (l\'historique est conservé).');
  },
};
