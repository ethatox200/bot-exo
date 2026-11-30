import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, EmbedBuilder, MessageFlags,
  ModalBuilder, PermissionFlagsBits as P, TextInputBuilder, TextInputStyle, UserSelectMenuBuilder,
} from 'discord.js';
import { db, getSettings } from './db.js';

const EPHEMERAL = { flags: MessageFlags.Ephemeral };

db.exec(`
  CREATE TABLE IF NOT EXISTS temp_voice (
    channel_id TEXT PRIMARY KEY,
    guild_id   TEXT NOT NULL,
    owner_id   TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
`);

const getRoom = (channelId) => db.prepare('SELECT * FROM temp_voice WHERE channel_id = ?').get(channelId);
const roomOf = (guildId, ownerId) => db.prepare('SELECT * FROM temp_voice WHERE guild_id = ? AND owner_id = ?').get(guildId, ownerId);
const deleteRoom = (channelId) => db.prepare('DELETE FROM temp_voice WHERE channel_id = ?').run(channelId);

// Droits du propriétaire sur son salon
const OWNER_PERMS = ['ViewChannel', 'Connect', 'Speak', 'Stream', 'UseVAD', 'MoveMembers', 'SendMessages', 'ReadMessageHistory'];
const OWNER_ALLOW = OWNER_PERMS.map(n => P[n]);

// ─── Création / suppression automatiques ────────────────────────────────────────
export async function onVoiceStateUpdate(oldState, newState) {
  const guild = newState.guild;
  const cfg = getSettings(guild.id).voice;

  // 1) Quelqu'un rejoint le salon "➕ Créer ton salon"
  if (cfg?.hubId && newState.channelId === cfg.hubId && newState.member && !newState.member.user.bot) {
    await createRoom(newState.member, cfg).catch(err => console.error('Salon vocal :', err.message));
  }

  // 2) Un salon temporaire devient vide -> suppression
  if (oldState.channelId && oldState.channelId !== newState.channelId) {
    const room = getRoom(oldState.channelId);
    if (room && oldState.channel && oldState.channel.members.filter(m => !m.user.bot).size === 0) {
      deleteRoom(room.channel_id);
      await oldState.channel.delete('Salon vocal temporaire vide').catch(() => {});
    }
  }
}

async function createRoom(member, cfg) {
  const guild = member.guild;

  // Il a déjà un salon : on l'y renvoie
  const existing = roomOf(guild.id, member.id);
  const existingChannel = existing && guild.channels.cache.get(existing.channel_id);
  if (existingChannel) return member.voice.setChannel(existingChannel).catch(() => {});
  if (existing) deleteRoom(existing.channel_id);

  const hub = guild.channels.cache.get(cfg.hubId);
  const parent = guild.channels.cache.get(cfg.categoryId ?? hub?.parentId) ?? null;
  // On reprend les permissions de la catégorie (mêmes personnes que d'habitude), + le propriétaire
  const inherited = parent
    ? [...parent.permissionOverwrites.cache.values()].map(o => ({ id: o.id, type: o.type, allow: o.allow, deny: o.deny }))
    : [];

  const name = (cfg.nameTemplate ?? '🔊・{pseudo}').replace('{pseudo}', member.displayName).slice(0, 100);
  const channel = await guild.channels.create({
    name,
    type: ChannelType.GuildVoice,
    parent: parent?.id,
    userLimit: cfg.defaultLimit ?? 0,
    permissionOverwrites: [
      ...inherited.filter(o => o.id !== member.id),
      { id: member.id, allow: OWNER_ALLOW },
      { id: guild.members.me.id, allow: [P.ViewChannel, P.Connect, P.ManageChannels, P.MoveMembers, P.SendMessages, P.EmbedLinks] },
    ],
    reason: `Salon vocal de ${member.user.tag}`,
  });
  db.prepare('INSERT INTO temp_voice (channel_id, guild_id, owner_id, created_at) VALUES (?, ?, ?, ?)')
    .run(channel.id, guild.id, member.id, Date.now());

  await member.voice.setChannel(channel).catch(async () => {
    // Il a quitté entre-temps : on nettoie
    deleteRoom(channel.id);
    await channel.delete().catch(() => {});
  });
  await channel.send(controlPanel(member.id)).catch(() => {});
}

/** Au démarrage : supprime les salons temporaires vides ou disparus. */
export async function cleanupRooms(client) {
  for (const room of db.prepare('SELECT * FROM temp_voice').all()) {
    const channel = await client.channels.fetch(room.channel_id).catch(() => null);
    if (!channel) { deleteRoom(room.channel_id); continue; }
    if (channel.members.filter(m => !m.user.bot).size === 0) {
      deleteRoom(room.channel_id);
      await channel.delete('Salon vocal temporaire vide').catch(() => {});
    }
  }
}

// ─── Panneau de contrôle ────────────────────────────────────────────────────────
function controlPanel(ownerId) {
  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle('🔊 Ton salon vocal')
    .setDescription([
      `👑 Propriétaire : <@${ownerId}>`,
      '',
      '🔒 **Verrouiller** — plus personne ne peut rejoindre (sauf invités)',
      '👻 **Cacher** — le salon devient invisible (sauf invités)',
      '✏️ **Renommer** · 👥 **Limite** de places',
      '➕ **Inviter** · 👢 **Expulser** quelqu\'un',
      '👑 **Récupérer** — devenir propriétaire si l\'ancien est parti',
      '',
      '-# Le salon est supprimé automatiquement quand il est vide.',
    ].join('\n'));
  const b = (id, emoji, label, style = ButtonStyle.Secondary) =>
    new ButtonBuilder().setCustomId(`voice:${id}`).setEmoji(emoji).setLabel(label).setStyle(style);
  return {
    content: `<@${ownerId}>`,
    embeds: [embed],
    components: [
      new ActionRowBuilder().addComponents(
        b('lock', '🔒', 'Verrouiller'), b('unlock', '🔓', 'Ouvrir'),
        b('hide', '👻', 'Cacher'), b('show', '👁️', 'Rendre visible'),
      ),
      new ActionRowBuilder().addComponents(
        b('rename', '✏️', 'Renommer'), b('limit', '👥', 'Limite'),
        b('invite', '➕', 'Inviter', ButtonStyle.Success), b('kick', '👢', 'Expulser', ButtonStyle.Danger),
        b('claim', '👑', 'Récupérer'),
      ),
    ],
    allowedMentions: { users: [ownerId] },
  };
}

/** Active/désactive une permission pour tout le monde SAUF le propriétaire, les invités et le bot. */
async function setForEveryone(channel, room, perm, value) {
  const keep = new Set([room.owner_id, channel.guild.members.me.id]);
  const edits = [];
  // @everyone + tous les rôles qui ont une permission sur le salon
  const roleIds = new Set([channel.guild.id]);
  for (const o of channel.permissionOverwrites.cache.values()) if (o.type === 0) roleIds.add(o.id);
  for (const id of roleIds) edits.push(channel.permissionOverwrites.edit(id, { [perm]: value }));
  // Les invités (membres avec une autorisation explicite) gardent l'accès
  for (const o of channel.permissionOverwrites.cache.values()) {
    if (o.type === 1 && !keep.has(o.id) && o.allow.has(P.Connect)) edits.push(channel.permissionOverwrites.edit(o.id, { [perm]: true }));
  }
  await Promise.all(edits);
}

export async function handleVoiceInteraction(interaction) {
  const [, action] = interaction.customId.split(':');
  const room = getRoom(interaction.channelId);
  if (!room) return interaction.reply({ content: '❌ Ce salon vocal n\'existe plus.', ...EPHEMERAL });
  const channel = interaction.channel;

  // Récupérer la propriété : seulement si le propriétaire n'est plus dans le salon
  if (action === 'claim') {
    if (room.owner_id === interaction.user.id) return interaction.reply({ content: 'Tu es déjà le propriétaire 👑', ...EPHEMERAL });
    if (channel.members.has(room.owner_id)) return interaction.reply({ content: `❌ <@${room.owner_id}> est encore dans le salon.`, ...EPHEMERAL });
    if (!channel.members.has(interaction.user.id)) return interaction.reply({ content: '❌ Tu dois être dans le salon.', ...EPHEMERAL });
    db.prepare('UPDATE temp_voice SET owner_id = ? WHERE channel_id = ?').run(interaction.user.id, channel.id);
    await channel.permissionOverwrites.edit(interaction.user.id, Object.fromEntries(OWNER_PERMS.map(n => [n, true])));
    await channel.permissionOverwrites.edit(room.owner_id, { MoveMembers: null }).catch(() => {}); // l'ancien perd le contrôle
    return interaction.reply({ content: `👑 <@${interaction.user.id}> est maintenant propriétaire du salon.`, allowedMentions: { parse: [] } });
  }

  if (room.owner_id !== interaction.user.id) {
    return interaction.reply({ content: '⛔ Seul le propriétaire du salon peut faire ça.', ...EPHEMERAL });
  }

  switch (action) {
    // Modifier les permissions peut dépasser 3 s : on répond d'abord « en cours »
    case 'lock':
      await interaction.deferReply(EPHEMERAL);
      await setForEveryone(channel, room, 'Connect', false);
      return interaction.editReply('🔒 Salon **verrouillé** : seuls les invités peuvent rejoindre.');
    case 'unlock':
      await interaction.deferReply(EPHEMERAL);
      await setForEveryone(channel, room, 'Connect', null);
      return interaction.editReply('🔓 Salon **ouvert**.');
    case 'hide':
      await interaction.deferReply(EPHEMERAL);
      await setForEveryone(channel, room, 'ViewChannel', false);
      return interaction.editReply('👻 Salon **caché** : seuls les invités le voient.');
    case 'show':
      await interaction.deferReply(EPHEMERAL);
      await setForEveryone(channel, room, 'ViewChannel', null);
      return interaction.editReply('👁️ Salon de nouveau **visible**.');
    case 'rename':
      return interaction.showModal(new ModalBuilder().setCustomId('voice:renameform').setTitle('✏️ Renommer le salon')
        .addComponents(new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('name').setLabel('Nouveau nom').setStyle(TextInputStyle.Short).setMaxLength(100).setValue(channel.name.slice(0, 100)),
        )));
    case 'renameform': {
      const name = interaction.fields.getTextInputValue('name').trim();
      await interaction.deferReply(EPHEMERAL);
      // Discord limite à 2 renommages / 10 min par salon
      const ok = await Promise.race([
        channel.setName(name).then(() => true, () => false),
        new Promise(r => setTimeout(() => r(null), 4000)),
      ]);
      return interaction.editReply(ok === true ? `✏️ Salon renommé en **${name}**.`
        : ok === null ? '⏳ Discord limite les renommages (2 toutes les 10 min) : le nouveau nom s\'appliquera dès que possible.'
          : '❌ Impossible de renommer le salon.');
    }
    case 'limit':
      return interaction.showModal(new ModalBuilder().setCustomId('voice:limitform').setTitle('👥 Limite de places')
        .addComponents(new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('limit').setLabel('Nombre de places (0 = illimité, max 99)').setStyle(TextInputStyle.Short).setMaxLength(2).setValue(String(channel.userLimit)),
        )));
    case 'limitform': {
      const n = Number.parseInt(interaction.fields.getTextInputValue('limit'), 10);
      if (!Number.isInteger(n) || n < 0 || n > 99) return interaction.reply({ content: '❌ Mets un nombre entre 0 et 99.', ...EPHEMERAL });
      await channel.setUserLimit(n);
      return interaction.reply({ content: n ? `👥 Limite : **${n}** places.` : '👥 Places **illimitées**.', ...EPHEMERAL });
    }
    case 'invite':
    case 'kick':
      return interaction.reply({
        content: action === 'invite' ? '➕ Qui veux-tu inviter ?' : '👢 Qui veux-tu expulser ?',
        components: [new ActionRowBuilder().addComponents(
          new UserSelectMenuBuilder().setCustomId(`voice:${action}pick`).setPlaceholder('Choisis un ou plusieurs membres').setMinValues(1).setMaxValues(10),
        )],
        ...EPHEMERAL,
      });
    case 'invitepick': {
      const ids = interaction.values.filter(id => id !== room.owner_id);
      await interaction.deferUpdate();
      await Promise.all(ids.map(id => channel.permissionOverwrites.edit(id, { ViewChannel: true, Connect: true })));
      return interaction.editReply({ content: `➕ Invité(s) : ${ids.map(id => `<@${id}>`).join(' ') || 'personne'}. Ils peuvent rejoindre même si le salon est verrouillé ou caché.`, components: [] });
    }
    case 'kickpick': {
      const ids = interaction.values.filter(id => id !== room.owner_id && id !== interaction.client.user.id);
      await interaction.deferUpdate();
      for (const id of ids) {
        await channel.permissionOverwrites.edit(id, { Connect: false });
        const m = channel.members.get(id);
        if (m) await m.voice.disconnect('Expulsé du salon par le propriétaire').catch(() => {});
      }
      return interaction.editReply({ content: `👢 Expulsé(s) : ${ids.map(id => `<@${id}>`).join(' ') || 'personne'}. Ils ne peuvent plus revenir dans ce salon.`, components: [] });
    }
  }
}
