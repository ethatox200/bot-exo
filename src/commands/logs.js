import { SlashCommandBuilder, EmbedBuilder, ChannelType } from 'discord.js';
import { setSetting } from '../db.js';
import { EPHEMERAL, resolvePostChannel, time } from '../utils.js';
import { LOG_CATEGORIES, duration, getLogConfig, voiceHistory } from '../serverlogs.js';
import { TEXT_CHANNELS } from './tableau.js';

const CAT_CHOICES = Object.entries(LOG_CATEGORIES).map(([value, name]) => ({ name: name.slice(0, 100), value }));

function summary(guildId) {
  const cfg = getLogConfig(guildId);
  const lines = Object.entries(LOG_CATEGORIES).map(([cat, label]) => {
    const short = label.split(' (')[0];
    if (cfg.disabled.includes(cat)) return `❌ ${short} : désactivé`;
    const ch = cfg.channels[cat] ?? cfg.channelId;
    return ch ? `✅ ${short} → <#${ch}>` : `⚪ ${short} : pas de salon`;
  });
  return new EmbedBuilder()
    .setColor(0x2c3e50)
    .setTitle('🕵️ Logs du serveur')
    .setDescription([
      `**Salon principal :** ${cfg.channelId ? `<#${cfg.channelId}>` : '❌ aucun (`/logs salon`)'}`,
      '',
      ...lines,
      '',
      cfg.ignored.length ? `🙈 Salons ignorés (messages) : ${cfg.ignored.map(id => `<#${id}>`).join(' ')}` : '🙈 Aucun salon ignoré',
      '-# `/logs categorie` : envoyer une catégorie dans un autre salon ou la couper · `/logs ignorer` : ne pas suivre un salon',
    ].join('\n'));
}

export default {
  data: new SlashCommandBuilder()
    .setName('logs')
    .setDescription('🕵️ Logs du serveur : messages, vocal, membres, bans, rôles, salons…')
    .addSubcommand(sc => sc.setName('salon').setDescription('Salon où TOUS les logs du serveur sont envoyés')
      .addChannelOption(o => o.setName('salon').setDescription('Salon des logs').addChannelTypes(...TEXT_CHANNELS))
      .addStringOption(o => o.setName('id').setDescription('…ou l\'identifiant du salon')))
    .addSubcommand(sc => sc.setName('categorie').setDescription('Une catégorie de logs : dans son propre salon, ou coupée')
      .addStringOption(o => o.setName('categorie').setDescription('Catégorie').setRequired(true).addChoices(...CAT_CHOICES))
      .addBooleanOption(o => o.setName('active').setDescription('Activer (oui) ou couper (non) cette catégorie'))
      .addChannelOption(o => o.setName('salon').setDescription('Salon dédié à cette catégorie').addChannelTypes(...TEXT_CHANNELS))
      .addStringOption(o => o.setName('id').setDescription('…ou l\'identifiant du salon'))
      .addBooleanOption(o => o.setName('salon_principal').setDescription('Renvoyer cette catégorie dans le salon principal')))
    .addSubcommand(sc => sc.setName('ignorer').setDescription('Ne plus suivre les messages d\'un salon (ou le suivre à nouveau)')
      .addChannelOption(o => o.setName('salon').setDescription('Salon (ou catégorie) à ignorer / ne plus ignorer').setRequired(true)
        .addChannelTypes(...TEXT_CHANNELS, ChannelType.GuildCategory)))
    .addSubcommand(sc => sc.setName('vocal').setDescription('🔊 Qui était dans quel vocal (historique)')
      .addUserOption(o => o.setName('membre').setDescription('Les passages en vocal de ce membre'))
      .addChannelOption(o => o.setName('salon').setDescription('…ou qui est passé dans ce salon vocal').addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice))
      .addIntegerOption(o => o.setName('heures').setDescription('Sur les X dernières heures (défaut : 48)').setMinValue(1).setMaxValue(24 * 30)))
    .addSubcommand(sc => sc.setName('voir').setDescription('Ce qui est enregistré et où'))
    .addSubcommand(sc => sc.setName('desactiver').setDescription('Coupe tous les logs du serveur')),

  async execute(interaction) {
    const gid = interaction.guildId;
    const sub = interaction.options.getSubcommand();
    const cfg = getLogConfig(gid);
    const save = () => setSetting(gid, 'server_logs', cfg);

    if (sub === 'voir') return interaction.reply({ embeds: [summary(gid)], ...EPHEMERAL });

    if (sub === 'desactiver') {
      cfg.channelId = null;
      cfg.channels = {};
      save();
      return interaction.reply({ content: '🔕 Logs du serveur désactivés.', ...EPHEMERAL });
    }

    if (sub === 'salon') {
      const channel = await resolvePostChannel(interaction);
      if (!channel) return;
      cfg.channelId = channel.id;
      save();
      return interaction.reply({
        content: `✅ Les logs du serveur arrivent maintenant dans ${channel}.\n⚠️ Pense à mettre ce salon en **privé** (staff seulement) : il contient les messages supprimés.`,
        embeds: [summary(gid)],
        ...EPHEMERAL,
      });
    }

    if (sub === 'categorie') {
      const cat = interaction.options.getString('categorie');
      const active = interaction.options.getBoolean('active');
      const backToMain = interaction.options.getBoolean('salon_principal');
      if (interaction.options.getChannel('salon') || interaction.options.getString('id')) {
        const channel = await resolvePostChannel(interaction);
        if (!channel) return;
        cfg.channels = { ...cfg.channels, [cat]: channel.id };
        cfg.disabled = cfg.disabled.filter(c => c !== cat);
      }
      if (backToMain) { const { [cat]: _, ...rest } = cfg.channels; cfg.channels = rest; }
      if (active === false) cfg.disabled = [...new Set([...cfg.disabled, cat])];
      if (active === true) cfg.disabled = cfg.disabled.filter(c => c !== cat);
      save();
      return interaction.reply({ content: '✅ Réglage enregistré.', embeds: [summary(gid)], ...EPHEMERAL });
    }

    if (sub === 'ignorer') {
      const channel = interaction.options.getChannel('salon');
      const was = cfg.ignored.includes(channel.id);
      cfg.ignored = was ? cfg.ignored.filter(id => id !== channel.id) : [...cfg.ignored, channel.id];
      save();
      return interaction.reply({
        content: was ? `👀 ${channel} est de nouveau suivi (messages supprimés / modifiés).` : `🙈 Les messages supprimés / modifiés dans ${channel} ne sont plus enregistrés.`,
        ...EPHEMERAL,
      });
    }

    // 🔊 /logs vocal
    const user = interaction.options.getUser('membre');
    const vc = interaction.options.getChannel('salon');
    const hours = interaction.options.getInteger('heures') ?? 48;
    const since = Date.now() - hours * 3_600_000;
    if (!user && !vc) {
      // Sans option : qui est en vocal en ce moment
      const inVoice = interaction.guild.channels.cache
        .filter(c => c.isVoiceBased() && c.members.some(m => !m.user.bot))
        .map(c => `🔊 <#${c.id}> : ${[...c.members.filter(m => !m.user.bot).values()].map(m => `<@${m.id}>`).join(' ')}`);
      return interaction.reply({
        content: (inVoice.length ? `**En vocal maintenant :**\n${inVoice.join('\n')}` : 'Personne en vocal pour le moment.')
          + '\n-# Historique : `/logs vocal membre:` ou `/logs vocal salon:`',
        allowedMentions: { parse: [] },
        ...EPHEMERAL,
      });
    }
    const rows = voiceHistory(gid, { userId: user?.id, channelId: user ? null : vc.id, since, limit: 30 });
    const fmtRow = (r) => {
      const who = user ? `<#${r.channel_id}>` : `<@${r.user_id}>`;
      const len = r.end ? duration(r.end - r.start) : `en cours (${duration(Date.now() - r.start)})`;
      return `• ${who} — ${time(r.start, 'f')} · **${len}**`;
    };
    const total = rows.reduce((s, r) => s + ((r.end ?? Date.now()) - r.start), 0);
    const embed = new EmbedBuilder()
      .setColor(0x9b59b6)
      .setTitle(`🔊 Vocal — ${user ? user.username : `#${vc.name}`} (${hours} h)`)
      .setDescription(rows.length
        ? `${rows.map(fmtRow).join('\n')}\n\n⏱️ Total : **${duration(total)}**${rows.length === 30 ? ' *(30 derniers passages)*' : ''}`.slice(0, 4000)
        : '*Aucun passage en vocal sur cette période.*')
      .setFooter({ text: 'Enregistré depuis l\'installation des logs vocaux' });
    return interaction.reply({ embeds: [embed], allowedMentions: { parse: [] }, ...EPHEMERAL });
  },
};
