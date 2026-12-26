import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } from 'discord.js';
import { getHeists } from './heists.js';
import { getCoffres, getEvents, getLinks, getSettings, setSetting } from './db.js';
import { classify, drugName } from './parser.js';
import { computeStock } from './stock.js';
import { fmt, money, time } from './utils.js';
import { computeStats } from './stats.js';
import { soldByPurity, playerLabel } from './report.js';
import { isAbsent } from './commands/absence.js';
import { computeHoldings, getWeaponConfig, isFirearm, recentWeaponWithdrawals, weaponKind } from './weapons.js';
import { logSystem } from './audit.js';
import { trackRestockLive } from './restockLive.js';
import { trackRawPrep } from './prep.js';

export const ALERT_DEFAULTS = {
  big_withdrawal: 100,      // retrait de drogue >= X = alerte
  low_stock_default: 100,   // stock d'une drogue < X = alerte (null = désactivé)
  low_stock: {},            // seuils par drogue : { "Weed Pure": 200 }
  money_hours: 24,          // prise de drogue sans argent sale ramené après X h (0 = désactivé)
  inactivity_days: 4,       // aucun mouvement au coffre depuis X jours sans absence déclarée (0 = désactivé)
  heist_low_default: 0,     // matériel de braquage < X = alerte (0 = désactivé, demandé par l'utilisateur)
  cash_hours: 0,            // 💸 argent sale sorti d'un coffre et pas redéposé après X h = alerte (0 = désactivé)
  cash_min: 0,              // … seulement à partir de ce montant
};

export function getAlertConfig(guildId) {
  const a = getSettings(guildId).alerts;
  return a ? { ...ALERT_DEFAULTS, ...a } : null;
}

async function sendAlert(client, guildId, embed, components = []) {
  const a = getAlertConfig(guildId);
  if (!a?.channelId) return;
  const channel = await client.channels.fetch(a.channelId).catch(() => null);
  if (!channel) return;
  // 🔔 Rôle mentionné à chaque alerte (/alertes mention)
  const ping = a.ping_role ? `<@&${a.ping_role}>` : undefined;
  return channel.send({
    content: ping,
    embeds: [embed.setTimestamp()],
    components,
    allowedMentions: { roles: a.ping_role ? [a.ping_role] : [] },
  }).catch(err => { console.error('Alerte :', err.message); return null; });
}
export { sendAlert };

/** Appelé à chaque NOUVEAU log lu en direct. */
export async function onNewLog(client, guildId, ev) {
  const a = getAlertConfig(guildId);
  if (!a || ev.ts < a.since) return; // pas d'alertes sur l'historique importé
  const cat = classify(ev.item, guildId);
  if (!cat) {
    // 🧪 Beaucoup de drogue brute = réappro prévue (alerte seulement)
    await trackRawPrep(client, guildId, ev).catch(err => console.error('Réappro prévue :', err.message));
    await checkWeapons(client, guildId, ev);
    return checkLowStock(client, guildId, a); // matériel de braquage
  }

  // 📦 Suivi en direct des réappros (activée / plus que 2 min / terminée)
  if (cat === 'drogue' && ev.action === 'depot') await trackRestockLive(client, guildId, ev).catch(err => console.error('Réappro en direct :', err.message));

  // 🚨 Gros retrait
  if (cat === 'drogue' && ev.action === 'retrait' && a.big_withdrawal && ev.qty >= a.big_withdrawal) {
    await sendAlert(client, guildId, new EmbedBuilder()
      .setColor(0xe74c3c)
      .setTitle('🚨 Gros retrait de drogue')
      .setDescription(`${playerLabel(ev.player, getLinks(guildId))} a retiré **${fmt(ev.qty)}x ${ev.item}** du coffre.\n-# Seuil d'alerte : ${fmt(a.big_withdrawal)}`));
  }

  await checkLowStock(client, guildId, a);
}

/**
 * 🔫 Armes : alerte quand un membre FRANCHIT le seuil (ex : 3 armes sorties en moins d'1 h).
 * Une seule alerte par franchissement, pas une à chaque arme suivante.
 */
async function checkWeapons(client, guildId, ev) {
  const w = getWeaponConfig(guildId);

  // ✅ Arme à feu remise dans le coffre = alerte VERTE
  if (ev.action === 'depot') {
    if (!w.alert_each_firearm || !isFirearm(ev.item, w.words)) return;
    const holding = computeHoldings(guildId).find(p => p.player === ev.player);
    await sendAlert(client, guildId, new EmbedBuilder()
      .setColor(0x2ecc71)
      .setTitle('✅ Arme à feu remise au coffre')
      .setDescription([
        `${playerLabel(ev.player, getLinks(guildId))} a remis **${fmt(ev.qty)}x ${ev.item}** dans le coffre.`,
        holding ? `-# Il a encore sur lui : ${holding.items.map(i => `${i.qty}x ${i.item}`).join(', ')}` : '-# Il n\'a plus aucune arme sur lui.',
      ].join('\n')));
    return;
  }
  if (ev.action !== 'retrait') return;

  // 🔫 Chaque arme à feu sortie (pistolet, fusil…) = alerte immédiate
  if (w.alert_each_firearm && isFirearm(ev.item, w.words)) {
    const holding = computeHoldings(guildId).find(p => p.player === ev.player);
    await sendAlert(client, guildId, new EmbedBuilder()
      .setColor(0x992d22)
      .setTitle('🔫 Arme à feu sortie du coffre')
      .setDescription([
        `${playerLabel(ev.player, getLinks(guildId))} a sorti **${fmt(ev.qty)}x ${ev.item}**.`,
        holding ? `-# Il a maintenant sur lui : ${holding.items.map(i => `${i.qty}x ${i.item}`).join(', ')}` : null,
      ].filter(Boolean).join('\n')));
  }

  if (!w.alert_qty || weaponKind(ev.item, w.words) !== 'arme') return;
  const recent = recentWeaponWithdrawals(guildId, ev.player, ev.ts - w.alert_minutes * 60_000);
  const total = recent.reduce((s, e) => s + e.qty, 0);
  if (total < w.alert_qty || total - ev.qty >= w.alert_qty) return;
  const detail = new Map();
  for (const e of recent) detail.set(e.item, (detail.get(e.item) ?? 0) + e.qty);
  await sendAlert(client, guildId, new EmbedBuilder()
    .setColor(0x992d22)
    .setTitle('🔫 Beaucoup d\'armes sorties')
    .setDescription([
      `${playerLabel(ev.player, getLinks(guildId))} a sorti **${fmt(total)} armes** du coffre en moins de **${w.alert_minutes} min** :`,
      ...[...detail].map(([item, q]) => `└ ${fmt(q)}x ${item}`),
      `-# Seuil : ${w.alert_qty} armes / ${w.alert_minutes} min · /armes joueur nom:${ev.player}`,
    ].join('\n')));
}

/**
 * 📉 Stock bas (drogues + matériel de braquage) : une alerte quand un item passe sous son seuil,
 * puis rien jusqu'à ce qu'il remonte.
 */
async function checkLowStock(client, guildId, a) {
  const { drugs, heistAll } = computeStock(guildId);
  const state = { ...getSettings(guildId).alerts_low_state };
  let changed = false;

  const items = [
    ...drugs.map(d => ({ name: d.name, total: d.total, threshold: a.low_stock[d.name] ?? a.low_stock_default, icon: '🌿' })),
    ...heistAll.map(h => ({ name: h.name, total: h.qty, threshold: a.low_stock[h.name] ?? a.heist_low_default, icon: '🧰' })),
  ];
  const toSend = [];
  for (const d of items) {
    const threshold = d.threshold;
    if (!threshold) continue; // null/0 = pas d'alerte
    if (d.total < threshold && !state[d.name]) {
      state[d.name] = true;
      changed = true;
      toSend.push(new EmbedBuilder()
        .setColor(0xe67e22)
        .setTitle(`📉 Stock bas ${d.icon}`)
        .setDescription(`Il ne reste que **${fmt(d.total)}x ${d.name}** dans le coffre.\n-# Seuil d'alerte : ${fmt(threshold)}`));
    } else if (d.total >= threshold && state[d.name]) {
      delete state[d.name];
      changed = true;
      toSend.push(new EmbedBuilder()
        .setColor(0x2ecc71)
        .setTitle('✅ Stock revenu à la normale')
        .setDescription(`**${d.name}** : ${fmt(d.total)} en stock.`));
    }
  }
  // État enregistré AVANT d'envoyer : 2 logs presque en même temps = 1 seule alerte
  if (changed) setSetting(guildId, 'alerts_low_state', state);
  for (const embed of toSend) await sendAlert(client, guildId, embed);
}

/** ⏰ Quelqu'un a pris de la drogue il y a plus de X h et n'a ramené aucun argent sale depuis. */
async function checkMoney(client, guildId) {
  const a = getAlertConfig(guildId);
  if (!a?.money_hours) return;
  const s = getSettings(guildId);
  const now = Date.now();
  const cutoff = now - a.money_hours * 3_600_000;

  const lastTake = new Map();
  const lastCash = new Map();
  for (const e of getEvents(guildId, Math.max(a.since, now - 7 * 86_400_000))) {
    if (e.override === 'ignorer') continue;
    const cat = classify(e.item, guildId);
    if (cat === 'drogue' && e.action === 'retrait' && e.override !== 'appro' && e.qty < s.restock_threshold) {
      lastTake.set(e.player, e);
    } else if (cat === 'argent' && e.action === 'depot') {
      lastCash.set(e.player, e.ts);
    }
  }

  // Membres absents (/absence) : pas d'alerte (nom RP lié à un compte Discord via /lier)
  const links = getLinks(guildId);
  const absent = (name, ts) => {
    const uid = links.get(name.toLowerCase());
    return !!uid && (isAbsent(guildId, uid, ts) || isAbsent(guildId, uid, now));
  };

  const done = new Set(s.alerts_money_done);
  let changed = false;
  for (const [player, e] of lastTake) {
    if (e.ts > cutoff || (lastCash.get(player) ?? 0) > e.ts || done.has(e.message_id) || absent(player, e.ts)) continue;
    done.add(e.message_id);
    changed = true;
    await sendAlert(client, guildId, new EmbedBuilder()
      .setColor(0xf1c40f)
      .setTitle('⏰ Argent pas ramené')
      .setDescription(`${playerLabel(player, getLinks(guildId))} a pris **${fmt(e.qty)}x ${drugName(e.item)}** ${time(e.ts, 'R')} et n'a ramené **aucun argent sale** depuis.`));
  }

  // 💸 Argent suspect : a ramené de l'argent, mais beaucoup trop peu par rapport à ses ventes
  for (const p of computeStats(guildId).players) {
    if (!p.suspicious) continue;
    const take = lastTake.get(p.name);
    if (!take || take.ts > cutoff || absent(p.name, take.ts)) continue; // on laisse X h pour vendre/déposer
    if ((lastCash.get(p.name) ?? 0) <= take.ts) continue;    // aucun argent : déjà l'alerte ⏰
    const key = `sus:${take.message_id}`;
    if (done.has(key)) continue;
    done.add(key);
    changed = true;
    await sendAlert(client, guildId, suspiciousEmbed(p, s.money_check_percent, { links: getLinks(guildId) }));
  }
  if (changed) setSetting(guildId, 'alerts_money_done', [...done].slice(-500));
}

/**
 * 💸 Argent sale sorti d'un coffre (n'importe lequel) et pas redéposé (dans aucun coffre) après X h.
 * Les dépôts remboursent d'abord les retraits les plus anciens.
 */
async function checkCashTaken(client, guildId) {
  const a = getAlertConfig(guildId);
  if (!a?.cash_hours) return;
  const now = Date.now();
  const cutoff = now - a.cash_hours * 3_600_000;
  const since = Math.max(a.cash_since ?? now, now - 7 * 86_400_000); // jamais sur l'historique d'avant l'activation

  const lots = new Map(); // joueur -> [{ e, left }]
  for (const e of getEvents(guildId, since)) {
    if (e.override === 'ignorer' || classify(e.item, guildId) !== 'argent') continue;
    if (!lots.has(e.player)) lots.set(e.player, []);
    const list = lots.get(e.player);
    if (e.action === 'retrait') { list.push({ e, left: e.qty }); continue; }
    let qty = e.qty;
    while (qty > 0 && list.length) {
      const n = Math.min(list[0].left, qty);
      list[0].left -= n; qty -= n;
      if (!list[0].left) list.shift();
    }
  }

  const s = getSettings(guildId);
  const links = getLinks(guildId);
  const coffres = getCoffres(guildId);
  const coffreName = (id) => coffres.length > 1 ? (coffres.find(c => c.id === id) ?? coffres[0])?.name : null;
  const absent = (name, ts) => {
    const uid = links.get(name.toLowerCase());
    return !!uid && (isAbsent(guildId, uid, ts) || isAbsent(guildId, uid, now));
  };
  const done = new Set(s.alerts_money_done);
  let changed = false;
  for (const [player, list] of lots) {
    for (const { e, left } of list) {
      const key = `cash:${e.message_id}`;
      if (e.ts > cutoff || left < (a.cash_min || 1) || done.has(key) || absent(player, e.ts)) continue;
      done.add(key);
      changed = true;
      const where = coffreName(e.channel_id);
      await sendAlert(client, guildId, new EmbedBuilder()
        .setColor(0xe67e22)
        .setTitle('💸 Argent sale pas redéposé')
        .setDescription([
          `${playerLabel(player, links)} a sorti **${money(e.qty)}** d'argent sale${where ? ` du coffre **${where}**` : ' du coffre'} ${time(e.ts, 'R')}.`,
          `**${money(left)}** n'ont été redéposés dans **aucun coffre** depuis.`,
          '-# Si c\'était pour payer quelque chose (salaires, achat…), tu peux ignorer cette alerte.',
        ].join('\n')));
    }
  }
  if (changed) setSetting(guildId, 'alerts_money_done', [...done].slice(-500));
}

/** Joueur fictif pour /alertes test : 35 Weed 99 + 15 Weed 50 vendus, 2 000 $ ramenés. */
export function testPlayer() {
  return {
    name: 'Joueur Test', totalSold: 50, cashIn: 2000, expectedMin: 26_700,
    drugs: new Map([['Weed Pure', { item: 'Weed Pure', sold: 50, purities: new Map([['99', { purity: '99', sold: 35 }], ['50', { purity: '50', sold: 15 }]]) }]]),
  };
}

export function suspiciousEmbed(p, percent, { test = false, links = new Map() } = {}) {
  const detail = [...p.drugs.values()].filter(d => d.sold > 0).map(d => `└ ${d.item} : ${fmt(d.sold)} vendus${d.purities ? ` (${soldByPurity(d)})` : ""}`).join('\n');
  return new EmbedBuilder()
    .setColor(0xe74c3c)
    .setTitle(`${test ? '🧪 [TEST] ' : ''}💸 Argent suspect`)
    .setDescription([
      `${playerLabel(p.name, links)} a vendu **${fmt(p.totalSold)}** drogues cette semaine mais n'a ramené que **${money(p.cashIn)}** d'argent sale.`,
      detail,
      `Minimum possible pour ces ventes : **≈ ${money(p.expectedMin)}**`,
      `-# Alerte quand l'argent ramené est sous ${percent} % du minimum possible · détail : /joueur ${p.name}`,
    ].filter(Boolean).join('\n'));
}

/**
 * 😴 Membres inactifs : aucun mouvement au coffre depuis X jours, sans absence déclarée.
 * On regarde les noms RP actifs ces 30 derniers jours (les anciens membres partis sont ignorés).
 */
export function findInactive(guildId, days) {
  const now = Date.now();
  const last = new Map();
  for (const e of getEvents(guildId, now - 30 * 86_400_000)) {
    if (classify(e.item, guildId)) last.set(e.player, Math.max(last.get(e.player) ?? 0, e.ts));
  }
  const links = getLinks(guildId);
  // Un braquage déclaré (ATM, go fast…) compte aussi comme activité
  const byLower = new Map([...last.keys()].map(k => [k.toLowerCase(), k]));
  for (const h of getHeists(guildId, now - 30 * 86_400_000)) {
    const rp = [...links].find(([, id]) => id === h.user_id)?.[0];
    const key = byLower.get((rp ?? h.name).toLowerCase());
    if (key) last.set(key, Math.max(last.get(key), h.ts));
  }
  const out = [];
  for (const [player, ts] of last) {
    if (now - ts < days * 86_400_000) continue;
    const uid = links.get(player.toLowerCase());
    if (uid && isAbsent(guildId, uid, now)) continue; // absence déclarée : normal
    out.push({ player, ts, uid, linked: !!uid });
  }
  return out.sort((a, b) => a.ts - b.ts);
}

async function checkInactivity(client, guildId) {
  const a = getAlertConfig(guildId);
  if (!a?.inactivity_days) return;
  const s = getSettings(guildId);
  const done = new Set(s.alerts_inactive_done ?? []);
  const links = getLinks(guildId);
  let changed = false;
  for (const p of findInactive(guildId, a.inactivity_days)) {
    const key = `${p.player}|${p.ts}`; // une alerte par période d'inactivité
    if (done.has(key)) continue;
    done.add(key);
    changed = true;
    const daysOff = Math.floor((Date.now() - p.ts) / 86_400_000);
    await sendAlert(client, guildId, new EmbedBuilder()
      .setColor(0x7f8c8d)
      .setTitle('😴 Membre inactif')
      .setDescription([
        `${playerLabel(p.player, links)} n'a fait **aucun mouvement au coffre ni braquage depuis ${daysOff} jours** (dernier : ${time(p.ts, 'R')}) et n'a **pas déclaré d'absence**.`,
        p.linked ? null : '-# Nom RP non lié (`/lier`) : impossible de vérifier ses absences ni de le prévenir en MP.',
      ].filter(Boolean).join('\n')),
    p.uid ? [new ActionRowBuilder().addComponents(new ButtonBuilder()
      .setCustomId(`inactive:dm:${p.uid}:${daysOff}`).setEmoji('📩').setLabel('Prévenir en MP').setStyle(ButtonStyle.Secondary))] : []);
  }
  if (changed) setSetting(guildId, 'alerts_inactive_done', [...done].slice(-500));
}

/**
 * 📦 Vérification humaine : chaque réappro détectée automatiquement est résumée dans le journal
 * (qui a déposé quoi, quand) pour que le staff confirme ou corrige.
 * Envoyé une fois la réappro terminée (aucun dépôt depuis 6 min), une seule fois par réappro.
 */
async function checkRestockNotices(client, guildId) {
  const s = getSettings(guildId);
  const done = new Set(s.restock_notified ?? []);
  const now = Date.now();
  const series = computeStats(guildId).restockSeries
    .filter(r => !done.has(r.key) && now - r.end > 6 * 60_000 && now - r.end < 24 * 3_600_000);
  if (!series.length) return;
  const links = getLinks(guildId);
  for (const r of series) {
    done.add(r.key);
    await logSystem(client, guildId, [
      `📦 **Réappro détectée** : **${fmt(r.total)}x ${r.item}** arrivés dans le coffre`,
      `🕒 ${time(r.start, 't')} → ${time(r.end, 't')} · ${r.kind === 'groupe' ? 'déposés à plusieurs' : 'déposés par une seule personne'}`,
      ...r.byPlayer.map(([p, q]) => `└ ${playerLabel(p, links)} : ${fmt(q)}`),
      '-# Ces dépôts ne comptent PAS dans les ventes. Si une partie était des invendus : `/ajuster ventes` (ou `/corriger` sur le log).',
    ].join('\n'), 0x3498db).catch(() => {});
  }
  setSetting(guildId, 'restock_notified', [...done].slice(-300));
}

export function startAlertScheduler(client) {
  let ticks = 0;
  const tick = () => {
    for (const guildId of client.guilds.cache.keys()) {
      checkMoney(client, guildId).catch(err => console.error('Alerte argent :', err.message));
      checkCashTaken(client, guildId).catch(err => console.error('Alerte argent coffre :', err.message));
      checkRestockNotices(client, guildId).catch(err => console.error('Résumé réappro :', err.message));
      if (ticks % 12 === 0) checkInactivity(client, guildId).catch(err => console.error('Alerte inactivité :', err.message)); // 1x / heure
    }
    ticks++;
  };
  tick();
  setInterval(tick, 5 * 60_000);
}

/** 📩 Bouton « Prévenir en MP » de l'alerte membre inactif. */
export async function handleInactiveButton(interaction) {
  const [, , userId, days] = interaction.customId.split(':');
  await interaction.deferUpdate();
  const guild = interaction.guild;
  const user = await interaction.client.users.fetch(userId).catch(() => null);
  const sent = user && await user.send({ embeds: [new EmbedBuilder()
    .setColor(0xf39c12)
    .setAuthor({ name: guild.name, iconURL: guild.iconURL() ?? undefined })
    .setTitle('😴 On ne te voit plus beaucoup…')
    .setDescription([
      `Salut ! Ça fait **${days} jours** qu'on ne t'a pas vu au coffre ni sur un braquage chez **${guild.name}**.`,
      '',
      'Si tu es indisponible, pense à **déclarer une absence** (`/absence declarer` ou le bouton dans le salon des absences).',
      'Sinon, reviens vite nous voir ! ♛',
    ].join('\n'))] }).then(() => true, () => false);

  // Le bouton est remplacé par le résultat (évite de prévenir 2 fois)
  const label = sent ? `📩 Prévenu par ${interaction.member?.displayName ?? interaction.user.username}` : '⚠️ MP impossible (MP fermés)';
  await interaction.editReply({ components: [new ActionRowBuilder().addComponents(new ButtonBuilder()
    .setCustomId(`inactive:done:${userId}`).setLabel(label.slice(0, 80)).setStyle(sent ? ButtonStyle.Success : ButtonStyle.Danger).setDisabled(true))] });
}
