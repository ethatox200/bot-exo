import {
  SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  ModalBuilder, TextInputBuilder, TextInputStyle,
} from 'discord.js';
import { db, getSettings, setSetting } from '../db.js';
import { EPHEMERAL, isAdmin, parseDate, resolvePostChannel, time } from '../utils.js';
import { TEXT_CHANNELS } from './tableau.js';

db.exec(`
  CREATE TABLE IF NOT EXISTS absences (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id   TEXT NOT NULL,
    user_id    TEXT NOT NULL,
    start_ts   INTEGER NOT NULL,
    end_ts     INTEGER NOT NULL,
    reason     TEXT,
    created_at INTEGER NOT NULL
  );
`);

/** Absences en cours ou à venir. */
export function activeAbsences(guildId, at = Date.now()) {
  return db.prepare('SELECT * FROM absences WHERE guild_id = ? AND end_ts >= ? ORDER BY start_ts').all(guildId, at);
}
/** Le membre est-il absent à ce moment ? */
export function isAbsent(guildId, userId, at = Date.now()) {
  return !!db.prepare('SELECT 1 FROM absences WHERE guild_id = ? AND user_id = ? AND start_ts <= ? AND end_ts >= ?').get(guildId, userId, at, at);
}

/** "10/12", "10/12/2026", "aujourd'hui", "demain", "après-demain" -> début de la journée (timestamp) */
function parseDay(str) {
  const w = str?.trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/['’\s-]/g, '');
  const day = new Date();
  day.setHours(0, 0, 0, 0);
  if (['aujourdhui', 'auj', 'ajd'].includes(w)) return day.getTime();
  if (w === 'demain') return day.getTime() + 86_400_000;
  if (w === 'apresdemain') return day.getTime() + 2 * 86_400_000;
  return parseDate(str);
}

/** Enregistre une absence (commande ou formulaire) et répond au membre. */
async function declareAbsence(interaction, duStr, auStr, reason) {
  const gid = interaction.guildId;
  const uid = interaction.user.id;
  const start = parseDay(duStr);
  const endDay = parseDay(auStr);
  if (start == null || endDay == null) {
    return interaction.reply({ content: '❌ Date invalide. Exemples : `10/12`, `10/12/2026`, `aujourd\'hui`, `demain`.', ...EPHEMERAL });
  }
  const end = endDay + 86_399_999; // jusqu'à la fin de la journée de retour
  if (end < start) return interaction.reply({ content: '❌ La date de retour est avant la date de départ.', ...EPHEMERAL });
  if (end - start > 90 * 86_400_000) return interaction.reply({ content: '❌ 90 jours maximum.', ...EPHEMERAL });
  reason = reason?.trim() || null;
  const id = db.prepare('INSERT INTO absences (guild_id, user_id, start_ts, end_ts, reason, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(gid, uid, start, end, reason, Date.now()).lastInsertRowid;

  const channelId = getSettings(gid).absence_channel;
  const channel = channelId && await interaction.client.channels.fetch(channelId).catch(() => null);
  await channel?.send({
    embeds: [new EmbedBuilder().setColor(0x95a5a6)
      .setAuthor({ name: interaction.member?.displayName ?? interaction.user.username, iconURL: interaction.user.displayAvatarURL() })
      .setTitle('🏖️ Absence').setDescription(`<@${uid}> sera absent du **${time(start, 'D')}** au **${time(end, 'D')}**${reason ? `\n📝 ${reason}` : ''}`)
      .setFooter({ text: `Absence #${id}` })],
    allowedMentions: { parse: [] },
  }).catch(() => {});
  return interaction.reply({
    content: `🏖️ Absence #${id} enregistrée : du ${time(start, 'D')} au ${time(end, 'D')}. Bon repos !\n-# Pour l'annuler : \`/absence annuler numero:${id}\``,
    ...EPHEMERAL,
  });
}

/** Message d'explication à épingler dans le salon des absences, avec boutons. */
function buildGuide(guild) {
  const icon = guild.iconURL({ size: 256 });
  const embed = new EmbedBuilder()
    .setColor(0x5dade2)
    .setAuthor({ name: guild.name, iconURL: icon ?? undefined })
    .setTitle('🏖️ ━━ DÉCLARER UNE ABSENCE ━━ 🏖️')
    .setDescription('> *Tu ne seras pas dispo quelques jours ? Préviens la famille, c\'est obligatoire.*')
    .addFields(
      {
        name: '🖱️ ┃ Le plus simple',
        value: 'Clique sur **« Déclarer une absence »** juste en dessous, remplis le formulaire, c\'est fait ✅',
      },
      {
        name: '⌨️ ┃ Ou avec la commande',
        value: [
          '```/absence declarer du:10/12 au:15/12 raison:Vacances```',
          '📅 Dates acceptées : `10/12` · `10/12/2026` · `aujourd\'hui` · `demain` · `après-demain`',
        ].join('\n'),
      },
      {
        name: '📋 ┃ Gérer tes absences',
        value: [
          '• **« Mes absences »** (bouton) ou `/absence mes-absences` — voir tes absences',
          '• `/absence annuler numero:…` — annuler une absence (tu reviens plus tôt)',
        ].join('\n'),
      },
      {
        name: '⚠️ ┃ À savoir',
        value: [
          '• Préviens **avant** de partir, pas après',
          '• 90 jours maximum par absence',
          '• Une absence non déclarée = sanction possible',
        ].join('\n'),
      },
    )
    .setFooter({ text: `${guild.name} • Absences`, iconURL: icon ?? undefined });
  if (icon) embed.setThumbnail(icon);
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('absence:open').setStyle(ButtonStyle.Primary).setEmoji('🏖️').setLabel('Déclarer une absence'),
    new ButtonBuilder().setCustomId('absence:mine').setStyle(ButtonStyle.Secondary).setEmoji('📋').setLabel('Mes absences'),
  );
  return { embeds: [embed], components: [row] };
}

/** Boutons et formulaire du message d'explication (ouverts à tous). */
export async function handleAbsenceInteraction(interaction) {
  const [, action] = interaction.customId.split(':');
  if (action === 'open') {
    const field = (id, label, placeholder, required = true, style = TextInputStyle.Short, max = 20) =>
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId(id).setLabel(label)
        .setPlaceholder(placeholder).setStyle(style).setRequired(required).setMaxLength(max));
    return interaction.showModal(new ModalBuilder().setCustomId('absence:form').setTitle('🏖️ Déclarer une absence').addComponents(
      field('du', 'Jour de départ', 'Ex : 10/12, aujourd\'hui, demain'),
      field('au', 'Jour de retour', 'Ex : 15/12'),
      field('raison', 'Raison (optionnel)', 'Ex : vacances, travail, malade…', false, TextInputStyle.Paragraph, 200),
    ));
  }
  if (action === 'form') {
    const f = interaction.fields;
    return declareAbsence(interaction, f.getTextInputValue('du'), f.getTextInputValue('au'), f.getTextInputValue('raison'));
  }
  if (action === 'mine') {
    const list = activeAbsences(interaction.guildId).filter(a => a.user_id === interaction.user.id);
    return interaction.reply({
      content: list.length ? `🏖️ **Tes absences**\n${list.map(line).join('\n')}\n-# Pour annuler : \`/absence annuler numero:…\`` : 'Tu n\'as aucune absence prévue.',
      allowedMentions: { parse: [] },
      ...EPHEMERAL,
    });
  }
}

// Sous-commandes accessibles à TOUS les membres
export const PUBLIC_SUBCOMMANDS = ['declarer', 'annuler', 'mes-absences'];

const line = (a) => `\`#${a.id}\` <@${a.user_id}> — du ${time(a.start_ts, 'd')} au ${time(a.end_ts, 'd')}${a.reason ? ` · ${a.reason}` : ''}`;

export default {
  data: new SlashCommandBuilder()
    .setName('absence')
    .setDescription('Absences des membres')
    .addSubcommand(sc => sc.setName('declarer').setDescription('Déclare une absence')
      .addStringOption(o => o.setName('du').setDescription('Jour de départ : 10/12, aujourd\'hui ou demain').setRequired(true))
      .addStringOption(o => o.setName('au').setDescription('Jour de retour : 15/12 ou 15/12/2026').setRequired(true))
      .addStringOption(o => o.setName('raison').setDescription('Raison (optionnel)').setMaxLength(200)))
    .addSubcommand(sc => sc.setName('annuler').setDescription('Annule une de tes absences (ou n\'importe laquelle pour le staff)')
      .addIntegerOption(o => o.setName('numero').setDescription('Numéro de l\'absence').setRequired(true)))
    .addSubcommand(sc => sc.setName('mes-absences').setDescription('Tes absences en cours / à venir'))
    .addSubcommand(sc => sc.setName('liste').setDescription('Qui est absent (staff)'))
    .addSubcommand(sc => sc.setName('guide').setDescription('Poste le message qui explique comment déclarer une absence (staff)')
      .addChannelOption(o => o.setName('salon').setDescription('Salon').addChannelTypes(...TEXT_CHANNELS))
      .addStringOption(o => o.setName('id').setDescription('…ou l\'identifiant du salon')))
    .addSubcommand(sc => sc.setName('salon').setDescription('Salon où annoncer les absences (staff)')
      .addChannelOption(o => o.setName('salon').setDescription('Salon').addChannelTypes(...TEXT_CHANNELS))
      .addStringOption(o => o.setName('id').setDescription('…ou l\'identifiant du salon'))),

  async execute(interaction) {
    const gid = interaction.guildId;
    const sub = interaction.options.getSubcommand();
    const uid = interaction.user.id;

    if (sub === 'declarer') {
      return declareAbsence(interaction, interaction.options.getString('du'), interaction.options.getString('au'), interaction.options.getString('raison'));
    }

    if (sub === 'guide') {
      const channel = await resolvePostChannel(interaction);
      if (!channel) return;
      await channel.send(buildGuide(interaction.guild));
      return interaction.reply({ content: `✅ Message d'explication posté dans ${channel}. Pense à l'épingler !`, ...EPHEMERAL });
    }

    if (sub === 'annuler') {
      const id = interaction.options.getInteger('numero');
      const a = db.prepare('SELECT * FROM absences WHERE guild_id = ? AND id = ?').get(gid, id);
      const s = getSettings(gid);
      const roles = interaction.member.roles.cache;
      const isStaff = isAdmin(interaction.member) || [s.manager_role, ...(s.mod_roles ?? [])].some(r => r && roles.has(r));
      if (!a || (a.user_id !== uid && !isStaff)) return interaction.reply({ content: '❌ Absence introuvable.', ...EPHEMERAL });
      db.prepare('DELETE FROM absences WHERE id = ?').run(id);
      return interaction.reply({ content: `🗑️ Absence #${id} annulée.`, ...EPHEMERAL });
    }

    if (sub === 'mes-absences') {
      const list = activeAbsences(gid).filter(a => a.user_id === uid);
      return interaction.reply({ content: list.length ? `🏖️ **Tes absences**\n${list.map(line).join('\n')}` : 'Tu n\'as aucune absence prévue.', allowedMentions: { parse: [] }, ...EPHEMERAL });
    }

    if (sub === 'liste') {
      const now = Date.now();
      const list = activeAbsences(gid);
      const current = list.filter(a => a.start_ts <= now);
      const upcoming = list.filter(a => a.start_ts > now);
      return interaction.reply({
        content: [
          `🏖️ **Absents en ce moment (${current.length})**`, ...(current.length ? current.map(line) : ['*personne*']),
          '', `📅 **À venir (${upcoming.length})**`, ...(upcoming.length ? upcoming.map(line) : ['*rien*']),
        ].join('\n').slice(0, 2000),
        allowedMentions: { parse: [] },
        ...EPHEMERAL,
      });
    }

    if (sub === 'salon') {
      const channel = await resolvePostChannel(interaction);
      if (!channel) return;
      setSetting(gid, 'absence_channel', channel.id);
      return interaction.reply({ content: `✅ Les absences seront annoncées dans ${channel}.`, ...EPHEMERAL });
    }
  },
};
