import { AttachmentBuilder, AuditLogEvent, EmbedBuilder, Events, PermissionsBitField } from 'discord.js';
import { db, getSettings } from './db.js';
import { time } from './utils.js';

/**
 * 🕵️ Logs du serveur (/logs) : tout ce qui se passe sur le serveur, dans un ou plusieurs salons.
 * Les actions de modération viennent du journal d'audit Discord : on sait QUI a fait quoi.
 * Réglages : getSettings().server_logs = { channelId, channels: { categorie: salon }, disabled: [categories], ignored: [salons] }
 */
export const LOG_CATEGORIES = {
  messages: '💬 Messages (supprimés, modifiés, épinglés)',
  voix: '🔊 Vocal (qui rejoint / quitte / change de salon, micro, caméra, stream)',
  membres: '👤 Membres (arrivées + invitation utilisée, départs, pseudos, rôles donnés / retirés)',
  moderation: '🛡️ Modération (bans, expulsions, exclusions, mute vocal, automod)',
  salons: '📁 Salons (créés, supprimés, modifiés, permissions, fils)',
  roles: '🎭 Rôles (créés, supprimés, modifiés, permissions)',
  serveur: '⚙️ Serveur (réglages, emojis, webhooks, bots ajoutés, événements)',
  invitations: '🔗 Invitations (créées, supprimées)',
};
const COLORS = {
  messages: 0x3498db, voix: 0x9b59b6, membres: 0x2ecc71, moderation: 0xe74c3c,
  salons: 0xe67e22, roles: 0xf1c40f, serveur: 0x95a5a6, invitations: 0x1abc9c,
};

// 🔊 Historique des passages en vocal (/logs vocal)
db.exec(`
  CREATE TABLE IF NOT EXISTS voice_sessions (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id   TEXT NOT NULL,
    user_id    TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    start      INTEGER NOT NULL,
    end        INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_voice_user ON voice_sessions(guild_id, user_id, start);
  CREATE INDEX IF NOT EXISTS idx_voice_channel ON voice_sessions(guild_id, channel_id, start);
`);

export const getLogConfig = (guildId) => ({ channels: {}, disabled: [], ignored: [], ...(getSettings(guildId).server_logs ?? {}) });

/** Salon où envoyer un log de cette catégorie (null = pas de log). */
function targetChannel(guildId, cat) {
  const cfg = getLogConfig(guildId);
  if (cfg.disabled.includes(cat)) return null;
  return cfg.channels[cat] ?? cfg.channelId ?? null;
}

/** Les salons de logs eux-mêmes et les salons ignorés ne sont pas suivis (messages). */
function isIgnored(guildId, channelId, parentId = null) {
  const cfg = getLogConfig(guildId);
  const logChannels = [cfg.channelId, ...Object.values(cfg.channels)];
  return [channelId, parentId].some(id => id && (cfg.ignored.includes(id) || logChannels.includes(id)));
}

async function send(client, guildId, cat, embed, files = []) {
  const id = targetChannel(guildId, cat);
  if (!id) return;
  const channel = await client.channels.fetch(id).catch(() => null);
  if (!channel?.isTextBased()) return;
  embed.setColor(embed.data.color ?? COLORS[cat]).setTimestamp();
  await channel.send({ embeds: [embed], files, allowedMentions: { parse: [] } }).catch(err => console.error(`Logs serveur (${cat}) :`, err.message));
}

const cut = (s, max) => (s && s.length > max ? `${s.slice(0, max - 1)}…` : s);
const userAuthor = (user) => ({ name: user?.tag ?? user?.username ?? 'Inconnu', iconURL: user?.displayAvatarURL?.() ?? undefined });

/** "3 mois", "12 jours", "5 h 20", "4 min"… */
export function duration(ms) {
  const days = Math.floor(ms / 86_400_000);
  if (days >= 365) { const y = Math.floor(days / 365); return `${y} an${y > 1 ? 's' : ''}`; }
  if (days >= 30) return `${Math.floor(days / 30)} mois`;
  if (days >= 1) return `${days} jour${days > 1 ? 's' : ''}`;
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  if (h >= 1) return `${h} h${m ? ` ${String(m).padStart(2, '0')}` : ''}`;
  return m >= 1 ? `${m} min` : `${Math.max(1, Math.floor(ms / 1000))} s`;
}

// ─────────────────────────── 💬 Messages ───────────────────────────

/** Qui a supprimé ce message ? (un modo : le journal d'audit le dit ; sinon c'est l'auteur lui-même) */
const auditCounts = new Map(); // entrée d'audit -> nombre de suppressions déjà vues
async function messageDeleter(message) {
  await new Promise(r => setTimeout(r, 1200)); // le journal d'audit met un instant à s'écrire
  const logs = await message.guild.fetchAuditLogs({ type: AuditLogEvent.MessageDelete, limit: 10 }).catch(() => null);
  if (!logs) return null;
  for (const e of logs.entries.values()) {
    if (e.targetId !== message.author?.id || e.extra?.channel?.id !== message.channelId) continue;
    const count = e.extra?.count ?? 1;
    const seen = auditCounts.get(e.id);
    auditCounts.set(e.id, count);
    // Nouvelle entrée récente, ou entrée existante dont le compteur vient d'augmenter
    if ((seen === undefined && Date.now() - e.createdTimestamp < 15_000) || (seen !== undefined && count > seen)) return e.executorId;
  }
  return null;
}

const attachmentsText = (message) => [...message.attachments.values()].map(a => `[${cut(a.name, 60)}](${a.url})`).join('\n');

async function onMessageDelete(message) {
  if (!message.guild || message.partial || !message.author || message.author.bot || message.webhookId) return;
  if (isIgnored(message.guild.id, message.channelId, message.channel?.parentId)) return;
  if (!targetChannel(message.guild.id, 'messages')) return;
  const deleter = await messageDeleter(message);
  const embed = new EmbedBuilder()
    .setAuthor(userAuthor(message.author))
    .setTitle('🗑️ Message supprimé')
    .setDescription([
      `**Auteur :** <@${message.author.id}> · **Salon :** <#${message.channelId}>`,
      deleter && deleter !== message.author.id ? `**Supprimé par :** <@${deleter}> 🛡️` : '**Supprimé par :** l\'auteur (ou un bot)',
      `**Envoyé :** ${time(message.createdTimestamp, 'f')}`,
      '',
      message.content ? `>>> ${cut(message.content, 3500)}` : '*Pas de texte*',
    ].join('\n'))
    .setFooter({ text: `Auteur : ${message.author.id} · Message : ${message.id}` });
  const att = attachmentsText(message);
  if (att) embed.addFields({ name: '📎 Pièces jointes', value: cut(att, 1024) });
  if (message.stickers?.size) embed.addFields({ name: '🏷️ Stickers', value: [...message.stickers.values()].map(s => s.name).join(', ') });
  if (deleter && deleter !== message.author.id) embed.setColor(0xc0392b); // supprimé par un modo
  await send(message.client, message.guild.id, 'messages', embed);
}

async function onMessageBulkDelete(messages, channel) {
  if (!channel.guild || isIgnored(channel.guild.id, channel.id, channel.parentId)) return;
  if (!targetChannel(channel.guild.id, 'messages')) return;
  await new Promise(r => setTimeout(r, 1200));
  const logs = await channel.guild.fetchAuditLogs({ type: AuditLogEvent.MessageBulkDelete, limit: 5 }).catch(() => null);
  const entry = logs?.entries.find(e => e.targetId === channel.id && Date.now() - e.createdTimestamp < 30_000);
  // Copie texte de tous les messages connus du bot
  const sorted = [...messages.values()].sort((a, b) => a.createdTimestamp - b.createdTimestamp);
  const lines = sorted.filter(m => !m.partial).map(m => `[${new Date(m.createdTimestamp).toLocaleString('fr-FR')}] ${m.author?.tag ?? '?'} (${m.author?.id ?? '?'}) : ${m.content || ''}${m.attachments.size ? ` [${[...m.attachments.values()].map(a => a.url).join(' ')}]` : ''}`);
  const authors = new Map();
  for (const m of sorted) if (m.author) authors.set(m.author.id, (authors.get(m.author.id) ?? 0) + 1);
  const embed = new EmbedBuilder()
    .setTitle('🧹 Suppression en masse')
    .setDescription([
      `**${messages.size} messages** supprimés dans <#${channel.id}>`,
      entry ? `**Par :** <@${entry.executorId}>` : null,
      authors.size ? `**Auteurs :** ${[...authors].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([id, n]) => `<@${id}> (${n})`).join(' · ')}` : null,
      lines.length ? `📄 Contenu des ${lines.length} message(s) connus du bot dans le fichier joint.` : '*Contenu inconnu (messages plus anciens que le démarrage du bot).*',
    ].filter(Boolean).join('\n'));
  const files = lines.length ? [new AttachmentBuilder(Buffer.from(lines.join('\n'), 'utf8'), { name: `messages-supprimes-${channel.name}.txt` })] : [];
  await send(channel.client, channel.guild.id, 'messages', embed, files);
}

async function onMessageUpdate(old, message) {
  if (!message.guild || old.partial || !message.author || message.author.bot || message.webhookId) return;
  if (old.content === message.content) return; // aperçu de lien, épingle… : texte identique
  if (isIgnored(message.guild.id, message.channelId, message.channel?.parentId)) return;
  const embed = new EmbedBuilder()
    .setAuthor(userAuthor(message.author))
    .setTitle('✏️ Message modifié')
    .setDescription(`**Auteur :** <@${message.author.id}> · **Salon :** <#${message.channelId}> · [Aller au message](${message.url})`)
    .addFields(
      { name: 'Avant', value: cut(old.content || '*vide*', 1024) },
      { name: 'Après', value: cut(message.content || '*vide*', 1024) },
    )
    .setFooter({ text: `Auteur : ${message.author.id} · Message : ${message.id}` });
  await send(message.client, message.guild.id, 'messages', embed);
}

// ─────────────────────────── 🔊 Vocal ───────────────────────────

const openSession = (guildId, userId, channelId, start = Date.now()) =>
  db.prepare('INSERT INTO voice_sessions (guild_id, user_id, channel_id, start) VALUES (?, ?, ?, ?)').run(guildId, userId, channelId, start);
/** Ferme la session en cours ; retourne son début (pour la durée). */
function closeSession(guildId, userId, end = Date.now()) {
  const row = db.prepare('SELECT id, start FROM voice_sessions WHERE guild_id = ? AND user_id = ? AND end IS NULL ORDER BY start DESC LIMIT 1').get(guildId, userId);
  db.prepare('UPDATE voice_sessions SET end = ? WHERE guild_id = ? AND user_id = ? AND end IS NULL').run(end, guildId, userId);
  return row?.start ?? null;
}

/** Au démarrage : ferme les sessions de ceux qui ne sont plus en vocal, ouvre celles de ceux qui y sont. */
function syncVoiceSessions(guild) {
  const open = db.prepare('SELECT user_id, channel_id FROM voice_sessions WHERE guild_id = ? AND end IS NULL').all(guild.id);
  const now = Date.now();
  for (const s of open) {
    const state = guild.voiceStates.cache.get(s.user_id);
    if (state?.channelId !== s.channel_id) closeSession(guild.id, s.user_id, now); // parti pendant que le bot était éteint (heure exacte inconnue)
  }
  for (const state of guild.voiceStates.cache.values()) {
    if (!state.channelId || state.member?.user.bot) continue;
    if (!open.some(s => s.user_id === state.id && s.channel_id === state.channelId)) openSession(guild.id, state.id, state.channelId, now);
  }
}

const membersIn = (channel) => (channel ? channel.members.filter(m => !m.user.bot).size : 0);

async function onVoiceUpdate(oldState, newState) {
  const member = newState.member ?? oldState.member;
  if (!member || member.user.bot) return;
  const guild = newState.guild;
  const lines = [];
  let title = null;

  if (oldState.channelId !== newState.channelId) {
    const start = oldState.channelId ? closeSession(guild.id, member.id) : null;
    if (newState.channelId) openSession(guild.id, member.id, newState.channelId);
    const stayed = start ? ` (resté **${duration(Date.now() - start)}**)` : '';
    if (!oldState.channelId) {
      title = '🟢 A rejoint un vocal';
      lines.push(`<@${member.id}> → <#${newState.channelId}> · ${membersIn(newState.channel)} personne(s) dedans`);
    } else if (!newState.channelId) {
      title = '🔴 A quitté le vocal';
      lines.push(`<@${member.id}> a quitté <#${oldState.channelId}>${stayed}`);
    } else {
      title = '🔀 A changé de vocal';
      lines.push(`<@${member.id}> : <#${oldState.channelId}> → <#${newState.channelId}>${stayed}`);
    }
    const others = newState.channel?.members.filter(m => !m.user.bot && m.id !== member.id);
    if (others?.size) lines.push(`👥 Avec : ${[...others.values()].slice(0, 20).map(m => `<@${m.id}>`).join(' ')}`);
  } else if (newState.channelId) {
    // Changements dans le même salon (le mute / la sourdine imposés par un modo sont dans 🛡️ Modération, avec son nom)
    const changes = [
      [oldState.selfMute, newState.selfMute, '🎙️ Micro coupé', '🎙️ Micro réactivé'],
      [oldState.selfDeaf, newState.selfDeaf, '🔇 Son coupé (sourdine)', '🔈 Son réactivé'],
      [oldState.streaming, newState.streaming, '📺 A lancé un stream', '📺 A arrêté son stream'],
      [oldState.selfVideo, newState.selfVideo, '📷 Caméra allumée', '📷 Caméra éteinte'],
    ].filter(([a, b]) => a !== b && a !== null && a !== undefined);
    if (!changes.length) return;
    title = changes.map(([, b, on, off]) => (b ? on : off)).join(' · ');
    lines.push(`<@${member.id}> dans <#${newState.channelId}>`);
  }
  if (!title) return;
  await send(guild.client, guild.id, 'voix', new EmbedBuilder().setAuthor(userAuthor(member.user)).setTitle(title).setDescription(lines.join('\n')).setFooter({ text: `Membre : ${member.id}` }));
}

/** Historique vocal d'un membre ou d'un salon (/logs vocal). */
export function voiceHistory(guildId, { userId = null, channelId = null, since = 0, limit = 25 }) {
  if (userId) return db.prepare('SELECT * FROM voice_sessions WHERE guild_id = ? AND user_id = ? AND COALESCE(end, ?) >= ? ORDER BY start DESC LIMIT ?').all(guildId, userId, Date.now(), since, limit);
  return db.prepare('SELECT * FROM voice_sessions WHERE guild_id = ? AND channel_id = ? AND COALESCE(end, ?) >= ? ORDER BY start DESC LIMIT ?').all(guildId, channelId, Date.now(), since, limit);
}

// ─────────────────────────── 👤 Membres & 🔗 invitations ───────────────────────────

const inviteUses = new Map(); // serveur -> Map(code -> { uses, inviterId })
async function cacheInvites(guild) {
  const invites = await guild.invites.fetch().catch(() => null);
  if (!invites) return null;
  const map = new Map([...invites.values()].map(i => [i.code, { uses: i.uses ?? 0, inviterId: i.inviterId }]));
  inviteUses.set(guild.id, map);
  return map;
}

/** Invitation utilisée par un nouveau membre : celle dont le compteur a augmenté. */
async function usedInvite(guild) {
  const before = inviteUses.get(guild.id);
  const after = await cacheInvites(guild);
  if (!before || !after) return null;
  for (const [code, inv] of after) {
    if (inv.uses > (before.get(code)?.uses ?? 0)) return { code, ...inv };
  }
  // Invitation à usage unique : elle a disparu de la liste
  const gone = [...before].filter(([code]) => !after.has(code));
  if (gone.length === 1) return { code: gone[0][0], ...gone[0][1], uses: (gone[0][1].uses ?? 0) + 1 };
  if (guild.vanityURLCode) return { code: guild.vanityURLCode, vanity: true };
  return null;
}

async function onMemberAdd(member) {
  if (!targetChannel(member.guild.id, 'membres')) { cacheInvites(member.guild).catch(() => {}); return; }
  const invite = await usedInvite(member.guild).catch(() => null);
  const age = Date.now() - member.user.createdTimestamp;
  const embed = new EmbedBuilder()
    .setAuthor(userAuthor(member.user))
    .setThumbnail(member.user.displayAvatarURL({ size: 128 }))
    .setTitle(member.user.bot ? '🤖 Bot ajouté' : '📥 Nouveau membre')
    .setDescription([
      `<@${member.id}> · **${member.user.tag}**`,
      `🗓️ Compte créé ${time(member.user.createdTimestamp, 'R')} (${time(member.user.createdTimestamp, 'D')})${age < 7 * 86_400_000 ? ' ⚠️ **compte récent**' : ''}`,
      invite
        ? invite.vanity ? `🔗 Invitation : lien personnalisé \`${invite.code}\``
          : `🔗 Invitation : \`${invite.code}\`${invite.inviterId ? ` créée par <@${invite.inviterId}>` : ''} (${invite.uses} utilisation${invite.uses > 1 ? 's' : ''})`
        : '🔗 Invitation : inconnue',
      `👥 ${member.guild.memberCount}ᵉ membre`,
    ].join('\n'))
    .setFooter({ text: `Membre : ${member.id}` })
    .setColor(COLORS.membres);
  await send(member.client, member.guild.id, 'membres', embed);
}

async function onMemberRemove(member) {
  const roles = member.roles?.cache ? [...member.roles.cache.values()].filter(r => r.id !== member.guild.id).sort((a, b) => b.position - a.position) : [];
  const embed = new EmbedBuilder()
    .setAuthor(userAuthor(member.user))
    .setThumbnail(member.user.displayAvatarURL?.({ size: 128 }) ?? null)
    .setTitle('📤 Membre parti')
    .setDescription([
      `<@${member.id}> · **${member.user.tag ?? member.user.username}**`,
      member.joinedTimestamp ? `🕒 Arrivé ${time(member.joinedTimestamp, 'D')} (resté **${duration(Date.now() - member.joinedTimestamp)}**)` : null,
      roles.length ? `🎭 Rôles : ${roles.slice(0, 20).map(r => `<@&${r.id}>`).join(' ')}` : null,
      '-# Expulsion ou ban : voir le log 🛡️ Modération (avec le nom du modo).',
    ].filter(Boolean).join('\n'))
    .setFooter({ text: `Membre : ${member.id}` })
    .setColor(0xe67e22);
  await send(member.client, member.guild.id, 'membres', embed);
}

// ─────────────────────────── 🛡️ Journal d'audit (qui a fait quoi) ───────────────────────────

const A = AuditLogEvent;
/** Action d'audit -> [catégorie, titre]. */
const AUDIT = {
  [A.GuildUpdate]: ['serveur', '⚙️ Réglages du serveur modifiés'],
  [A.ChannelCreate]: ['salons', '📁 Salon créé'],
  [A.ChannelUpdate]: ['salons', '📝 Salon modifié'],
  [A.ChannelDelete]: ['salons', '🗑️ Salon supprimé'],
  [A.ChannelOverwriteCreate]: ['salons', '🔐 Permission ajoutée sur un salon'],
  [A.ChannelOverwriteUpdate]: ['salons', '🔐 Permissions d\'un salon modifiées'],
  [A.ChannelOverwriteDelete]: ['salons', '🔐 Permission retirée d\'un salon'],
  [A.MemberKick]: ['moderation', '👢 Membre expulsé'],
  [A.MemberPrune]: ['moderation', '🧹 Membres inactifs expulsés (prune)'],
  [A.MemberBanAdd]: ['moderation', '🔨 Membre banni'],
  [A.MemberBanRemove]: ['moderation', '🕊️ Membre débanni'],
  [A.MemberUpdate]: ['membres', '👤 Membre modifié'],
  [A.MemberRoleUpdate]: ['membres', '🎭 Rôles d\'un membre modifiés'],
  [A.MemberMove]: ['voix', '🔀 Membres déplacés en vocal'],
  [A.MemberDisconnect]: ['voix', '⛔ Membres déconnectés du vocal'],
  [A.BotAdd]: ['serveur', '🤖 Bot ajouté au serveur'],
  [A.RoleCreate]: ['roles', '🎭 Rôle créé'],
  [A.RoleUpdate]: ['roles', '🎭 Rôle modifié'],
  [A.RoleDelete]: ['roles', '🗑️ Rôle supprimé'],
  [A.InviteCreate]: ['invitations', '🔗 Invitation créée'],
  [A.InviteUpdate]: ['invitations', '🔗 Invitation modifiée'],
  [A.InviteDelete]: ['invitations', '🔗 Invitation supprimée'],
  [A.WebhookCreate]: ['serveur', '🪝 Webhook créé'],
  [A.WebhookUpdate]: ['serveur', '🪝 Webhook modifié'],
  [A.WebhookDelete]: ['serveur', '🪝 Webhook supprimé'],
  [A.EmojiCreate]: ['serveur', '😀 Emoji ajouté'],
  [A.EmojiUpdate]: ['serveur', '😀 Emoji modifié'],
  [A.EmojiDelete]: ['serveur', '😀 Emoji supprimé'],
  [A.MessagePin]: ['messages', '📌 Message épinglé'],
  [A.MessageUnpin]: ['messages', '📌 Message désépinglé'],
  [A.IntegrationCreate]: ['serveur', '🔌 Intégration ajoutée'],
  [A.IntegrationUpdate]: ['serveur', '🔌 Intégration modifiée'],
  [A.IntegrationDelete]: ['serveur', '🔌 Intégration retirée'],
  [A.StickerCreate]: ['serveur', '🏷️ Sticker ajouté'],
  [A.StickerUpdate]: ['serveur', '🏷️ Sticker modifié'],
  [A.StickerDelete]: ['serveur', '🏷️ Sticker supprimé'],
  [A.GuildScheduledEventCreate]: ['serveur', '📅 Événement créé'],
  [A.GuildScheduledEventUpdate]: ['serveur', '📅 Événement modifié'],
  [A.GuildScheduledEventDelete]: ['serveur', '📅 Événement supprimé'],
  [A.ThreadCreate]: ['salons', '🧵 Fil créé'],
  [A.ThreadUpdate]: ['salons', '🧵 Fil modifié'],
  [A.ThreadDelete]: ['salons', '🧵 Fil supprimé'],
  [A.AutoModerationRuleCreate]: ['moderation', '🤖 Règle AutoMod créée'],
  [A.AutoModerationRuleUpdate]: ['moderation', '🤖 Règle AutoMod modifiée'],
  [A.AutoModerationRuleDelete]: ['moderation', '🤖 Règle AutoMod supprimée'],
  [A.AutoModerationBlockMessage]: ['moderation', '🤖 Message bloqué par l\'AutoMod Discord'],
  [A.AutoModerationUserCommunicationDisabled]: ['moderation', '🤖 Membre exclu par l\'AutoMod Discord'],
};
// Gérés ailleurs (avec le contenu) : suppressions de messages
const SKIP = new Set([A.MessageDelete, A.MessageBulkDelete]);

const KEY_LABELS = {
  name: 'Nom', nick: 'Pseudo', topic: 'Sujet', rate_limit_per_user: 'Mode lent (s)', nsfw: 'NSFW', bitrate: 'Débit',
  user_limit: 'Limite de membres', parent_id: 'Catégorie', permissions: 'Permissions', allow: 'Autorisé', deny: 'Refusé',
  color: 'Couleur', hoist: 'Affiché séparément', mentionable: 'Mentionnable', icon_hash: 'Icône', communication_disabled_until: 'Exclu jusqu\'au',
  mute: 'Micro coupé (serveur)', deaf: 'Sourdine (serveur)', code: 'Code', max_uses: 'Utilisations max', max_age: 'Durée (s)',
  temporary: 'Temporaire', channel_id: 'Salon', type: 'Type', archived: 'Archivé', locked: 'Verrouillé', verification_level: 'Niveau de vérification',
  description: 'Description', vanity_url_code: 'Lien personnalisé', afk_channel_id: 'Salon AFK', system_channel_id: 'Salon système',
  explicit_content_filter: 'Filtre de contenu', default_message_notifications: 'Notifications', owner_id: 'Propriétaire',
};

/** Permissions en plus / en moins entre deux valeurs (bitfields). */
function permDiff(oldV, newV) {
  const o = new PermissionsBitField(BigInt(oldV ?? 0)).toArray();
  const n = new PermissionsBitField(BigInt(newV ?? 0)).toArray();
  const added = n.filter(p => !o.includes(p));
  const removed = o.filter(p => !n.includes(p));
  return [added.length ? `➕ ${added.map(p => `\`${p}\``).join(' ')}` : null, removed.length ? `➖ ${removed.map(p => `\`${p}\``).join(' ')}` : null].filter(Boolean).join('\n') || '*aucune*';
}

function fmtValue(key, v) {
  if (v === null || v === undefined || v === '') return '*rien*';
  if (typeof v === 'boolean') return v ? 'oui' : 'non';
  if (key === 'color' && typeof v === 'number') return `#${v.toString(16).padStart(6, '0')}`;
  if (key === 'communication_disabled_until') return time(new Date(v).getTime(), 'f');
  if (/(^|_)channel_id$|^parent_id$/.test(key)) return `<#${v}>`;
  if (key === 'owner_id') return `<@${v}>`;
  if (Array.isArray(v)) return v.map(x => (x?.id ? (x.name ? `\`${x.name}\`` : x.id) : String(x))).join(', ') || '*rien*';
  if (typeof v === 'object') return `\`${cut(JSON.stringify(v), 200)}\``;
  return cut(String(v), 300);
}

function describeChanges(changes = []) {
  const out = [];
  for (const c of changes) {
    if (c.key === '$add') out.push(`➕ **Rôle(s) donné(s) :** ${c.new.map(r => `<@&${r.id}>`).join(' ')}`);
    else if (c.key === '$remove') out.push(`➖ **Rôle(s) retiré(s) :** ${c.new.map(r => `<@&${r.id}>`).join(' ')}`);
    else if (['permissions', 'allow', 'deny'].includes(c.key)) out.push(`**${KEY_LABELS[c.key]} :**\n${permDiff(c.old, c.new)}`);
    else if (['id', 'position', 'flags', 'avatar_hash', 'inviter_id', 'uses'].includes(c.key)) continue;
    else out.push(`**${KEY_LABELS[c.key] ?? c.key} :** ${fmtValue(c.key, c.old)} → ${fmtValue(c.key, c.new)}`);
  }
  return out;
}

function targetText(entry, guild) {
  const id = entry.targetId;
  const nameChange = entry.changes?.find(c => c.key === 'name');
  const name = entry.target?.name ?? nameChange?.new ?? nameChange?.old;
  switch (entry.targetType) {
    case 'User': return id ? `<@${id}>${entry.target?.tag ? ` (${entry.target.tag})` : ''}` : null;
    case 'Channel': case 'Thread': return guild.channels.cache.has(id) ? `<#${id}>` : `#${name ?? id}`;
    case 'Role': return guild.roles.cache.has(id) ? `<@&${id}>` : `@${name ?? id}`;
    case 'Invite': return `\`${entry.target?.code ?? entry.changes?.find(c => c.key === 'code')?.new ?? entry.changes?.find(c => c.key === 'code')?.old ?? '?'}\``;
    case 'Guild': return null;
    default: return name ? `**${name}**` : id ? `\`${id}\`` : null;
  }
}

async function onAuditEntry(entry, guild) {
  if (SKIP.has(entry.action)) return;
  let [cat, title] = AUDIT[entry.action] ?? ['serveur', `⚙️ Action sur le serveur (#${entry.action})`];
  // Sur un membre : exclusion / mute vocal par un modo = modération ; pseudo = membres
  if (entry.action === A.MemberUpdate) {
    const keys = (entry.changes ?? []).map(c => c.key);
    if (keys.includes('communication_disabled_until')) {
      const until = entry.changes.find(c => c.key === 'communication_disabled_until').new;
      [cat, title] = ['moderation', until ? '⏳ Membre exclu temporairement (timeout)' : '⏳ Exclusion retirée'];
    } else if (keys.includes('mute') || keys.includes('deaf')) {
      [cat, title] = ['moderation', '🔇 Micro / son coupé par un modo'];
    } else if (keys.includes('nick')) {
      title = '🏷️ Pseudo modifié';
    }
  }
  // Salon déplacé dans la liste : rien d'intéressant
  if (entry.action === A.ChannelUpdate && (entry.changes ?? []).every(c => c.key === 'position')) return;
  if (!targetChannel(guild.id, cat)) return;

  const target = targetText(entry, guild);
  const lines = [
    `**Par :** ${entry.executorId ? `<@${entry.executorId}>` : '*inconnu*'}`,
    target ? `**Cible :** ${target}` : null,
  ];
  if (entry.extra) {
    const ex = entry.extra;
    if (ex.channel?.id) lines.push(`**Salon :** <#${ex.channel.id}>`);
    if (ex.count) lines.push(`**Nombre :** ${ex.count}`);
    if (ex.removed !== undefined) lines.push(`**Membres retirés :** ${ex.removed}`);
    if (ex.days !== undefined) lines.push(`**Inactifs depuis :** ${ex.days} jours`);
    if (ex.messageId && ex.channel?.id) lines.push(`[Aller au message](https://discord.com/channels/${guild.id}/${ex.channel.id}/${ex.messageId})`);
    if (ex.autoModerationRuleName) lines.push(`**Règle :** ${ex.autoModerationRuleName}`);
    // Permission de salon : pour qui ?
    if (ex.id && [A.ChannelOverwriteCreate, A.ChannelOverwriteUpdate, A.ChannelOverwriteDelete].includes(entry.action)) {
      lines.push(`**Pour :** ${String(ex.type) === '1' || ex.user ? `<@${ex.id}>` : ex.id === guild.id ? '@everyone' : `<@&${ex.id}>`}`);
    }
  }
  if (entry.reason) lines.push(`**Raison :** ${cut(entry.reason, 500)}`);
  const changes = describeChanges(entry.changes);
  if (changes.length) lines.push('', ...changes);

  const executor = entry.executor ?? (entry.executorId ? await guild.client.users.fetch(entry.executorId).catch(() => null) : null);
  const embed = new EmbedBuilder()
    .setTitle(title)
    .setDescription(cut(lines.filter(l => l !== null).join('\n'), 4000))
    .setFooter({ text: `Par : ${entry.executorId ?? '?'}${entry.targetId ? ` · Cible : ${entry.targetId}` : ''}` });
  if (executor) embed.setAuthor(userAuthor(executor));
  if (entry.action === A.MemberBanRemove || title.includes('retirée')) embed.setColor(0x2ecc71);
  await send(guild.client, guild.id, cat, embed);
  // Invitations : garder les compteurs à jour pour savoir qui a invité qui
  if (cat === 'invitations') cacheInvites(guild).catch(() => {});
}

// ─────────────────────────── Démarrage ───────────────────────────

const safe = (label, fn) => (...args) => Promise.resolve().then(() => fn(...args)).catch(err => console.error(`Logs serveur (${label}) :`, err.message));

export function startServerLogs(client) {
  client.once(Events.ClientReady, (c) => {
    for (const guild of c.guilds.cache.values()) {
      cacheInvites(guild).catch(() => {});
      try { syncVoiceSessions(guild); } catch (err) { console.error('Historique vocal :', err.message); }
    }
  });
  client.on(Events.MessageDelete, safe('message supprimé', onMessageDelete));
  client.on(Events.MessageBulkDelete, safe('suppression en masse', onMessageBulkDelete));
  client.on(Events.MessageUpdate, safe('message modifié', onMessageUpdate));
  client.on(Events.VoiceStateUpdate, safe('vocal', onVoiceUpdate));
  client.on(Events.GuildMemberAdd, safe('arrivée', onMemberAdd));
  client.on(Events.GuildMemberRemove, safe('départ', onMemberRemove));
  client.on(Events.GuildAuditLogEntryCreate, safe('journal d\'audit', onAuditEntry));
  client.on(Events.InviteCreate, safe('invitation', (invite) => invite.guild && cacheInvites(invite.guild)));
  client.on(Events.InviteDelete, safe('invitation', (invite) => invite.guild && cacheInvites(invite.guild)));
}
