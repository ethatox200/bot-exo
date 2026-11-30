import { db, getSettings, setSetting } from './db.js';

// ─── 📦 Plages de réappro déclarées (/reappro) ─────────────────────────────────
// Pendant une plage, TOUS les dépôts de drogue (de tout le monde, ou des joueurs choisis)
// comptent comme réappro : ils ne touchent pas aux ventes.

export const getRestockWindows = (guildId) => getSettings(guildId).restock_windows ?? [];

export function addRestockWindow(guildId, { start, end, player = null, reason = null, by }) {
  const list = getRestockWindows(guildId);
  const id = (list.reduce((m, w) => Math.max(m, w.id), 0) || 0) + 1;
  setSetting(guildId, 'restock_windows', [...list, { id, start, end, player, reason, by }].slice(-200));
  return id;
}

export function removeRestockWindow(guildId, id) {
  const list = getRestockWindows(guildId);
  const next = list.filter(w => w.id !== id);
  setSetting(guildId, 'restock_windows', next);
  return next.length !== list.length;
}

/** Ce dépôt tombe-t-il dans une plage de réappro déclarée ? */
export function inRestockWindow(windows, event) {
  return windows.some(w => event.ts >= w.start && event.ts <= w.end
    && (!w.player || w.player.toLowerCase() === event.player.toLowerCase()));
}

// ─── ✏️ Ajustements manuels (/ajuster) ─────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS adjustments (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id TEXT NOT NULL,
    player   TEXT NOT NULL,
    kind     TEXT NOT NULL,     -- ventes | salaire
    amount   INTEGER NOT NULL,  -- + ou -
    reason   TEXT,
    by       TEXT NOT NULL,
    ts       INTEGER NOT NULL
  );
`);

export function addAdjustment(guildId, player, kind, amount, reason, by, ts = Date.now()) {
  return Number(db.prepare('INSERT INTO adjustments (guild_id, player, kind, amount, reason, by, ts) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(guildId, player, kind, amount, reason, by, ts).lastInsertRowid);
}
export const getAdjustments = (guildId, since = 0, until = Number.MAX_SAFE_INTEGER) =>
  db.prepare('SELECT * FROM adjustments WHERE guild_id = ? AND ts >= ? AND ts < ? ORDER BY ts').all(guildId, since, until);
export const getAdjustment = (guildId, id) => db.prepare('SELECT * FROM adjustments WHERE guild_id = ? AND id = ?').get(guildId, id);
export const deleteAdjustment = (guildId, id) => db.prepare('DELETE FROM adjustments WHERE guild_id = ? AND id = ?').run(guildId, id).changes > 0;
