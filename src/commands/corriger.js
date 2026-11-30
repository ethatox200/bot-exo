import { SlashCommandBuilder, PermissionFlagsBits } from 'discord.js';
import { setOverride } from '../db.js';
import { EPHEMERAL } from '../utils.js';

const LABELS = {
  appro: '📦 réappro / gros mouvement (pas compté dans les ventes)',
  normal: '🌿 mouvement normal (vente / invendus)',
  ignorer: '🚫 ignoré complètement',
  auto: '🤖 détection automatique',
};

export default {
  data: new SlashCommandBuilder()
    .setName('corriger')
    .setDescription('Corrige le classement d\'un log (clic droit sur le log → Copier l\'identifiant)')
    .addStringOption(o => o.setName('message_id').setDescription('ID du message de log').setRequired(true))
    .addStringOption(o => o.setName('type').setDescription('Nouveau classement').setRequired(true)
      .addChoices(...Object.entries(LABELS).map(([value, name]) => ({ name, value })))),

  async execute(interaction) {
    const id = interaction.options.getString('message_id').trim();
    const type = interaction.options.getString('type');
    const ok = setOverride(interaction.guildId, id, type === 'auto' ? null : type);
    return interaction.reply({
      content: ok ? `✅ Log \`${id}\` → ${LABELS[type]}` : `❌ Log \`${id}\` introuvable (fais un \`/scan\` si besoin).`,
      ...EPHEMERAL,
    });
  },
};
