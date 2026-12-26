import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, renameSync } from 'node:fs';

mkdirSync('data', { recursive: true });

// 📥 Restauration (/sauvegarde restaurer) : la base envoyée attend dans data/restore-pending.db.
// Au démarrage, l'ancienne base est mise de côté dans data/backups/ puis remplacée.
if (existsSync('data/restore-pending.db')) {
  mkdirSync('data/backups', { recursive: true });
  if (existsSync('data/mbc.db')) {
    renameSync('data/mbc.db', `data/backups/mbc-avant-restauration-${Date.now()}.db`);
  }
  renameSync('data/restore-pending.db', 'data/mbc.db');
  console.log('📥 Base restaurée depuis la sauvegarde envoyée');
}

export const db = new DatabaseSync('data/mbc.db');

db.exec(`
  CREATE TABLE IF NOT EXISTS events (
    message_id TEXT PRIMARY KEY,
    guild_id   TEXT NOT NULL,
    ts         INTEGER NOT NULL,
    player     TEXT NOT NULL,
    action     TEXT NOT NULL,      -- 'retrait' | 'depot'
    qty        INTEGER NOT NULL,
    item       TEXT NOT NULL,
    override   TEXT                -- NULL | 'appro' | 'normal' | 'ignorer'
  );
  CREATE INDEX IF NOT EXISTS idx_events_guild_ts ON events(guild_id, ts);

  CREATE TABLE IF NOT EXISTS tickets (
    channel_id TEXT PRIMARY KEY,
    guild_id   TEXT NOT NULL,
    number     INTEGER NOT NULL,
    type       TEXT NOT NULL,
    opener_id  TEXT NOT NULL,
    claimed_by TEXT,
    created_at INTEGER NOT NULL,
    closed_at  INTEGER,
    closed_by  TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_tickets_open ON tickets(guild_id, opener_id, type, closed_at);

  -- Salaires versés : une ligne par joueur et par semaine (period_start = début de la semaine)
  CREATE TABLE IF NOT EXISTS payments (
    guild_id     TEXT NOT NULL,
    period_start INTEGER NOT NULL,
    player       TEXT NOT NULL,
    amount       INTEGER NOT NULL,
    paid_by      TEXT NOT NULL,
    ts           INTEGER NOT NULL,
    PRIMARY KEY (guild_id, period_start, player)
  );

  -- Nom RP -> compte Discord
  CREATE TABLE IF NOT EXISTS links (
    guild_id TEXT NOT NULL,
    player   TEXT NOT NULL,
    user_id  TEXT NOT NULL,
    PRIMARY KEY (guild_id, player)
  );

  CREATE TABLE IF NOT EXISTS settings (
    guild_id TEXT NOT NULL,
    key      TEXT NOT NULL,
    value    TEXT NOT NULL,
    PRIMARY KEY (guild_id, key)
  );
`);

// Migrations (colonnes ajoutées après coup)
const ticketCols = db.prepare('PRAGMA table_info(tickets)').all().map(c => c.name);
if (!ticketCols.includes('decision')) db.exec('ALTER TABLE tickets ADD COLUMN decision TEXT');
const eventCols = db.prepare('PRAGMA table_info(events)').all().map(c => c.name);
// 📦 Salon d'où vient chaque action (plusieurs coffres). NULL = anciens logs = coffre principal (log_channel)
if (!eventCols.includes('channel_id')) db.exec('ALTER TABLE events ADD COLUMN channel_id TEXT');
if (!ticketCols.includes('rp_name')) db.exec('ALTER TABLE tickets ADD COLUMN rp_name TEXT'); // nom RP donné dans la candidature

// ⚙️ Réglages par défaut du serveur MBC uniquement (salons / rôles de CE serveur).
// Un autre serveur démarre vierge et se configure avec /config, /tableau, /sanction salon…
export const MBC_GUILD_ID = '1576402721324400820';
const MBC_DEFAULTS = {
  log_channel: '1576434280161353839',
  manager_role: '1576640303207682119', // rôle qui a accès aux commandes du bot
  recap_channel: '1576434141845520504', // salon des récaps de fin de semaine (/config recap)
  voice: { hubId: '1576666077029728457', categoryId: '1576430622757363813' },
  mod_roles: ['1576611597625856110', '1576609417917497485', '1576419498741731448'],
  absence_channel: '1576432108178767983',
  welcome: { channelId: '1576431003751288992' },
  join_roles: ['1576425405123133590'], // Citoyen
  recruit_roles: { give: ['1576608921550856363'], remove: ['1576425405123133590'] },
  sanction_channel: '1576434232727830729',
  mode_ping_role: '1576608921550856363', // ♠️ Membre : pingé quand le groupe passe en réappro / en vente (/mode)
  sanction_roles: ['1576663305207152790', '1576663367156891811', '1576663693738119248'], // Sanction 1 / 2 / 3
};

const DEFAULTS = {
  log_channel: null,         // coffre principal (logs + stock : stock_baseline / stock_message)
  log_channel_name: null,    // nom affiché du coffre principal
  extra_log_channels: [],    // autres coffres : [{ id, name }] (stock : stock_baseline@<id> / stock_message@<id>)
  manager_role: null, // rôle qui a accès aux commandes du bot (les admins du serveur ont toujours accès)
  period_start: 0,
  max_carry: 70,            // ce qu'une personne peut porter sur elle (indicatif)
  restock_threshold: 300,   // dépôts cumulés >= X sur la fenêtre = réappro (max 70 par dépôt en jeu)
  restock_global_threshold: 300, // grosse arrivée TOUS JOUEURS CONFONDUS (même drogue, sans pause) = réappro
  restock_window_min: 15,   // fenêtre (minutes) dans laquelle les dépôts sont additionnés
  salary_per_unit: 10,      // salaire ($) par drogue vendue
  dashboard: null,          // { channelId, messageId } du tableau de bord auto
  recap_channel: null,      // salon des récaps de fin de semaine (/config recap)
  weekly: { enabled: true, day: 1, hour: 0 }, // clôture auto : jour (0=dimanche, 1=lundi...) + heure (heure du PC)
  weekly_last_close: null,  // dernière clôture auto effectuée (timestamp)
  extra_drugs: [],          // 🌿 objets SANS « Pure » comptés comme drogue (/config drogue-ajouter)
  cash_hold_hours: 0,       // ⏱️ argent sale repris il y a plus de X h puis redéposé = compté ramené (0 = jamais)
  money_check_percent: 50,  // ⚠️ si argent ramené < X % du minimum possible des ventes (0 = désactivé)
  periods: [],              // semaines clôturées : [{ start, end }]
  alerts: null,             // { channelId, since, big_withdrawal, low_stock_default, low_stock: {drogue: seuil}, money_hours }
  alerts_low_state: {},     // drogues actuellement en alerte stock bas
  alerts_money_done: [],    // retraits déjà signalés (argent pas ramené)
  tickets: { staffRole: null, roles: {}, categoryId: null, logChannelId: null }, // roles = { type: [roleIds] } // système de tickets
  voice: { hubId: null, categoryId: null },            // salons vocaux temporaires : { hubId, categoryId, nameTemplate, defaultLimit }
  automod: null,            // voir AUTOMOD_DEFAULTS (moderation.js)
  mod_roles: [],          // rôles qui peuvent utiliser /mod et /automod
  absence_channel: null,  // salon où annoncer les absences
  goals: {},                // objectifs hebdo : { sales, money }
  welcome: { channelId: null }, // { channelId, text, image }
  goodbye: { channelId: null }, // 👋 départs : { channelId, text, image } (/depart)
  server_logs: null,        // 🕵️ logs du serveur (/logs) : { channelId, channels: { categorie: salon }, disabled: [], ignored: [] }
  weapons: null,            // suivi des armes : { words, alert_qty, alert_minutes }
  antiraid: null,           // voir ANTIRAID_DEFAULTS (antiraid.js)
  join_roles: [],          // rôles donnés automatiquement à l'arrivée sur le serveur
  audit_channel: null,      // salon du journal des actions (/journal)
  audit_readers: [],        // rôles qui lisent le journal (eux seuls peuvent le déplacer)
  recruit_roles: { give: [], remove: [] }, // rôles donnés / retirés quand une candidature est acceptée
  carry_hours: 24,          // drogue prise X h avant une clôture et rendue après = déduite la semaine suivante
  stock_message: null,      // { channelId, messageId } du message de stock auto (si salon dédié)
  stock_baseline: {},       // { "Weed Pure À 99": { qty, ts } } : stock réel donné via /stock corriger
  sanction_channel: null,
  mode_ping_role: null,     // rôle pingé quand le groupe passe en réappro / en vente (/mode)
  sanction_roles: [],       // Sanction 1 / 2 / 3
};

export function getSettings(guildId) {
  const rows = db.prepare('SELECT key, value FROM settings WHERE guild_id = ?').all(guildId);
  const s = { ...DEFAULTS, ...(guildId === MBC_GUILD_ID ? MBC_DEFAULTS : {}) };
  for (const r of rows) s[r.key] = JSON.parse(r.value);
  return s;
}

export function setSetting(guildId, key, value) {
  db.prepare(`
    INSERT INTO settings (guild_id, key, value) VALUES (?, ?, ?)
    ON CONFLICT(guild_id, key) DO UPDATE SET value = excluded.value
  `).run(guildId, key, JSON.stringify(value));
}

/** Retourne true si l'événement est nouveau. */
export function insertEvent(e) {
  const res = db.prepare(`
    INSERT OR IGNORE INTO events (message_id, guild_id, ts, player, action, qty, item, channel_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(e.message_id, e.guild_id, e.ts, e.player, e.action, e.qty, e.item, e.channel_id ?? null);
  return res.changes > 0;
}

// 🔗 Noms fusionnés (/classement fusionner) : { "ancien nom (minuscules)": "Nom gardé" }
export const getAliases = (guildId) => getSettings(guildId).player_aliases ?? {};
/** Nom réel d'un joueur (applique les fusions). */
export const realName = (aliases, name) => aliases[name?.toLowerCase()] ?? name;

export function getEvents(guildId, since = 0, until = Number.MAX_SAFE_INTEGER) {
  const rows = db.prepare('SELECT * FROM events WHERE guild_id = ? AND ts >= ? AND ts < ? ORDER BY ts, message_id')
    .all(guildId, since, until);
  const aliases = getAliases(guildId);
  if (!Object.keys(aliases).length) return rows;
  for (const r of rows) r.player = realName(aliases, r.player);
  return rows;
}

export function setOverride(guildId, messageId, override) {
  return db.prepare('UPDATE events SET override = ? WHERE guild_id = ? AND message_id = ?')
    .run(override, guildId, messageId).changes > 0;
}

/** Recherche d'items (autocomplétion : 100 max). */
export function searchItems(guildId, query) {
  return db.prepare(`
    SELECT DISTINCT item FROM events WHERE guild_id = ? AND item LIKE ? ORDER BY item LIMIT 100
  `).all(guildId, `%${query}%`).map(r => r.item);
}

/** TOUS les items distincts vus dans les logs (sans limite). */
export function allItems(guildId) {
  return db.prepare('SELECT DISTINCT item FROM events WHERE guild_id = ? ORDER BY item').all(guildId).map(r => r.item);
}

// ─── 📦 Coffres (un salon de logs = un coffre = un stock) ───
/** Tous les coffres : le principal (log_channel) puis les autres. [{ id, name, main }] */
export function getCoffres(guildId) {
  const s = getSettings(guildId);
  const list = [];
  if (s.log_channel) list.push({ id: s.log_channel, name: s.log_channel_name || 'Coffre principal', main: true });
  for (const c of s.extra_log_channels ?? []) if (c.id !== s.log_channel) list.push({ id: c.id, name: c.name, main: false });
  return list;
}
/** Coffre par identifiant de salon ou par nom (autocomplétion de l'option `coffre`). */
export function findCoffre(guildId, value) {
  if (!value) return null;
  const v = String(value).trim().toLowerCase();
  return getCoffres(guildId).find(c => c.id === v.replace(/\D/g, '') || c.name.toLowerCase() === v) ?? null;
}
/** Suggestions pour une option `coffre` (25 max). */
export function coffreChoices(guildId, query = '', { extraOnly = false } = {}) {
  const q = query.toLowerCase();
  return getCoffres(guildId).filter(c => (!extraOnly || !c.main) && c.name.toLowerCase().includes(q)).slice(0, 25)
    .map(c => ({ name: `${c.name}${c.main ? ' (principal)' : ''}`.slice(0, 100), value: c.id }));
}
export const isLogChannel = (guildId, channelId) => getCoffres(guildId).some(c => c.id === channelId);
/** Clé de réglage propre à un coffre : "stock_baseline" (principal) / "stock_baseline@<id>" (autres). */
export const coffreKey = (key, coffre) => (coffre && !coffre.main ? `${key}@${coffre.id}` : key);

/** Actions d'un seul coffre (les anciens logs sans salon comptent pour le coffre principal). */
export function getCoffreEvents(guildId, coffre) {
  return coffre.main
    ? db.prepare('SELECT * FROM events WHERE guild_id = ? AND (channel_id = ? OR channel_id IS NULL) ORDER BY ts, message_id').all(guildId, coffre.id)
    : db.prepare('SELECT * FROM events WHERE guild_id = ? AND channel_id = ? ORDER BY ts, message_id').all(guildId, coffre.id);
}

export function lastEventId(guildId, coffre = null) {
  const sql = !coffre ? 'SELECT message_id FROM events WHERE guild_id = ? ORDER BY ts DESC LIMIT 1'
    : coffre.main ? 'SELECT message_id FROM events WHERE guild_id = ? AND (channel_id = ? OR channel_id IS NULL) ORDER BY ts DESC LIMIT 1'
      : 'SELECT message_id FROM events WHERE guild_id = ? AND channel_id = ? ORDER BY ts DESC LIMIT 1';
  const id = (coffre ? db.prepare(sql).get(guildId, coffre.id) : db.prepare(sql).get(guildId))?.message_id;
  return id ? id.split('#')[0] : null; // "123#1" -> id du message Discord
}

// ─── Paiements ───
export function getPayments(guildId, periodStart) {
  const rows = db.prepare('SELECT * FROM payments WHERE guild_id = ? AND period_start = ?').all(guildId, periodStart);
  return new Map(rows.map(r => [r.player.toLowerCase(), r]));
}
export function addPayment(guildId, periodStart, player, amount, paidBy) {
  db.prepare(`
    INSERT INTO payments (guild_id, period_start, player, amount, paid_by, ts) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(guild_id, period_start, player) DO UPDATE SET amount = excluded.amount, paid_by = excluded.paid_by, ts = excluded.ts
  `).run(guildId, periodStart, player, amount, paidBy, Date.now());
}
export function removePayment(guildId, periodStart, player) {
  return db.prepare('DELETE FROM payments WHERE guild_id = ? AND period_start = ? AND player = ? COLLATE NOCASE')
    .run(guildId, periodStart, player).changes > 0;
}

// ─── Liens nom RP -> Discord ───
export function getLinks(guildId) {
  const rows = db.prepare('SELECT player, user_id FROM links WHERE guild_id = ?').all(guildId);
  return new Map(rows.map(r => [r.player.toLowerCase(), r.user_id]));
}
export function setLink(guildId, player, userId) {
  db.prepare(`
    INSERT INTO links (guild_id, player, user_id) VALUES (?, ?, ?)
    ON CONFLICT(guild_id, player) DO UPDATE SET user_id = excluded.user_id
  `).run(guildId, player, userId);
}
export function removeLink(guildId, player) {
  return db.prepare('DELETE FROM links WHERE guild_id = ? AND player = ? COLLATE NOCASE').run(guildId, player).changes > 0;
}

export function searchPlayers(guildId, query) {
  const aliases = getAliases(guildId);
  const names = db.prepare(`
    SELECT DISTINCT player FROM events WHERE guild_id = ? AND player LIKE ? ORDER BY player LIMIT 50
  `).all(guildId, `%${query}%`).map(r => realName(aliases, r.player));
  return [...new Set(names)].slice(0, 25);
}

// Migration unique : fenêtre de réappro passée de 5 à 15 min (une base restaurée gardait 5)
for (const { guild_id } of db.prepare("SELECT guild_id FROM settings WHERE key = 'restock_window_min' AND value = '5'").all()) {
  if (db.prepare("SELECT 1 FROM settings WHERE guild_id = ? AND key = 'migr_window15'").get(guild_id)) continue;
  setSetting(guild_id, 'restock_window_min', 15);
  setSetting(guild_id, 'migr_window15', true);
}
