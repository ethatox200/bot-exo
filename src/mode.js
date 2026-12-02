import { EmbedBuilder } from 'discord.js';
import { getEvents, getLinks, getSettings, setSetting } from './db.js';
import { classify, drugName } from './parser.js';
import { fmt, time } from './utils.js';
import { playerLabel } from './report.js';
import { getRestockWindows } from './corrections.js';
import { liveRestocks } from './restockLive.js';
import { pendingPreps } from './prep.js';

/**
 * 🚦 Salon « statut » : un message mis à jour tout seul qui dit si le groupe est
 *  - 🔴 en MODE RÉAPPRO (réappro en cours → ventes interdites), ou
 *  - 🟢 en MODE VENTE, avec qui est en vente (drogue en main) et qui est en réappro.
 * Affichage seulement : ne change aucun calcul de ventes / salaires.
 */

const MAX_LINES = 25;

/** État actuel du groupe. */
export function getModeState(guildId, now = Date.now()) {
  const s = getSettings(guildId);
  const live = liveRestocks(guildId);
  const windows = getRestockWindows(guildId).filter(w => w.start <= now && w.end >= now);
  const globalWindows = windows.filter(w => !w.player);
  const restock = live.length > 0 || globalWindows.length > 0;
  const restockStart = Math.min(...live.map(st => st.firstTs), ...globalWindows.map(w => w.start));

  // Qui est en réappro (déposants de la réappro en cours + /reappro lancer pour un joueur)
  const restockers = new Map(); // nom en minuscules -> { name, qty, drugs:Set }
  const addRestocker = (name, qty, drug) => {
    const k = name.toLowerCase();
    const r = restockers.get(k) ?? { name, qty: 0, drugs: new Set() };
    r.qty += qty;
    if (drug) r.drugs.add(drug);
    restockers.set(k, r);
  };
  for (const st of live) for (const [p, q] of st.byPlayer) addRestocker(p, q, st.drug);
  // Réappros déclarées (/reappro lancer) : ceux qui déposent de la drogue pendant la plage
  const liveNames = new Set(live.flatMap(st => [...st.byPlayer.keys()].map(p => `${p.toLowerCase()}|${st.drug}`)));
  if (windows.length) {
    for (const e of getEvents(guildId, Math.min(...windows.map(w => w.start)), now + 1)) {
      if (e.action !== 'depot' || e.override === 'ignorer' || classify(e.item) !== 'drogue') continue;
      if (liveNames.has(`${e.player.toLowerCase()}|${drugName(e.item)}`)) continue; // déjà compté via la réappro en direct
      if (windows.some(w => e.ts >= w.start && (!w.player || w.player.toLowerCase() === e.player.toLowerCase()))) addRestocker(e.player, e.qty, drugName(e.item));
    }
  }
  for (const w of windows.filter(x => x.player)) addRestocker(w.player, 0, null);

  // Qui est en vente : drogue prise dans les X dernières heures et pas encore rendue
  const hours = s.mode_sale_hours ?? 3;
  const isRestockDeposit = (e) => e.override === 'appro'
    || windows.some(w => e.ts >= w.start && (!w.player || w.player.toLowerCase() === e.player.toLowerCase()))
    || live.some(st => st.drug === drugName(e.item) && e.ts >= st.firstTs && st.byPlayer.has(e.player));
  const held = new Map(); // joueur -> Map(drogue -> { qty, lastTake })
  for (const e of getEvents(guildId, now - hours * 3_600_000, now + 1)) {
    if (e.override === 'ignorer' || classify(e.item) !== 'drogue') continue;
    const drug = drugName(e.item);
    if (!held.has(e.player)) held.set(e.player, new Map());
    const m = held.get(e.player);
    const h = m.get(drug) ?? { qty: 0, lastTake: 0 };
    if (e.action === 'retrait') {
      if (s.restock_threshold && e.qty >= s.restock_threshold) continue; // gros retrait = déplacement, pas une vente
      h.qty += e.qty;
      h.lastTake = e.ts;
    } else if (!isRestockDeposit(e)) {
      h.qty = Math.max(0, h.qty - e.qty);
    }
    m.set(drug, h);
  }
  const sellers = [];
  for (const [name, m] of held) {
    const drugs = [...m].filter(([, h]) => h.qty > 0);
    if (!drugs.length) continue;
    sellers.push({
      name,
      drugs: drugs.map(([d, h]) => ({ drug: d, qty: h.qty })),
      total: drugs.reduce((t, [, h]) => t + h.qty, 0),
      lastTake: Math.max(...drugs.map(([, h]) => h.lastTake)),
    });
  }
  sellers.sort((a, b) => b.lastTake - a.lastTake);

  return { restock, restockStart, live, globalWindows, restockers: [...restockers.values()].sort((a, b) => b.qty - a.qty), sellers, hours, preps: pendingPreps(guildId, now) };
}

const cap = (lines, more) => (lines.length > MAX_LINES ? [...lines.slice(0, MAX_LINES), more(lines.length - MAX_LINES)] : lines);

export function buildModeEmbed(guildId, now = Date.now()) {
  const st = getModeState(guildId, now);
  const links = getLinks(guildId);
  const sellerLine = (p) => `🛒 ${playerLabel(p.name, links)} — ${p.drugs.map(d => `${fmt(d.qty)}x ${d.drug}`).join(', ')} · pris ${time(p.lastTake, 'R')}`;
  const restockerLine = (r) => `📦 ${playerLabel(r.name, links)}${r.qty ? ` — ${fmt(r.qty)} déposés` : ' — réappro déclarée'}${r.drugs.size ? ` (${[...r.drugs].join(', ')})` : ''}`;
  const embed = new EmbedBuilder().setTimestamp().setFooter({ text: 'Mis à jour automatiquement · affichage seulement' });

  if (st.restock) {
    const what = [
      ...st.live.map(l => `📦 **${l.drug}** : ${fmt(l.total)} déposés · se termine si aucun dépôt avant ${time(l.lastTs + l.windowMs, 't')}`),
      ...st.globalWindows.map(w => `📦 **Réappro déclarée** #${w.id} jusqu'à ${time(w.end, 't')}${w.reason ? ` · ${w.reason}` : ''}`),
    ];
    // Ont pris de la drogue pendant la réappro (alors que c'est interdit)
    const offenders = st.sellers.filter(p => p.lastTake >= st.restockStart && !st.restockers.some(r => r.name.toLowerCase() === p.name.toLowerCase()));
    embed.setColor(0xe74c3c)
      .setTitle('🔴 MODE RÉAPPRO — VENTES INTERDITES')
      .setDescription([
        `Réappro en cours depuis ${time(st.restockStart, 't')}. **On ne sort pas vendre** tant qu'elle n'est pas terminée.`,
        '',
        ...what,
      ].join('\n'))
      .addFields({
        name: `📦 En réappro (${st.restockers.length})`,
        value: cap(st.restockers.map(restockerLine), n => `*… et ${n} autre(s)*`).join('\n').slice(0, 1024) || '*Personne pour l\'instant*',
      });
    if (offenders.length) {
      embed.addFields({
        name: `⚠️ Ont pris de la drogue pendant la réappro (${offenders.length})`,
        value: cap(offenders.map(sellerLine), n => `*… et ${n} autre(s)*`).join('\n').slice(0, 1024),
      });
    }
    return embed;
  }

  embed.setColor(0x2ecc71)
    .setTitle('🟢 MODE VENTE — ventes autorisées')
    .setDescription('Aucune réappro en cours : **on peut sortir vendre**.')
    .addFields(
      {
        name: `🛒 En vente (${st.sellers.length})`,
        value: cap(st.sellers.map(sellerLine), n => `*… et ${n} autre(s)*`).join('\n').slice(0, 1024) || '*Personne n\'a de drogue en main*',
      },
      {
        name: `📦 En réappro (${st.restockers.length})`,
        value: cap(st.restockers.map(restockerLine), n => `*… et ${n} autre(s)*`).join('\n').slice(0, 1024) || '*Personne*',
      },
    );
  if (st.preps.length) {
    embed.addFields({
      name: '🧪 Réappro prévue bientôt',
      value: st.preps.map(p => `${fmt(p.total)}x **${p.item}** (non purifiée) passés par le coffre ${time(p.lastTs, 'R')}`).join('\n').slice(0, 1024),
    });
  }
  embed.addFields({ name: '​', value: `-# 🛒 En vente = drogue prise dans les ${st.hours} dernières heures et pas encore rendue.` });
  return embed;
}

/** Met à jour le message de statut (seulement s'il a changé). */
const lastSent = new Map();
export async function updateModeMessage(client, guildId) {
  const ref = getSettings(guildId).mode_message;
  if (!ref) return;
  const embed = buildModeEmbed(guildId);
  const { timestamp, ...rest } = embed.toJSON();
  const sig = JSON.stringify(rest);
  if (lastSent.get(guildId) === sig) return;
  const channel = await client.channels.fetch(ref.channelId).catch(() => null);
  const message = await channel?.messages.fetch(ref.messageId).catch(() => null);
  if (!message) {
    if (channel) setSetting(guildId, 'mode_message', null); // message supprimé (pas une simple coupure réseau)
    return;
  }
  await message.edit({ embeds: [embed] });
  lastSent.set(guildId, sig);
}

/** Toutes les 30 s : fin de réappro, ventes trop anciennes… */
export function startModeTimer(client) {
  setInterval(() => {
    for (const guildId of client.guilds.cache.keys()) {
      updateModeMessage(client, guildId).catch(err => console.error('Statut vente/réappro :', err.message));
    }
  }, 30_000);
}
