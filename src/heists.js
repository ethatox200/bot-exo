import { db, getLinks, getSettings } from './db.js';

db.exec(`
  CREATE TABLE IF NOT EXISTS heists (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id TEXT NOT NULL,
    user_id  TEXT NOT NULL,
    name     TEXT NOT NULL,       -- nom RP (via /lier) ou pseudo Discord au moment de la déclaration
    type     TEXT NOT NULL,       -- atm | superette
    amount   INTEGER NOT NULL,    -- argent sale récupéré
    ts       INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_heists_guild_ts ON heists(guild_id, ts);
`);

// Pour ajouter un type : une ligne ici + une ligne dans commands/index.js
// cooldownH = délai entre 2 déclarations du même type par personne (défaut 1 h)
// noButton = pas de bouton dans le message des braquages (reste dans /ajuster braquage et la commande)
export const HEIST_TYPES = {
  atm: { label: 'ATM', emoji: '🏧', article: 'un ATM', feminine: false },
  superette: { label: 'Supérette', emoji: '🏪', article: 'une supérette', feminine: true },
  cambriolage: { label: 'Cambriolage', emoji: '🏠', article: 'un cambriolage', feminine: false },
  gofast: { label: 'Go Fast', emoji: '🚗', article: 'un go fast', feminine: false, cooldownH: 24 },
};

/** Salaire ($) par action, modifiable avec /braquages paie (défaut 300 $ chacun). */
export const getHeistPay = (guildId) => ({
  ...Object.fromEntries(Object.keys(HEIST_TYPES).map(k => [k, 300])),
  ...(getSettings(guildId).heist_pay ?? {}),
});

/** Délai (heures) entre 2 déclarations du même type par personne, modifiable avec /braquages delai (0 = pas de limite). */
export const getHeistCooldowns = (guildId) => ({
  ...Object.fromEntries(Object.entries(HEIST_TYPES).map(([k, t]) => [k, t.cooldownH ?? 1])),
  ...(getSettings(guildId).heist_cooldown ?? {}),
});

/** "🏧 2 · 🏪 1 · 🏠 3" (seulement les types > 0) */
export const heistCounts = (obj) => Object.entries(HEIST_TYPES)
  .filter(([k]) => obj[k]).map(([k, t]) => `${t.emoji} ${obj[k]}`).join(' · ');

/** Totaux de la semaine, tous types affichés (même à 0) : "🏧 ATM **5** · 🏪 Supérette **0** · … · Total **9**" */
export function heistTotals(players) {
  const tot = Object.fromEntries(Object.keys(HEIST_TYPES).map(k => [k, 0]));
  let all = 0;
  for (const p of players) for (const k of Object.keys(tot)) { tot[k] += p[k] ?? 0; all += p[k] ?? 0; }
  return Object.entries(HEIST_TYPES).map(([k, t]) => `${t.emoji} ${t.label} **${tot[k]}**`).join(' · ') + ` · Total **${all}**`;
}

/** Nom à utiliser pour un membre : son nom RP lié (/lier), sinon son pseudo Discord. */
export function nameFor(guildId, userId, fallback) {
  const rp = [...getLinks(guildId)].find(([, id]) => id === userId)?.[0];
  if (!rp) return fallback;
  // Retrouve l'écriture exacte du nom RP dans les logs (majuscules)
  const row = db.prepare('SELECT player FROM events WHERE guild_id = ? AND lower(player) = ? LIMIT 1').get(guildId, rp);
  return row?.player ?? rp;
}

export function addHeist(guildId, userId, name, type, amount) {
  return Number(db.prepare('INSERT INTO heists (guild_id, user_id, name, type, amount, ts) VALUES (?, ?, ?, ?, ?, ?)')
    .run(guildId, userId, name, type, amount, Date.now()).lastInsertRowid);
}

export function getHeists(guildId, since = 0, until = Number.MAX_SAFE_INTEGER) {
  return db.prepare('SELECT * FROM heists WHERE guild_id = ? AND ts >= ? AND ts < ? ORDER BY ts').all(guildId, since, until);
}

export const getHeist = (guildId, id) => db.prepare('SELECT * FROM heists WHERE guild_id = ? AND id = ?').get(guildId, id);
export const deleteHeist = (guildId, id) => db.prepare('DELETE FROM heists WHERE guild_id = ? AND id = ?').run(guildId, id).changes > 0;
