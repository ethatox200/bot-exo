import { getAliases, getEvents, getSettings, realName } from './db.js';
import { classify, drugName } from './parser.js';
import { getPrices, priceFor } from './prices.js';
import { getHeists, getHeistPay, HEIST_TYPES } from './heists.js';
import { cutBetween, getAdjustments, getRestockCuts, getRestockWindows, inRestockWindow } from './corrections.js';

// Objets « drogue » sans « Pure » (ex : Cocaïne, Pochon de weed) : affichés dans /joueur logs pour info
const DRUG_LIKE = /weed|coca|sporex|venia|bmagic|mexicana|meth|h[ée]ro|crack|ecsta|lsd|opium|kush|pochon/i;

const purityOf = (rawItem) => rawItem.match(/(\d+)\s*%?\s*$/)?.[1] ?? '?';

/**
 * Drogue encore "en main" à la fin d'une fenêtre : { "joueur|drogue" -> Map(pureté -> quantité) }.
 * Retraits normaux - dépôts, sur la fenêtre donnée (les gros mouvements sont ignorés).
 */
function buildCarry(events, s) {
  const carry = new Map();
  for (const e of events) {
    if (e.override === 'ignorer' || e.override === 'appro' || classify(e.item, e.guild_id) !== 'drogue') continue;
    const key = `${e.player}|${drugName(e.item)}`;
    if (!carry.has(key)) carry.set(key, new Map());
    const m = carry.get(key);
    const pur = purityOf(e.item);
    if (e.action === 'retrait') {
      if (e.qty < s.restock_threshold) m.set(pur, (m.get(pur) ?? 0) + e.qty);
    } else {
      m.set(pur, Math.max(0, (m.get(pur) ?? 0) - e.qty)); // même pureté seulement
    }
  }
  return carry;
}

/**
 * Recalcule tout le bilan de la période à partir des logs enregistrés.
 *
 * Règles :
 *  - Retrait normal           -> la personne part vendre (compté dans "pris").
 *  - Retrait >= seuil          -> mouvement de stock, pas compté.
 *  - Dépôts d'une même personne, même drogue, faits dans un intervalle
 *    de X min et dont le total >= seuil -> réappro (pas compté comme invendu).
 *  - Dépôt normal              -> invendus, dans la limite de ce qu'il avait en main ;
 *                                 le surplus est compté comme réappro.
 *  - Vendu = pris - rendu.
 *  - Les corrections manuelles (/corriger) passent avant tout.
 */
export function computeStats(guildId, { since, until } = {}) {
  const s = getSettings(guildId);
  const start = since ?? s.period_start;
  const events = getEvents(guildId, start, until);
  const windowMs = s.restock_window_min * 60_000;
  const holdMs = (s.cash_hold_hours ?? 0) * 3_600_000;
  const prices = getPrices(guildId);

  const players = new Map();
  const getPlayer = (name) => {
    if (!players.has(name)) {
      players.set(name, {
        name, drugs: new Map(), cashIn: 0, cashOut: 0, restocks: [], moves: [], extras: [],
        cashDeposited: 0, // tout l'argent sale déposé (y compris celui repris dans un coffre)
        cashMoved: 0,     // déposé mais déjà pris dans un coffre avant : pas compté comme ramené
        cashInHand: 0,    // argent sale retiré d'un coffre et pas encore redéposé
        cashLots: [],     // ces retraits : [{ ts, qty }] (pour la limite /config argent-sale)
        cashExpired: 0,   // repris il y a trop longtemps : redéposé, il compte comme ramené
        log: [], // 📜 chaque log de drogue + comment il a été compté (/joueur logs)
        heistMoney: 0, heistPay: 0, heistCount: 0, // braquages déclarés (/atm, /superette, /cambriolage)
        adjSold: 0, adjSalary: 0, adjCash: 0, adjustments: [],  // corrections manuelles (/ajuster)
        ...Object.fromEntries(Object.keys(HEIST_TYPES).map(k => [k, 0])),
      });
    }
    return players.get(name);
  };
  const getDrug = (p, item) => {
    if (!p.drugs.has(item)) {
      p.drugs.set(item, {
        item, taken: 0, returned: 0, restocked: 0, moved: 0, inHand: 0, sold: 0, extra: 0, // extra = déposé sans l'avoir pris
        purities: new Map(), // "99" -> { purity, rawItem, taken, returned, inHand, sold }
      });
    }
    return p.drugs.get(item);
  };
  const getPurity = (d, rawItem) => {
    const purity = purityOf(rawItem);
    if (!d.purities.has(purity)) {
      d.purities.set(purity, { purity, rawItem, taken: 0, returned: 0, inHand: 0, sold: 0 });
    }
    return d.purities.get(purity);
  };

  // 📜 Trace : pourquoi chaque log de drogue est compté (ou pas)
  const trace = (e, status) => getPlayer(e.player).log.push({ ts: e.ts, action: e.action, qty: e.qty, item: e.rawItem ?? e.item, id: e.message_id, status });

  const drugEvents = [];
  const otherLogs = []; // objets qui ressemblent à de la drogue mais ne sont pas « Pure »
  for (const e of events) {
    if (e.override === 'ignorer') {
      if (classify(e.item, guildId) === 'drogue') trace(e, '🚫 ignoré (/corriger)');
      continue;
    }
    const cat = classify(e.item, guildId);
    if (cat === 'argent') {
      // 💰 Argent sale : ce qu'il a RETIRÉ d'un coffre (n'importe lequel) est déjà compté.
      // S'il le redépose (même coffre ou un autre), ce n'est pas de l'argent ramené :
      // seul le surplus déposé en plus de ce qu'il avait pris compte (pris 10, déposé 11 -> +1).
      // ⏱️ /config argent-sale heures:X : l'argent repris il y a plus de X h n'est plus "en main"
      // (redéposé si tard, il compte comme ramené). 0 = pas de limite.
      const p = getPlayer(e.player);
      if (e.action === 'depot') {
        if (holdMs) {
          while (p.cashLots.length && p.cashLots[0].ts < e.ts - holdMs) {
            const lot = p.cashLots.shift();
            p.cashInHand -= lot.qty;
            p.cashExpired += lot.qty;
          }
        }
        const fromCoffre = Math.min(p.cashInHand, e.qty);
        // Consomme les retraits du plus ancien au plus récent
        let left = fromCoffre;
        while (left > 0 && p.cashLots.length) {
          const lot = p.cashLots[0];
          const n = Math.min(lot.qty, left);
          lot.qty -= n; left -= n;
          if (!lot.qty) p.cashLots.shift();
        }
        p.cashInHand -= fromCoffre;
        p.cashMoved += fromCoffre;
        p.cashDeposited += e.qty;
        p.cashIn += e.qty - fromCoffre;
      } else {
        p.cashOut += e.qty;
        p.cashInHand += e.qty;
        p.cashLots.push({ ts: e.ts, qty: e.qty });
      }
    } else if (cat === 'drogue') {
      drugEvents.push({ ...e, rawItem: e.item, item: drugName(e.item) });
    } else if (DRUG_LIKE.test(e.item)) {
      // Ressemble à de la drogue mais sans « Pure » : pas vendable, donc pas compté (visible dans /joueur logs)
      otherLogs.push({ player: e.player, ts: e.ts, action: e.action, qty: e.qty, item: e.item, id: e.message_id, status: '⚪ pas compté : pas de « Pure » dans le nom (pas une drogue vendable · `/config drogue-ajouter` pour la compter)' });
    }
  }

  // ↔️ Sortie puis remise EXACTE quasi immédiate (même joueur, même item, même quantité, < 30 s) = neutre :
  // quelqu'un qui manipule le coffre (photos, inventaire, erreur), ni vente ni réappro.
  // (30 s seulement : un vrai dépôt de réappro arrive plus tard et ne doit pas être "mangé")
  const neutral = new Set();
  for (const r of drugEvents) {
    if (r.action !== 'retrait' || r.override || neutral.has(r.message_id)) continue;
    const d = drugEvents.find(e => e.action === 'depot' && !e.override && !neutral.has(e.message_id)
      && e.player === r.player && e.rawItem === r.rawItem && e.qty === r.qty
      && e.ts >= r.ts && e.ts - r.ts <= 30_000);
    if (d) {
      neutral.add(r.message_id); neutral.add(d.message_id);
      trace(r, '↔️ annulé : remis aussitôt (< 30 s)');
      trace(d, '↔️ annulé : remise du retrait juste avant');
    }
  }
  if (neutral.size) {
    for (let i = drugEvents.length - 1; i >= 0; i--) if (neutral.has(drugEvents[i].message_id)) drugEvents.splice(i, 1);
  }

  // Détection automatique des réappros / gros mouvements
  const bulk = new Set();
  const cuts = getRestockCuts(guildId); // /reappro terminer
  // Réappros détectées automatiquement (pour les résumés envoyés au staff)
  const restockSeries = new Map();
  const noteSeries = (series, kind) => {
    const key = series[0].message_id;
    if (restockSeries.has(key)) return;
    const byPlayer = new Map();
    for (const e of series) byPlayer.set(e.player, (byPlayer.get(e.player) ?? 0) + e.qty);
    restockSeries.set(key, {
      key, kind, item: series[0].item, start: series[0].ts, end: series.at(-1).ts,
      total: series.reduce((t, e) => t + e.qty, 0), byPlayer: [...byPlayer],
    });
  };
  const depositGroups = new Map();
  for (const e of drugEvents) {
    if (e.action === 'retrait') {
      if (e.qty >= s.restock_threshold) bulk.add(e.message_id);
      continue;
    }
    const key = `${e.player}|${e.item}`;
    if (!depositGroups.has(key)) depositGroups.set(key, []);
    depositGroups.get(key).push(e);
  }
  // Séries de dépôts : les dépôts s'enchaînent tant qu'il y a moins de X min entre deux dépôts.
  // Si une série totalise >= seuil (ex : 300), TOUTE la série est une réappro
  // (fonctionne pour 1 tonne déposée en 15 fois sur 20 min, tant qu'il n'y a pas de grosse pause).
  for (const list of depositGroups.values()) {
    let series = [];
    const flush = () => {
      if (series.reduce((sum, e) => sum + e.qty, 0) >= s.restock_threshold) { series.forEach(e => bulk.add(e.message_id)); noteSeries(series, 'personne'); }
      series = [];
    };
    for (const e of list) {
      if (series.length && (e.ts - series.at(-1).ts > windowMs || cutBetween(cuts, series.at(-1).ts, e.ts, e.item))) flush();
      series.push(e);
    }
    flush();
  }

  // 📦 Grosse arrivée dans le coffre, TOUS JOUEURS CONFONDUS (réappro faite à plusieurs) :
  // dépôts d'une même drogue enchaînés sans pause > X min ; si le total >= seuil global → tout est réappro.
  if (s.restock_global_threshold > 0) {
    const byDrug = new Map();
    for (const e of drugEvents) {
      if (e.action !== 'depot' || e.override === 'normal') continue;
      if (!byDrug.has(e.item)) byDrug.set(e.item, []);
      byDrug.get(e.item).push(e);
    }
    for (const list of byDrug.values()) {
      let series = [];
      const flush = () => {
        if (series.reduce((sum, e) => sum + e.qty, 0) >= s.restock_global_threshold) { series.forEach(e => bulk.add(e.message_id)); noteSeries(series, 'groupe'); }
        series = [];
      };
      for (const e of list) {
        if (series.length && (e.ts - series.at(-1).ts > windowMs || cutBetween(cuts, series.at(-1).ts, e.ts, e.item))) flush();
        series.push(e);
      }
      flush();
    }
  }

  // 📦 Plages de réappro déclarées avec /reappro : tous les dépôts de drogue dedans = réappro
  const windows = getRestockWindows(guildId);
  if (windows.length) {
    for (const e of drugEvents) {
      if (e.action === 'depot' && e.override !== 'normal' && inRestockWindow(windows, e)) bulk.add(e.message_id);
    }
  }

  // ↔️ Sens inverse : dépôt puis reprise EXACTE (< 2 min) = neutre (posé puis repris, erreur, déplacement).
  // Jamais sur un dépôt de réappro (sinon un vendeur qui prend 70 pendant sa réappro perdrait ses ventes).
  const neutral2 = new Set();
  for (const d of drugEvents) {
    if (d.action !== 'depot' || d.override || bulk.has(d.message_id) || neutral2.has(d.message_id)) continue;
    const r = drugEvents.find(e => e.action === 'retrait' && !e.override && !neutral2.has(e.message_id)
      && e.player === d.player && e.rawItem === d.rawItem && e.qty === d.qty
      && e.ts >= d.ts && e.ts - d.ts <= 2 * 60_000);
    if (r) {
      neutral2.add(d.message_id); neutral2.add(r.message_id);
      trace(d, '↔️ annulé : déposé puis repris (< 2 min)');
      trace(r, '↔️ annulé : reprise du dépôt juste avant (< 2 min)');
    }
  }
  if (neutral2.size) {
    for (let i = drugEvents.length - 1; i >= 0; i--) if (neutral2.has(drugEvents[i].message_id)) drugEvents.splice(i, 1);
  }

  // Report : drogue prise dans les X h AVANT le début de la période et pas encore rendue.
  // Si elle est rendue pendant cette période, elle est déduite ici (elle avait été comptée vendue avant).
  const carry = start > 0 && s.carry_hours > 0
    ? buildCarry(getEvents(guildId, start - s.carry_hours * 3_600_000, start), s)
    : new Map();

  // Rejoue les événements dans l'ordre
  for (const e of drugEvents) {
    const p = getPlayer(e.player);
    const d = getDrug(p, e.item);
    const isBulk = e.override === 'appro' || (e.override !== 'normal' && bulk.has(e.message_id));

    if (e.action === 'retrait') {
      if (isBulk) {
        d.moved += e.qty;
        p.moves.push(e);
        trace(e, e.override === 'appro' ? '🚚 non compté : classé réappro (/corriger)' : `🚚 non compté : gros retrait (≥ ${s.restock_threshold})`);
      } else {
        trace(e, '✅ compté : pris pour vendre');
        d.taken += e.qty;
        d.inHand += e.qty;
        const v = getPurity(d, e.rawItem);
        v.taken += e.qty;
        v.inHand += e.qty;
      }
    } else if (isBulk) {
      d.restocked += e.qty;
      p.restocks.push({ ...e });
      trace(e, e.override === 'appro' ? '📦 réappro (/corriger)' : '📦 réappro (grosse arrivée au coffre)');
    } else {
      // Les invendus ne sont déduits QUE de la même pureté : déposer de la 70 % ne rend pas de la 90 %
      // (ce sont deux produits différents ; le surplus d'une pureté = réappro).
      const same = getPurity(d, e.rawItem);
      const back = Math.min(e.qty, same.inHand);
      const before = { carry: d.carryReturned ?? 0 };
      d.returned += back;
      d.inHand -= back;
      same.returned += back;
      same.inHand -= back;
      let extra = e.qty - back;
      // Surplus : d'abord la drogue en main (même pureté) reportée de la période précédente
      const carried = carry.get(`${e.player}|${e.item}`);
      if (extra > 0 && carried) {
        for (const pur of [purityOf(e.rawItem)]) {
          const n = Math.min(extra, carried.get(pur) ?? 0);
          if (!n) continue;
          carried.set(pur, carried.get(pur) - n);
          const v = getPurity(d, `${e.item} À ${pur}`);
          v.returned += n;
          d.returned += n;
          d.carryReturned = (d.carryReturned ?? 0) + n;
          extra -= n;
          if (!extra) break;
        }
      }
      // Déposé sans l'avoir pris (ex : drogue fabriquée / ramenée) : ni vente, ni invendu, ni réappro
      // (la réappro, c'est seulement la règle des 300 en 15 min ou /reappro).
      if (extra > 0) {
        d.extra += extra;
        p.extras.push({ ...e, qty: extra });
      }
      const fromCarry = (d.carryReturned ?? 0) - before.carry;
      trace(e, [
        back ? `↩️ rendu : ${back} invendus (déduits des ventes)` : null,
        fromCarry ? `↩️ ${fromCarry} pris la semaine d'avant (déduits)` : null,
        extra > 0 ? `📥 ${extra} déposés en plus : il n'en avait pas pris à ${purityOf(e.rawItem)} % (hors ventes)` : null,
      ].filter(Boolean).join(' · ') || '↩️ rendu');
    }
  }

  const aliases = getAliases(guildId); // noms fusionnés (/classement fusionner)
  // ✏️ Corrections manuelles (/ajuster) : ventes en + / −, salaire en + / −
  for (const a of getAdjustments(guildId, start, until ?? Number.MAX_SAFE_INTEGER)) {
    const name = realName(aliases, a.player);
    const existing = [...players.keys()].find(k => k.toLowerCase() === name.toLowerCase());
    const p = getPlayer(existing ?? name);
    if (a.kind === 'ventes') p.adjSold += a.amount;
    else if (a.kind === 'argent') { p.adjCash += a.amount; p.cashIn += a.amount; } // argent sale ramené hors coffre
    else p.adjSalary += a.amount;
    p.adjustments.push(a);
  }

  // 🏧 / 🏪 Braquages déclarés : +X $ de salaire chacun (rangés sur la ligne du nom RP lié)
  const pay = getHeistPay(guildId);
  for (const h of getHeists(guildId, start, until)) {
    const name = realName(aliases, h.name);
    const existing = [...players.keys()].find(k => k.toLowerCase() === name.toLowerCase());
    const p = getPlayer(existing ?? name);
    p[h.type] = (p[h.type] ?? 0) + 1;
    p.heistCount += 1;
    p.heistMoney += h.amount;
    p.heistPay += pay[h.type] ?? 0;
  }

  // Argent attendu = pour chaque pureté, unités vendues x prix de cette pureté
  for (const p of players.values()) {
    p.totalSold = 0;
    p.expectedMin = 0;
    p.expectedMax = 0;
    p.unpricedSold = 0;
    for (const d of p.drugs.values()) {
      d.sold = d.taken - d.returned;
      p.totalSold += d.sold;
      for (const v of d.purities.values()) {
        v.sold = v.taken - v.returned;
        if (v.sold <= 0) continue;
        const price = priceFor(prices, d.item, v.rawItem);
        if (price) {
          p.expectedMin += v.sold * price[0];
          p.expectedMax += v.sold * price[1];
        } else {
          p.unpricedSold += v.sold;
        }
      }
    }
    p.totalSold += p.adjSold; // ventes corrigées à la main
    p.salary = p.totalSold * s.salary_per_unit + p.heistPay + p.adjSalary;
    // Les prix sont aléatoires : on ne signale que les cas flagrants,
    // quand l'argent ramené est sous X % du minimum possible (défaut 50 %).
    p.suspicious = p.expectedMin > 0 && p.cashIn < p.expectedMin * (s.money_check_percent / 100);
    p.missing = p.suspicious ? p.expectedMin - p.cashIn : 0;
  }

  // Objets non vendables (sans « Pure ») : seulement dans le journal des joueurs déjà présents
  for (const { player, ...l } of otherLogs) players.get(player)?.log.push(l);

  const hidden = new Set((s.hidden_players ?? []).map(n => n.toLowerCase()));
  return {
    settings: s,
    eventCount: events.length,
    restockSeries: [...restockSeries.values()],
    // 🚫 Joueurs retirés du classement (/classement retirer)
    players: [...players.values()].filter(p => !hidden.has(p.name.toLowerCase()))
      .sort((a, b) => b.salary - a.salary || b.totalSold - a.totalSold || b.cashIn - a.cashIn),
  };
}
