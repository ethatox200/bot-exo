import { EmbedBuilder } from 'discord.js';
import { getEvents, getLinks, getSettings } from './db.js';
import { classify, drugName, normalize } from './parser.js';
import { fmt, time } from './utils.js';
import { sendAlert } from './alerts.js';
import { playerLabel } from './report.js';

/**
 * 🧪 Alerte « Réappro prévue » (ALERTE SEULEMENT : ne change aucun calcul).
 * Beaucoup de drogue BRUTE (non purifiée, ex : « Cocaïne ») qui passe par le coffre = une réappro
 * de la drogue Pure correspondante arrive bientôt (brute déposée → reprise → purifiée → redéposée).
 * Règle : dépôts OU retraits de brute d'une même drogue, sans pause > fenêtre de réappro (15 min),
 * total ≥ seuil de réappro (300) → une alerte par série.
 */

/** "Cocaine Pure" → "cocaine". */
const pureBase = (pureName) => normalize(pureName).replace(/\bpure\b/, '').replace(/\s+/g, ' ').trim();

/** Bases connues : drogues du groupe + celles des drogues Pure vues dans les logs. */
function knownBases(events) {
  const set = new Set(['cocaine', 'weed', 'sporex', 'venia', 'bmagic', 'mexicana']);
  for (const e of events) if (classify(e.item, e.guild_id) === 'drogue') set.add(pureBase(drugName(e.item)));
  return [...set].filter(Boolean);
}

/** Mot de base de la drogue dont cet objet brut est la matière (ex : « Cocaïne » → cocaine), sinon null. */
function rawBaseOf(item, bases, guildId = null) {
  if (classify(item, guildId)) return null; // déjà Pure, ou argent sale
  const words = normalize(item).split(/[^a-z0-9]+/);
  return bases.find(b => words.includes(b)) ?? null;
}

const alerted = new Set(); // `${guildId}|${id du 1er mouvement de la série}` déjà signalées
const lastAlert = new Map(); // `${guildId}|${drogue}` -> heure de la dernière alerte
const COOLDOWN_MS = 3 * 3_600_000; // 1 alerte par drogue toutes les 3 h (brute déposée puis reprise = même réappro)
const prepSeen = new Map(); // `${guildId}|${drogue}` -> { item, total, lastTs } (pour le salon de statut)

/** Brutes passées en grande quantité dans la dernière heure (= réappro prévue bientôt). */
export const pendingPreps = (guildId, now = Date.now()) =>
  [...prepSeen.values()].filter(p => p.guildId === guildId && now - p.lastTs < 3_600_000);

/** Appelé à chaque log lu en direct. */
export async function trackRawPrep(client, guildId, ev) {
  const s = getSettings(guildId);
  const threshold = s.restock_global_threshold || s.restock_threshold;
  if (!threshold) return;
  const events = getEvents(guildId, ev.ts - 6 * 3_600_000, ev.ts + 1);
  const base = rawBaseOf(ev.item, knownBases(events), guildId);
  if (!base) return;

  // Série de mouvements de cette brute qui se termine par ce log (pauses ≤ fenêtre)
  const windowMs = s.restock_window_min * 60_000;
  const moves = events.filter(e => e.override !== 'ignorer' && rawBaseOf(e.item, [base], guildId) === base);
  const series = [];
  for (let i = moves.length - 1; i >= 0; i--) {
    if (series.length && series[0].ts - moves[i].ts > windowMs) break;
    series.unshift(moves[i]);
  }
  const total = series.reduce((t, e) => t + e.qty, 0);
  const key = `${guildId}|${series[0]?.message_id}`;
  if (total >= threshold) prepSeen.set(`${guildId}|${base}`, { guildId, item: series.at(-1).item, total, lastTs: ev.ts });
  if (total < threshold || alerted.has(key)) return;
  alerted.add(key);
  const drugKey = `${guildId}|${base}`;
  if (ev.ts - (lastAlert.get(drugKey) ?? 0) < COOLDOWN_MS) return;
  lastAlert.set(drugKey, ev.ts);
  if (alerted.size > 500) alerted.delete(alerted.values().next().value);

  const byPlayer = new Map();
  for (const e of series) byPlayer.set(e.player, (byPlayer.get(e.player) ?? 0) + e.qty);
  const links = getLinks(guildId);
  const item = series.at(-1).item;
  await sendAlert(client, guildId, new EmbedBuilder()
    .setColor(0x9b59b6)
    .setTitle(`🧪 Réappro prévue — ${item}`)
    .setDescription([
      `**${fmt(total)}x ${item}** (non purifiée) passés par le coffre depuis ${time(series[0].ts, 't')}.`,
      'Une **réappro** de la version **Pure** devrait arriver bientôt.',
      ...[...byPlayer].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([p, q]) => `└ ${playerLabel(p, links)} : ${fmt(q)}`),
      '-# Alerte seulement : rien n\'est changé dans les ventes.',
    ].join('\n')));
}
