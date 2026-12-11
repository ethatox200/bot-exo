import { SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } from 'discord.js';
import { getSettings, setSetting } from '../db.js';
import { addHeist, deleteHeist, getHeist, getHeistCooldowns, getHeistPay, getHeists, HEIST_TYPES, heistCounts, nameFor } from '../heists.js';
import { logAction } from '../audit.js';
import { EPHEMERAL, isAdmin, money, resolvePostChannel, time } from '../utils.js';
import { TEXT_CHANNELS } from './tableau.js';

// Anti-triche : 1 déclaration du même type par personne toutes les X heures (/braquages delai ; défaut 1 h, Go Fast 24 h)
const hoursText = (h) => (h % 1 === 0 ? `${h} h` : (h < 1 ? `${Math.round(h * 60)} min` : `${Math.floor(h)} h ${String(Math.round((h % 1) * 60)).padStart(2, '0')}`));
const cooldownText = (h) => (h <= 0 ? 'sans limite' : h === 1 ? '1 par heure' : `1 toutes les ${hoursText(h)}`);

/**
 * Déclare un braquage pour le membre (commande OU bouton).
 * L'argent sale n'est PAS déclaré ici : il est compté automatiquement quand il est déposé au coffre.
 */
async function declare(interaction, type, { ephemeral = false } = {}) {
  const gid = interaction.guildId;
  const t = HEIST_TYPES[type];
  const pay = getHeistPay(gid);

  // Anti-spam
  const hours = getHeistCooldowns(gid)[type];
  const cdMs = hours * 3_600_000;
  const last = cdMs > 0 ? getHeists(gid, Date.now() - cdMs).filter(h => h.user_id === interaction.user.id && h.type === type).at(-1) : null;
  if (last) {
    return interaction.reply({ content: `⏳ Tu as déjà déclaré ${t.article} ${time(last.ts, 'R')}. Maximum **${cooldownText(hours)}** : tu pourras en déclarer un autre ${time(last.ts + cdMs, 'R')}.`, ...EPHEMERAL });
  }

  const name = nameFor(gid, interaction.user.id, interaction.member?.displayName ?? interaction.user.username);
  const id = addHeist(gid, interaction.user.id, name, type, 0);

  // Total de la semaine pour ce membre
  const mine = getHeists(gid, getSettings(gid).period_start).filter(h => h.user_id === interaction.user.id);
  const counts = {};
  for (const h of mine) counts[h.type] = (counts[h.type] ?? 0) + 1;
  const bonus = Object.entries(counts).reduce((s, [k, n]) => s + n * (pay[k] ?? 0), 0);

  logAction(interaction.client, gid, interaction.user, `a déclaré **${t.article}** (${t.emoji} #${id})`, 0xf39c12).catch(() => {});

  return interaction.reply({
    embeds: [new EmbedBuilder()
      .setColor(0xf39c12)
      .setAuthor({ name: interaction.member?.displayName ?? interaction.user.username, iconURL: interaction.user.displayAvatarURL() })
      .setTitle(`${t.emoji} ${t.label} enregistré${t.feminine ? 'e' : ''}`)
      .setDescription([
        `**${name}** a fait **${t.article}** · 💵 **+${money(pay[type])}** de salaire`,
        '💰 Dépose l\'argent sale au coffre : il sera compté automatiquement.',
        '',
        `📊 Cette semaine : ${heistCounts(counts)} · **+${money(bonus)}** de salaire`,
      ].join('\n'))
      .setFooter({ text: `#${id} · erreur ? /braquages annuler numero:${id}` })
      .setTimestamp()],
    ...(ephemeral ? { flags: MessageFlags.Ephemeral } : {}),
  });
}

/** Fabrique /atm, /superette, /cambriolage, /gofast. */
function declareCommand(type) {
  return {
    data: new SlashCommandBuilder().setName(type).setDescription(`Déclare ${HEIST_TYPES[type].article} fait(e) (+ salaire)`),
    execute: (interaction) => declare(interaction, type),
  };
}

export const atm = declareCommand('atm');
export const superette = declareCommand('superette');
export const cambriolage = declareCommand('cambriolage');
export const gofast = declareCommand('gofast');

/** Boutons du message explicatif (ouverts à tous). */
export async function handleHeistButton(interaction) {
  const type = interaction.customId.split(':')[1];
  if (!HEIST_TYPES[type] || HEIST_TYPES[type].noButton) return interaction.reply({ content: "❌ Ce bouton n'existe plus.", flags: MessageFlags.Ephemeral });
  return declare(interaction, type, { ephemeral: true });
}

/** Message explicatif à épingler, avec un bouton par type. */
function buildGuide(guild, pay) {
  const cd = getHeistCooldowns(guild.id);
  const icon = guild.iconURL({ size: 256 });
  const embed = new EmbedBuilder()
    .setColor(0xf39c12)
    .setAuthor({ name: guild.name, iconURL: icon ?? undefined })
    .setTitle('🏧🏪🏠🚗 ━━ DÉCLARER UN BRAQUAGE ━━')
    .setDescription('> *Chaque braquage fait pour la famille est payé. Déclare-le ici dès que c\'est fait.*')
    .addFields(
      {
        name: '🖱️ ┃ Comment faire',
        value: [
          '**1.** Fais ton braquage en jeu',
          '**2.** Clique sur le bouton correspondant juste en dessous',
          '**3.** Dépose l\'argent sale au coffre → il est **compté automatiquement**',
        ].join('\n'),
      },
      {
        name: '💵 ┃ Ce que ça rapporte (salaire)',
        value: Object.entries(HEIST_TYPES).filter(([, t]) => !t.noButton).map(([k, t]) => `${t.emoji} **${t.label}** : **${money(pay[k])}**`).join('\n'),
      },
      {
        name: '⌨️ ┃ Ou avec les commandes',
        value: Object.keys(HEIST_TYPES).filter(k => !HEIST_TYPES[k].noButton).map(k => `\`/${k}\``).join(' · ') + '\n`/braquages recap` — classement de la semaine',
      },
      {
        name: '⚠️ ┃ À savoir',
        value: [
          '• Une déclaration = **un** braquage réellement fait',
          `• Maximum : ${Object.entries(HEIST_TYPES).filter(([, x]) => !x.noButton).map(([k, x]) => `${x.emoji} **${cooldownText(cd[k])}**`).join(' · ')}`,
          '• Fausse déclaration = **sanction**',
          '• Erreur ? `/braquages annuler numero:…`',
        ].join('\n'),
      },
    )
    .setFooter({ text: `${guild.name} • Braquages`, iconURL: icon ?? undefined });
  if (icon) embed.setThumbnail(icon);
  const row = new ActionRowBuilder().addComponents(Object.entries(HEIST_TYPES).filter(([, t]) => !t.noButton).map(([k, t]) =>
    new ButtonBuilder().setCustomId(`heist:${k}`).setEmoji(t.emoji).setLabel(t.label).setStyle(ButtonStyle.Primary)));
  // 🛒 / 📦 Chacun change SON mode (voir le salon de statut /mode)
  const modeRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('mode:vente').setEmoji('🛒').setLabel('Mode vente').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('mode:reappro').setEmoji('📦').setLabel('Mode réappro').setStyle(ButtonStyle.Danger),
  );
  return { embeds: [embed], components: [row, modeRow] };
}

/** Met à jour les montants dans tous les messages explicatifs déjà postés. Retourne le nombre modifié. */
export async function refreshGuides(client, guild, pay = getHeistPay(guild.id)) {
  const kept = [];
  let updated = 0;
  for (const ref of getSettings(guild.id).heist_guides ?? []) {
    const channel = await client.channels.fetch(ref.channelId).catch(() => null);
    const message = await channel?.messages.fetch(ref.messageId).catch(() => null);
    if (!message) continue; // message supprimé : on l'oublie
    await message.edit(buildGuide(guild, pay)).then(() => updated++).catch(() => {});
    kept.push(ref);
  }
  setSetting(guild.id, 'heist_guides', kept);
  return updated;
}

const delaiCommand = (sc) => {
  sc.setName('delai').setDescription('Temps minimum entre 2 déclarations du même type par personne (staff)');
  for (const [k, t] of Object.entries(HEIST_TYPES)) {
    sc.addNumberOption(o => o.setName(k).setDescription(`Heures entre 2 ${t.label} (ex : 1, 0.5 = 30 min, 24 ; 0 = sans limite)`).setMinValue(0).setMaxValue(168));
  }
  return sc;
};

const paieCommand = (sc) => {
  sc.setName('paie').setDescription('Salaire donné par action (modifiable à tout moment, staff)');
  for (const [k, t] of Object.entries(HEIST_TYPES)) {
    sc.addIntegerOption(o => o.setName(k).setDescription(`$ par ${t.label} (défaut 300)`).setMinValue(0).setMaxValue(1_000_000));
  }
  return sc;
};

export default {
  data: new SlashCommandBuilder()
    .setName('braquages')
    .setDescription('ATM, supérettes, cambriolages et go fast déclarés')
    .addSubcommand(sc => sc.setName('recap').setDescription('Récap de la semaine pour tout le monde'))
    .addSubcommand(sc => sc.setName('guide').setDescription('Poste le message explicatif avec les boutons (staff)')
      .addChannelOption(o => o.setName('salon').setDescription('Salon').addChannelTypes(...TEXT_CHANNELS))
      .addStringOption(o => o.setName('id').setDescription('…ou l\'identifiant du salon')))
    .addSubcommand(sc => sc.setName('annuler').setDescription('Annule une déclaration (erreur, doublon…)')
      .addIntegerOption(o => o.setName('numero').setDescription('Numéro affiché en bas de la déclaration').setRequired(true)))
    .addSubcommand(paieCommand)
    .addSubcommand(delaiCommand),

  async execute(interaction) {
    const gid = interaction.guildId;
    const sub = interaction.options.getSubcommand();
    const s = getSettings(gid);
    const staff = isAdmin(interaction.member) || [s.manager_role, ...(s.mod_roles ?? [])].some(r => r && interaction.member.roles.cache.has(r));
    const pay = getHeistPay(gid);

    if (sub === 'guide') {
      if (!staff) return interaction.reply({ content: '⛔ Réservé au staff.', ...EPHEMERAL });
      const channel = await resolvePostChannel(interaction);
      if (!channel) return;
      const msg = await channel.send(buildGuide(interaction.guild, pay));
      // Mémorisé pour mettre à jour les montants automatiquement quand la paie change
      setSetting(gid, 'heist_guides', [...(s.heist_guides ?? []), { channelId: channel.id, messageId: msg.id }].slice(-10));
      return interaction.reply({ content: `✅ Message des braquages posté dans ${channel}. Pense à l'épingler !\n-# Les montants se mettront à jour tout seuls quand tu changes la paie.`, ...EPHEMERAL });
    }

    if (sub === 'recap') {
      const by = new Map();
      for (const h of getHeists(gid, s.period_start)) {
        if (!by.has(h.name)) by.set(h.name, { name: h.name, user: h.user_id, bonus: 0 });
        const r = by.get(h.name);
        r[h.type] = (r[h.type] ?? 0) + 1;
        r.bonus += pay[h.type] ?? 0;
      }
      const rows = [...by.values()].sort((a, b) => b.bonus - a.bonus);
      const medals = ['🥇', '🥈', '🥉'];
      const totals = {};
      for (const r of rows) for (const k of Object.keys(HEIST_TYPES)) totals[k] = (totals[k] ?? 0) + (r[k] ?? 0);
      return interaction.reply({
        embeds: [new EmbedBuilder()
          .setColor(0xf39c12)
          .setTitle('🏧🏪🏠 Récap des braquages de la semaine')
          .setDescription(rows.length
            ? rows.map((r, i) => `${medals[i] ?? `**${i + 1}.**`} **${r.name}** (<@${r.user}>) — ${heistCounts(r)} · 💵 **+${money(r.bonus)}**`).join('\n').slice(0, 4000)
            : '*Aucun braquage cette semaine.*')
          .addFields(Object.entries(HEIST_TYPES).map(([k, t]) => ({ name: `${t.emoji} ${t.label}`, value: String(totals[k] ?? 0), inline: true })))
          .setFooter({ text: `Depuis le ${new Date(s.period_start || Date.now()).toLocaleDateString('fr-FR')} · ${Object.entries(HEIST_TYPES).map(([k, t]) => `${money(pay[k])} / ${t.label}`).join(' · ')}` })],
        allowedMentions: { parse: [] },
      });
    }

    if (sub === 'annuler') {
      const id = interaction.options.getInteger('numero');
      const h = getHeist(gid, id);
      if (!h || (h.user_id !== interaction.user.id && !staff)) {
        return interaction.reply({ content: '❌ Déclaration introuvable (tu ne peux annuler que les tiennes).', ...EPHEMERAL });
      }
      deleteHeist(gid, id);
      return interaction.reply({ content: `🗑️ Déclaration #${id} annulée : ${HEIST_TYPES[h.type]?.label ?? h.type} de **${h.name}** (${time(h.ts, 'f')}).`, allowedMentions: { parse: [] } });
    }

    if (sub === 'delai') {
      if (!staff) return interaction.reply({ content: '⛔ Réservé au staff.', ...EPHEMERAL });
      const cd = { ...getHeistCooldowns(gid) };
      let changed = 0;
      for (const k of Object.keys(HEIST_TYPES)) {
        const v = interaction.options.getNumber(k);
        if (v !== null) { cd[k] = Math.round(v * 60) / 60; changed++; }
      }
      await interaction.deferReply(EPHEMERAL);
      let updated = 0;
      if (changed) {
        setSetting(gid, 'heist_cooldown', cd);
        updated = await refreshGuides(interaction.client, interaction.guild, pay);
      }
      return interaction.editReply({
        content: `⏳ **Délai entre 2 déclarations** (par personne)${changed ? ' — mis à jour, appliqué tout de suite' : ''} :\n${Object.entries(HEIST_TYPES).map(([k, t]) => `${t.emoji} ${t.label} : **${cooldownText(cd[k])}**`).join('\n')}${updated ? `\n-# 📌 ${updated} message(s) des braquages mis à jour.` : ''}`,
      });
    }

    if (sub === 'paie') {
      if (!staff) return interaction.reply({ content: '⛔ Réservé au staff.', ...EPHEMERAL });
      const p = { ...pay };
      let changed = 0;
      for (const k of Object.keys(HEIST_TYPES)) {
        const v = interaction.options.getInteger(k);
        if (v !== null) { p[k] = v; changed++; }
      }
      await interaction.deferReply(EPHEMERAL); // mise à jour des messages explicatifs : peut dépasser 3 s
      let updated = 0;
      if (changed) {
        setSetting(gid, 'heist_pay', p);
        updated = await refreshGuides(interaction.client, interaction.guild, p);
      }
      return interaction.editReply({
        content: `💵 **Salaire par action** ${changed ? '(mis à jour, appliqué immédiatement aux salaires de la semaine)' : ''} :\n${Object.entries(HEIST_TYPES).map(([k, t]) => `${t.emoji} ${t.label} : **${money(p[k])}**`).join('\n')}${updated ? `\n-# 📌 ${updated} message(s) explicatif(s) mis à jour automatiquement.` : ''}`,
      });
    }
  },
};
