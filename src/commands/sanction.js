import { SlashCommandBuilder, EmbedBuilder } from 'discord.js';
import { getSettings, setSetting } from '../db.js';
import { addSanction, deleteSanction, getSanctions } from '../moderation.js';
import { EPHEMERAL, money, resolvePostChannel, time } from '../utils.js';
import { TEXT_CHANNELS } from './tableau.js';

// Sanctions internes du groupe (RP / règlement)
export const RP_SANCTIONS = {
  avertissement: { label: 'Avertissement', emoji: '⚠️', color: 0xf1c40f },
  amende: { label: 'Amende', emoji: '💸', color: 0xe67e22 },
  retrogradation: { label: 'Rétrogradation', emoji: '⬇️', color: 0xe67e22 },
  suspension: { label: 'Suspension', emoji: '⏸️', color: 0xe74c3c },
  exclusion: { label: 'Exclusion du groupe', emoji: '🚫', color: 0x992d22 },
  autre: { label: 'Autre', emoji: '📌', color: 0x95a5a6 },
};

/**
 * Met le bon rôle "Sanction N" selon le nombre de sanctions internes (1, 2, 3 ; au-delà = 3).
 * Retire les autres rôles sanction. Retourne le niveau (0 à 3).
 */
export async function applySanctionRole(guild, userId) {
  const roles = getSettings(guild.id).sanction_roles ?? [];
  const count = getSanctions(guild.id, userId).filter(s => s.type.startsWith('rp:')).length;
  const level = Math.min(count, 3);
  if (roles.length !== 3) return { level, error: null };
  // force : rôles à jour depuis Discord (pas une copie en mémoire qui pourrait être vieille)
  const member = await guild.members.fetch({ user: userId, force: true }).catch(() => null);
  if (!member) return { level, error: null };
  const keep = level ? roles[level - 1] : null;
  const remove = roles.filter(r => r !== keep && member.roles.cache.has(r));
  let error = null;
  const fail = (err) => { error = err.message; console.error('Rôle sanction :', err.message); };
  if (remove.length) await member.roles.remove(remove, 'Mise à jour du niveau de sanction').catch(fail);
  if (keep && !member.roles.cache.has(keep)) await member.roles.add(keep, `Sanction niveau ${level}`).catch(fail);
  return { level, error };
}

/** Après le retrait d'une sanction interne ailleurs (/mod retirer-sanction) : rôle + annonce. Retourne un texte. */
export async function afterSanctionRemoved(interaction, userId, sanctionId) {
  const { level, error } = await applySanctionRole(interaction.guild, userId);
  const removed = await deleteAnnouncements(interaction, [sanctionId]);
  return ` → niveau de sanction **${level}**${removed ? ' · 🗑️ annonce supprimée' : ''}.${roleWarning(error)}`;
}

const roleWarning = (error) => error
  ? `\n⚠️ Je n'ai pas pu changer les rôles sanction (${error}) : vérifie que le rôle **MBC** est au-dessus des rôles sanction et qu'il a la permission **Gérer les rôles**.`
  : '';

/** Message d'annonce de chaque sanction (pour le supprimer quand la sanction est retirée). */
function rememberAnnouncement(gid, id, message) {
  const all = getSettings(gid).sanction_messages ?? {};
  all[id] = { channelId: message.channelId, messageId: message.id };
  const keys = Object.keys(all);
  for (const k of keys.slice(0, Math.max(0, keys.length - 500))) delete all[k];
  setSetting(gid, 'sanction_messages', all);
}

/** Supprime les annonces des sanctions retirées. Retourne le nombre de messages supprimés. */
async function deleteAnnouncements(interaction, ids) {
  const gid = interaction.guildId;
  const all = getSettings(gid).sanction_messages ?? {};
  let deleted = 0;
  let recent = null; // anciennes sanctions (avant cette mise à jour) : on cherche dans les derniers messages du salon
  for (const id of ids) {
    const ref = all[id];
    let msg = null;
    if (ref) {
      const ch = await interaction.client.channels.fetch(ref.channelId).catch(() => null);
      msg = await ch?.messages.fetch(ref.messageId).catch(() => null);
    } else {
      if (!recent) {
        const ch = await interaction.client.channels.fetch(getSettings(gid).sanction_channel ?? '0').catch(() => null);
        recent = await ch?.messages.fetch({ limit: 100 }).catch(() => null) ?? new Map();
      }
      msg = [...recent.values()].find(m => m.author.id === interaction.client.user.id
        && m.embeds[0]?.footer?.text === `Sanction #${id}`) ?? null;
    }
    if (msg && await msg.delete().then(() => true, () => false)) deleted += 1;
    delete all[id];
  }
  setSetting(gid, 'sanction_messages', all);
  return deleted;
}

export default {
  data: new SlashCommandBuilder()
    .setName('sanction')
    .setDescription('Sanctions internes du groupe')
    .addSubcommand(sc => sc.setName('donner').setDescription('Sanctionne un membre et l\'annonce dans le salon des sanctions')
      .addUserOption(o => o.setName('membre').setDescription('Membre sanctionné').setRequired(true))
      .addStringOption(o => o.setName('type').setDescription('Type de sanction').setRequired(true)
        .addChoices(...Object.entries(RP_SANCTIONS).map(([value, s]) => ({ name: `${s.emoji} ${s.label}`, value }))))
      .addStringOption(o => o.setName('raison').setDescription('Raison').setRequired(true).setMaxLength(500))
      .addIntegerOption(o => o.setName('montant').setDescription('Montant de l\'amende ($)').setMinValue(1))
      .addStringOption(o => o.setName('duree').setDescription('Durée (ex : 3 jours, 1 semaine)').setMaxLength(50)))
    .addSubcommand(sc => sc.setName('liste').setDescription('Sanctions internes d\'un membre')
      .addUserOption(o => o.setName('membre').setDescription('Membre').setRequired(true)))
    .addSubcommand(sc => sc.setName('salon').setDescription('Salon où sont annoncées les sanctions')
      .addChannelOption(o => o.setName('salon').setDescription('Salon').addChannelTypes(...TEXT_CHANNELS))
      .addStringOption(o => o.setName('id').setDescription('…ou l\'identifiant du salon')))
    .addSubcommand(sc => sc.setName('roles').setDescription('Rôles Sanction 1 / 2 / 3 donnés automatiquement')
      .addRoleOption(o => o.setName('sanction1').setDescription('Rôle 1ʳᵉ sanction').setRequired(true))
      .addRoleOption(o => o.setName('sanction2').setDescription('Rôle 2ᵉ sanction').setRequired(true))
      .addRoleOption(o => o.setName('sanction3').setDescription('Rôle 3ᵉ sanction').setRequired(true)))
    .addSubcommand(sc => sc.setName('retirer').setDescription('Retire la dernière sanction d\'un membre (il redescend d\'un niveau)')
      .addUserOption(o => o.setName('membre').setDescription('Membre').setRequired(true)))
    .addSubcommand(sc => sc.setName('reset').setDescription('Efface toutes les sanctions internes d\'un membre (casier vierge)')
      .addUserOption(o => o.setName('membre').setDescription('Membre').setRequired(true))),

  async execute(interaction) {
    const gid = interaction.guildId;
    const sub = interaction.options.getSubcommand();

    if (sub === 'roles') {
      const roles = ['sanction1', 'sanction2', 'sanction3'].map(n => interaction.options.getRole(n).id);
      setSetting(gid, 'sanction_roles', roles);
      const top = interaction.guild.members.me.roles.highest.position;
      const tooHigh = roles.filter(id => interaction.guild.roles.cache.get(id)?.position >= top);
      return interaction.reply({
        content: `✅ Rôles des sanctions : 1️⃣ <@&${roles[0]}> · 2️⃣ <@&${roles[1]}> · 3️⃣ <@&${roles[2]}>${tooHigh.length ? `\n⚠️ ${tooHigh.map(r => `<@&${r}>`).join(' ')} est au-dessus du rôle du bot : monte le rôle **MBC** au-dessus.` : ''}`,
        allowedMentions: { parse: [] },
        ...EPHEMERAL,
      });
    }

    if (sub === 'retirer' || sub === 'reset') {
      const user = interaction.options.getUser('membre');
      const list = getSanctions(gid, user.id).filter(s => s.type.startsWith('rp:')); // plus récente d'abord
      if (!list.length) return interaction.reply({ content: `✅ <@${user.id}> n'a aucune sanction interne.`, allowedMentions: { parse: [] }, ...EPHEMERAL });
      const toDelete = sub === 'reset' ? list : [list[0]];
      for (const s of toDelete) deleteSanction(gid, s.id);
      await interaction.deferReply(); // changement de rôles + suppression des annonces : peut dépasser 3 s
      const { level, error } = await applySanctionRole(interaction.guild, user.id);
      const removed = await deleteAnnouncements(interaction, toDelete.map(s => s.id));
      return interaction.editReply({
        content: `${sub === 'reset' ? '🧹 Casier vidé' : `↩️ Sanction #${list[0].id} retirée`} pour <@${user.id}> → niveau **${level}**${level ? ` (<@&${getSettings(gid).sanction_roles?.[level - 1] ?? ''}>)` : ' (rôle sanction enlevé)'}.${removed ? `\n🗑️ ${removed} annonce(s) supprimée(s) du salon des sanctions.` : ''}${roleWarning(error)}`,
        allowedMentions: { parse: [] },
      });
    }

    if (sub === 'salon') {
      const channel = await resolvePostChannel(interaction);
      if (!channel) return;
      setSetting(gid, 'sanction_channel', channel.id);
      return interaction.reply({ content: `✅ Les sanctions seront annoncées dans ${channel}.`, ...EPHEMERAL });
    }

    const user = interaction.options.getUser('membre');

    if (sub === 'liste') {
      const list = getSanctions(gid, user.id).filter(s => s.type.startsWith('rp:'));
      return interaction.reply({
        content: list.length
          ? `📋 **Sanctions internes de <@${user.id}>** (${list.length})\n${list.slice(0, 20).map(s => {
            const t = RP_SANCTIONS[s.type.slice(3)] ?? RP_SANCTIONS.autre;
            return `\`#${s.id}\` ${t.emoji} **${t.label}** — ${time(s.ts, 'd')} par <@${s.moderator_id}>${s.reason ? `\n  ↳ ${s.reason}` : ''}`;
          }).join('\n')}`.slice(0, 2000)
          : `✅ Aucune sanction interne pour <@${user.id}>.`,
        allowedMentions: { parse: [] },
        ...EPHEMERAL,
      });
    }

    // donner
    const type = interaction.options.getString('type');
    const t = RP_SANCTIONS[type];
    const reason = interaction.options.getString('raison');
    const amount = interaction.options.getInteger('montant');
    const duration = interaction.options.getString('duree');
    const details = [amount ? `Montant : ${money(amount)}` : null, duration ? `Durée : ${duration}` : null].filter(Boolean).join(' · ');
    const id = addSanction(gid, user.id, `rp:${type}`, details ? `${reason} (${details})` : reason, interaction.user.id);
    await interaction.deferReply(EPHEMERAL); // rôles + annonce + MP : peut dépasser 3 s
    const { level, error } = await applySanctionRole(interaction.guild, user.id); // Sanction 1 / 2 / 3
    const levelRole = getSettings(gid).sanction_roles?.[level - 1];

    const embed = new EmbedBuilder()
      .setColor(t.color)
      .setAuthor({ name: interaction.guild.name, iconURL: interaction.guild.iconURL() ?? undefined })
      .setTitle(`${t.emoji} Sanction : ${t.label}`)
      .setThumbnail(user.displayAvatarURL())
      .setDescription([
        `Une sanction a été mise à <@${user.id}>.`,
        `${['', '1️⃣', '2️⃣', '3️⃣'][level]} **Niveau de sanction : ${level}/3**${levelRole ? ` → <@&${levelRole}>` : ''}`,
        level >= 3 ? '🚨 **Dernier avertissement** : 3 sanctions atteintes.' : null,
      ].filter(Boolean).join('\n'))
      .addFields(
        { name: '👤 Membre', value: `<@${user.id}>`, inline: true },
        { name: '🛡️ Par', value: `<@${interaction.user.id}>`, inline: true },
        { name: '📌 Type', value: t.label, inline: true },
        ...(amount ? [{ name: '💸 Amende', value: money(amount), inline: true }] : []),
        ...(duration ? [{ name: '⏳ Durée', value: duration, inline: true }] : []),
        { name: '📝 Raison', value: reason },
      )
      .setFooter({ text: `Sanction #${id}` })
      .setTimestamp();

    // Annonce dans le salon des sanctions (sinon : ici)
    const channelId = getSettings(gid).sanction_channel;
    const channel = channelId ? await interaction.client.channels.fetch(channelId).catch(() => null) : null;
    const target = channel ?? interaction.channel;
    await target.send({ embeds: [embed], allowedMentions: { users: [user.id] }, content: `<@${user.id}>` })
      .then(m => rememberAnnouncement(gid, id, m))
      .catch(err => console.error('Annonce sanction :', err.message));

    // MP au membre
    const dm = await user.send({ embeds: [new EmbedBuilder().setColor(t.color)
      .setTitle(`${t.emoji} Tu as reçu une sanction : ${t.label}`)
      .setDescription(`Serveur : **${interaction.guild.name}**\n📝 **Raison :** ${reason}${details ? `\n${details}` : ''}`)] })
      .then(() => true, () => false);

    return interaction.editReply({
      content: `✅ Sanction #${id} annoncée dans ${target}${dm ? ' · 📩 membre prévenu en MP' : ' · ⚠️ MP impossible'}.${channel ? '' : '\n-# Aucun salon des sanctions configuré : annonce postée ici. Utilise `/sanction salon` pour en choisir un.'}${roleWarning(error)}`,
    });
  },
};
