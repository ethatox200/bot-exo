import { SlashCommandBuilder } from 'discord.js';
import {
  addSanction, applyMute, deleteSanction, fmtDuration, getSanction, getSanctions, modLog, sanctionDm, warn,
} from '../moderation.js';
import { afterSanctionRemoved } from './sanction.js';
import { EPHEMERAL, time } from '../utils.js';

const DURATIONS = [
  { name: '5 minutes', value: 5 }, { name: '10 minutes', value: 10 }, { name: '30 minutes', value: 30 },
  { name: '1 heure', value: 60 }, { name: '6 heures', value: 360 }, { name: '12 heures', value: 720 },
  { name: '1 jour', value: 1440 }, { name: '3 jours', value: 4320 }, { name: '7 jours', value: 10080 },
  { name: '28 jours (max)', value: 40320 },
];
const ICONS = { warn: '⚠️', mute: '🔇', unmute: '🔊', kick: '👢', ban: '🔨', unban: '♻️' };

/** Vérifie qu'on peut sanctionner ce membre (pas soi-même, pas plus haut que soi ou que le bot). */
function canModerate(interaction, member) {
  if (!member) return '❌ Ce membre n\'est pas sur le serveur.';
  if (member.id === interaction.user.id) return '❌ Tu ne peux pas te sanctionner toi-même.';
  if (member.id === interaction.client.user.id) return '❌ Bien essayé 😄';
  if (member.id === interaction.guild.ownerId) return '❌ Impossible de sanctionner le propriétaire du serveur.';
  const me = interaction.guild.members.me;
  if (member.roles.highest.position >= me.roles.highest.position) return '❌ Ce membre a un rôle plus haut que le bot.';
  if (interaction.member.roles.highest.position <= member.roles.highest.position && interaction.guild.ownerId !== interaction.user.id) {
    return '❌ Ce membre a un rôle égal ou plus haut que le tien.';
  }
  return null;
}

export default {
  data: new SlashCommandBuilder()
    .setName('mod')
    .setDescription('Modération')
    .addSubcommand(sc => sc.setName('avertir').setDescription('Avertit un membre')
      .addUserOption(o => o.setName('membre').setDescription('Membre').setRequired(true))
      .addStringOption(o => o.setName('raison').setDescription('Raison').setRequired(true).setMaxLength(400)))
    .addSubcommand(sc => sc.setName('mute').setDescription('Rend un membre muet (timeout)')
      .addUserOption(o => o.setName('membre').setDescription('Membre').setRequired(true))
      .addIntegerOption(o => o.setName('duree').setDescription('Durée').setRequired(true).addChoices(...DURATIONS))
      .addStringOption(o => o.setName('raison').setDescription('Raison').setMaxLength(400)))
    .addSubcommand(sc => sc.setName('unmute').setDescription('Retire le mute d\'un membre')
      .addUserOption(o => o.setName('membre').setDescription('Membre').setRequired(true)))
    .addSubcommand(sc => sc.setName('expulser').setDescription('Expulse un membre du serveur')
      .addUserOption(o => o.setName('membre').setDescription('Membre').setRequired(true))
      .addStringOption(o => o.setName('raison').setDescription('Raison').setMaxLength(400)))
    .addSubcommand(sc => sc.setName('bannir').setDescription('Bannit un membre')
      .addUserOption(o => o.setName('membre').setDescription('Membre (ou utilisateur)').setRequired(true))
      .addStringOption(o => o.setName('raison').setDescription('Raison').setMaxLength(400))
      .addIntegerOption(o => o.setName('effacer').setDescription('Effacer ses messages des derniers…')
        .addChoices({ name: 'Rien', value: 0 }, { name: '1 heure', value: 3600 }, { name: '24 heures', value: 86400 }, { name: '7 jours', value: 604800 })))
    .addSubcommand(sc => sc.setName('debannir').setDescription('Débannit un utilisateur')
      .addStringOption(o => o.setName('id').setDescription('ID de l\'utilisateur banni').setRequired(true))
      .addStringOption(o => o.setName('raison').setDescription('Raison').setMaxLength(400)))
    .addSubcommand(sc => sc.setName('clear').setDescription('Supprime des messages dans ce salon')
      .addIntegerOption(o => o.setName('nombre').setDescription('Nombre de messages (max 100)').setRequired(true).setMinValue(1).setMaxValue(100))
      .addUserOption(o => o.setName('membre').setDescription('Seulement les messages de ce membre')))
    .addSubcommand(sc => sc.setName('sanctions').setDescription('Historique des sanctions d\'un membre')
      .addUserOption(o => o.setName('membre').setDescription('Membre').setRequired(true)))
    .addSubcommand(sc => sc.setName('retirer-sanction').setDescription('Supprime une sanction de l\'historique (ex : avertissement injustifié)')
      .addIntegerOption(o => o.setName('numero').setDescription('Numéro de la sanction (voir /mod sanctions)').setRequired(true))),

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();
    const { guild } = interaction;
    const user = interaction.options.getUser('membre');
    const member = user ? await guild.members.fetch(user.id).catch(() => null) : null;
    const reason = interaction.options.getString('raison') ?? undefined;
    const by = interaction.user.id;

    if (['avertir', 'mute', 'unmute', 'expulser'].includes(sub) || (sub === 'bannir' && member)) {
      const err = canModerate(interaction, member);
      if (err) return interaction.reply({ content: err, ...EPHEMERAL });
    }

    // Actions longues (MP, logs, timeout…) : on fait patienter Discord pour ne jamais dépasser 3 s
    if (['avertir', 'mute', 'unmute', 'expulser', 'bannir', 'debannir'].includes(sub)) await interaction.deferReply();
    const send = ({ flags, ...payload }) => (interaction.deferred ? interaction.editReply(payload) : interaction.reply({ flags, ...payload }));

    switch (sub) {
      case 'avertir': {
        const count = await warn(member, reason, by);
        return send({ content: `⚠️ <@${member.id}> averti : ${reason}\n-# ${count} avertissement(s) sur 7 jours`, allowedMentions: { parse: [] } });
      }
      case 'mute': {
        const ms = interaction.options.getInteger('duree') * 60_000;
        await applyMute(member, ms, reason, by);
        return send({ content: `🔇 <@${member.id}> est muet pour **${fmtDuration(ms)}**${reason ? ` — ${reason}` : ''}`, allowedMentions: { parse: [] } });
      }
      case 'unmute': {
        if (!member.isCommunicationDisabled()) return send({ content: 'Ce membre n\'est pas muet.', ...EPHEMERAL });
        await member.timeout(null, `Unmute par ${interaction.user.tag}`);
        addSanction(guild.id, member.id, 'unmute', null, by);
        await modLog(guild, { type: 'unmute', userId: member.id, moderatorId: by });
        return send({ content: `🔊 <@${member.id}> peut de nouveau parler.`, allowedMentions: { parse: [] } });
      }
      case 'expulser': {
        await sanctionDm(member, 'kick', reason);
        await member.kick(reason);
        addSanction(guild.id, member.id, 'kick', reason, by);
        await modLog(guild, { type: 'kick', userId: member.id, moderatorId: by, reason });
        return send({ content: `👢 **${user.tag}** a été expulsé${reason ? ` — ${reason}` : ''}`, allowedMentions: { parse: [] } });
      }
      case 'bannir': {
        if (member) await sanctionDm(member, 'ban', reason);
        await guild.members.ban(user.id, { reason, deleteMessageSeconds: interaction.options.getInteger('effacer') ?? 0 });
        addSanction(guild.id, user.id, 'ban', reason, by);
        await modLog(guild, { type: 'ban', userId: user.id, moderatorId: by, reason });
        return send({ content: `🔨 **${user.tag}** a été banni${reason ? ` — ${reason}` : ''}`, allowedMentions: { parse: [] } });
      }
      case 'debannir': {
        const id = interaction.options.getString('id').replace(/\D/g, '');
        const ok = await guild.members.unban(id, reason).then(() => true, () => false);
        if (!ok) return send({ content: '❌ Cet utilisateur n\'est pas banni (ou ID invalide).', ...EPHEMERAL });
        addSanction(guild.id, id, 'unban', reason, by);
        await modLog(guild, { type: 'unban', userId: id, moderatorId: by, reason });
        return send({ content: `♻️ <@${id}> a été débanni.`, allowedMentions: { parse: [] } });
      }
      case 'clear': {
        const n = interaction.options.getInteger('nombre');
        await interaction.deferReply(EPHEMERAL);
        let msgs = await interaction.channel.messages.fetch({ limit: 100 });
        if (user) msgs = msgs.filter(m => m.author.id === user.id);
        const deleted = await interaction.channel.bulkDelete([...msgs.values()].slice(0, n), true);
        return interaction.editReply(`🧹 **${deleted.size}** message(s) supprimé(s).${deleted.size < n ? '\n-# Discord ne permet pas de supprimer en masse les messages de plus de 14 jours.' : ''}`);
      }
      case 'sanctions': {
        const list = getSanctions(guild.id, user.id);
        if (!list.length) return interaction.reply({ content: `✅ Aucune sanction pour <@${user.id}>.`, allowedMentions: { parse: [] }, ...EPHEMERAL });
        const lines = list.slice(0, 25).map(s =>
          `\`#${s.id}\` ${ICONS[s.type] ?? '•'} **${s.type}**${s.duration_ms ? ` (${fmtDuration(s.duration_ms)})` : ''} — ${time(s.ts, 'd')} par ${s.moderator_id === 'auto' ? '🤖' : `<@${s.moderator_id}>`}${s.reason ? `\n  ↳ ${s.reason}` : ''}`);
        const warns7d = list.filter(s => s.type === 'warn' && Date.now() - s.ts < 7 * 86_400_000).length;
        return interaction.reply({
          content: `📋 **Sanctions de <@${user.id}>** — ${list.length} au total · ${warns7d} avertissement(s) sur 7 jours\n\n${lines.join('\n')}`.slice(0, 2000),
          allowedMentions: { parse: [] },
          ...EPHEMERAL,
        });
      }
      case 'retirer-sanction': {
        const n = interaction.options.getInteger('numero');
        const row = getSanction(guild.id, n);
        const ok = deleteSanction(guild.id, n);
        if (!ok) return interaction.reply({ content: '❌ Sanction introuvable.', ...EPHEMERAL });
        if (!row.type.startsWith('rp:')) return interaction.reply({ content: '🗑️ Sanction supprimée de l\'historique.', ...EPHEMERAL });
        // Sanction interne (/sanction) : on remet le bon rôle sanction et on supprime l'annonce
        await interaction.deferReply(EPHEMERAL);
        return interaction.editReply(`🗑️ Sanction #${n} supprimée pour <@${row.user_id}>${await afterSanctionRemoved(interaction, row.user_id, n)}`);
      }
    }
  },
};
