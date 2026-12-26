import { EmbedBuilder } from 'discord.js';
import { db, getEvents, getLinks, getSettings, setSetting } from './db.js';
import { classify, drugName } from './parser.js';
import { fmt, time } from './utils.js';
import { playerLabel } from './report.js';
import { addRestockWindow, getRestockWindows } from './corrections.js';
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
  // Mode réappro : 30 min maximum, ensuite tout le monde repasse en mode vente (affichage)
  const maxMs = (s.mode_restock_max_min ?? 30) * 60_000;
  const live = liveRestocks(guildId).filter(st => now - st.firstTs <= maxMs);
  const windows = getRestockWindows(guildId).filter(w => w.start <= now && w.end >= now && now - w.start <= maxMs);
  const globalWindows = windows.filter(w => !w.player);
  // Réappro de GROUPE (ventes interdites pour tous) = seulement /reappro lancer pour tout le monde.
  // La réappro détectée toute seule (300 en 15 min) ne passe en réappro QUE ceux qui déposent.
  const restock = globalWindows.length > 0;
  const restockStart = Math.min(...globalWindows.map(w => w.start));

  // Qui est en réappro (déposants de la réappro en cours + /reappro lancer pour un joueur)
  const restockers = new Map(); // nom en minuscules -> { name, qty, drugs:Set }
  const addRestocker = (name, qty, drug, since) => {
    const k = name.toLowerCase();
    const r = restockers.get(k) ?? { name, qty: 0, drugs: new Set() };
    r.qty += qty;
    if (drug) r.drugs.add(drug);
    r.since = Math.min(r.since ?? Infinity, since);
    restockers.set(k, r);
  };
  for (const st of live) for (const [p, q] of st.byPlayer) addRestocker(p, q, st.drug, st.firstTs);
  // Réappros déclarées (/reappro lancer) : ceux qui déposent de la drogue pendant la plage
  const liveNames = new Set(live.flatMap(st => [...st.byPlayer.keys()].map(p => `${p.toLowerCase()}|${st.drug}`)));
  if (windows.length) {
    for (const e of getEvents(guildId, Math.min(...windows.map(w => w.start)), now + 1)) {
      if (e.action !== 'depot' || e.override === 'ignorer' || classify(e.item, guildId) !== 'drogue') continue;
      if (liveNames.has(`${e.player.toLowerCase()}|${drugName(e.item)}`)) continue; // déjà compté via la réappro en direct
      const w = windows.find(x => e.ts >= x.start && (!x.player || x.player.toLowerCase() === e.player.toLowerCase()));
      if (w) addRestocker(e.player, e.qty, drugName(e.item), w.start);
    }
  }
  for (const w of windows.filter(x => x.player)) addRestocker(w.player, 0, null, w.start);

  // Qui est en vente : drogue prise dans les X dernières heures et pas encore rendue
  const hours = s.mode_sale_hours ?? 3;
  const isRestockDeposit = (e) => e.override === 'appro'
    || windows.some(w => e.ts >= w.start && (!w.player || w.player.toLowerCase() === e.player.toLowerCase()))
    || live.some(st => st.drug === drugName(e.item) && e.ts >= st.firstTs && st.byPlayer.has(e.player));
  const held = new Map(); // joueur -> Map(drogue -> { qty, lastTake })
  for (const e of getEvents(guildId, now - hours * 3_600_000, now + 1)) {
    if (e.override === 'ignorer' || classify(e.item, guildId) !== 'drogue') continue;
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

  return { restock, restockStart, live, globalWindows, restockers: [...restockers.values()].sort((a, b) => b.qty - a.qty), sellers, hours, maxMs, preps: pendingPreps(guildId, now) };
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
    if (classify(e.item, guildId)) names.set(e.player.toLowerCase(), e.player);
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

  const inRestock = [], selling = [];
  for (const n of names) {
    const r = restockers.get(key(n));
    const p = sellers.get(key(n));
    if (r) {
      restockers.delete(key(n));
      inRestock.push(`📦 ${playerLabel(n, links)}${r.qty ? ` · ${fmt(r.qty)} déposés` : ''}${r.drugs.size ? ` (${[...r.drugs].join(', ')})` : ''}${r.since ? ` · fin max ${time(r.since + st.maxMs, 't')}` : ''}`);
    } else if (p) {
      const warn = st.restock && p.lastTake >= st.restockStart ? ' · ⚠️ **pris pendant la réappro**' : '';
      selling.push(`🛒 ${playerLabel(n, links)} · ${p.drugs.map(d => `${fmt(d.qty)}x ${d.drug}`).join(', ')} en main · pris ${time(p.lastTake, 'R')}${warn}`);
    } else {
      selling.push(`🛒 **${n}**`);
    }
  }
  selling.push(...unlinked.map(id => `🛒 <@${id}>`));

  const header = st.restock
    ? [
      `Réappro de groupe depuis ${time(st.restockStart, 't')} (30 min max) : **on ne sort pas vendre** tant qu'elle n'est pas terminée.`,
      ...st.globalWindows.map(w => `└ Réappro déclarée #${w.id} jusqu'à ${time(Math.min(w.end, w.start + st.maxMs), 't')}${w.reason ? ` · ${w.reason}` : ''}`),
    ]
    : ['Ceux qui déposent une réappro passent **tout seuls** en 📦 mode réappro (30 min max), les autres restent en **🛒 mode vente**.',
      ...st.preps.map(p => `🧪 Réappro prévue bientôt : ${fmt(p.total)}x **${p.item}** (non purifiée) passés par le coffre ${time(p.lastTs, 'R')}`)];

  // Réappros détectées en cours (par drogue)
  header.push(...st.live.map(l => `📦 Réappro **${l.drug}** en cours : ${fmt(l.total)} déposés · fin si aucun dépôt avant ${time(Math.min(l.lastTs + l.windowMs, l.firstTs + st.maxMs), 't')}`));
  let desc = header.join('\n');
  desc += `\n### 📦 Mode réappro (${inRestock.length})\n${inRestock.length ? fit(inRestock, 1500) : '*Personne*'}`;
  desc += `\n### 🛒 Mode vente (${selling.length})\n${selling.length ? fit(selling, 4000 - desc.length - 40) : '*Personne*'}`;
  if (desc.length > 4000) desc = `${desc.slice(0, 3990)}…`;

  return new EmbedBuilder()
    .setColor(st.restock ? 0xe74c3c : 0x2ecc71)
    .setTitle(st.restock ? '🔴 RÉAPPRO EN COURS — VENTES INTERDITES' : '🟢 MODE VENTE')
    .setDescription(desc)
    .setFooter({ text: `Mis à jour tout seul · « en main » = drogue prise il y a moins de ${st.hours} h et pas rendue` })
    .setTimestamp();
}

/**
 * Change le mode d'un membre. « reappro » = réappro déclarée pour lui (30 min max : ses dépôts de drogue
 * comptent en réappro), « vente » = fin de ses réappros déclarées en cours.
 */
export function setPlayerMode(guildId, name, mode, by, minutes = 30) {
  const now = Date.now();
  minutes = Math.min(minutes, 30);
  if (mode === 'reappro') {
    const id = addRestockWindow(guildId, { start: now - 60_000, end: now + minutes * 60_000, player: name, reason: 'mode réappro', by });
    return { id, end: now + minutes * 60_000 };
  }
  let ended = 0;
  const windows = getRestockWindows(guildId).map(w => {
    if (w.player?.toLowerCase() !== name.toLowerCase() || w.start > now || w.end < now) return w;
    ended++;
    return { ...w, end: now };
  });
  setSetting(guildId, 'restock_windows', windows);
  return { ended };
}

/** Boutons 🛒 Mode vente / 📦 Mode réappro (message des braquages) : le membre change SON mode. */
export async function handleModeButton(interaction) {
  const gid = interaction.guildId;
  const mode = interaction.customId.split(':')[1];
  const row = db.prepare('SELECT player FROM links WHERE guild_id = ? AND user_id = ?').get(gid, interaction.user.id);
  if (!row) {
    return interaction.reply({ content: "❌ Ton compte Discord n'est pas lié à ton nom RP. Demande à un gérant de faire `/lier`.", flags: 64 });
  }
  const name = row.player;
  if (mode === 'reappro') {
    const { end } = setPlayerMode(gid, name, 'reappro', interaction.user.id);
    await interaction.reply({ content: `📦 **${name}**, tu es en **mode réappro** jusqu'à ${time(end, 't')} (30 min max).
Tes dépôts de drogue pendant ce temps comptent en **réappro** (pas dans tes ventes). Reclique sur **🛒 Mode vente** quand tu as fini.`, flags: 64 });
  } else {
    const { ended } = setPlayerMode(gid, name, 'vente', interaction.user.id);
    await interaction.reply({ content: ended
      ? `🛒 **${name}**, tu repasses en **mode vente** : tes dépôts comptent de nouveau normalement.`
      : `🛒 **${name}**, tu es déjà en **mode vente**.`, flags: 64 });
  }
  await updateModeMessage(interaction.client, gid).catch(err => console.error('Statut vente/réappro :', err.message));
}

/** Changements de mode depuis la dernière fois : qui entre / sort de réappro, et le mode du groupe. */
const lastModes = new Map(); // guildId -> { restock, names: Map(minuscules -> nom) }
function modeChanges(guildId) {
  const st = getModeState(guildId);
  const names = new Map(st.restockers.map(r => [r.name.toLowerCase(), r.name]));
  const prev = lastModes.get(guildId);
  lastModes.set(guildId, { restock: st.restock, names });
  if (!prev) return null; // premier passage (redémarrage) : pas de ping
  return {
    group: prev.restock !== st.restock ? st.restock : null, // true = réappro commence, false = fin
    entered: [...names].filter(([k]) => !prev.names.has(k)).map(([, n]) => n),
    left: [...prev.names].filter(([k]) => !names.has(k)).map(([, n]) => n),
  };
}

/** 🔔 Ping du rôle quand le mode du groupe change + ping perso de ceux qui changent de mode. */
async function pingChanges(client, guildId, ch) {
  if (!ch || (ch.group === null && !ch.entered.length && !ch.left.length)) return;
  const s = getSettings(guildId);
  // Jamais dans le salon du statut (il reste propre) : salon choisi avec /mode pings, sinon le salon des alertes
  const target = s.mode_ping_channel ?? s.alerts?.channelId;
  if (!target || target === s.mode_message?.channelId) return;
  const channel = await client.channels.fetch(target).catch(() => null);
  if (!channel) return;
  const role = s.mode_ping_role;
  const links = getLinks(guildId);
  const users = new Set();
  const who = (n) => {
    const id = links.get(n.toLowerCase());
    if (id) users.add(id);
    return id ? `<@${id}> (**${n}**)` : `**${n}**`;
  };
  const lines = [];
  if (ch.group === true) lines.push(`${role ? `<@&${role}> ` : ''}🔴 **RÉAPPRO EN COURS — VENTES INTERDITES** (30 min max)`);
  if (ch.group === false) lines.push(`${role ? `<@&${role}> ` : ''}🟢 **Fin de la réappro : tout le monde repasse en MODE VENTE**`);
  if (ch.entered.length) lines.push(`📦 Passe(nt) en **mode réappro** : ${ch.entered.map(who).join(', ')}`);
  if (ch.left.length) lines.push(`🛒 Repasse(nt) en **mode vente** : ${ch.left.map(who).join(', ')}`);
  await channel.send({
    content: lines.join('\n').slice(0, 2000),
    allowedMentions: { roles: role && ch.group !== null ? [role] : [], users: [...users] },
  }).catch(err => console.error('Ping mode :', err.message));
}

/** 🧹 Salon du statut : tout autre message que le statut est supprimé (le salon reste propre). */
export async function keepModeChannelClean(message) {
  const ref = getSettings(message.guildId).mode_message;
  if (!ref || message.channelId !== ref.channelId || message.id === ref.messageId) return false;
  if (message.author?.id === message.client.user.id && message.embeds.length) return false; // le statut qu'on vient de poster
  await message.delete().catch(() => {});
  return true;
}

/** Met à jour le message de statut (seulement s'il a changé). Un seul à la fois par serveur. */
const lastSent = new Map();
const running = new Map();
export function updateModeMessage(client, guildId) {
  const next = (running.get(guildId) ?? Promise.resolve()).then(() => doUpdate(client, guildId));
  running.set(guildId, next.catch(() => {}));
  return next;
}

async function doUpdate(client, guildId) {
  const ref = getSettings(guildId).mode_message;
  if (!ref) return;
  const changes = modeChanges(guildId);
  const embed = buildModeEmbed(guildId, Date.now(), client.guilds.cache.get(guildId));
  const { timestamp, ...rest } = embed.toJSON();
  const sig = JSON.stringify(rest);
  const channel = await client.channels.fetch(ref.channelId).catch(() => null);
  await pingChanges(client, guildId, changes);
  if (lastSent.get(guildId) === sig) return;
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
