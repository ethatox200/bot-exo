import { SlashCommandBuilder, EmbedBuilder, PermissionFlagsBits as P } from 'discord.js';
import { statSync } from 'node:fs';
import { db, getCoffres, lastEventId } from '../db.js';
import { health } from '../health.js';
import { EPHEMERAL, fmt, time } from '../utils.js';

const ok = (b) => (b ? '✅' : '❌');

export default {
  data: new SlashCommandBuilder()
    .setName('statut')
    .setDescription('État de santé du bot : lecture des logs, sécurités, erreurs'),

  async execute(interaction) {
    const gid = interaction.guildId;
    await interaction.deferReply(EPHEMERAL);

    // 📦 Chaque salon de logs (coffre) : lisible ? à jour (dernier message du salon vs dernier log enregistré) ?
    const coffres = getCoffres(gid);
    const checks = [];
    for (const coffre of coffres) {
      const channel = await interaction.client.channels.fetch(coffre.id).catch(() => null);
      const readable = !!channel?.permissionsFor?.(interaction.guild.members.me)?.has([P.ViewChannel, P.ReadMessageHistory]);
      const lastMsg = readable ? (await channel.messages.fetch({ limit: 1 }).catch(() => null))?.first() : null;
      const lastId = lastEventId(gid, coffre);
      const lastEvent = lastId ? db.prepare('SELECT MAX(ts) AS ts FROM events WHERE message_id = ? OR message_id LIKE ?').get(lastId, `${lastId}#%`) : null;
      checks.push({ coffre, readable, upToDate: !lastMsg || !lastEvent?.ts || lastEvent.ts >= lastMsg.createdTimestamp - 5000 });
    }
    const canRead = coffres.length > 0 && checks.every(c => c.readable);
    const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
    const today = db.prepare('SELECT COUNT(*) AS n FROM events WHERE guild_id = ? AND ts >= ?').get(gid, dayStart.getTime()).n;
    const total = db.prepare('SELECT COUNT(*) AS n FROM events WHERE guild_id = ?').get(gid).n;
    const upToDate = checks.every(c => c.upToDate);
    let dbSize = '?';
    try { dbSize = `${(statSync('data/mbc.db').size / 1024).toFixed(0)} Ko`; } catch { /* rien */ }

    const recovered = health.catchUpRecovered + health.watchdogRecovered + health.deepRecovered;
    const allGood = canRead && upToDate && !health.unknownLines;

    const embed = new EmbedBuilder()
      .setColor(allGood ? 0x2ecc71 : 0xe67e22)
      .setTitle(`${allGood ? '✅' : '⚠️'} Statut du bot`)
      .setDescription(allGood
        ? '**Tout fonctionne.** Le bot lit bien tous les logs du coffre.'
        : '**Un point demande ton attention** (voir ci-dessous).')
      .addFields(
        {
          name: '📥 Lecture des logs du coffre',
          value: [
            ...(coffres.length <= 1
              ? [
                `${ok(coffres.length > 0)} Salon configuré : ${coffres.length ? `<#${coffres[0].id}>` : '**aucun** (`/config salon`)'}`,
                `${ok(canRead)} Le bot peut lire le salon`,
              ]
              : checks.map(c => `${ok(c.readable && c.upToDate)} **${c.coffre.name}** : <#${c.coffre.id}>${c.readable ? '' : ' — **illisible** (permissions)'}`)),
            `${ok(upToDate)} ${upToDate ? 'À jour : le dernier log du salon est enregistré' : 'Des logs récents ne sont pas encore enregistrés (ils seront rattrapés sous 2 min)'}`,
            `📊 **${fmt(today)}** actions aujourd'hui · **${fmt(total)}** au total`,
            `🕒 Dernier log lu en direct : ${health.lastLiveLog ? time(health.lastLiveLog, 'R') : '*aucun depuis le démarrage*'}`,
          ].join('\n'),
        },
        {
          name: '🛡️ Sécurités',
          value: [
            `🔄 Rattrapage au démarrage : **${health.catchUpRecovered}** action(s) récupérée(s)`,
            `🛡️ Filet (toutes les 2 min) : ${health.watchdogLastRun ? `vu ${time(health.watchdogLastRun, 'R')}` : 'en attente'} · **${health.watchdogRecovered}** rattrapée(s)`,
            `🔍 Vérif. 24 h (toutes les heures) : ${health.deepLastRun ? `vue ${time(health.deepLastRun, 'R')}` : 'en attente'} · **${health.deepRecovered}** rattrapée(s)`,
            `${ok(!health.unknownLines)} Lignes au format inconnu : **${health.unknownLines}**`,
            recovered ? `-# ${recovered} action(s) ratée(s) en direct puis rattrapée(s) : rien n'est perdu.` : '-# Aucune action ratée.',
          ].join('\n'),
        },
        {
          name: '⚙️ Bot',
          value: [
            `⏱️ En ligne depuis ${time(health.startedAt, 'R')}`,
            `💾 Base : ${dbSize} · sauvegarde quotidienne`,
            `📡 Latence Discord : ${interaction.client.ws.ping} ms`,
          ].join('\n'),
        },
      );
    if (health.errors.length) {
      embed.addFields({
        name: `❗ Dernières erreurs (${health.errors.length})`,
        value: health.errors.slice(0, 5).map(e => `${time(e.at, 'R')} · ${e.label} : \`${e.msg.slice(0, 80)}\``).join('\n'),
      });
    }
    return interaction.editReply({ embeds: [embed] });
  },
};
