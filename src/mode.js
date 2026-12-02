import { EmbedBuilder } from 'discord.js';
import { db, getEvents, getLinks, getSettings, setSetting } from './db.js';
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

/**
 * Tout le monde : les noms RP vus dans les logs (14 derniers jours) + les membres Discord
 * qui ont le rôle Membre (liés à leur nom RP via /lier, sinon affichés en @mention).
 */
function roster(guildId, now, guild) {
  const s = getSettings(guildId);
  const hidden = new Set((s.hidden_players ?? []).map(n => n.toLowerCase()));
  const names = new Map(); // nom en minuscules -> nom
  for (const e of getEvents(guildId, now - 14 * 86_400_000, now + 1)) {
    if (classify(e.item)) names.set(e.player.toLowerCase(), e.player);
  }
  const unlinked = [];
  if (guild) {
    const byId = new Map(db.prepare('SELECT player, user_id FROM links WHERE guild_id = ?').all(guildId).map(r => [r.user_id, r.player]));
    const roles = s.recruit_roles?.give ?? [];
    for (const m of guild.members.cache.values()) {
      if (m.user.bot || !roles.some(r => m.roles.cache.has(r))) continue;
      const name = byId.get(m.id);
      if (name) { if (!names.has(name.toLowerCase())) names.set(name.toLowerCase(), name); } else unlinked.push(m.id);
    }
  }
  for (const k of hidden) names.delete(k);
  return { names: [...names.values()].sort((a, b) => a.localeCompare(b, 'fr')), unlinked };
}

/** Coupe une liste de lignes pour tenir dans la place restante. */
function fit(lines, room) {
  let out = '';
  for (let i = 0; i < lines.length; i++) {
    const add = (out ? '\n' : '') + lines[i];
    if (out.length + add.length > room - 40) return `${out}\n*… et ${lines.length - i} autre(s)*`;
    out += add;
  }
  return out;
}

export function buildModeEmbed(guildId, now = Date.now(), guild = null) {
  const st = getModeState(guildId, now);
  const links = getLinks(guildId);
  const { names, unlinked } = roster(guildId, now, guild);
  const key = (n) => n.toLowerCase();
  const restockers = new Map(st.restockers.map(r => [key(r.name), r]));
  const sellers = new Map(st.sellers.map(p => [key(p.name), p]));
  for (const r of st.restockers) if (!names.some(n => key(n) === key(r.name))) names.push(r.name);
  for (const p of st.sellers) if (!names.some(n => key(n) === key(p.name))) names.push(p.name);

  const inRestock = [], selling = [], idle = [];
  for (const n of names) {
    const r = restockers.get(key(n));
    const p = sellers.get(key(n));
    if (r) {
      restockers.delete(key(n));
      inRestock.push(`📦 ${playerLabel(n, links)} — **réappro**${r.qty ? ` · ${fmt(r.qty)} déposés` : ''}${r.drugs.size ? ` (${[...r.drugs].join(', ')})` : ''}`);
    } else if (p) {
      const warn = st.restock && p.lastTake >= st.restockStart ? ' · ⚠️ **pris pendant la réappro**' : '';
      selling.push(`🛒 ${playerLabel(n, links)} — **vente** · ${p.drugs.map(d => `${fmt(d.qty)}x ${d.drug}`).join(', ')} · pris ${time(p.lastTake, 'R')}${warn}`);
    } else {
      idle.push(`**${n}**`);
    }
  }
  idle.push(...unlinked.map(id => `<@${id}>`));

  const header = st.restock
    ? [
      `Réappro en cours depuis ${time(st.restockStart, 't')} : **on ne sort pas vendre** tant qu'elle n'est pas terminée.`,
      ...st.live.map(l => `└ **${l.drug}** : ${fmt(l.total)} déposés · fin si aucun dépôt avant ${time(l.lastTs + l.windowMs, 't')}`),
      ...st.globalWindows.map(w => `└ Réappro déclarée #${w.id} jusqu'à ${time(w.end, 't')}${w.reason ? ` · ${w.reason}` : ''}`),
    ]
    : ['Aucune réappro générale : **on peut sortir vendre**.',
      ...st.preps.map(p => `🧪 Réappro prévue bientôt : ${fmt(p.total)}x **${p.item}** (non purifiée) passés par le coffre ${time(p.lastTs, 'R')}`)];

  const sections = [
    [`### 📦 En réappro (${inRestock.length})`, inRestock],
    [`### 🛒 En vente (${selling.length})`, selling],
  ];
  let desc = header.join('\n');
  for (const [title, lines] of sections) {
    desc += `\n${title}\n${lines.length ? fit(lines, 1600) : '*Personne*'}`;
  }
  const idleTitle = st.restock ? '⛔ En attente — ventes interdites' : '⏸️ Rien en main';
  desc += `\n### ${idleTitle} (${idle.length})\n${idle.length ? idle.join(' · ') : '*Personne*'}`;
  if (desc.length > 4000) desc = `${desc.slice(0, 3990)}…`;

  return new EmbedBuilder()
    .setColor(st.restock ? 0xe74c3c : 0x2ecc71)
    .setTitle(st.restock ? '🔴 MODE RÉAPPRO — VENTES INTERDITES' : '🟢 MODE VENTE — ventes autorisées')
    .setDescription(desc)
    .setFooter({ text: `Mis à jour tout seul · 🛒 vente = drogue prise il y a moins de ${st.hours} h et pas rendue` })
    .setTimestamp();
}

/** Met à jour le message de statut (seulement s'il a changé). */
const lastSent = new Map();
export async function updateModeMessage(client, guildId) {
  const ref = getSettings(guildId).mode_message;
  if (!ref) return;
  const embed = buildModeEmbed(guildId, Date.now(), client.guilds.cache.get(guildId));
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
  // Liste des membres en mémoire (pour afficher tout le monde, même ceux sans log)
  for (const guild of client.guilds.cache.values()) guild.members.fetch().catch(err => console.error('Membres :', err.message));
  setInterval(() => {
    for (const guildId of client.guilds.cache.keys()) {
      updateModeMessage(client, guildId).catch(err => console.error('Statut vente/réappro :', err.message));
    }
  }, 30_000);
}
