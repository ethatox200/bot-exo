import { EmbedBuilder } from 'discord.js';
import { computeStats } from './stats.js';
import { coffreKey, getCoffres, getSettings, setSetting } from './db.js';
import { fmt, money, time } from './utils.js';
import { nextBoundary } from './weekly.js';
import { buildStockEmbed } from './stock.js';
import { goalLines } from './goals.js';
import { heistCounts, heistTotals } from './heists.js';
import { updateModeMessage } from './mode.js';

const MAX_DESC = 3000; // le message contient aussi le cadre du stock (limite Discord : 6000 au total)

/** Construit l'embed compact du tableau de bord (1 ligne par membre). */
export function buildDashboard(guildId) {
  const { settings, players } = computeStats(guildId);
  const goals = goalLines(guildId, {
    sold: players.reduce((s, p) => s + p.totalSold, 0),
    cash: players.reduce((s, p) => s + p.cashIn, 0),
  });

  let totalSold = 0, totalCash = 0, totalSalary = 0, totalRestock = 0;
  for (const p of players) {
    totalSold += p.totalSold;
    totalCash += p.cashIn;
    totalSalary += p.salary;
    for (const d of p.drugs.values()) totalRestock += d.restocked;
  }

  const sellers = players.filter(p => p.totalSold > 0 || p.cashIn > 0 || p.heistCount);
  const lines = sellers.map((p, i) => {
    const medal = ['🥇', '🥈', '🥉'][i] ?? `**${i + 1}.**`;
    const warn = p.suspicious ? ' · ⚠️ **suspect**' : '';
    const heist = p.heistCount ? ` · ${heistCounts(p)}` : '';
    return `${medal} **${p.name}** — 💵 **${money(p.salary)}** · 🌿 vendu ${fmt(p.totalSold)}${heist} · 💰 argent sale ${money(p.cashIn)}${warn}`;
  });

  let desc = lines.length ? '' : '*Aucune vente pour l\'instant.*';
  for (let i = 0; i < lines.length; i++) {
    if (desc.length + lines[i].length + 1 > MAX_DESC) {
      desc += `\n*… et ${lines.length - i} autre(s) — voir \`/bilan\`*`;
      break;
    }
    desc += (desc ? '\n' : '') + lines[i];
  }

  return new EmbedBuilder()
    .setColor(0x2ecc71)
    .setTitle('📊 Tableau de la semaine')
    .addFields(
      { name: '🌿 Total vendu', value: fmt(totalSold), inline: true },
      { name: '💵 Total salaires', value: money(totalSalary), inline: true },
      { name: '💰 Argent sale ramené', value: money(totalCash), inline: true },
      { name: '📦 Réappro', value: fmt(totalRestock), inline: true },
      { name: '📅 Semaine depuis', value: settings.period_start ? time(settings.period_start) : 'le début', inline: true },
      {
        name: '🧾 Clôture',
        value: settings.weekly.enabled ? time(nextBoundary(settings.weekly.day, settings.weekly.hour), 'R') : 'manuelle',
        inline: true,
      },
      { name: '🏴 Braquages de la semaine', value: heistTotals(players), inline: false },
    )
    .setDescription(desc + `\n\n-# Salaire : ${money(settings.salary_per_unit)} / drogue vendue · ⚠️ suspect = argent ramené très inférieur aux ventes (voir /bilan)`)
    .setFooter({ text: 'Mis à jour automatiquement à chaque log' })
    .addFields(goals.length ? [{ name: '🎯 Objectifs de la semaine', value: goals.join('\n') }] : [])
    .setTimestamp();
}

// Regroupe les mises à jour (plusieurs logs d'affilée = 1 seule modif) pour éviter le rate-limit.
const pending = new Map();
const DEBOUNCE_MS = 3000;

export function scheduleDashboardUpdate(client, guildId) {
  if (!guildId || pending.has(guildId)) return;
  pending.set(guildId, setTimeout(() => {
    pending.delete(guildId);
    updateDashboard(client, guildId).catch(err => console.error('Tableau de bord :', err.message));
  }, DEBOUNCE_MS));
}

/** Embeds du tableau : le stock n'y est inclus que s'il n'a pas son propre salon. */
/** Nombre de caractères qu'un embed compte pour Discord (limite : 6000 au total par message). */
export function embedChars(e) {
  const d = e.data ?? e;
  return (d.title?.length ?? 0) + (d.description?.length ?? 0) + (d.footer?.text?.length ?? 0) + (d.author?.name?.length ?? 0)
    + (d.fields ?? []).reduce((s, f) => s + f.name.length + f.value.length, 0);
}

export function dashboardEmbeds(guildId) {
  const embeds = [buildDashboard(guildId)];
  if (!getSettings(guildId).stock_message) {
    const stock = buildStockEmbed(guildId);
    // Trop long pour tenir dans le même message : on garde le résumé du stock (sans le détail)
    if (embedChars(embeds[0]) + embedChars(stock) > 5800) {
      stock.setFields({ name: '​', value: '-# Détail complet du stock : `/stock voir` (ou `/stock salon` pour un salon dédié)' });
      if (embedChars(embeds[0]) + embedChars(stock) > 5800) stock.setDescription(`${stock.data.description.slice(0, 1200)}…`);
    }
    embeds.push(stock);
  }
  return embeds;
}

/** Modifie un message suivi ; s'il a été supprimé, on oublie ce réglage. */
async function editTracked(client, guildId, key, embeds) {
  const ref = getSettings(guildId)[key];
  if (!ref) return;
  const channel = await client.channels.fetch(ref.channelId).catch(() => null);
  const message = await channel?.messages.fetch(ref.messageId).catch(() => null);
  if (!message) {
    setSetting(guildId, key, null);
    return;
  }
  await message.edit({ embeds });
}

async function updateDashboard(client, guildId) {
  // L'un qui plante ne doit pas bloquer l'autre
  // 📦 Un message de stock par coffre (salon de stock choisi avec /stock salon)
  const coffres = getCoffres(guildId);
  if (!coffres.length) await editTracked(client, guildId, 'stock_message', [buildStockEmbed(guildId)]).catch(err => console.error('Stock auto :', err.message));
  for (const c of coffres) {
    await editTracked(client, guildId, coffreKey('stock_message', c), [buildStockEmbed(guildId, c)]).catch(err => console.error(`Stock auto (${c.name}) :`, err.message));
  }
  await updateModeMessage(client, guildId).catch(err => console.error('Statut vente/réappro :', err.message));
  await editTracked(client, guildId, 'dashboard', dashboardEmbeds(guildId));
}
