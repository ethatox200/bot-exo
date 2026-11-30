import { SlashCommandBuilder, EmbedBuilder, PermissionFlagsBits as P } from 'discord.js';
import { statSync } from 'node:fs';
import { db, getSettings } from '../db.js';
import { health } from '../health.js';
import { EPHEMERAL, fmt, time } from '../utils.js';

const ok = (b) => (b ? '✅' : '❌');

export default {
  data: new SlashCommandBuilder()
    .setName('statut')
    .setDescription('État de santé du bot : lecture des logs, sécurités, erreurs'),

  async execute(interaction) {
    const gid = interaction.guildId;
    const s = getSettings(gid);
    await interaction.deferReply(EPHEMERAL);

    // Salon des logs : lisible ?
    const channel = s.log_channel ? await interaction.client.channels.fetch(s.log_channel).catch(() => null) : null;
    const canRead = !!channel?.permissionsFor?.(interaction.guild.members.me)?.has([P.ViewChannel, P.ReadMessageHistory]);

    // Comparaison : dernier message du salon vs dernier log enregistré
    const lastMsg = canRead ? (await channel.messages.fetch({ limit: 1 }).catch(() => null))?.first() : null;
    const lastEvent = db.prepare('SELECT ts FROM events WHERE guild_id = ? ORDER BY ts DESC LIMIT 1').get(gid);
    const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
    const today = db.prepare('SELECT COUNT(*) AS n FROM events WHERE guild_id = ? AND ts >= ?').get(gid, dayStart.getTime()).n;
    const total = db.prepare('SELECT COUNT(*) AS n FROM events WHERE guild_id = ?').get(gid).n;
    const upToDate = !lastMsg || !lastEvent || lastEvent.ts >= lastMsg.createdTimestamp - 5000;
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
            `${ok(!!s.log_channel)} Salon configuré : ${s.log_channel ? `<#${s.log_channel}>` : '**aucun** (`/config salon`)'}`,
            `${ok(canRead)} Le bot peut lire le salon`,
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
