import { EmbedBuilder } from 'discord.js';
import { getLinks, getSettings } from './db.js';
import { computeStats } from './stats.js';
import { fmt, money } from './utils.js';

/** Barre de progression : ▰▰▰▰▰▰▱▱▱▱ 62 % */
export function bar(value, target, size = 12) {
  const pct = target > 0 ? Math.max(0, value / target) : 0;
  const full = Math.min(size, Math.round(pct * size));
  return `${'▰'.repeat(full)}${'▱'.repeat(size - full)} **${Math.floor(pct * 100)} %**${pct >= 1 ? ' 🎉' : ''}`;
}

/** Lignes "objectifs" à partir des totaux de la semaine. */
export function goalLines(guildId, { sold, cash }) {
  const g = getSettings(guildId).goals ?? {};
  const lines = [];
  if (g.sales) lines.push(`🌿 Ventes : **${fmt(sold)}** / ${fmt(g.sales)}\n${bar(sold, g.sales)}`);
  if (g.money) lines.push(`💰 Argent sale : **${money(cash)}** / ${money(g.money)}\n${bar(cash, g.money)}`);
  return lines;
}

/** 🏆 Classement des vendeurs (posté à la clôture de la semaine). */
export function buildLeaderboard(guildId, { since, until } = {}) {
  const { players } = computeStats(guildId, { since, until });
  const links = getLinks(guildId);
  const sold = players.reduce((s, p) => s + p.totalSold, 0);
  const cash = players.reduce((s, p) => s + p.cashIn, 0);
  const top = players.filter(p => p.totalSold > 0).sort((a, b) => b.totalSold - a.totalSold).slice(0, 3);
  const medals = ['🥇', '🥈', '🥉'];
  const label = (p) => { const id = links.get(p.name.toLowerCase()); return id ? `**${p.name}** (<@${id}>)` : `**${p.name}**`; };

  const embed = new EmbedBuilder()
    .setColor(0xf1c40f)
    .setTitle('🏆 Meilleurs vendeurs de la semaine')
    .setDescription(top.length
      ? top.map((p, i) => `${medals[i]} ${label(p)} — **${fmt(p.totalSold)}** vendus · ${money(p.cashIn)} ramenés`).join('\n')
      : '*Aucune vente cette semaine.*');

  const goals = goalLines(guildId, { sold, cash });
  if (goals.length) embed.addFields({ name: '🎯 Objectifs de la semaine', value: goals.join('\n') });
  embed.setFooter({ text: `Total : ${fmt(sold)} vendus · ${money(cash)} d'argent sale ramené` });
  return embed;
}
