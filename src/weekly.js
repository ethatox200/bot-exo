import { getSettings, setSetting } from './db.js';
import { buildReport } from './report.js';
import { scheduleDashboardUpdate } from './dashboard.js';
import { buildStockEmbed } from './stock.js';
import { buildLeaderboard } from './goals.js';

export const DAYS = ['Dimanche', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi'];

/** Dernière échéance hebdo passée (ex: le dernier lundi 00h), en heure locale du PC. */
export function lastBoundary(day, hour, now = new Date()) {
  const d = new Date(now);
  d.setHours(hour, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() - day + 7) % 7));
  if (d > now) d.setDate(d.getDate() - 7);
  return d.getTime();
}

export function nextBoundary(day, hour) {
  const d = new Date(lastBoundary(day, hour));
  d.setDate(d.getDate() + 7);
  return d.getTime();
}

/** Mémorise une semaine clôturée pour /historique (52 dernières). */
export function savePeriod(guildId, start, end) {
  const periods = [...getSettings(guildId).periods, { start, end }].slice(-52);
  setSetting(guildId, 'periods', periods);
}

const running = new Set();

async function checkGuild(client, guildId) {
  const s = getSettings(guildId);
  if (!s.weekly.enabled) return;

  const boundary = lastBoundary(s.weekly.day, s.weekly.hour);
  if (s.weekly_last_close == null) {
    // Première fois : on ne clôture pas rétroactivement, on attend la prochaine échéance.
    setSetting(guildId, 'weekly_last_close', boundary);
    return;
  }
  if (boundary <= s.weekly_last_close) return;

  // Clôture manuelle (/nouvelle-periode) faite peu avant l'échéance : la semaine est déjà close,
  // on ne crée pas une mini-semaine de quelques heures (qui rendrait la vraie semaine impayable).
  if (s.period_start && boundary - s.period_start < 24 * 3_600_000) {
    setSetting(guildId, 'weekly_last_close', boundary);
    return;
  }

  // Récaps de fin de semaine : salon dédié (/config recap), sinon salon du tableau
  let channel = s.recap_channel ? await client.channels.fetch(s.recap_channel).catch(() => null) : null;
  if (!channel && s.dashboard?.channelId) channel = await client.channels.fetch(s.dashboard.channelId).catch(() => null);
  if (!channel) {
    console.warn(`⚠️ Clôture hebdo impossible sur ${guildId} : aucun salon de récap (/config recap).`);
    return; // on réessaiera à la prochaine vérification
  }

  // Si le bot était éteint à l'échéance, le bilan s'arrête quand même pile à l'échéance.
  // On prépare tout AVANT de clôturer, puis on enregistre la clôture AVANT d'envoyer :
  // un envoi qui échoue ne doit jamais faire reposter le bilan toutes les minutes.
  const report = buildReport(guildId, '🧾 Bilan final de la semaine', { until: boundary });
  const leaderboard = buildLeaderboard(guildId, { since: s.period_start, until: boundary });
  const stockEmbed = buildStockEmbed(guildId).setTitle('📦 Stock du coffre en fin de semaine');

  savePeriod(guildId, s.period_start, boundary);
  setSetting(guildId, 'period_start', Math.max(s.period_start, boundary));
  setSetting(guildId, 'weekly_last_close', boundary);

  for (const embed of report) await channel.send({ embeds: [embed] }).catch(err => console.error('Bilan hebdo :', err.message));
  // 🏆 Classement des meilleurs vendeurs + objectifs
  await channel.send({ embeds: [leaderboard] }).catch(() => {});
  await channel.send({ embeds: [stockEmbed] }).catch(() => {}); // tout le récap dans le même salon

  scheduleDashboardUpdate(client, guildId);
  console.log(`🧾 Semaine clôturée sur ${guildId}`);
}

export function startWeeklyScheduler(client) {
  const tick = () => {
    for (const guildId of client.guilds.cache.keys()) {
      if (running.has(guildId)) continue;
      running.add(guildId);
      checkGuild(client, guildId)
        .catch(err => console.error('Clôture hebdo :', err.message))
        .finally(() => running.delete(guildId));
    }
  };
  tick();
  setInterval(tick, 60_000);
}
