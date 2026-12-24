import { SlashCommandBuilder, EmbedBuilder, AuditLogEvent } from 'discord.js';
import { getSettings, setSetting } from '../db.js';
import { EPHEMERAL, resolvePostChannel, time } from '../utils.js';
import { TEXT_CHANNELS } from './tableau.js';

/** "3 mois", "12 jours", "5 h"… : temps passé sur le serveur. */
function duration(ms) {
  const days = Math.floor(ms / 86_400_000);
  if (days >= 365) { const y = Math.floor(days / 365); return `${y} an${y > 1 ? 's' : ''}`; }
  if (days >= 30) return `${Math.floor(days / 30)} mois`;
  if (days >= 1) return `${days} jour${days > 1 ? 's' : ''}`;
  const h = Math.floor(ms / 3_600_000);
  return h >= 1 ? `${h} h` : `${Math.max(1, Math.floor(ms / 60_000))} min`;
}

/**
 * Embed de départ d'un membre.
 * `reason` = { type: 'kick' | 'ban', by } si le bot a vu une expulsion / un bannissement.
 */
export function buildGoodbye(member, reason = null) {
  const s = getSettings(member.guild.id);
  const icon = member.guild.iconURL({ size: 256 });
  const roles = member.roles?.cache
    ? [...member.roles.cache.values()].filter(r => r.id !== member.guild.id).sort((a, b) => b.position - a.position).slice(0, 10)
    : [];
  const how = reason?.type === 'ban' ? `🔨 **Banni**${reason.by ? ` par <@${reason.by}>` : ''}`
    : reason?.type === 'kick' ? `👢 **Expulsé**${reason.by ? ` par <@${reason.by}>` : ''}`
      : null;
  const embed = new EmbedBuilder()
    .setColor(reason ? 0xe74c3c : 0x7f8c8d)
    .setAuthor({ name: member.guild.name, iconURL: icon ?? undefined })
    .setTitle('👋 Départ du serveur')
    .setThumbnail(member.user.displayAvatarURL({ size: 256 }))
    .setDescription([
      `**${member.user.username}** (<@${member.id}>) a quitté **${member.guild.name}**.`,
      '',
      s.goodbye?.text ?? '> *Bonne route.*',
      '',
      how,
      member.joinedTimestamp ? `🕒 Sur le serveur depuis ${time(member.joinedTimestamp, 'D')} (**${duration(Date.now() - member.joinedTimestamp)}**)` : null,
      roles.length ? `🎭 Rôles : ${roles.map(r => `<@&${r.id}>`).join(' ')}` : null,
    ].filter(x => x !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim())
    .setFooter({ text: `Il reste ${member.guild.memberCount} membres` })
    .setTimestamp();
  if (s.goodbye?.image) embed.setImage(s.goodbye.image);
  return { embeds: [embed], allowedMentions: { parse: [] } };
}

/** Expulsion / bannissement récent de ce membre (journal d'audit du serveur), sinon null. */
async function departReason(member) {
  for (const [type, event] of [['ban', AuditLogEvent.MemberBanAdd], ['kick', AuditLogEvent.MemberKick]]) {
    const logs = await member.guild.fetchAuditLogs({ type: event, limit: 5 }).catch(() => null);
    const entry = logs?.entries.find(e => e.targetId === member.id && Date.now() - e.createdTimestamp < 15_000);
    if (entry) return { type, by: entry.executorId };
  }
  return null;
}

/** Appelé à chaque départ (quitte, expulsé ou banni). */
export async function sendGoodbye(member) {
  const g = getSettings(member.guild.id).goodbye;
  if (!g?.channelId) return;
  const channel = await member.client.channels.fetch(g.channelId).catch(() => null);
  if (!channel) return;
  // Le journal d'audit met parfois une seconde à s'écrire
  await new Promise(r => setTimeout(r, 1500));
  const reason = await departReason(member);
  await channel.send(buildGoodbye(member, reason)).catch(err => console.error('Départ :', err.message));
}

export default {
  data: new SlashCommandBuilder()
    .setName('depart')
    .setDescription('Message quand un membre quitte le serveur')
    .addSubcommand(sc => sc.setName('salon').setDescription('Active les messages de départ dans un salon')
      .addChannelOption(o => o.setName('salon').setDescription('Salon').addChannelTypes(...TEXT_CHANNELS))
      .addStringOption(o => o.setName('id').setDescription('…ou l\'identifiant du salon')))
    .addSubcommand(sc => sc.setName('texte').setDescription('Change la phrase de départ')
      .addStringOption(o => o.setName('texte').setDescription('Ta phrase (vide = phrase par défaut)').setMaxLength(500)))
    .addSubcommand(sc => sc.setName('image').setDescription('Image affichée en grand (lien d\'image, vide = aucune)')
      .addStringOption(o => o.setName('lien').setDescription('Lien https://… d\'une image')))
    .addSubcommand(sc => sc.setName('test').setDescription('Affiche un aperçu avec toi comme membre qui part'))
    .addSubcommand(sc => sc.setName('desactiver').setDescription('Désactive les messages de départ')),

  async execute(interaction) {
    const gid = interaction.guildId;
    const sub = interaction.options.getSubcommand();
    const g = { ...(getSettings(gid).goodbye ?? {}) };

    if (sub === 'test') return interaction.reply({ ...buildGoodbye(interaction.member), ...EPHEMERAL });
    if (sub === 'desactiver') {
      setSetting(gid, 'goodbye', { ...g, channelId: null });
      return interaction.reply({ content: '🔕 Messages de départ désactivés.', ...EPHEMERAL });
    }
    if (sub === 'salon') {
      const channel = await resolvePostChannel(interaction);
      if (!channel) return;
      g.channelId = channel.id;
    }
    if (sub === 'texte') g.text = interaction.options.getString('texte') || null;
    if (sub === 'image') {
      const url = interaction.options.getString('lien');
      if (url && !/^https?:\/\/\S+$/i.test(url)) return interaction.reply({ content: '❌ Lien invalide.', ...EPHEMERAL });
      g.image = url || null;
    }
    setSetting(gid, 'goodbye', g);
    return interaction.reply({
      content: `✅ Départs ${g.channelId ? `annoncés dans <#${g.channelId}>` : 'pas encore activés (`/depart salon`)'}. Aperçu :`,
      embeds: buildGoodbye(interaction.member).embeds,
      ...EPHEMERAL,
    });
  },
};
