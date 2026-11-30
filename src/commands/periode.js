import { SlashCommandBuilder } from 'discord.js';
import { getSettings, setSetting } from '../db.js';
import { savePeriod } from '../weekly.js';
import { buildReport } from '../report.js';
import { buildLeaderboard } from '../goals.js';
import { buildStockEmbed } from '../stock.js';
import { EPHEMERAL, sendPages } from '../utils.js';

export default {
  data: new SlashCommandBuilder()
    .setName('nouvelle-periode')
    .setDescription('Clôture la période : bilan final dans le salon des récaps, puis remise à zéro'),

  async execute(interaction) {
    const gid = interaction.guildId;
    const s = getSettings(gid);
    await interaction.deferReply(EPHEMERAL);
    const now = Date.now();
    const report = buildReport(gid, '🧾 Bilan final (clôture manuelle)', { until: now });
    const leaderboard = buildLeaderboard(gid, { since: s.period_start, until: now });
    const stockEmbed = buildStockEmbed(gid).setTitle('📦 Stock du coffre en fin de période');
    savePeriod(gid, s.period_start, now);
    setSetting(gid, 'period_start', now);

    // Récap dans le salon des récaps (sinon : ici)
    const channel = s.recap_channel ? await interaction.client.channels.fetch(s.recap_channel).catch(() => null) : null;
    if (!channel) {
      await sendPages(interaction, report);
      return interaction.followUp({ content: '🔄 Nouvelle période démarrée.\n-# Aucun salon de récap configuré (`/config recap`) : bilan affiché ici.', ...EPHEMERAL });
    }
    for (const embed of [...report, leaderboard, stockEmbed]) {
      await channel.send({ embeds: [embed] }).catch(err => console.error('Récap manuel :', err.message));
    }
    return interaction.editReply(`✅ Période clôturée : bilan final, classement et stock postés dans ${channel}.\n🔄 Les compteurs repartent à zéro (l'historique est conservé, voir \`/historique\`).`);
  },
};
