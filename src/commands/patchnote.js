import {
  SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, AttachmentBuilder,
} from 'discord.js';
import { getSettings, setSetting } from '../db.js';
import { EPHEMERAL, resolvePostChannel } from '../utils.js';
import { TEXT_CHANNELS } from './tableau.js';
import { PATCHNOTE_DRAFTS } from '../patchnote-draft.js';

/** Brouillons déjà publiés (ancien réglage patchnote_draft_used gardé). */
const usedDrafts = (gid) => {
  const s = getSettings(gid);
  return new Set([...(s.patchnote_drafts_used ?? []), ...(s.patchnote_draft_used ? [s.patchnote_draft_used] : [])]);
};

/**
 * 📢 Patchnotes : /patchnote publier ouvre un formulaire (plusieurs lignes possibles),
 * le bot poste une belle annonce numérotée dans le salon des patchnotes.
 */

const pending = new Map(); // userId -> { roleId, image, editN } (entre la commande et le formulaire)
const list = (gid) => getSettings(gid).patchnotes ?? [];

/** « une ligne » → « ✨ une ligne » (sauf si la ligne commence déjà par un emoji, un tiret ou un titre). */
function bullets(text, icon) {
  return text.split('\n').map(l => l.trim()).filter(Boolean).map((l) => {
    if (/^(#|>|\p{Extended_Pictographic}|[•▸])/u.test(l)) return l;
    if (/^[-*]\s+/.test(l)) return `${icon} ${l.replace(/^[-*]\s+/, '')}`;
    return `${icon} ${l}`;
  }).join('\n');
}

function buildEmbed(guild, note) {
  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setAuthor({ name: `${guild.name} — Patchnote`, iconURL: guild.iconURL({ size: 128 }) ?? undefined })
    .setTitle(`📢 Patchnote #${note.n}${note.title ? ` — ${note.title}` : ''}`)
    .setTimestamp(note.ts)
    .setFooter({ text: note.edited ? 'Modifié' : `Patchnote #${note.n}` });
  const parts = [];
  if (note.news) parts.push(`### ✨ Nouveautés\n${bullets(note.news, '✨')}`);
  if (note.changes) parts.push(`### 🔄 Changements\n${bullets(note.changes, '🔄')}`);
  if (note.fixes) parts.push(`### 🔧 Corrections\n${bullets(note.fixes, '🔧')}`);
  embed.setDescription(parts.join('\n\n').slice(0, 4000) || '*—*');
  if (note.image) embed.setImage(`attachment://${note.image}`);
  return embed;
}

function modal(note = {}) {
  const field = (id, label, placeholder, value, required = false, max = 4000) => {
    const input = new TextInputBuilder().setCustomId(id).setLabel(label).setPlaceholder(placeholder)
      .setStyle(id === 'title' ? TextInputStyle.Short : TextInputStyle.Paragraph).setRequired(required).setMaxLength(max);
    if (value) input.setValue(value);
    return new ActionRowBuilder().addComponents(input);
  };
  return new ModalBuilder().setCustomId('patchnote:form').setTitle(note.n ? `✏️ Modifier le patchnote #${note.n}` : '📢 Nouveau patchnote').addComponents(
    field('title', 'Titre (optionnel)', 'Ex : Système de musique', note.title, false, 80),
    field('news', 'Nouveautés (une par ligne)', 'Ex :\n/musique pour écouter de la musique en vocal\nBoutons mode vente / réappro', note.news, false),
    field('changes', 'Changements (une par ligne, optionnel)', 'Ex : le Go Fast passe à 1 toutes les 12 h', note.changes),
    field('fixes', 'Corrections (une par ligne, optionnel)', 'Ex : les dates de /joueur s\'affichent bien', note.fixes),
  );
}

export default {
  data: new SlashCommandBuilder()
    .setName('patchnote')
    .setDescription('📢 Annoncer les nouveautés du serveur / du bot dans le salon patchnote')
    .addSubcommand(sc => sc.setName('publier').setDescription('Écrire et publier un patchnote (ouvre un formulaire)')
      .addRoleOption(o => o.setName('mention').setDescription('Rôle à mentionner (optionnel)'))
      .addAttachmentOption(o => o.setName('image').setDescription('Image à afficher en bas (optionnel)'))
      .addStringOption(o => o.setName('brouillon').setDescription('Texte déjà écrit à pré-remplir (défaut : le prochain pas encore publié)')
        .addChoices(...PATCHNOTE_DRAFTS.map(d => ({ name: d.title.slice(0, 100), value: d.id })), { name: '📄 Formulaire vide', value: 'vide' })))
    .addSubcommand(sc => sc.setName('modifier').setDescription('Modifier un patchnote déjà publié')
      .addIntegerOption(o => o.setName('numero').setDescription('Numéro (défaut : le dernier)').setMinValue(1)))
    .addSubcommand(sc => sc.setName('salon').setDescription('Choisir le salon des patchnotes')
      .addChannelOption(o => o.setName('salon').setDescription('Salon').addChannelTypes(...TEXT_CHANNELS))
      .addStringOption(o => o.setName('id').setDescription('…ou l\'identifiant du salon'))),

  async execute(interaction) {
    const gid = interaction.guildId;
    const sub = interaction.options.getSubcommand();

    if (sub === 'salon') {
      const ch = await resolvePostChannel(interaction); // salon OU id
      if (!ch) return;
      setSetting(gid, 'patchnote_channel', ch.id);
      return interaction.reply({ content: `✅ Les patchnotes seront publiés dans ${ch}. Écris-en un avec \`/patchnote publier\`.`, ...EPHEMERAL });
    }

    if (!getSettings(gid).patchnote_channel) {
      return interaction.reply({ content: '❌ Choisis d\'abord le salon : `/patchnote salon salon:#patchnote`.', ...EPHEMERAL });
    }

    if (sub === 'modifier') {
      const n = interaction.options.getInteger('numero');
      const note = n ? list(gid).find(x => x.n === n) : list(gid).at(-1);
      if (!note) return interaction.reply({ content: '❌ Patchnote introuvable.', ...EPHEMERAL });
      pending.set(interaction.user.id, { editN: note.n });
      return interaction.showModal(modal(note));
    }

    const img = interaction.options.getAttachment('image');
    if (img && !img.contentType?.startsWith('image/')) return interaction.reply({ content: '❌ Le fichier doit être une image.', ...EPHEMERAL });
    // 📝 Brouillon déjà écrit (nouveautés du bot) : pré-rempli s'il n'a pas encore été publié
    const choice = interaction.options.getString('brouillon');
    const draft = choice === 'vide' ? null
      : choice ? PATCHNOTE_DRAFTS.find(d => d.id === choice)
        : PATCHNOTE_DRAFTS.find(d => !usedDrafts(gid).has(d.id)) ?? null;
    pending.set(interaction.user.id, { roleId: interaction.options.getRole('mention')?.id ?? null, image: img ? { url: img.url, name: img.name } : null, draftId: draft?.id });
    return interaction.showModal(modal(draft ?? {}));
  },
};

/** Envoi du formulaire. */
export async function handlePatchnoteModal(interaction) {
  const gid = interaction.guildId;
  const ctx = pending.get(interaction.user.id) ?? {};
  pending.delete(interaction.user.id);
  const get = (id) => interaction.fields.getTextInputValue(id)?.trim() || null;
  const data = { title: get('title'), news: get('news'), changes: get('changes'), fixes: get('fixes') };
  if (!data.news && !data.changes && !data.fixes) {
    return interaction.reply({ content: '❌ Écris au moins une nouveauté, un changement ou une correction.', ...EPHEMERAL });
  }
  await interaction.deferReply(EPHEMERAL);
  const s = getSettings(gid);
  const notes = list(gid);

  // ✏️ Modification d'un patchnote existant
  if (ctx.editN) {
    const note = notes.find(x => x.n === ctx.editN);
    const channel = await interaction.client.channels.fetch(note?.channelId).catch(() => null);
    const msg = await channel?.messages.fetch(note.messageId).catch(() => null);
    if (!msg) return interaction.editReply('❌ Le message de ce patchnote n\'existe plus.');
    Object.assign(note, data, { edited: true });
    await msg.edit({ embeds: [buildEmbed(interaction.guild, note)] });
    setSetting(gid, 'patchnotes', notes);
    return interaction.editReply(`✅ Patchnote #${note.n} modifié : ${msg.url}`);
  }

  // 📢 Nouveau patchnote
  const channel = await interaction.client.channels.fetch(s.patchnote_channel).catch(() => null);
  if (!channel) return interaction.editReply('❌ Salon des patchnotes introuvable : refais `/patchnote salon`.');
  const n = (notes.at(-1)?.n ?? 0) + 1;
  const note = { n, ...data, ts: Date.now(), by: interaction.user.id };
  const files = [];
  if (ctx.image) {
    // On renvoie l'image avec le message (les liens d'images de commandes expirent)
    const r = await fetch(ctx.image.url).catch(() => null);
    if (r?.ok) {
      const ext = (ctx.image.name.match(/\.(png|jpe?g|gif|webp)$/i)?.[1] ?? 'png').toLowerCase();
      note.image = `patchnote-${n}.${ext}`;
      files.push(new AttachmentBuilder(Buffer.from(await r.arrayBuffer()), { name: note.image }));
    }
  }
  const msg = await channel.send({
    content: ctx.roleId ? `<@&${ctx.roleId}>` : undefined,
    embeds: [buildEmbed(interaction.guild, note)],
    files,
    allowedMentions: { roles: ctx.roleId ? [ctx.roleId] : [] },
  });
  Object.assign(note, { channelId: channel.id, messageId: msg.id });
  setSetting(gid, 'patchnotes', [...notes, note].slice(-100));
  if (ctx.draftId) setSetting(gid, 'patchnote_drafts_used', [...usedDrafts(gid), ctx.draftId].slice(-50)); // brouillon publié : plus proposé
  return interaction.editReply(`✅ Patchnote #${n} publié : ${msg.url}`);
}
