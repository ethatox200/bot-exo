import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { db, getSettings, lastEventId } from './db.js';
import { recordMessage } from './parser.js';
import { scheduleDashboardUpdate } from './dashboard.js';
import { onNewLog } from './alerts.js';

/**
 * 🔄 Rattrapage : au démarrage, relit le salon des logs depuis le dernier log connu
 * pour récupérer tout ce qui a été posté pendant que le bot était éteint.
 * (Pas d'alertes sur ces logs : ce sont des événements passés.)
 */
export async function catchUpLogs(client) {
  for (const guild of client.guilds.cache.values()) {
    const s = getSettings(guild.id);
    const after0 = lastEventId(guild.id);
    if (!s.log_channel || !after0) continue; // jamais scanné : utiliser /scan
    const channel = await client.channels.fetch(s.log_channel).catch(() => null);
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
    if (added) {
      console.log(`🔄 Rattrapage "${guild.name}" : ${added} log(s) récupéré(s)`);
      scheduleDashboardUpdate(client, guild.id);
    }
  }
}

/**
 * 🛡️ Filet de sécurité : toutes les 2 min, relit les 100 derniers messages du salon des logs.
 * Si une action a été ratée (coupure réseau, message modifié par le jeu…), elle est récupérée
 * et ses alertes sont envoyées. Ne crée jamais de doublon (chaque action a un identifiant unique).
 */
export function startLogWatchdog(client) {
  const tick = async () => {
    for (const guild of client.guilds.cache.values()) {
      const channelId = getSettings(guild.id).log_channel;
      const channel = channelId && await client.channels.fetch(channelId).catch(() => null);
      if (!channel) continue;
      const msgs = await channel.messages.fetch({ limit: 100 }).catch(() => null);
      if (!msgs) continue;
      let added = 0;
      for (const msg of [...msgs.values()].reverse()) {
        const evs = recordMessage(msg);
        added += evs.length;
        for (const ev of evs) if (Date.now() - ev.ts < 60 * 60_000) await onNewLog(client, guild.id, ev).catch(() => {});
      }
      if (added) {
        console.log(`🛡️ Filet de sécurité "${guild.name}" : ${added} action(s) rattrapée(s)`);
        scheduleDashboardUpdate(client, guild.id);
      }
    }
  };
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
