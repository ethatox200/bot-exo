import { SlashCommandBuilder, PermissionFlagsBits, ChannelType } from 'discord.js';
import { getSettings, setSetting } from '../db.js';
import { EPHEMERAL, resolvePostChannel, time } from '../utils.js';
import { DAYS, lastBoundary, nextBoundary } from '../weekly.js';

export default {
  data: new SlashCommandBuilder()
    .setName('config')
    .setDescription('Configuration du système de logs drogue')
    .addSubcommand(sc => sc
      .setName('salon')
      .setDescription('Définit le salon des logs du coffre')
      .addChannelOption(o => o.setName('salon').setDescription('Salon des logs')
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildVoice,
          ChannelType.PublicThread, ChannelType.PrivateThread, ChannelType.AnnouncementThread))
      .addStringOption(o => o.setName('id').setDescription('…ou l\'identifiant du salon (clic droit → Copier l\'identifiant)')))
    .addSubcommand(sc => sc
      .setName('seuils')
      .setDescription('Règle la détection des réappros')
      .addIntegerOption(o => o.setName('max_par_personne').setDescription('Ce qu\'une personne peut porter (ex: 70)').setMinValue(1))
      .addIntegerOption(o => o.setName('seuil_reappro').setDescription('Quantité à partir de laquelle c\'est une réappro (ex: 100)').setMinValue(1))
      .addIntegerOption(o => o.setName('seuil_global').setDescription('Total déposé par TOUT LE MONDE (même drogue, sans pause) = réappro (ex: 300, 0 = off)').setMinValue(0))
      .addIntegerOption(o => o.setName('fenetre_minutes').setDescription('Regroupe les dépôts faits à moins de X min (ex: 10)').setMinValue(1)))
    .addSubcommand(sc => sc
      .setName('salaire')
      .setDescription('Salaire par drogue vendue')
      .addIntegerOption(o => o.setName('montant').setDescription('En $ par drogue vendue (ex: 10)').setRequired(true).setMinValue(0)))
    .addSubcommand(sc => sc
      .setName('semaine')
      .setDescription('Clôture automatique de la semaine (bilan final + remise à zéro)')
      .addBooleanOption(o => o.setName('active').setDescription('Activer la clôture automatique'))
      .addIntegerOption(o => o.setName('jour').setDescription('Jour de clôture')
        .addChoices(...DAYS.map((name, value) => ({ name, value }))))
      .addIntegerOption(o => o.setName('heure').setDescription('Heure de clôture (0-23)').setMinValue(0).setMaxValue(23)))
    .addSubcommand(sc => sc
      .setName('role')
      .setDescription('Rôle qui a accès aux commandes du bot (seul ce rôle y a accès)')
      .addRoleOption(o => o.setName('role').setDescription('Rôle de gestion').setRequired(true)))
    .addSubcommand(sc => sc
      .setName('arrivee')
      .setDescription('Rôle donné automatiquement à chaque nouveau membre')
      .addRoleOption(o => o.setName('role').setDescription("Rôle d'arrivée (ex : Citoyen)"))
      .addBooleanOption(o => o.setName('desactiver').setDescription("Ne plus donner de rôle à l'arrivée")))
    .addSubcommand(sc => sc
      .setName('recap')
      .setDescription('Salon des récaps de fin de semaine (bilan final, classement, stock)')
      .addChannelOption(o => o.setName('salon').setDescription('Salon des récaps').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
      .addStringOption(o => o.setName('id').setDescription("…ou l'identifiant du salon")))
    .addSubcommand(sc => sc.setName('voir').setDescription('Affiche la configuration actuelle')),

  async execute(interaction) {
    const gid = interaction.guildId;
    const sub = interaction.options.getSubcommand();

    if (sub === 'salon') {
      const rawId = interaction.options.getString('id')?.replace(/\D/g, '');
      const channel = interaction.options.getChannel('salon')
        ?? (rawId ? await interaction.client.channels.fetch(rawId).catch(() => null) : null);
      if (!channel) {
        return interaction.reply({
          content: rawId
            ? `❌ Le bot ne trouve pas le salon \`${rawId}\`. Il n'y a probablement pas accès : donne au rôle **MBC** la permission **Voir le salon**, puis réessaie.`
            : '❌ Choisis un `salon` ou donne son `id`.',
          ...EPHEMERAL,
        });
      }
      if (channel.guildId !== gid || !channel.isTextBased()) {
        return interaction.reply({ content: '❌ Ce salon n\'est pas un salon texte de ce serveur.', ...EPHEMERAL });
      }
      setSetting(gid, 'log_channel', channel.id);
      const perms = channel.permissionsFor(interaction.guild.members.me);
      const missing = [
        [PermissionFlagsBits.ViewChannel, 'Voir le salon'],
        [PermissionFlagsBits.ReadMessageHistory, 'Voir les anciens messages'],
      ].filter(([flag]) => !perms?.has(flag)).map(([, label]) => `**${label}**`);
      if (missing.length) {
        return interaction.reply({
          content: `⚠️ Salon enregistré (${channel}), mais le bot n'y a pas accès.\nIl lui manque : ${missing.join(', ')}.\n→ Modifier le salon/la catégorie → Permissions → ajoute le rôle **MBC** et coche ces cases.`,
          ...EPHEMERAL,
        });
      }
      return interaction.reply({ content: `✅ Salon des logs : ${channel} (accès OK)\nUtilise \`/scan\` pour importer l'historique.`, ...EPHEMERAL });
    }

    if (sub === 'recap') {
      const channel = await resolvePostChannel(interaction);
      if (!channel) return;
      setSetting(gid, 'recap_channel', channel.id);
      return interaction.reply({ content: `✅ Les récaps de fin de semaine (bilan final, classement, stock) seront postés dans ${channel}.`, ...EPHEMERAL });
    }

    if (sub === 'arrivee') {
      const role = interaction.options.getRole('role');
      if (interaction.options.getBoolean('desactiver')) setSetting(gid, 'join_roles', []);
      else if (role) setSetting(gid, 'join_roles', [role.id]);
    }

    if (sub === 'role') {
      setSetting(gid, 'manager_role', interaction.options.getRole('role').id);
    }

    if (sub === 'semaine') {
      const cur = getSettings(gid).weekly;
      const next = {
        enabled: interaction.options.getBoolean('active') ?? cur.enabled,
        day: interaction.options.getInteger('jour') ?? cur.day,
        hour: interaction.options.getInteger('heure') ?? cur.hour,
      };
      setSetting(gid, 'weekly', next);
      // Pas de clôture rétroactive : on repart de la dernière échéance du nouveau planning.
      setSetting(gid, 'weekly_last_close', lastBoundary(next.day, next.hour));
    }

    if (sub === 'salaire') {
      setSetting(gid, 'salary_per_unit', interaction.options.getInteger('montant'));
    }

    if (sub === 'seuils') {
      const map = { max_par_personne: 'max_carry', seuil_reappro: 'restock_threshold', seuil_global: 'restock_global_threshold', fenetre_minutes: 'restock_window_min' };
      let changed = 0;
      for (const [opt, key] of Object.entries(map)) {
        const v = interaction.options.getInteger(opt);
        if (v !== null) { setSetting(gid, key, v); changed++; }
      }
      if (!changed) return interaction.reply({ content: 'Aucune valeur donnée.', ...EPHEMERAL });
    }

    const s = getSettings(gid);
    return interaction.reply({
      content: [
        '⚙️ **Configuration**',
        `• Salon des récaps de fin de semaine : ${s.recap_channel ? `<#${s.recap_channel}>` : 'salon du tableau'}`,
        `• Rôle d'arrivée : ${s.join_roles.length ? s.join_roles.map(r => `<@&${r}>`).join(' ') : 'aucun'}`,
        `• Rôle de gestion : ${s.manager_role ? `<@&${s.manager_role}>` : 'admins seulement'}`,
        `• Salon des logs : ${s.log_channel ? `<#${s.log_channel}>` : '❌ non défini (`/config salon`)'}`,
        `• Max par personne : **${s.max_carry}**`,
        `• Réappro : **${s.restock_threshold}** déposés par une personne, ou **${s.restock_global_threshold}** par tout le monde (même drogue, pauses < **${s.restock_window_min} min**)`,
        `• Salaire : **${s.salary_per_unit} $** par drogue vendue`,
        `• Clôture auto : ${s.weekly.enabled
          ? `chaque **${DAYS[s.weekly.day]} à ${s.weekly.hour}h** (prochaine : ${time(nextBoundary(s.weekly.day, s.weekly.hour))}) — bilan posté dans le salon du tableau`
          : '❌ désactivée'}`,
        `• Stock auto : ${s.stock_message ? `<#${s.stock_message.channelId}>` : 'dans le tableau (`/stock salon` pour un salon dédié)'}`,
        `• Tableau auto : ${s.dashboard ? `<#${s.dashboard.channelId}>` : '❌ aucun (`/tableau`)'}`,
        `• Drogues suivies : tous les items « … Pure » (pureté ignorée)`,
        `• Période en cours depuis : ${s.period_start ? time(s.period_start) : 'le début'}`,
      ].join('\n'),
      ...EPHEMERAL,
    });
  },
};
