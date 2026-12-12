import { EmbedBuilder, PermissionFlagsBits as P } from 'discord.js';
import { db, getSettings } from './db.js';

db.exec(`
  CREATE TABLE IF NOT EXISTS sanctions (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id     TEXT NOT NULL,
    user_id      TEXT NOT NULL,
    type         TEXT NOT NULL,     -- warn | mute | unmute | kick | ban | unban
    reason       TEXT,
    moderator_id TEXT NOT NULL,     -- 'auto' = modération automatique
    duration_ms  INTEGER,
    ts           INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sanctions_user ON sanctions(guild_id, user_id, ts);
`);

// ─── Réglages par défaut ────────────────────────────────────────────────────────
export const DEFAULT_WORDS = [
  'fdp', 'ntm', 'tg', 'fils de pute', 'nique ta mere', 'nique ta race', 'ta mere la pute',
  'pute', 'salope', 'connard', 'connasse', 'encule', 'enculer', 'batard', 'batarde',
  'pd', 'pede', 'tapette', 'gouine', 'negro', 'negre', 'bougnoule', 'youpin', 'bicot',
  'sale noir', 'sale arabe', 'sale juif', 'mongol', 'trisomique', 'chienne',
];

export const AUTOMOD_DEFAULTS = {
  enabled: true,
  insults: true,       // filtre d'insultes
  invites: true,       // liens d'invitation Discord
  links: false,        // TOUS les liens (désactivé par défaut)
  spam: true,          // 6 messages en 5 s
  mentions: true,      // 5 mentions ou plus dans un message
  words: DEFAULT_WORDS,
  exemptRoles: [],
  exemptChannels: [],
  logChannelId: null,  // salon des logs de modération (sinon : journal des actions)
  // Escalade : nombre d'avertissements sur 7 jours -> mute automatique
  escalation: [{ warns: 3, minutes: 60 }, { warns: 5, minutes: 24 * 60 }],
};

export function getAutomod(guildId) {
  return { ...AUTOMOD_DEFAULTS, ...(getSettings(guildId).automod ?? {}) };
}

// ─── Détection ──────────────────────────────────────────────────────────────────
const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', 8: 'b', '@': 'a', $: 's', '€': 'e' };

/** minuscules, sans accents, leetspeak décodé, lettres répétées réduites ("connnnard" -> "conard") */
function normalize(text) {
  return text.normalize('NFKC').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[0134578@$€]/g, c => LEET[c] ?? c)
    .replace(/(.)\1+/g, '$1');
}

const regexCache = new Map();
/** "fdp" -> trouve aussi "f.d.p", "f d p", "f-d-p" mais pas "fdpa" ou "affdp" */
function wordRegex(word) {
  if (!regexCache.has(word)) {
    const letters = [...normalize(word)].filter(c => c !== ' ');
    const body = letters.map(c => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\W_]*');
    // (?:e|s|es|x)? : accepte aussi les pluriels / féminins ("connards", "batarde")
    regexCache.set(word, new RegExp(`(?<![a-z0-9])${body}(?:e|s|es|x)?(?![a-z0-9])`, 'i'));
  }
  return regexCache.get(word);
}

export function findInsult(text, words) {
  const n = normalize(text);
  return words.find(w => wordRegex(w).test(n)) ?? null;
}

const INVITE_RE = /(discord(?:app)?\.com\/invite|discord\.gg|dsc\.gg|discord\.me|discord\.io)\/[\w-]+/i;
const LINK_RE = /https?:\/\/\S+|www\.\S+\.\S+/i;

// Anti-spam : horodatages des derniers messages par membre
const recent = new Map();

function isExempt(message, cfg) {
  const m = message.member;
  if (!m || message.author.bot || message.webhookId) return true; // bots + logs du coffre
  if (m.permissions.has(P.Administrator)) return true;
  const s = getSettings(message.guildId);
  const staff = [s.manager_role, ...(s.mod_roles ?? []), ...cfg.exemptRoles].filter(Boolean);
  if (staff.some(r => m.roles.cache.has(r))) return true;
  return cfg.exemptChannels.includes(message.channelId) || cfg.exemptChannels.includes(message.channel.parentId);
}

/** Vérifie un message. Retourne true s'il a été sanctionné. */
export async function automodCheck(message, { fromEdit = false } = {}) {
  if (!message.guildId) return false;
  const cfg = getAutomod(message.guildId);
  if (!cfg.enabled || isExempt(message, cfg)) return false;
  const text = message.content ?? '';

  let reason = null;
  if (cfg.insults && text) {
    const word = findInsult(text, cfg.words);
    if (word) reason = `Insulte / propos interdit (« ${word} »)`;
  }
  if (!reason && cfg.invites && INVITE_RE.test(text)) reason = 'Lien d\'invitation Discord interdit';
  if (!reason && cfg.links && LINK_RE.test(text)) reason = 'Les liens sont interdits';
  if (!reason && cfg.mentions && message.mentions.users.size + message.mentions.roles.size >= 5) reason = 'Mentions de masse';

  if (!reason && cfg.spam && !fromEdit) { // une modification n'est pas un nouveau message
    const now = Date.now();
    const list = (recent.get(message.author.id) ?? []).filter(t => now - t < 5000);
    list.push(now);
    recent.set(message.author.id, list);
    if (list.length >= 6) {
      recent.delete(message.author.id);
      // Spam : on efface les derniers messages et mute 5 min directement
      const msgs = await message.channel.messages.fetch({ limit: 20 }).catch(() => null);
      const own = msgs?.filter(m => m.author.id === message.author.id && now - m.createdTimestamp < 10_000);
      if (own?.size) await message.channel.bulkDelete(own, true).catch(() => {});
      await applyMute(message.member, 5 * 60_000, 'Spam', 'auto');
      await notifyChannel(message.channel, `🔇 <@${message.author.id}> a été rendu muet **5 min** pour spam.`);
      return true;
    }
  }
  if (!reason) return false;

  await message.delete().catch(() => {});
  await warn(message.member, reason, 'auto', { channel: message.channel, excerpt: text });
  return true;
}

async function notifyChannel(channel, content) {
  const msg = await channel.send({ content, allowedMentions: { parse: [] } }).catch(() => null);
  if (msg) setTimeout(() => msg.delete().catch(() => {}), 8000);
}

// ─── Sanctions ──────────────────────────────────────────────────────────────────
export function addSanction(guildId, userId, type, reason, moderatorId, durationMs = null) {
  return db.prepare('INSERT INTO sanctions (guild_id, user_id, type, reason, moderator_id, duration_ms, ts) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(guildId, userId, type, reason ?? null, moderatorId, durationMs, Date.now()).lastInsertRowid;
}
export function getSanctions(guildId, userId) {
  return db.prepare('SELECT * FROM sanctions WHERE guild_id = ? AND user_id = ? ORDER BY ts DESC').all(guildId, userId);
}
export const getSanction = (guildId, id) => db.prepare('SELECT * FROM sanctions WHERE guild_id = ? AND id = ?').get(guildId, id);
export function deleteSanction(guildId, id) {
  return db.prepare('SELECT * FROM sanctions WHERE guild_id = ? AND id = ?').get(guildId, id)
    && db.prepare('DELETE FROM sanctions WHERE guild_id = ? AND id = ?').run(guildId, id).changes > 0;
}
const recentWarns = (guildId, userId) => db.prepare(
  "SELECT COUNT(*) AS n FROM sanctions WHERE guild_id = ? AND user_id = ? AND type = 'warn' AND ts > ?",
).get(guildId, userId, Date.now() - 7 * 86_400_000).n;

export const fmtDuration = (ms) => {
  const m = Math.round(ms / 60_000);
  if (m < 60) return `${m} min`;
  if (m < 1440) return `${Math.round(m / 60)} h`;
  return `${Math.round(m / 1440)} j`;
};

const COLORS = { warn: 0xf1c40f, mute: 0xe67e22, unmute: 0x2ecc71, kick: 0xe74c3c, ban: 0x992d22, unban: 0x2ecc71 };
const LABELS = { warn: '⚠️ Avertissement', mute: '🔇 Mute', unmute: '🔊 Unmute', kick: '👢 Expulsion', ban: '🔨 Bannissement', unban: '♻️ Débannissement' };

/** Log de modération : salon dédié, sinon journal des actions. */
export async function modLog(guild, { type, userId, moderatorId, reason, durationMs, excerpt, channelId }) {
  const s = getSettings(guild.id);
  const target = getAutomod(guild.id).logChannelId ?? s.audit_channel;
  if (!target) return;
  const channel = await guild.client.channels.fetch(target).catch(() => null);
  const fields = [
    { name: 'Membre', value: `<@${userId}>`, inline: true },
    { name: 'Par', value: moderatorId === 'auto' ? '🤖 Modération auto' : `<@${moderatorId}>`, inline: true },
  ];
  if (durationMs) fields.push({ name: 'Durée', value: fmtDuration(durationMs), inline: true });
  if (reason) fields.push({ name: 'Raison', value: reason.slice(0, 1024) });
  if (excerpt) fields.push({ name: 'Message supprimé', value: `\`\`\`${excerpt.replace(/`/g, "'").slice(0, 900)}\`\`\`` });
  if (channelId) fields.push({ name: 'Salon', value: `<#${channelId}>`, inline: true });
  await channel?.send({
    embeds: [new EmbedBuilder().setColor(COLORS[type] ?? 0x95a5a6).setTitle(LABELS[type] ?? type).addFields(fields).setTimestamp()],
    allowedMentions: { parse: [] },
  }).catch(() => {});
}

async function dm(member, type, reason, durationMs) {
  const text = {
    warn: 'Tu as reçu un **avertissement**',
    mute: `Tu as été rendu **muet** pour **${durationMs ? fmtDuration(durationMs) : ''}**`,
    kick: 'Tu as été **expulsé**',
    ban: 'Tu as été **banni**',
  }[type];
  if (!text) return false;
  return member.send(`${text} sur **${member.guild.name}**.${reason ? `\n**Raison :** ${reason}` : ''}`).then(() => true, () => false);
}

/** Avertit un membre (+ mute automatique selon l'escalade). */
export async function warn(member, reason, moderatorId, { channel, excerpt } = {}) {
  const { guild } = member;
  addSanction(guild.id, member.id, 'warn', reason, moderatorId);
  await dm(member, 'warn', reason);
  await modLog(guild, { type: 'warn', userId: member.id, moderatorId, reason, excerpt, channelId: channel?.id });

  const count = recentWarns(guild.id, member.id);
  if (channel) await notifyChannel(channel, `⚠️ <@${member.id}>, ${reason.charAt(0).toLowerCase() + reason.slice(1)}. *(avertissement ${count})*`);

  // Escalade : le palier le plus haut atteint (exactement à ce nombre)
  const step = getAutomod(guild.id).escalation.filter(e => count === e.warns).at(-1);
  if (step) {
    const ms = step.minutes * 60_000;
    await applyMute(member, ms, `${count} avertissements en 7 jours`, 'auto');
    if (channel) await notifyChannel(channel, `🔇 <@${member.id}> est rendu muet **${fmtDuration(ms)}** (${count} avertissements).`);
  }
  return count;
}

export async function applyMute(member, durationMs, reason, moderatorId) {
  await member.timeout(durationMs, reason);
  addSanction(member.guild.id, member.id, 'mute', reason, moderatorId, durationMs);
  await dm(member, 'mute', reason, durationMs);
  await modLog(member.guild, { type: 'mute', userId: member.id, moderatorId, reason, durationMs });
}

export { dm as sanctionDm };
