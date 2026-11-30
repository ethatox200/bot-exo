import { EmbedBuilder } from 'discord.js';
import { getSettings } from './db.js';
import { getAutomod } from './moderation.js';
import { time } from './utils.js';

export const ANTIRAID_DEFAULTS = {
  enabled: true,
  joins: 5,                 // X arrivées…
  seconds: 30,              // …en moins de X secondes = raid
  action: 'alerte',         // pendant un raid : alerte | mute | expulser
  raid_minutes: 10,         // durée du mode raid après la dernière vague
  new_account_days: 3,      // compte créé il y a moins de X jours = suspect (0 = désactivé)
  new_account_action: 'alerte', // alerte | mute | expulser
};

export function getAntiraid(guildId) {
  return { ...ANTIRAID_DEFAULTS, ...(getSettings(guildId).antiraid ?? {}) };
}

const joins = new Map();       // guildId -> [timestamps]
const raidUntil = new Map();   // guildId -> fin du mode raid
const raidJoiners = new Map(); // guildId -> [userIds] pendant le raid

export const isRaid = (guildId) => (raidUntil.get(guildId) ?? 0) > Date.now();
export function endRaid(guildId) {
  raidUntil.delete(guildId);
  raidJoiners.delete(guildId);
}

/** Salon des alertes de sécurité : logs de modération, sinon journal, sinon alertes. */
async function securityChannel(guild) {
  const s = getSettings(guild.id);
  const id = getAutomod(guild.id).logChannelId ?? s.audit_channel ?? s.alerts?.channelId;
  return id ? guild.client.channels.fetch(id).catch(() => null) : null;
}

async function punish(member, action, reason) {
  if (action === 'mute') return member.timeout(60 * 60_000, reason).then(() => '🔇 mute 1 h', () => '⚠️ mute impossible');
  if (action === 'expulser') {
    await member.send(`Tu as été expulsé de **${member.guild.name}** (protection anti-raid). Si c'est une erreur, réessaie plus tard.`).catch(() => {});
    return member.kick(reason).then(() => '👢 expulsé', () => '⚠️ expulsion impossible');
  }
  return null;
}

/**
 * Appelé à chaque arrivée. Retourne true si l'arrivée est suspecte
 * (dans ce cas on n'envoie pas le message de bienvenue).
 */
export async function onMemberJoin(member) {
  const cfg = getAntiraid(member.guild.id);
  if (!cfg.enabled) return false;
  const gid = member.guild.id;
  const now = Date.now();
  const s = getSettings(gid);
  const pingRoles = (s.mod_roles ?? []).filter(Boolean);
  const ping = pingRoles.map(r => `<@&${r}>`).join(' ');

  // 1) Vague d'arrivées
  const list = (joins.get(gid) ?? []).filter(t => now - t < cfg.seconds * 1000);
  list.push(now);
  joins.set(gid, list);

  if (list.length >= cfg.joins || isRaid(gid)) {
    const starting = !isRaid(gid);
    raidUntil.set(gid, now + cfg.raid_minutes * 60_000);
    raidJoiners.set(gid, [...(raidJoiners.get(gid) ?? []), member.id]);
    const result = await punish(member, cfg.action, 'Anti-raid : vague d\'arrivées');
    const channel = await securityChannel(member.guild);
    if (starting) {
      await channel?.send({
        content: ping || undefined,
        embeds: [new EmbedBuilder().setColor(0xe74c3c).setTitle('🚨 RAID DÉTECTÉ')
          .setDescription([
            `**${list.length} comptes** ont rejoint le serveur en moins de **${cfg.seconds} s**.`,
            `Action automatique : **${{ alerte: 'aucune (alerte seulement)', mute: 'mute 1 h', expulser: 'expulsion' }[cfg.action]}** pour chaque nouveau compte pendant **${cfg.raid_minutes} min**.`,
            '',
            '👉 `/antiraid statut` pour voir les comptes concernés · `/antiraid fin` pour arrêter le mode raid.',
            '💡 Tu peux aussi monter le niveau de vérification du serveur (Paramètres → Sécurité).',
          ].join('\n')).setTimestamp()],
        allowedMentions: { roles: pingRoles },
      }).catch(() => {});
    } else if (result) {
      await channel?.send({ content: `🚨 Raid en cours : <@${member.id}> (${member.user.tag}) — ${result}`, allowedMentions: { parse: [] } }).catch(() => {});
    }
    return true;
  }

  // 2) Compte tout neuf
  const ageDays = (now - member.user.createdTimestamp) / 86_400_000;
  if (cfg.new_account_days && ageDays < cfg.new_account_days) {
    const result = await punish(member, cfg.new_account_action, 'Anti-raid : compte trop récent');
    const channel = await securityChannel(member.guild);
    await channel?.send({
      embeds: [new EmbedBuilder().setColor(0xe67e22).setTitle('🆕 Compte très récent')
        .setThumbnail(member.user.displayAvatarURL())
        .setDescription([
          `<@${member.id}> (${member.user.tag}) vient d'arriver.`,
          `Compte créé ${time(member.user.createdTimestamp, 'R')} (moins de ${cfg.new_account_days} jours).`,
          result ? `Action : **${result}**` : '-# Simple alerte, aucune action automatique.',
        ].join('\n')).setTimestamp()],
      allowedMentions: { parse: [] },
    }).catch(() => {});
    return cfg.new_account_action === 'expulser';
  }
  return false;
}

export function raidStatus(guildId) {
  return { active: isRaid(guildId), until: raidUntil.get(guildId), joiners: raidJoiners.get(guildId) ?? [] };
}
