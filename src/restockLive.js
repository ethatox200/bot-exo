import { EmbedBuilder } from 'discord.js';
import { getEvents, getLinks, getSettings } from './db.js';
import { classify, drugName } from './parser.js';
import { fmt, time } from './utils.js';
import { sendAlert } from './alerts.js';
import { playerLabel } from './report.js';
import { cutBetween, getRestockCuts } from './corrections.js';

/**
 * 📦 Suivi EN DIRECT des réappros dans le salon des alertes :
 *  1. « Réappro activée » dès que le seuil est atteint (total mis à jour à chaque dépôt)
 *  2. « Plus que 2 min » si personne ne dépose depuis un moment
 *  3. « Réappro terminée » avec le total final
 * Un suivi par drogue (ex : Weed Pure et Cocaine Pure en même temps = 2 suivis).
 */
const active = new Map(); // `${guildId}|${drogue}` -> état
const WARN_BEFORE_MS = 2 * 60_000;

/** Série de dépôts (tous joueurs) de cette drogue qui se termine par `ev`, pauses <= fenêtre. */
function currentSeries(guildId, ev, windowMs) {
  const drug = drugName(ev.item);
  const deposits = getEvents(guildId, ev.ts - 6 * 3_600_000, ev.ts + 1)
    .filter(e => e.action === 'depot' && e.override !== 'ignorer' && e.override !== 'normal'
      && classify(e.item, guildId) === 'drogue' && drugName(e.item) === drug);
  const cuts = getRestockCuts(guildId);
  const series = [];
  for (let i = deposits.length - 1; i >= 0; i--) {
    if (series.length && (series[0].ts - deposits[i].ts > windowMs || cutBetween(cuts, deposits[i].ts, series[0].ts, drug))) break;
    series.unshift(deposits[i]);
  }
  return { drug, series };
}

function buildEmbed(guildId, st, status) {
  const links = getLinks(guildId);
  const players = [...st.byPlayer].sort((a, b) => b[1] - a[1]).slice(0, 15)
    .map(([p, q]) => `└ ${playerLabel(p, links)} : ${fmt(q)}`);
  const title = {
    active: `📦 RÉAPPRO ACTIVÉE — ${st.drug}`,
    warn: `⏳ RÉAPPRO EN COURS — ${st.drug}`,
    done: `✅ Réappro terminée — ${st.drug}`,
  }[status];
  const lines = [
    `**${fmt(st.total)}x ${st.drug}** reconnus en réappro${status === 'done' ? '' : ' (mis à jour à chaque dépôt)'}`,
    `🕒 Début ${time(st.firstTs, 't')} · dernier dépôt ${time(st.lastTs, 'R')}`,
    ...players,
  ];
  if (status === 'active') lines.push(`-# Continuez à déposer sans pause de plus de ${st.windowMin} min : tout comptera en réappro.`);
  if (status === 'warn') lines.push(`⚠️ **Plus que ~2 min** pour déposer la suite (fin ${time(st.lastTs + st.windowMs, 'R')}), sinon les prochains dépôts ne compteront plus dans cette réappro.`);
  if (status === 'done') lines.push('-# Ces dépôts ne comptent pas dans les ventes. Une erreur ? `/ajuster ventes` ou `/reappro supprimer`.');
  return new EmbedBuilder()
    .setColor({ active: 0x3498db, warn: 0xf39c12, done: 0x2ecc71 }[status])
    .setTitle(title)
    .setDescription(lines.join('\n'))
    .setTimestamp();
}

/** Appelé à chaque dépôt de drogue lu en direct. */
export async function trackRestockLive(client, guildId, ev) {
  const s = getSettings(guildId);
  const windowMs = s.restock_window_min * 60_000;
  const { drug, series } = currentSeries(guildId, ev, windowMs);
  const total = series.reduce((t, e) => t + e.qty, 0);
  const mine = series.filter(e => e.player === ev.player).reduce((t, e) => t + e.qty, 0);
  const reached = (s.restock_global_threshold > 0 && total >= s.restock_global_threshold) || mine >= s.restock_threshold;
  const key = `${guildId}|${drug}`;
  let st = active.get(key);

  // Nouvelle série (la précédente est finie) : on repart de zéro
  if (st && st.firstId !== series[0]?.message_id) { await finish(guildId, st); st = null; }
  if (!reached && !st) return;

  const byPlayer = new Map();
  for (const e of series) byPlayer.set(e.player, (byPlayer.get(e.player) ?? 0) + e.qty);

  if (!st) {
    st = { guildId, drug, firstId: series[0].message_id, firstTs: series[0].ts, windowMs, windowMin: s.restock_window_min };
    Object.assign(st, { total, lastTs: ev.ts, byPlayer, warned: false });
    active.set(key, st);
    st.message = await sendAlert(client, guildId, buildEmbed(guildId, st, 'active')); // 🔔 avec mention
    return;
  }
  Object.assign(st, { total, lastTs: ev.ts, byPlayer, warned: false });
  await st.message?.edit({ embeds: [buildEmbed(guildId, st, 'active')] }).catch(() => {});
}

async function finish(guildId, st) {
  active.delete(`${guildId}|${st.drug}`);
  await st.message?.edit({ content: null, embeds: [buildEmbed(guildId, st, 'done')] }).catch(() => {});
}

/** /reappro terminer : clôt les suivis en direct (une drogue ou toutes). Retourne les drogues terminées. */
export async function finishLive(guildId, drug = null) {
  const ended = [];
  for (const st of [...active.values()]) {
    if (st.guildId !== guildId || (drug && st.drug.toLowerCase() !== drug.toLowerCase())) continue;
    ended.push(`${st.drug} (${fmt(st.total)})`);
    await finish(guildId, st);
  }
  return ended;
}

/** Réappros en direct en cours (pour le salon de statut). */
export const liveRestocks = (guildId) => [...active.values()].filter(st => st.guildId === guildId);

/** Drogues avec une réappro en cours (pour l'autocomplétion). */
export const activeDrugs = (guildId) => [...active.values()].filter(st => st.guildId === guildId).map(st => st.drug);

/** Toutes les 20 s : avertissement « plus que 2 min », puis fin de réappro. */
export function startRestockLiveTimer(client) {
  setInterval(async () => {
    const now = Date.now();
    for (const st of [...active.values()]) {
      const idle = now - st.lastTs;
      if (idle > st.windowMs) {
        await finish(st.guildId, st).catch(() => {});
      } else if (!st.warned && idle >= st.windowMs - WARN_BEFORE_MS) {
        st.warned = true;
        await st.message?.edit({ embeds: [buildEmbed(st.guildId, st, 'warn')] }).catch(() => {});
        // Message séparé (avec mention) pour que ce soit vu
        await sendAlert(client, st.guildId, new EmbedBuilder().setColor(0xf39c12)
          .setTitle(`⏳ Attention — réappro ${st.drug}`)
          .setDescription(`Plus que **~2 minutes** pour déposer la suite de la réappro (**${fmt(st.total)}x** déjà reconnus).\nPassé ${time(st.lastTs + st.windowMs, 't')}, les prochains dépôts ne compteront plus en réappro.`));
      }
    }
  }, 20_000);
}
