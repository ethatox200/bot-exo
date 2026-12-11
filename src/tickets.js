import {
  ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, ChannelType, EmbedBuilder,
  MessageFlags, ModalBuilder, PermissionFlagsBits, TextInputBuilder, TextInputStyle,
} from 'discord.js';
import { db, getSettings, setLink, setSetting } from './db.js';
import { isAdmin, time } from './utils.js';
import { logAction } from './audit.js';

const EPHEMERAL = { flags: MessageFlags.Ephemeral };
const P = PermissionFlagsBits;

// ─── Types de tickets ───────────────────────────────────────────────────────────
const SHORT = TextInputStyle.Short;
const LONG = TextInputStyle.Paragraph;

export const TICKET_TYPES = {
  recrutement: {
    label: 'Recrutement', emoji: '📋', style: ButtonStyle.Primary, color: 0x3498db,
    description: 'Postuler pour rejoindre le groupe',
    fields: [
      { id: 'nom', label: 'Nom RP', style: SHORT, max: 60 },
      { id: 'age', label: 'Âge (IRL)', style: SHORT, max: 3 },
      { id: 'experience', label: 'Expérience RP / anciens groupes', style: LONG, max: 1000 },
      { id: 'dispo', label: 'Disponibilités', style: SHORT, max: 100 },
      { id: 'motivation', label: 'Pourquoi veux-tu nous rejoindre ?', style: LONG, max: 1000 },
    ],
  },
  support: {
    label: 'Support', emoji: '❓', style: ButtonStyle.Secondary, color: 0x95a5a6,
    description: 'Une question, un problème, besoin d\'aide',
    fields: [
      { id: 'sujet', label: 'Sujet', style: SHORT, max: 100 },
      { id: 'description', label: 'Explique ta demande', style: LONG, max: 1000 },
    ],
  },
  plainte: {
    label: 'Plainte / signalement', emoji: '⚠️', style: ButtonStyle.Danger, color: 0xe74c3c,
    description: 'Signaler un membre ou un problème',
    fields: [
      { id: 'concerne', label: 'Personne(s) concernée(s)', style: SHORT, max: 100 },
      { id: 'description', label: 'Que s\'est-il passé ?', style: LONG, max: 1000 },
      { id: 'preuves', label: 'Preuves (liens clips / screens)', style: LONG, max: 1000, optional: true },
    ],
  },
  business: {
    label: 'Business / partenariat', emoji: '🤝', style: ButtonStyle.Success, color: 0x2ecc71,
    description: 'Deal, alliance, contact avec un autre groupe',
    fields: [
      { id: 'groupe', label: 'Ton groupe / organisation', style: SHORT, max: 100 },
      { id: 'proposition', label: 'Ta proposition', style: LONG, max: 1000 },
    ],
  },
};

// ─── Base de données ────────────────────────────────────────────────────────────
const getTicketRow = (channelId) => db.prepare('SELECT * FROM tickets WHERE channel_id = ? AND closed_at IS NULL').get(channelId);

/**
 * Ticket du salon. Si le bot ne le connaît pas (base perdue / restaurée), il le RECONNAÎT
 * grâce à la description du salon : "Ticket Support #0004 · ouvert par pseudo (123456789)"
 * et le réenregistre automatiquement.
 */
function getTicket(channelOrId) {
  const channelId = typeof channelOrId === 'string' ? channelOrId : channelOrId?.id;
  const known = getTicketRow(channelId);
  if (known || typeof channelOrId === 'string') return known;
  const m = channelOrId?.topic?.match(/^Ticket (.+?) #(\d+) · ouvert par .+ \((\d{15,})\)$/);
  if (!m) return undefined;
  const type = Object.entries(TICKET_TYPES).find(([, t]) => t.label === m[1])?.[0];
  if (!type) return undefined;
  db.prepare(`INSERT OR IGNORE INTO tickets (channel_id, guild_id, number, type, opener_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?)`).run(channelId, channelOrId.guildId, Number(m[2]), type, m[3], channelOrId.createdTimestamp ?? Date.now());
  console.log(`🎫 Ticket #${m[2]} reconnu depuis la description du salon et réenregistré`);
  return getTicketRow(channelId);
}
/** Membre avec la permission Administrateur sur le serveur Discord. */
const isDiscordAdmin = (member) => !!member?.permissions?.has?.(P.Administrator);

const openTicketOf = (guildId, userId, type) => db.prepare(
  'SELECT * FROM tickets WHERE guild_id = ? AND opener_id = ? AND type = ? AND closed_at IS NULL',
).get(guildId, userId, type);
const nextNumber = (guildId) =>
  (db.prepare('SELECT MAX(number) AS n FROM tickets WHERE guild_id = ?').get(guildId).n ?? 0) + 1;

export { getTicket };

// ─── Helpers ────────────────────────────────────────────────────────────────────
const hasRole = (member, roleId) => !!roleId && (Array.isArray(member?.roles)
  ? member.roles.includes(roleId)
  : member?.roles?.cache?.has(roleId));

/** Rôles qui gèrent un type de ticket (rôles du type, sinon rôle staff par défaut). */
export function rolesFor(guildId, type) {
  const t = getSettings(guildId).tickets;
  const specific = t.roles?.[type] ?? [];
  const base = specific.length ? specific : (t.staffRole ? [t.staffRole] : []);
  return [...new Set([...base, ...(t.allRoles ?? [])])]; // + rôles "accès à tout" (Lead, Co-Lead…)
}

/** Catégorie où créer un type de ticket (catégorie du type, sinon catégorie par défaut). */
export function categoryFor(guildId, type) {
  const t = getSettings(guildId).tickets;
  return t.categories?.[type] ?? t.categoryId ?? null;
}

/** Staff d'un ticket = un des rôles de ce type OU rôle de gestion du bot. */
export function isTicketStaff(member, guildId, type) {
  const s = getSettings(guildId);
  return rolesFor(guildId, type).some(r => hasRole(member, r)) || hasRole(member, s.manager_role) || isAdmin(member);
}

const pad = (n) => String(n).padStart(4, '0');
// NFKC transforme les pseudos stylisés (𝐿𝑒𝑎𝑑 -> Lead), puis on enlève accents et caractères spéciaux
const slug = (s) => s.normalize('NFKC').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 25) || 'membre';

export const PANELS = {
  recrutement: {
    label: '📋 Recrutement',
    types: ['recrutement'],
    color: 0x3498db,
    title: '📋 Recrutement',
    intro: 'Tu veux rejoindre le groupe ? Clique sur le bouton ci-dessous et remplis le formulaire.\nUn salon privé sera créé avec les recruteurs.',
  },
  autres: {
    label: '🎫 Support, plaintes & business',
    types: ['support', 'plainte', 'business'],
    color: 0x5865f2,
    title: '🎫 Ouvrir un ticket',
    intro: 'Choisis le type de ticket ci-dessous. Un salon privé sera créé avec l\'équipe.',
  },
  tous: {
    label: '🗂️ Tous les types',
    types: Object.keys(TICKET_TYPES),
    color: 0x5865f2,
    title: '🎫 Ouvrir un ticket',
    intro: 'Choisis le type de ticket ci-dessous. Un salon privé sera créé avec l\'équipe.',
  },
};

/** Panneau recrutement "vitrine" : sections, icône du serveur, bannière optionnelle. */
function buildRecruitmentPanel(guild, banner, { closed = false } = {}) {
  const icon = guild?.iconURL({ size: 256 }) ?? null;
  const name = (guild?.name ?? 'Recrutement').toUpperCase();
  const line = '━━━━━━━━━━━━━━━━━━━━━━━━';

  const embed = new EmbedBuilder()
    .setColor(closed ? 0xe74c3c : 0xc9a227)
    .setAuthor({ name: `♛ ${name} ♛`, iconURL: icon ?? undefined })
    .setTitle(closed ? '🔒  ━━  RECRUTEMENT FERMÉ  ━━  🔒' : '📋  ━━  RECRUTEMENT OUVERT  ━━  📋')
    .setDescription([
      closed
        ? '> *Les candidatures sont actuellement **fermées**. Reviens plus tard, on rouvrira bientôt !*'
        : '> *La famille s\'agrandit… mais seuls les meilleurs y entrent.*',
      line,
    ].join('\n'))
    .addFields(
      {
        name: '🎯 ┃ Ce qu\'on recherche',
        value: [
          '🎭 Un **RP sérieux** et immersif',
          '🤐 De la **discrétion** et de la **loyauté**',
          '⏰ De l\'**activité** régulière',
          '🤝 Un bon **esprit d\'équipe**',
        ].join('\n'),
      },
      {
        name: '📝 ┃ Comment postuler',
        value: [
          '**1.** Clique sur **« Déposer ma candidature »** ci-dessous',
          '**2.** Remplis le formulaire *(nom RP, âge, expérience…)*',
          '**3.** Un salon privé s\'ouvre avec les recruteurs',
          '**4.** Patiente, on revient vers toi rapidement',
        ].join('\n'),
      },
      {
        name: '⚠️ ┃ À savoir',
        value: [
          '• **Une seule** candidature à la fois',
          '• Candidature bâclée ou troll = **refus direct**',
          '• Sois honnête, tout est vérifié 👁️',
        ].join('\n'),
      },
      { name: '​', value: `${line}\n💼 **Bonne chance.** On attend ta candidature.` },
    )
    .setFooter({ text: `${guild?.name ?? ''} • Recrutement`, iconURL: icon ?? undefined });

  if (icon) embed.setThumbnail(icon);
  if (banner) embed.setImage(`attachment://${banner.name}`);

  const row = new ActionRowBuilder().addComponents(closed
    ? new ButtonBuilder().setCustomId('ticket:open:recrutement').setStyle(ButtonStyle.Secondary)
      .setEmoji('🔒').setLabel('Candidatures fermées').setDisabled(true)
    : new ButtonBuilder().setCustomId('ticket:open:recrutement').setStyle(ButtonStyle.Success)
      .setEmoji('📋').setLabel('Déposer ma candidature'));
  return { embeds: [embed], components: [row], files: banner ? [banner] : [] };
}

export function buildPanel(panel = 'tous', guild = null, { banner } = {}) {
  if (panel === 'recrutement') {
    return buildRecruitmentPanel(guild, banner, { closed: getSettings(guild?.id).recruit_open === false });
  }
  const p = PANELS[panel] ?? PANELS.tous;
  const types = p.types.map(key => [key, TICKET_TYPES[key]]);
  const lines = types.length > 1 ? ['', ...types.map(([, t]) => `${t.emoji} **${t.label}** — ${t.description}`)] : [];
  const embed = new EmbedBuilder()
    .setColor(p.color)
    .setTitle(p.title)
    .setDescription([p.intro, ...lines].join('\n'));
  const row = new ActionRowBuilder().addComponents(
    types.map(([key, t]) => new ButtonBuilder()
      .setCustomId(`ticket:open:${key}`)
      .setLabel(types.length === 1 ? 'Postuler' : t.label)
      .setEmoji(t.emoji).setStyle(t.style)),
  );
  return { embeds: [embed], components: [row] };
}

/** Mémorise un panneau recrutement posté, pour pouvoir le modifier avec /candidature. */
export function trackRecruitmentPanel(guildId, message) {
  const list = getSettings(guildId).recruit_panels ?? [];
  setSetting(guildId, 'recruit_panels', [...list, { channelId: message.channelId, messageId: message.id }].slice(-10));
}

/** Ouvre / ferme les candidatures et met à jour tous les panneaux recrutement postés. */
export async function setRecruitmentOpen(client, guild, open) {
  setSetting(guild.id, 'recruit_open', open);
  const kept = [];
  let updated = 0;
  for (const ref of getSettings(guild.id).recruit_panels ?? []) {
    const channel = await client.channels.fetch(ref.channelId).catch(() => null);
    const message = await channel?.messages.fetch(ref.messageId).catch(() => null);
    if (!message) continue; // panneau supprimé : on l'oublie
    const { embeds, components } = buildRecruitmentPanel(guild, null, { closed: !open });
    // Garde la bannière : on conserve la pièce jointe et on y refait référence
    const banner = [...message.attachments.values()].find(a => a.name.startsWith('banniere'));
    if (banner) embeds[0].setImage(`attachment://${banner.name}`);
    await message.edit({ embeds, components, attachments: [...message.attachments.values()] });
    kept.push(ref);
    updated++;
  }
  setSetting(guild.id, 'recruit_panels', kept);
  return updated;
}

/** Boutons d'un ticket (+ Accepter / Refuser pour le recrutement). */
function ticketButtons({ claimedBy, type } = {}) {
  const rows = [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('ticket:claim').setStyle(ButtonStyle.Secondary)
      .setEmoji('🙋').setLabel(claimedBy ? `Pris en charge par ${claimedBy}`.slice(0, 80) : 'Prendre en charge')
      .setDisabled(!!claimedBy),
    new ButtonBuilder().setCustomId('ticket:rename').setStyle(ButtonStyle.Secondary).setEmoji('✏️').setLabel('Renommer'),
    new ButtonBuilder().setCustomId('ticket:close').setStyle(ButtonStyle.Danger).setEmoji('🔒').setLabel('Fermer'),
  )];
  if (type === 'recrutement') {
    rows.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('ticket:accept').setStyle(ButtonStyle.Success).setEmoji('✅').setLabel('Accepter la candidature'),
      new ButtonBuilder().setCustomId('ticket:refuse').setStyle(ButtonStyle.Danger).setEmoji('❌').setLabel('Refuser'),
    ));
  }
  return rows;
}

// ─── Interactions ───────────────────────────────────────────────────────────────
export async function handleTicketInteraction(interaction) {
  const [, action, type] = interaction.customId.split(':');
  if (action === 'open') return onOpenButton(interaction, type);
  if (action === 'form') return onFormSubmit(interaction, type);
  if (action === 'claim') return onClaim(interaction);
  if (action === 'close') return onClose(interaction);
  if (action === 'confirmclose') return onConfirmClose(interaction);
  if (action === 'accept') return onAccept(interaction);
  if (action === 'refuse') return onRefuse(interaction);
  if (action === 'refuseform') return onRefuseForm(interaction);
  if (action === 'rename') return onRenameButton(interaction);
  if (action === 'renameform') {
    return renameTicket(interaction, interaction.fields.getTextInputValue('name'));
  }
}

// ─── Renommer un ticket ─────────────────────────────────────────────────────────
async function onRenameButton(interaction) {
  const ticket = getTicket(interaction.channel ?? interaction.channelId);
  if (!ticket) return interaction.reply({ content: '❌ Ce ticket n\'existe plus.', ...EPHEMERAL });
  if (!isTicketStaff(interaction.member, interaction.guildId, ticket.type)) {
    return interaction.reply({ content: '⛔ Seul le staff peut renommer un ticket.', ...EPHEMERAL });
  }
  return interaction.showModal(new ModalBuilder().setCustomId('ticket:renameform').setTitle('✏️ Renommer le ticket')
    .addComponents(new ActionRowBuilder().addComponents(
      new TextInputBuilder().setCustomId('name').setLabel('Nouveau nom (le numéro est gardé)')
        .setStyle(SHORT).setMaxLength(80).setPlaceholder('ex : jude-accepte, urgent, en-attente-preuves'),
    )));
}

/** Renomme le salon du ticket en gardant le numéro : "0004-<nouveau nom>". */
export async function renameTicket(interaction, rawName) {
  const ticket = getTicket(interaction.channel ?? interaction.channelId);
  if (!ticket) return interaction.reply({ content: '❌ Ce ticket n\'existe plus.', ...EPHEMERAL });
  if (!isTicketStaff(interaction.member, interaction.guildId, ticket.type)) {
    return interaction.reply({ content: '⛔ Seul le staff peut renommer un ticket.', ...EPHEMERAL });
  }
  // On garde les emojis et les lettres ; Discord met en minuscules et remplace les espaces par des tirets
  const clean = rawName.trim().toLowerCase().replace(/\s+/g, '-').replace(/[^\p{L}\p{N}\p{Extended_Pictographic}_-]/gu, '')
    .replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 80);
  if (!clean) return interaction.reply({ content: '❌ Nom invalide.', ...EPHEMERAL });
  const name = `${pad(ticket.number)}-${clean}`;

  await interaction.deferReply(EPHEMERAL);
  // Discord limite à 2 renommages par 10 min et par salon : on n'attend pas indéfiniment
  const result = await Promise.race([
    interaction.channel.setName(name, `Renommé par ${interaction.user.tag}`).then(() => 'ok', () => 'erreur'),
    new Promise(r => setTimeout(() => r('attente'), 5000)),
  ]);
  if (result === 'ok') {
    await interaction.channel.send({ content: `✏️ Ticket renommé en **${name}** par <@${interaction.user.id}>.`, allowedMentions: { parse: [] } }).catch(() => {});
    return interaction.editReply(`✅ Ticket renommé : **${name}**`);
  }
  if (result === 'attente') {
    return interaction.editReply(`⏳ Discord limite les renommages à **2 toutes les 10 minutes** par salon. Le nom **${name}** s'appliquera dès que possible.`);
  }
  return interaction.editReply('❌ Impossible de renommer ce salon (permissions du bot ?).');
}

// ─── Recrutement : accepter / refuser ───────────────────────────────────────────
function checkRecruitDecision(interaction) {
  const ticket = getTicket(interaction.channel ?? interaction.channelId);
  if (!ticket || ticket.type !== 'recrutement') return { error: '❌ Ce n\'est pas un ticket de recrutement ouvert.' };
  if (!isTicketStaff(interaction.member, interaction.guildId, ticket.type)) return { error: '⛔ Seuls les recruteurs peuvent décider.' };
  return { ticket };
}

/**
 * Réserve la fermeture d'un ticket de façon atomique : un seul clic gagne
 * (double-clic, deux recruteurs en même temps → la décision n'est appliquée qu'une fois).
 */
export function claimClose(channelId) {
  return db.prepare('UPDATE tickets SET closed_at = ? WHERE channel_id = ? AND closed_at IS NULL').run(Date.now(), channelId).changes > 0;
}

async function onAccept(interaction) {
  const { ticket, error } = checkRecruitDecision(interaction);
  if (error) return interaction.reply({ content: error, ...EPHEMERAL });
  if (!claimClose(ticket.channel_id)) return interaction.reply({ content: '⏳ Une décision est déjà en cours pour ce ticket.', ...EPHEMERAL });
  await interaction.deferReply();

  const { guild } = interaction;
  const cfg = getSettings(guild.id).recruit_roles;
  const member = await guild.members.fetch(ticket.opener_id).catch(() => null);
  const report = [];

  if (!member) {
    report.push('⚠️ Le candidat n\'est plus sur le serveur : aucun rôle donné.');
  } else {
    for (const id of cfg.give) {
      await member.roles.add(id, 'Candidature acceptée').then(
        () => report.push(`➕ <@&${id}> donné`),
        () => report.push(`⚠️ Impossible de donner <@&${id}> (rôle au-dessus du bot ?)`),
      );
    }
    for (const id of cfg.remove) {
      if (!member.roles.cache.has(id)) continue;
      await member.roles.remove(id, 'Candidature acceptée').then(
        () => report.push(`➖ <@&${id}> retiré`),
        () => report.push(`⚠️ Impossible de retirer <@&${id}>`),
      );
    }
    if (!cfg.give.length) report.push('ℹ️ Aucun rôle configuré (`/ticket recrutement-roles`).');
    const dm = await member.send({ embeds: [new EmbedBuilder()
      .setColor(0x2ecc71)
      .setTitle('✅ Candidature acceptée')
      .setDescription(`Félicitations ! Ta candidature chez **${guild.name}** a été **acceptée**.\n\n♛ Bienvenue dans la famille. ♛`)
      .setThumbnail(guild.iconURL())] }).then(() => true, () => false);
    report.push(dm ? '📩 Candidat prévenu en MP' : '⚠️ MP impossible (MP fermés)');

    // 🔗 Liaison automatique nom RP ↔ compte Discord (salaires, /mes-stats, absences…)
    const rp = ticket.rp_name ?? await rpNameFromChannel(interaction.channel);
    if (rp) {
      const exact = db.prepare('SELECT player FROM events WHERE guild_id = ? AND lower(player) = lower(?) LIMIT 1').get(guild.id, rp)?.player ?? rp;
      setLink(guild.id, exact, member.id);
      report.push(`🔗 Nom RP **${exact}** lié à <@${member.id}> (si l'orthographe diffère en jeu : \`/lier\`)`);
    } else {
      report.push('ℹ️ Nom RP introuvable dans le ticket : pense à `/lier`.');
    }
  }

  await interaction.editReply({
    content: `✅ **Candidature acceptée** par <@${interaction.user.id}>\n${report.join('\n')}`,
    allowedMentions: { parse: [] },
  });
  logAction(interaction.client, guild.id, interaction.user, `a **accepté** la candidature de <@${ticket.opener_id}> (ticket #${pad(ticket.number)})`, 0x2ecc71).catch(() => {});
  await closeTicket(interaction.channel, ticket, interaction.user, { decision: '✅ Acceptée' });
}

async function onRefuse(interaction) {
  const { error } = checkRecruitDecision(interaction);
  if (error) return interaction.reply({ content: error, ...EPHEMERAL });
  const modal = new ModalBuilder().setCustomId('ticket:refuseform').setTitle('❌ Refuser la candidature')
    .addComponents(new ActionRowBuilder().addComponents(
      new TextInputBuilder().setCustomId('raison').setLabel('Raison (envoyée au candidat)').setStyle(LONG)
        .setRequired(false).setMaxLength(500),
    ));
  return interaction.showModal(modal);
}

async function onRefuseForm(interaction) {
  const { ticket, error } = checkRecruitDecision(interaction);
  if (error) return interaction.reply({ content: error, ...EPHEMERAL });
  if (!claimClose(ticket.channel_id)) return interaction.reply({ content: '⏳ Une décision est déjà en cours pour ce ticket.', ...EPHEMERAL });
  const reason = interaction.fields.getTextInputValue('raison')?.trim();
  await interaction.deferReply();

  const user = await interaction.client.users.fetch(ticket.opener_id).catch(() => null);
  const dm = await user?.send({ embeds: [new EmbedBuilder()
    .setColor(0xe74c3c)
    .setTitle('❌ Candidature refusée')
    .setDescription(`Ta candidature chez **${interaction.guild.name}** n'a pas été retenue.${reason ? `\n\n**Raison :** ${reason}` : ''}\n\nTu pourras retenter ta chance plus tard.`)] })
    .then(() => true, () => false);

  await interaction.editReply({
    content: `❌ **Candidature refusée** par <@${interaction.user.id}>${reason ? `\n**Raison :** ${reason}` : ''}\n${dm ? '📩 Candidat prévenu en MP' : '⚠️ MP impossible (MP fermés)'}`,
    allowedMentions: { parse: [] },
  });
  logAction(interaction.client, interaction.guildId, interaction.user, `a **refusé** la candidature de <@${ticket.opener_id}> (ticket #${pad(ticket.number)})${reason ? ` — ${reason}` : ''}`, 0xe74c3c).catch(() => {});
  await closeTicket(interaction.channel, ticket, interaction.user, { decision: `❌ Refusée${reason ? ` — ${reason}` : ''}` });
}

async function onOpenButton(interaction, type) {
  const def = TICKET_TYPES[type];
  if (!def) return;
  if (type === 'recrutement' && getSettings(interaction.guildId).recruit_open === false) {
    return interaction.reply({ content: '🔒 Les candidatures sont actuellement **fermées**. Reviens plus tard !', ...EPHEMERAL });
  }
  const t = getSettings(interaction.guildId).tickets;
  if (!categoryFor(interaction.guildId, type) || !rolesFor(interaction.guildId, type).length) {
    return interaction.reply({ content: '❌ Le système de tickets n\'est pas encore configuré.', ...EPHEMERAL });
  }
  // Les administrateurs Discord peuvent ouvrir autant de tickets qu'ils veulent
  const existing = !isDiscordAdmin(interaction.member) && openTicketOf(interaction.guildId, interaction.user.id, type);
  if (existing) {
    return interaction.reply({ content: `❌ Tu as déjà un ticket ${def.label} ouvert : <#${existing.channel_id}>`, ...EPHEMERAL });
  }

  const modal = new ModalBuilder().setCustomId(`ticket:form:${type}`).setTitle(`${def.emoji} ${def.label}`.slice(0, 45));
  for (const f of def.fields) {
    modal.addComponents(new ActionRowBuilder().addComponents(
      new TextInputBuilder().setCustomId(f.id).setLabel(f.label).setStyle(f.style)
        .setRequired(!f.optional).setMaxLength(f.max),
    ));
  }
  return interaction.showModal(modal);
}

const opening = new Set();      // `${guild}:${user}:${type}` en cours de création (double envoi)
const reservedNumber = new Map(); // guildId -> dernier numéro attribué (2 personnes en même temps)

async function onFormSubmit(interaction, type) {
  const { guild, user } = interaction;
  // Double-clic / deux formulaires en parallèle
  const existing = !isDiscordAdmin(interaction.member) && openTicketOf(guild.id, user.id, type);
  if (existing) return interaction.reply({ content: `❌ Tu as déjà un ticket ouvert : <#${existing.channel_id}>`, ...EPHEMERAL });
  const key = `${guild.id}:${user.id}:${type}`;
  if (opening.has(key)) return interaction.reply({ content: '⏳ Ton ticket est déjà en cours de création…', ...EPHEMERAL });
  opening.add(key);
  try {
    return await createTicket(interaction, type);
  } finally {
    opening.delete(key);
  }
}

async function createTicket(interaction, type) {
  const def = TICKET_TYPES[type];
  const { guild, user } = interaction;
  const t = getSettings(guild.id).tickets;

  await interaction.deferReply(EPHEMERAL);
  const number = Math.max(nextNumber(guild.id), (reservedNumber.get(guild.id) ?? 0) + 1);
  reservedNumber.set(guild.id, number);
  const staffRoles = rolesFor(guild.id, type);
  // Rôles MENTIONNÉS à l'ouverture (tous les staffRoles gardent l'accès au ticket)
  const pingRoles = t.pingRoles?.length ? t.pingRoles : staffRoles;
  const member = interaction.member;
  const name = member?.displayName ?? user.username;

  let channel;
  try {
    channel = await guild.channels.create({
      name: `${pad(number)}-${slug(name)}`,
      type: ChannelType.GuildText,
      parent: categoryFor(guild.id, type),
      topic: `Ticket ${def.label} #${pad(number)} · ouvert par ${user.tag} (${user.id})`,
      permissionOverwrites: [
        { id: guild.roles.everyone.id, deny: [P.ViewChannel] },
        { id: user.id, allow: [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.AttachFiles, P.EmbedLinks] },
        ...staffRoles.map(id => ({ id, allow: [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.AttachFiles, P.EmbedLinks, P.ManageMessages] })),
        { id: interaction.client.user.id, allow: [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.EmbedLinks, P.AttachFiles, P.ManageChannels] },
      ],
    });
  } catch (err) {
    console.error('Création ticket :', err.message);
    return interaction.editReply('❌ Impossible de créer le ticket : le bot n\'a pas les permissions dans la catégorie des tickets. Préviens un responsable.');
  }

  // Nom RP donné dans le formulaire (candidature) : servira à lier le compte à l'acceptation
  const rpName = def.fields.some(f => f.id === 'nom') ? interaction.fields.getTextInputValue('nom')?.trim() || null : null;
  db.prepare('INSERT INTO tickets (channel_id, guild_id, number, type, opener_id, created_at, rp_name) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(channel.id, guild.id, number, type, user.id, Date.now(), rpName);

  const embed = new EmbedBuilder()
    .setColor(def.color)
    .setTitle(`${def.emoji} Ticket ${def.label} #${pad(number)}`)
    .setDescription(`Bienvenue <@${user.id}> ! L'équipe va te répondre ici rapidement.\nAjoute tout ce qui peut aider (screens, clips…).`)
    .addFields(def.fields.map(f => ({
      name: f.label,
      value: (interaction.fields.getTextInputValue(f.id)?.trim() || '*—*').slice(0, 1024), // limite Discord
    })))
    .setFooter({ text: `Ouvert par ${user.tag}` })
    .setTimestamp();

  await channel.send({
    // La personne est déjà citée dans l'embed ("Bienvenue @…") : on ne mentionne que le staff
    content: pingRoles.map(r => `<@&${r}>`).join(' ') || undefined,
    embeds: [embed],
    components: ticketButtons({ type }),
    allowedMentions: { roles: pingRoles },
  });
  return interaction.editReply(`✅ Ton ticket a été créé : ${channel}`);
}

async function onClaim(interaction) {
  const ticket = getTicket(interaction.channel ?? interaction.channelId);
  if (!ticket) return interaction.reply({ content: '❌ Ce ticket n\'existe plus.', ...EPHEMERAL });
  if (!isTicketStaff(interaction.member, interaction.guildId, ticket.type)) {
    return interaction.reply({ content: '⛔ Seul le staff peut prendre en charge un ticket.', ...EPHEMERAL });
  }
  if (ticket.claimed_by) {
    return interaction.reply({ content: `Ce ticket est déjà pris en charge par <@${ticket.claimed_by}>.`, ...EPHEMERAL });
  }
  db.prepare('UPDATE tickets SET claimed_by = ? WHERE channel_id = ?').run(interaction.user.id, interaction.channelId);
  const name = interaction.member?.displayName ?? interaction.user.username;
  await interaction.update({ components: ticketButtons({ claimedBy: name, type: ticket.type }) });
  await interaction.channel.send(`🙋 <@${interaction.user.id}> prend en charge ce ticket.`);
}

async function onClose(interaction) {
  const ticket = getTicket(interaction.channel ?? interaction.channelId);
  if (!ticket) return interaction.reply({ content: '❌ Ce ticket n\'existe plus.', ...EPHEMERAL });
  if (!isTicketStaff(interaction.member, interaction.guildId, ticket.type) && interaction.user.id !== ticket.opener_id) {
    return interaction.reply({ content: '⛔ Tu ne peux pas fermer ce ticket.', ...EPHEMERAL });
  }
  return interaction.reply({
    content: 'Tu es sûr de vouloir fermer ce ticket ? Le salon sera supprimé.',
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('ticket:confirmclose').setStyle(ButtonStyle.Danger).setLabel('Oui, fermer').setEmoji('🔒'),
    )],
    ...EPHEMERAL,
  });
}

async function onConfirmClose(interaction) {
  const ticket = getTicket(interaction.channel ?? interaction.channelId);
  if (!ticket || !claimClose(ticket.channel_id)) return interaction.update({ content: '❌ Ce ticket est déjà fermé.', components: [] });
  await interaction.update({ content: '🔒 Fermeture en cours…', components: [] });
  await closeTicket(interaction.channel, ticket, interaction.user);
}

/** Ferme un ticket : transcript dans le salon de logs, puis suppression du salon. */
export async function closeTicket(channel, ticket, closedBy, { decision = null } = {}) {
  const now = Date.now();
  db.prepare('UPDATE tickets SET closed_at = ?, closed_by = ?, decision = ? WHERE channel_id = ?').run(now, closedBy.id, decision, channel.id);
  await channel.send(`🔒 Ticket fermé par <@${closedBy.id}>. Le salon sera supprimé dans 5 secondes.`).catch(() => {});

  const def = TICKET_TYPES[ticket.type] ?? { label: ticket.type, emoji: '🎫', color: 0x5865f2 };
  const logChannelId = getSettings(ticket.guild_id).tickets.logChannelId;
  const fileName = `ticket-${ticket.type}-${pad(ticket.number)}.txt`;
  let transcript = null;
  try {
    transcript = await buildTranscript(channel);
  } catch (err) {
    console.error('Transcript ticket :', err.message);
  }

  // 📁 Archives (salon des transcripts)
  try {
    const logChannel = logChannelId ? await channel.client.channels.fetch(logChannelId).catch(() => null) : null;
    if (logChannel) {
      const fields = [
        { name: 'Ouvert par', value: `<@${ticket.opener_id}>`, inline: true },
        { name: 'Pris en charge par', value: ticket.claimed_by ? `<@${ticket.claimed_by}>` : '*personne*', inline: true },
        { name: 'Fermé par', value: `<@${closedBy.id}>`, inline: true },
        { name: 'Ouvert', value: time(ticket.created_at), inline: true },
        { name: 'Fermé', value: time(now), inline: true },
        { name: 'Messages', value: String(transcript?.count ?? '?'), inline: true },
      ];
      if (decision) fields.push({ name: 'Décision', value: decision.slice(0, 1024) });
      await logChannel.send({
        embeds: [new EmbedBuilder()
          .setColor(def.color)
          .setTitle(`🔒 Ticket fermé — ${def.emoji} ${def.label} #${pad(ticket.number)}`)
          .addFields(fields)],
        files: transcript ? [new AttachmentBuilder(Buffer.from(transcript.text, 'utf8'), { name: fileName })] : [],
        allowedMentions: { parse: [] },
      });
    }
  } catch (err) {
    console.error('Archive ticket :', err.message);
  }

  // 📩 Copie du transcript en MP à la personne qui a ouvert le ticket
  if (transcript) {
    const opener = await channel.client.users.fetch(ticket.opener_id).catch(() => null);
    await opener?.send({
      embeds: [new EmbedBuilder()
        .setColor(def.color)
        .setTitle(`🔒 Ton ticket ${def.label} #${pad(ticket.number)} est fermé`)
        .setDescription(`Serveur : **${channel.guild.name}**\nTu trouveras ci-joint une copie de la conversation.`)
        .setTimestamp()],
      files: [new AttachmentBuilder(Buffer.from(transcript.text, 'utf8'), { name: fileName })],
    }).catch(() => {}); // MP fermés : tant pis
  }

  setTimeout(() => channel.delete(`Ticket fermé par ${closedBy.tag}`).catch(err => console.error('Suppression ticket :', err.message)), 5000);
}

async function buildTranscript(channel) {
  const all = [];
  let before;
  while (true) {
    const batch = await channel.messages.fetch({ limit: 100, before });
    if (!batch.size) break;
    all.push(...batch.values());
    before = batch.last().id;
  }
  all.reverse();

  const fmtDate = (d) => d.toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
  const lines = [`Transcript du salon #${channel.name}`, `Généré le ${fmtDate(new Date())}`, ''.padEnd(60, '─'), ''];
  for (const m of all) {
    const who = m.member?.displayName ?? m.author.username;
    const parts = [];
    if (m.content) parts.push(m.content);
    for (const e of m.embeds) {
      if (e.title) parts.push(`[embed] ${e.title}`);
      if (e.description) parts.push(e.description);
      for (const f of e.fields) parts.push(`${f.name} : ${f.value}`);
    }
    for (const a of m.attachments.values()) parts.push(`[fichier] ${a.name} — ${a.url}`);
    lines.push(`[${fmtDate(m.createdAt)}] ${who} (@${m.author.username}) :`);
    lines.push(...(parts.length ? parts : ['(message vide)']).map(p => `    ${p.replace(/\n/g, '\n    ')}`));
    lines.push('');
  }
  return { text: lines.join('\n'), count: all.length };
}

/** Anciens tickets (sans nom RP enregistré) : on relit le champ « Nom RP » du premier message du bot. */
async function rpNameFromChannel(channel) {
  const msgs = await channel?.messages.fetch({ after: '0', limit: 10 }).catch(() => null);
  for (const m of msgs?.values() ?? []) {
    const field = m.author?.id === channel.client.user.id && m.embeds[0]?.fields?.find(f => f.name === 'Nom RP');
    const value = field?.value?.trim();
    if (value && value !== '*—*') return value;
  }
  return null;
}
