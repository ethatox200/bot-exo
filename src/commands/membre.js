import { SlashCommandBuilder, EmbedBuilder } from 'discord.js';
import { db, getLinks, getSettings } from '../db.js';
import { computeStats } from '../stats.js';
import { getSanctions, fmtDuration } from '../moderation.js';
import { activeAbsences } from './absence.js';
import { RP_SANCTIONS } from './sanction.js';
import { EPHEMERAL, fmt, money, time } from '../utils.js';

const ICONS = { warn: '⚠️', mute: '🔇', unmute: '🔊', kick: '👢', ban: '🔨', unban: '♻️' };

export default {
  data: new SlashCommandBuilder()
    .setName('membre')
    .setDescription('Fiche complète d\'un membre (ventes, salaires, sanctions, absences…)')
    .addUserOption(o => o.setName('membre').setDescription('Membre').setRequired(true)),

  async execute(interaction) {
    const gid = interaction.guildId;
    const user = interaction.options.getUser('membre');
    const member = await interaction.guild.members.fetch(user.id).catch(() => null);
    await interaction.deferReply(EPHEMERAL);

    // Noms RP liés à ce compte
    const names = [...getLinks(gid)].filter(([, id]) => id === user.id).map(([name]) => name);
    const s = getSettings(gid);

    // 💰 Ventes : semaine en cours + depuis toujours
    const week = computeStats(gid).players.filter(p => names.includes(p.name.toLowerCase()));
    const ever = computeStats(gid, { since: 0 }).players.filter(p => names.includes(p.name.toLowerCase()));
    const sum = (list, k) => list.reduce((acc, p) => acc + p[k], 0);
    const paid = names.length
      ? db.prepare(`SELECT COALESCE(SUM(amount), 0) AS total, COUNT(*) AS n FROM payments WHERE guild_id = ? AND lower(player) IN (${names.map(() => '?').join(',')})`).get(gid, ...names)
      : { total: 0, n: 0 };

    // 🛡️ Sanctions
    const sanctions = getSanctions(gid, user.id);
    const warns7 = sanctions.filter(x => x.type === 'warn' && Date.now() - x.ts < 7 * 86_400_000).length;
    const lastSanctions = sanctions.slice(0, 5).map(x =>
      `${x.type.startsWith('rp:') ? `${(RP_SANCTIONS[x.type.slice(3)] ?? RP_SANCTIONS.autre).emoji} ${(RP_SANCTIONS[x.type.slice(3)] ?? RP_SANCTIONS.autre).label}` : `${ICONS[x.type] ?? '•'} ${x.type}`}${x.duration_ms ? ` ${fmtDuration(x.duration_ms)}` : ''} — ${time(x.ts, 'd')}${x.reason ? ` · ${x.reason.slice(0, 60)}` : ''}`);

    // 🎫 Tickets & 🏖️ absences
    const tickets = db.prepare('SELECT type, decision FROM tickets WHERE guild_id = ? AND opener_id = ?').all(gid, user.id);
    const recruit = tickets.filter(t => t.type === 'recrutement').map(t => t.decision).filter(Boolean).at(-1);
    const absences = activeAbsences(gid).filter(a => a.user_id === user.id);
    const absentNow = absences.find(a => a.start_ts <= Date.now());

    const roles = member ? [...member.roles.cache.values()].filter(r => r.id !== gid).sort((a, b) => b.position - a.position).slice(0, 6) : [];

    const embed = new EmbedBuilder()
      .setColor(member?.displayColor || 0x5865f2)
      .setAuthor({ name: member?.displayName ?? user.username, iconURL: user.displayAvatarURL() })
      .setThumbnail(user.displayAvatarURL({ size: 256 }))
      .setTitle('📁 Fiche membre')
      .setDescription([
        `<@${user.id}>${absentNow ? ' · 🏖️ **absent** jusqu\'au ' + time(absentNow.end_ts, 'd') : ''}`,
        member ? `📅 Arrivé ${time(member.joinedTimestamp, 'R')} · ${roles.map(r => `<@&${r.id}>`).join(' ') || 'aucun rôle'}` : '⚠️ N\'est plus sur le serveur',
        `🎭 Nom RP : ${names.length ? names.map(n => `**${ever.find(p => p.name.toLowerCase() === n)?.name ?? n}**`).join(', ') : '*non lié — `/lier ajouter`*'}`,
      ].join('\n'))
      .addFields(
        {
          name: '💰 Cette semaine',
          value: names.length ? `🌿 ${fmt(sum(week, 'totalSold'))} vendus\n💵 ${money(sum(week, 'salary'))} de salaire\n💰 ${money(sum(week, 'cashIn'))} ramenés${week.some(p => p.suspicious) ? '\n⚠️ **suspect**' : ''}` : '—',
          inline: true,
        },
        {
          name: '📈 Depuis le début',
          value: names.length ? `🌿 ${fmt(sum(ever, 'totalSold'))} vendus\n💰 ${money(sum(ever, 'cashIn'))} ramenés\n🧾 ${money(paid.total)} versés (${paid.n} paie${paid.n > 1 ? 's' : ''})` : '—',
          inline: true,
        },
        {
          name: `🛡️ Sanctions (${sanctions.length})`,
          value: sanctions.length ? `${warns7} avertissement(s) sur 7 j\n${lastSanctions.join('\n')}` : '✅ Aucune',
        },
        {
          name: '🎫 Tickets',
          value: `${tickets.length} ouvert(s)${recruit ? ` · Recrutement : ${recruit.split(' — ')[0]}` : ''}`,
          inline: true,
        },
        {
          name: '🏖️ Absences',
          value: absences.length ? absences.map(a => `du ${time(a.start_ts, 'd')} au ${time(a.end_ts, 'd')}`).join('\n') : 'Aucune prévue',
          inline: true,
        },
      )
      .setFooter({ text: `ID : ${user.id}` });

    return interaction.editReply({ embeds: [embed] });
  },
};
