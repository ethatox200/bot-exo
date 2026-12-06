import { computeStats } from './stats.js';
import { getPayments, getLinks } from './db.js';
import { heistCounts, heistTotals } from './heists.js';
import { buildEmbeds, fmt, money, time } from './utils.js';

/** Puretés d'une drogue, de la plus haute à la plus basse. */
export const puritiesOf = (d) => [...d.purities.values()].sort((a, b) => (Number(b.purity) || 0) - (Number(a.purity) || 0));
const pct = (v) => (v.purity === '?' ? '?' : `${v.purity}%`);

/** "99% : 35 · 50% : 15" (ventes par pureté) */
export function soldByPurity(d) {
  return puritiesOf(d).filter(v => v.sold > 0).map(v => `${pct(v)} : **${fmt(v.sold)}**`).join(' · ');
}

/** Détail complet par pureté (pour /joueur) */
export function purityLines(d) {
  return puritiesOf(d).filter(v => v.taken || v.returned).map(v =>
    `  ↳ **${pct(v)}** — pris ${fmt(v.taken)} · rendu ${fmt(v.returned)} · **vendu ${fmt(v.sold)}**`);
}

/** Ligne d'alerte "argent suspect" d'un joueur, ou null si tout est normal. */
export function moneyCheck(p) {
  if (!p.suspicious) return null;
  return `⚠️ **Suspect** : a ramené ${money(p.cashIn)} pour ${fmt(p.totalSold)} vendus (minimum possible ≈ ${money(p.expectedMin)})`;
}

/** "**Ruben** (@Ruben)" si le nom RP est lié à un compte Discord. */
export function playerLabel(name, links) {
  const id = links.get(name.toLowerCase());
  return id ? `**${name}** (<@${id}>)` : `**${name}**`;
}

/** Bilan détaillé : ventes, salaire et argent sale de chaque membre. */
export function buildReport(guildId, title = '📊 Bilan', { since, until } = {}) {
  const { settings, players, eventCount } = computeStats(guildId, { since, until });
  const from = since ?? settings.period_start;
  const payments = getPayments(guildId, from);
  const links = getLinks(guildId);

  let totalSold = 0, totalCash = 0, totalRestock = 0, totalSalary = 0, totalMissing = 0;
  let toPay = 0, paidCount = 0, remaining = 0;
  const blocks = players.map(p => {
    totalSold += p.totalSold;
    totalCash += p.cashIn;
    totalSalary += p.salary;
    totalMissing += p.missing;
    const paid = payments.get(p.name.toLowerCase());
    let payStatus = '';
    if (p.salary > 0) {
      toPay++;
      if (paid) paidCount++;
      else remaining += p.salary;
      payStatus = paid ? ` · ✅ payé (${money(paid.amount)})` : ' · ⏳ à payer';
    }
    const lines = [`${playerLabel(p.name, links)} — 💵 salaire **${money(p.salary)}**${payStatus} · vendu **${fmt(p.totalSold)}** · 💰 argent sale **${money(p.cashIn)}**`];
    for (const d of p.drugs.values()) {
      totalRestock += d.restocked;
      if (!d.taken && !d.returned) continue;
      const detail = soldByPurity(d);
      lines.push(`└ ${d.item} : pris ${fmt(d.taken)} · rendu ${fmt(d.returned)} · **vendu ${fmt(d.sold)}**${detail ? ` (${detail})` : ''}`);
      if (d.carryReturned) lines.push(`  ↩️ dont ${fmt(d.carryReturned)} rendus qui avaient été pris avant la clôture (déduits ici)`);
    }
    const check = moneyCheck(p);
    if (check) lines.push(`└ ${check}`);
    if (p.adjustments?.length) {
      const parts = [
        p.adjSold ? `${p.adjSold > 0 ? '+' : ''}${fmt(p.adjSold)} vente(s)` : null,
        p.adjSalary ? `${p.adjSalary > 0 ? '+' : ''}${money(p.adjSalary)} salaire` : null,
        p.adjCash ? `${p.adjCash > 0 ? '+' : ''}${money(p.adjCash)} argent sale` : null,
      ].filter(Boolean);
      if (parts.length) lines.push(`└ ✏️ corrigé à la main : ${parts.join(' · ')} (/ajuster liste)`);
    }
    if (p.heistCount) lines.push(`└ ${heistCounts(p)} · **+${money(p.heistPay)}** de salaire`);
    if (p.restocks.length) lines.push(`└ 📦 ${p.restocks.length} dépôt(s) de réappro`);
    return lines.join('\n');
  });

  const period = `${from ? time(from) : 'le début'} → ${until ? time(until) : 'maintenant'}`;
  const header = [
    `📅 ${period} · ${fmt(eventCount)} logs`,
    `💵 Total salaires : **${money(totalSalary)}** (${money(settings.salary_per_unit)} / drogue vendue)`,
    toPay ? `🧾 Payés : **${paidCount}/${toPay}**${remaining > 0 ? ` · reste à verser **${money(remaining)}**` : ' · ✅ tout le monde est payé'}` : null,
    `🌿 Total vendu : **${fmt(totalSold)}** · 💰 Argent sale ramené : **${money(totalCash)}** · 📦 Réappro : **${fmt(totalRestock)}**`,
    `🏴 Braquages : ${heistTotals(players)}`,
    totalMissing > 0 ? `⚠️ **${players.filter(p => p.suspicious).length} membre(s) suspect(s)** : argent ramené très inférieur aux ventes` : null,
  ].filter(Boolean).join('\n');

  return buildEmbeds(title, [header, ...blocks]);
}
