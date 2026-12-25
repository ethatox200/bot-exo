import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { db, getCoffres, getSettings, lastEventId } from './db.js';
import { recordMessage } from './parser.js';
import { scheduleDashboardUpdate } from './dashboard.js';
import { onNewLog } from './alerts.js';
import { PermissionFlagsBits } from 'discord.js';
import { health, noteError } from './health.js';
import { logSystem } from './audit.js';

/**
 * 🔄 Rattrapage : au démarrage, relit le salon des logs depuis le dernier log connu
 * pour récupérer tout ce qui a été posté pendant que le bot était éteint.
 * (Pas d'alertes sur ces logs : ce sont des événements passés.)
 */
export async function catchUpLogs(client) {
  for (const guild of client.guilds.cache.values()) for (const coffre of getCoffres(guild.id)) { // 📦 chaque salon de logs
    const after0 = lastEventId(guild.id, coffre);
    if (!after0) continue; // jamais scanné : utiliser /scan
    const channel = await client.channels.fetch(coffre.id).catch(() => null);
    if (!channel) continue;

    let after = after0;
    let added = 0;
    try {
      while (true) {
        const batch = await channel.messages.fetch({ limit: 100, after });
        if (!batch.size) break;
        // Du plus ancien au plus récent
        for (const msg of [...batch.values()].reverse()) {
          const evs = recordMessage(msg);
          added += evs.length;
          // Alertes pour les actions RÉCENTES ratées pendant la coupure (ex : pistolet sorti pendant un redémarrage)
          for (const ev of evs) if (Date.now() - ev.ts < 60 * 60_000) await onNewLog(client, guild.id, ev).catch(() => {});
        }
        after = batch.first().id; // le plus récent du lot
        if (batch.size < 100) break;
      }
    } catch (err) {
      console.error(`Rattrapage (${guild.name}) :`, err.message);
    }
    health.catchUpRecovered += added;
    if (added) {
      console.log(`🔄 Rattrapage "${guild.name}" (${coffre.name}) : ${added} log(s) récupéré(s)`);
      scheduleDashboardUpdate(client, guild.id);
    }
  }
}

/**
 * 🛡️ Filet de sécurité : toutes les 2 min, relit les 100 derniers messages du salon des logs.
 * Si une action a été ratée (coupure réseau, message modifié par le jeu…), elle est récupérée
 * et ses alertes sont envoyées. Ne crée jamais de doublon (chaque action a un identifiant unique).
 */
/** Relit les messages du salon des logs (du plus récent au plus ancien) jusqu'à `since` ou `maxMessages`. */
async function rescan(client, guild, channel, { since = 0, maxMessages = 100 } = {}) {
  const msgs = [];
  let before;
  while (msgs.length < maxMessages) {
    const batch = await channel.messages.fetch({ limit: Math.min(100, maxMessages - msgs.length), before });
    if (!batch.size) break;
    let reachedOld = false;
    for (const m of batch.values()) {
      if (m.createdTimestamp < since) { reachedOld = true; break; }
      msgs.push(m);
    }
    if (reachedOld || batch.size < 100) break;
    before = batch.last().id;
  }
  let added = 0;
  for (const msg of msgs.reverse()) { // du plus ancien au plus récent
    const evs = recordMessage(msg);
    added += evs.length;
    for (const ev of evs) if (Date.now() - ev.ts < 60 * 60_000) await onNewLog(client, guild.id, ev).catch(() => {});
  }
  if (added) scheduleDashboardUpdate(client, guild.id);
  return added;
}

/** 🚨 Le bot peut-il encore lire le salon des logs ? Prévient le staff une fois si ce n'est plus le cas. */
const readable = new Map(); // salon -> lisible ? (pour ne prévenir qu'une fois par salon)
async function checkLogChannel(client, guild, coffre) {
  const channel = await client.channels.fetch(coffre.id).catch(() => null);
  const perms = channel?.permissionsFor?.(guild.members.me);
  const ok = !!channel && !!perms?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory]);
  const before = readable.get(coffre.id) ?? null;
  readable.set(coffre.id, ok);
  health.logChannelOk = [...readable.values()].every(Boolean);
  if (ok !== before) {
    if (!ok) {
      console.error('🚨 Salon des logs illisible');
      logSystem(client, guild.id, `🚨 **Le bot ne peut plus lire le salon des logs du coffre** « ${coffre.name} » (<#${coffre.id}>) : salon supprimé ou permissions retirées.\nAucune vente / stock / alerte ne sera comptée tant que ce n'est pas réglé. Rends au rôle **MBC** : *Voir le salon* + *Voir les anciens messages*.`, 0xe74c3c).catch(() => {});
    } else if (before === false) {
      logSystem(client, guild.id, `✅ Le bot peut de nouveau lire le salon des logs « ${coffre.name} ». Les logs manqués vont être rattrapés automatiquement.`, 0x2ecc71).catch(() => {});
    }
  }
  return ok ? channel : null;
}

/**
 * 🛡️ Trois niveaux de sécurité, en plus de la lecture en direct :
 *  - toutes les 2 min : relit les 100 derniers messages
 *  - au démarrage : relit TOUTE la semaine en cours (compteurs complets, même pour un nouveau coffre)
 *  - toutes les heures : relit TOUTES les dernières 24 h
 *  - à chaque passage : vérifie que le salon des logs est toujours lisible
 * Ne crée jamais de doublon (chaque action a un identifiant unique).
 */
export function startLogWatchdog(client) {
  let ticks = 0;
  const tick = async () => {
    const startup = ticks === 0;
    const deep = ticks++ % 30 === 0; // 30 x 2 min = 1 h (et une fois au démarrage)
    for (const guild of client.guilds.cache.values()) for (const coffre of getCoffres(guild.id)) { // 📦 chaque salon de logs
      const channel = await checkLogChannel(client, guild, coffre);
      if (!channel) continue;
      try {
        // 🔄 Au démarrage : toute la semaine en cours (depuis la dernière clôture, 8 jours max)
        const weekStart = Math.max(getSettings(guild.id).period_start ?? 0, Date.now() - 8 * 86_400_000);
        const added = startup
          ? await rescan(client, guild, channel, { since: Math.min(weekStart, Date.now() - 24 * 3_600_000), maxMessages: 30_000 })
          : deep
          ? await rescan(client, guild, channel, { since: Date.now() - 24 * 3_600_000, maxMessages: 5000 })
          : await rescan(client, guild, channel, { maxMessages: 100 });
        if (deep) { health.deepLastRun = Date.now(); health.deepRecovered += added; } else { health.watchdogLastRun = Date.now(); health.watchdogRecovered += added; }
        if (added) {
          console.log(`🛡️ ${deep ? 'Vérification profonde' : 'Filet de sécurité'} "${guild.name}" : ${added} action(s) rattrapée(s)`);
          logSystem(client, guild.id, `🛡️ ${startup ? 'Vérification de la semaine au démarrage' : deep ? 'Vérification des 24 dernières heures' : 'Filet de sécurité'} : **${added} action(s) du coffre rattrapée(s)** (ratées en direct, maintenant comptées).`, 0x3498db).catch(() => {});
        }
      } catch (err) {
        noteError('Relecture des logs', err);
        console.error('Relecture des logs :', err.message);
      }
    }
  };
  setTimeout(() => tick().catch(() => {}), 30_000); // 1re vérification profonde 30 s après le démarrage
  setInterval(() => tick().catch(err => console.error('Filet de sécurité :', err.message)), 2 * 60_000);
}

/**
 * 💾 Sauvegarde : une copie de la base par jour dans data/backups, on garde les 7 dernières.
 */
const BACKUP_DIR = 'data/backups';
const KEEP = 7;

export function backupNow() {
  mkdirSync(BACKUP_DIR, { recursive: true });
  const day = new Date().toLocaleDateString('sv-SE'); // 2026-11-29
  const file = `${BACKUP_DIR}/mbc-${day}.db`;
  if (existsSync(file)) return null;
  db.exec(`VACUUM INTO '${file}'`); // copie cohérente même pendant que le bot tourne
  const old = readdirSync(BACKUP_DIR).filter(f => /^mbc-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort();
  for (const f of old.slice(0, Math.max(0, old.length - KEEP))) rmSync(`${BACKUP_DIR}/${f}`);
  console.log(`💾 Sauvegarde : ${file}`);
  return file;
}

export function startBackups() {
  const run = () => { try { backupNow(); } catch (err) { console.error('Sauvegarde :', err.message); } };
  run();
  setInterval(run, 60 * 60_000); // vérifie toutes les heures, 1 copie par jour
}
