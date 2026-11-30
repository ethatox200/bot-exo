import { SlashCommandBuilder, PermissionFlagsBits as P } from 'discord.js';
import { getSettings, setSetting } from '../db.js';
import { logCommand } from '../audit.js';
import { EPHEMERAL, resolvePostChannel } from '../utils.js';
import { TEXT_CHANNELS } from './tableau.js';

export default {
  data: new SlashCommandBuilder()
    .setName('journal')
    .setDescription('Journal des actions (qui a fait quoi avec le bot)')
    .addSubcommand(sc => sc
      .setName('salon')
      .setDescription('Choisit le salon du journal et le rend privé (lecture seule pour les rôles choisis)')
      .addRoleOption(o => o.setName('acces').setDescription('Rôle qui peut lire le journal (ex : Lead)').setRequired(true))
      .addRoleOption(o => o.setName('acces2').setDescription('2e rôle (optionnel)'))
      .addRoleOption(o => o.setName('acces3').setDescription('3e rôle (optionnel)'))
      .addChannelOption(o => o.setName('salon').setDescription('Salon du journal').addChannelTypes(...TEXT_CHANNELS))
      .addStringOption(o => o.setName('id').setDescription('…ou l\'identifiant du salon'))),

  async execute(interaction) {
    const channel = await resolvePostChannel(interaction);
    if (!channel) return;
    const roles = [...new Set(['acces', 'acces2', 'acces3'].map(n => interaction.options.getRole(n)).filter(Boolean).map(r => r.id))];

    // Salon privé : personne ne le voit sauf les rôles choisis ; personne n'y écrit sauf le bot
    if (!channel.isThread()) {
      await channel.permissionOverwrites.set([
        { id: interaction.guildId, deny: [P.ViewChannel] },
        ...roles.map(id => ({ id, allow: [P.ViewChannel, P.ReadMessageHistory], deny: [P.SendMessages, P.ManageMessages] })),
        { id: interaction.client.user.id, allow: [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.ReadMessageHistory] },
      ], 'Journal des actions du bot');
    }

    // On note le déplacement dans l'ANCIEN salon avant de changer
    if (getSettings(interaction.guildId).audit_channel) await logCommand(interaction).catch(() => {});
    setSetting(interaction.guildId, 'audit_channel', channel.id);
    setSetting(interaction.guildId, 'audit_readers', roles);
    return interaction.reply({
      content: [
        `📜 Journal des actions activé dans ${channel}.`,
        `🔐 Lecture seule pour : ${roles.map(r => `<@&${r}>`).join(' ')}. Personne d'autre ne voit ce salon, et personne ne peut y écrire ni effacer de messages.`,
        '-# ⚠️ Les membres avec la permission Administrateur voient tous les salons (règle Discord).',
      ].join('\n'),
      allowedMentions: { parse: [] },
      ...EPHEMERAL,
    });
  },
};
