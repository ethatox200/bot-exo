import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags } from 'discord.js';
import { db } from './db.js';
import { time } from './utils.js';

db.exec(`
  CREATE TABLE IF NOT EXISTS rp_events (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id    TEXT NOT NULL,
    channel_id  TEXT NOT NULL,
    message_id  TEXT,
    title       TEXT NOT NULL,
    description TEXT,
    start_ts    INTEGER NOT NULL,
    creator_id  TEXT NOT NULL,
    role_id     TEXT,
    reminded    INTEGER NOT NULL DEFAULT 0,
    cancelled   INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS rp_event_rsvp (
    event_id INTEGER NOT NULL,
    user_id  TEXT NOT NULL,
    status   TEXT NOT NULL,   -- yes | no | maybe
    PRIMARY KEY (event_id, user_id)
  );
`);

const STATUS = {
  yes: { emoji: '✅', label: 'Présent', style: ButtonStyle.Success },
  maybe: { emoji: '❔', label: 'Peut-être', style: ButtonStyle.Secondary },
  no: { emoji: '❌', label: 'Absent', style: ButtonStyle.Danger },
};

export const getEvent = (id) => db.prepare('SELECT * FROM rp_events WHERE id = ?').get(id);
const rsvps = (id) => db.prepare('SELECT * FROM rp_event_rsvp WHERE event_id = ?').all(id);

export function buildEventMessage(ev) {
  const list = rsvps(ev.id);
  const by = (st) => list.filter(r => r.status === st).map(r => `<@${r.user_id}>`);
  const col = (st) => {
    const users = by(st);
    const shown = users.slice(0, 25).join('\n') || '*personne*';
    return users.length > 25 ? `${shown}\n*+${users.length - 25} autres*` : shown;
  };
  const past = ev.start_ts < Date.now();

  const embed = new EmbedBuilder()
    .setColor(ev.cancelled ? 0x7f8c8d : past ? 0x95a5a6 : 0xe67e22)
    .setTitle(`${ev.cancelled ? '🚫 [ANNULÉ] ' : '📅 '}${ev.title}`)
    .setDescription([
      ev.description,
      '',
      `🕒 **${time(ev.start_ts, 'F')}** (${time(ev.start_ts, 'R')})`,
      `👤 Organisé par <@${ev.creator_id}>`,
    ].filter(x => x !== null && x !== undefined).join('\n'))
    .addFields(Object.entries(STATUS).map(([st, s]) => ({ name: `${s.emoji} ${s.label} (${by(st).length})`, value: col(st), inline: true })))
    .setFooter({ text: `Événement #${ev.id}${past ? ' · terminé' : ' · rappel 30 min avant'}` });

  const row = new ActionRowBuilder().addComponents(Object.entries(STATUS).map(([st, s]) =>
    new ButtonBuilder().setCustomId(`event:${st}:${ev.id}`).setEmoji(s.emoji).setLabel(s.label).setStyle(s.style)
      .setDisabled(!!ev.cancelled || past)));
  return { embeds: [embed], components: [row] };
}

/** Clic sur ✅ / ❔ / ❌ */
export async function handleEventInteraction(interaction) {
  const [, status, id] = interaction.customId.split(':');
  const ev = getEvent(Number(id));
  if (!ev || ev.cancelled) return interaction.reply({ content: '❌ Cet événement n\'existe plus.', flags: MessageFlags.Ephemeral });
  const current = db.prepare('SELECT status FROM rp_event_rsvp WHERE event_id = ? AND user_id = ?').get(ev.id, interaction.user.id)?.status;
  if (current === status) {
    db.prepare('DELETE FROM rp_event_rsvp WHERE event_id = ? AND user_id = ?').run(ev.id, interaction.user.id); // re-clic = retirer
  } else {
    db.prepare('INSERT INTO rp_event_rsvp (event_id, user_id, status) VALUES (?, ?, ?) ON CONFLICT(event_id, user_id) DO UPDATE SET status = excluded.status')
      .run(ev.id, interaction.user.id, status);
  }
  return interaction.update(buildEventMessage(ev));
}

/** ⏰ Rappels 30 min avant + mise à jour des événements passés. Toutes les minutes. */
export function startEventScheduler(client) {
  const tick = async () => {
    const now = Date.now();
    const due = db.prepare('SELECT * FROM rp_events WHERE cancelled = 0 AND reminded = 0 AND start_ts - ? <= ?').all(now, 30 * 60_000);
    for (const ev of due) {
      db.prepare('UPDATE rp_events SET reminded = 1 WHERE id = ?').run(ev.id);
      if (ev.start_ts < now - 60 * 60_000) continue; // trop vieux (bot éteint) : pas de rappel
      const channel = await client.channels.fetch(ev.channel_id).catch(() => null);
      const going = rsvps(ev.id).filter(r => r.status !== 'no').map(r => r.user_id);
      const msgUrl = ev.message_id ? `https://discord.com/channels/${ev.guild_id}/${ev.channel_id}/${ev.message_id}` : '';
      await channel?.send({
        content: `⏰ **${ev.title}** commence ${time(ev.start_ts, 'R')} !${going.length ? '' : '\n*Personne d\'inscrit pour l\'instant.*'}\n${msgUrl}`,
        allowedMentions: { parse: [] },
      }).catch(() => {});
      // Mentions par paquets (Discord : 2000 caractères et 100 mentions max par message)
      for (let i = 0; i < going.length; i += 50) {
        const part = going.slice(i, i + 50);
        await channel?.send({ content: part.map(id => `<@${id}>`).join(' '), allowedMentions: { users: part } }).catch(() => {});
      }
      for (const uid of going) {
        const user = await client.users.fetch(uid).catch(() => null);
        await user?.send(`⏰ Rappel : **${ev.title}** commence ${time(ev.start_ts, 'R')} (${time(ev.start_ts, 't')}). ${msgUrl}`).catch(() => {});
      }
    }
    // Événements qui viennent de passer : on grise les boutons (une seule fois)
    const ended = db.prepare('SELECT * FROM rp_events WHERE cancelled = 0 AND reminded = 1 AND start_ts BETWEEN ? AND ?').all(now - 2 * 60_000, now);
    for (const ev of ended) {
      const channel = await client.channels.fetch(ev.channel_id).catch(() => null);
      const msg = ev.message_id && await channel?.messages.fetch(ev.message_id).catch(() => null);
      await msg?.edit(buildEventMessage(ev)).catch(() => {});
    }
  };
  setInterval(() => tick().catch(err => console.error('Événements :', err.message)), 60_000);
}
