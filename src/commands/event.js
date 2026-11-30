import { SlashCommandBuilder } from 'discord.js';
import { db } from '../db.js';
import { buildEventMessage, getEvent } from '../events.js';
import { EPHEMERAL, parseDate, resolvePostChannel, time } from '../utils.js';
import { TEXT_CHANNELS } from './tableau.js';

export default {
  data: new SlashCommandBuilder()
    .setName('event')
    .setDescription('Événements RP avec inscriptions')
    .addSubcommand(sc => sc.setName('creer').setDescription('Crée un événement (✅ Présent / ❔ Peut-être / ❌ Absent)')
      .addStringOption(o => o.setName('titre').setDescription('Ex : Braquage de la banque').setRequired(true).setMaxLength(100))
      .addStringOption(o => o.setName('date').setDescription('Ex : 28/12').setRequired(true))
      .addStringOption(o => o.setName('heure').setDescription('Ex : 21h ou 21:30').setRequired(true))
      .addStringOption(o => o.setName('description').setDescription('Détails (lieu, tenue, matériel…)').setMaxLength(1000))
      .addRoleOption(o => o.setName('mention').setDescription('Rôle à mentionner (ex : @Membre)'))
      .addChannelOption(o => o.setName('salon').setDescription('Salon (défaut : ici)').addChannelTypes(...TEXT_CHANNELS))
      .addStringOption(o => o.setName('id').setDescription('…ou l\'identifiant du salon')))
    .addSubcommand(sc => sc.setName('annuler').setDescription('Annule un événement')
      .addIntegerOption(o => o.setName('numero').setDescription('Numéro de l\'événement (en bas du message)').setRequired(true)))
    .addSubcommand(sc => sc.setName('liste').setDescription('Événements à venir')),

  async execute(interaction) {
    const gid = interaction.guildId;
    const sub = interaction.options.getSubcommand();

    if (sub === 'creer') {
      const start = parseDate(interaction.options.getString('date'), interaction.options.getString('heure'));
      if (!start) return interaction.reply({ content: '❌ Date ou heure invalide. Exemple : `date:28/12` `heure:21h`.', ...EPHEMERAL });
      if (start < Date.now()) return interaction.reply({ content: '❌ Cette date est déjà passée.', ...EPHEMERAL });
      const channel = interaction.options.getChannel('salon') || interaction.options.getString('id')
        ? await resolvePostChannel(interaction)
        : interaction.channel;
      if (!channel) return;

      const role = interaction.options.getRole('mention');
      const id = db.prepare('INSERT INTO rp_events (guild_id, channel_id, title, description, start_ts, creator_id, role_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(gid, channel.id, interaction.options.getString('titre'), interaction.options.getString('description'), start, interaction.user.id, role?.id ?? null).lastInsertRowid;
      const ev = getEvent(Number(id));
      const isEveryone = role?.id === gid;
      const msg = await channel.send({
        content: role ? (isEveryone ? '@everyone' : `<@&${role.id}>`) : undefined,
        allowedMentions: role ? (isEveryone ? { parse: ['everyone'] } : { roles: [role.id] }) : { parse: [] },
        ...buildEventMessage(ev),
      });
      db.prepare('UPDATE rp_events SET message_id = ? WHERE id = ?').run(msg.id, ev.id);
      return interaction.reply({ content: `📅 Événement #${ev.id} créé : ${msg.url}\n-# Rappel automatique aux inscrits 30 min avant.`, ...EPHEMERAL });
    }

    if (sub === 'annuler') {
      const ev = getEvent(interaction.options.getInteger('numero'));
      if (!ev || ev.guild_id !== gid) return interaction.reply({ content: '❌ Événement introuvable.', ...EPHEMERAL });
      db.prepare('UPDATE rp_events SET cancelled = 1 WHERE id = ?').run(ev.id);
      const channel = await interaction.client.channels.fetch(ev.channel_id).catch(() => null);
      const msg = ev.message_id && await channel?.messages.fetch(ev.message_id).catch(() => null);
      await msg?.edit(buildEventMessage({ ...ev, cancelled: 1 })).catch(() => {});
      return interaction.reply({ content: `🚫 Événement #${ev.id} **${ev.title}** annulé.`, ...EPHEMERAL });
    }

    const list = db.prepare('SELECT * FROM rp_events WHERE guild_id = ? AND cancelled = 0 AND start_ts > ? ORDER BY start_ts LIMIT 15').all(gid, Date.now());
    return interaction.reply({
      content: list.length
        ? `📅 **Événements à venir**\n${list.map(e => `\`#${e.id}\` **${e.title}** — ${time(e.start_ts, 'f')} (${time(e.start_ts, 'R')})`).join('\n')}`
        : 'Aucun événement à venir.',
      ...EPHEMERAL,
    });
  },
};
