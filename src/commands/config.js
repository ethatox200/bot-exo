import { SlashCommandBuilder, PermissionFlagsBits, ChannelType } from 'discord.js';
import { coffreChoices, coffreKey, db, findCoffre, getCoffres, getSettings, setSetting } from '../db.js';
import { classify, clearExtraDrugs, drugName, normalize } from '../parser.js';
import { scheduleDashboardUpdate } from '../dashboard.js';
import { EPHEMERAL, resolvePostChannel, time } from '../utils.js';
import { DAYS, lastBoundary, nextBoundary } from '../weekly.js';

/** Salon de logs donné par l'option `salon` ou par son identifiant (option `id`) : { channel } ou { error }. */
async function pickLogChannel(interaction) {
  const rawId = interaction.options.getString('id')?.replace(/\D/g, '');
  const channel = interaction.options.getChannel('salon')
    ?? (rawId ? await interaction.client.channels.fetch(rawId).catch(() => null) : null);
  if (!channel) {
    return {
      error: rawId
        ? `❌ Le bot ne trouve pas le salon \`${rawId}\`. Il n'y a probablement pas accès : donne au rôle **MBC** la permission **Voir le salon**, puis réessaie.`
        : '❌ Choisis un `salon` ou donne son `id`.',
    };
  }
  if (channel.guildId !== interaction.guildId || !channel.isTextBased()) return { error: '❌ Ce salon n\'est pas un salon texte de ce serveur.' };
  return { channel };
}

/** Permissions de lecture manquantes au bot dans un salon de logs. */
function missingReadPerms(interaction, channel) {
  const perms = channel.permissionsFor(interaction.guild.members.me);
  return [
    [PermissionFlagsBits.ViewChannel, 'Voir le salon'],
    [PermissionFlagsBits.ReadMessageHistory, 'Voir les anciens messages'],
  ].filter(([flag]) => !perms?.has(flag)).map(([, label]) => `**${label}**`);
}

/** Rôle donné par l'option `role` ou par son identifiant (option `id`). */
async function pickRole(interaction) {
  const role = interaction.options.getRole('role');
  if (role) return { role };
  const rawId = interaction.options.getString('id')?.replace(/\D/g, '');
  if (!rawId) return { role: null };
  const found = await interaction.guild.roles.fetch(rawId).catch(() => null);
  if (!found) return { error: `❌ Aucun rôle avec l'identifiant \`${rawId}\` sur ce serveur (clic droit sur le rôle → Copier l'identifiant du rôle).` };
  return { role: found };
}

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
      .addStringOption(o => o.setName('id').setDescription('…ou l\'identifiant du salon (clic droit → Copier l\'identifiant)'))
      .addStringOption(o => o.setName('nom').setDescription('Nom du coffre (si tu as plusieurs salons de logs, ex : Coffre labo)').setMaxLength(50)))
    .addSubcommand(sc => sc
      .setName('coffre-ajouter')
      .setDescription('📦 Ajoute un autre salon de logs (un autre coffre, avec son propre stock)')
      .addStringOption(o => o.setName('nom').setDescription('Nom du coffre (ex : Coffre 2, Labo, Entrepôt)').setRequired(true).setMaxLength(50))
      .addChannelOption(o => o.setName('salon').setDescription('Salon des logs de ce coffre')
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildVoice,
          ChannelType.PublicThread, ChannelType.PrivateThread, ChannelType.AnnouncementThread))
      .addStringOption(o => o.setName('id').setDescription('…ou l\'identifiant du salon (clic droit → Copier l\'identifiant)')))
    .addSubcommand(sc => sc
      .setName('coffre-retirer')
      .setDescription('📦 Le bot ne lit plus ce salon de logs (les ventes déjà comptées restent)')
      .addStringOption(o => o.setName('coffre').setDescription('Coffre à retirer').setRequired(true).setAutocomplete(true)))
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
      .addRoleOption(o => o.setName('role').setDescription('Rôle de gestion'))
      .addStringOption(o => o.setName('id').setDescription("…ou l'identifiant du rôle (si le rôle n'apparaît pas dans la liste)")))
    .addSubcommand(sc => sc
      .setName('arrivee')
      .setDescription('Rôle donné automatiquement à chaque nouveau membre')
      .addRoleOption(o => o.setName('role').setDescription("Rôle d'arrivée (ex : Citoyen)"))
      .addStringOption(o => o.setName('id').setDescription("…ou l'identifiant du rôle (si le rôle n'apparaît pas dans la liste)"))
      .addBooleanOption(o => o.setName('desactiver').setDescription("Ne plus donner de rôle à l'arrivée")))
    .addSubcommand(sc => sc
      .setName('recap')
      .setDescription('Salon des récaps de fin de semaine (bilan final, classement, stock)')
      .addChannelOption(o => o.setName('salon').setDescription('Salon des récaps').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
      .addStringOption(o => o.setName('id').setDescription("…ou l'identifiant du salon")))
    .addSubcommand(sc => sc
      .setName('argent-sale')
      .setDescription('Argent sale repris dans un coffre : après combien d\'heures, redéposé, il compte comme ramené')
      .addIntegerOption(o => o.setName('heures').setDescription('Ex : 2 (0 = jamais : l\'argent repris n\'est jamais compté)').setRequired(true).setMinValue(0).setMaxValue(168)))
    .addSubcommand(sc => sc
      .setName('drogue-ajouter')
      .setDescription('Compte un objet SANS « Pure » comme une drogue (ventes + salaires), ex : Pochon de weed')
      .addStringOption(o => o.setName('nom').setDescription('Nom exact de l\'objet dans les logs').setRequired(true).setAutocomplete(true).setMaxLength(80)))
    .addSubcommand(sc => sc
      .setName('drogue-retirer')
      .setDescription('Ne compte plus un objet ajouté avec /config drogue-ajouter')
      .addStringOption(o => o.setName('nom').setDescription('Objet à retirer').setRequired(true).setAutocomplete(true)))
    .addSubcommand(sc => sc.setName('voir').setDescription('Affiche la configuration actuelle')),

  async autocomplete(interaction) {
    const focused = interaction.options.getFocused(true);
    const sub = interaction.options.getSubcommand();
    if (focused.name === 'nom' && sub === 'drogue-retirer') {
      const q = normalize(focused.value);
      return interaction.respond((getSettings(interaction.guildId).extra_drugs ?? [])
        .filter(n => normalize(n).includes(q)).slice(0, 25).map(n => ({ name: n, value: n })));
    }
    if (focused.name === 'nom' && sub === 'drogue-ajouter') {
      // Objets vus dans les logs ces 30 derniers jours et pas encore comptés comme drogue
      const q = normalize(focused.value);
      const rows = db.prepare('SELECT DISTINCT item FROM events WHERE guild_id = ? AND ts >= ?').all(interaction.guildId, Date.now() - 30 * 86_400_000);
      const names = [...new Set(rows.map(r => drugName(r.item)))]
        .filter(n => !classify(n, interaction.guildId) && normalize(n).includes(q))
        .sort((a, b) => a.localeCompare(b, 'fr'));
      return interaction.respond(names.slice(0, 25).map(n => ({ name: n.slice(0, 100), value: n.slice(0, 100) })));
    }
    if (focused.name !== 'coffre') return interaction.respond([]);
    return interaction.respond(coffreChoices(interaction.guildId, focused.value, { extraOnly: true }));
  },

  async execute(interaction) {
    const gid = interaction.guildId;
    const sub = interaction.options.getSubcommand();

    // 📦 Autre coffre : un salon de logs en plus, avec son propre stock
    if (sub === 'coffre-ajouter') {
      const { channel, error } = await pickLogChannel(interaction);
      if (error) return interaction.reply({ content: error, ...EPHEMERAL });
      const name = interaction.options.getString('nom').trim();
      const s = getSettings(gid);
      if (!s.log_channel) {
        return interaction.reply({ content: '❌ Définis d\'abord le salon des logs principal avec `/config salon`, puis ajoute les autres coffres.', ...EPHEMERAL });
      }
      if (channel.id === s.log_channel) {
        setSetting(gid, 'log_channel_name', name);
        return interaction.reply({ content: `✅ ${channel} est déjà le coffre principal : il s'appelle maintenant **${name}**.`, ...EPHEMERAL });
      }
      const sameName = getCoffres(gid).find(c => c.id !== channel.id && c.name.toLowerCase() === name.toLowerCase());
      if (sameName) return interaction.reply({ content: `❌ Le coffre **${sameName.name}** (<#${sameName.id}>) porte déjà ce nom.`, ...EPHEMERAL });
      const extras = (s.extra_log_channels ?? []).filter(c => c.id !== channel.id);
      const renamed = extras.length !== (s.extra_log_channels ?? []).length;
      if (!renamed && extras.length >= 20) return interaction.reply({ content: '❌ 20 coffres en plus maximum.', ...EPHEMERAL });
      setSetting(gid, 'extra_log_channels', [...extras, { id: channel.id, name }]);
      const missing = missingReadPerms(interaction, channel);
      return interaction.reply({
        content: [
          renamed ? `✅ Coffre renommé : **${name}** (${channel}).` : `✅ Coffre **${name}** ajouté : le bot lit maintenant aussi ${channel}.`,
          missing.length ? `⚠️ Mais le bot n'y a pas accès. Il lui manque : ${missing.join(', ')}.\n→ Modifier le salon/la catégorie → Permissions → ajoute le rôle **MBC** et coche ces cases.` : '',
          '• Les ventes et les salaires comptent **tous** les salons de logs ensemble.',
          `• Ce coffre a son propre stock : \`/stock salon coffre:${name}\` pour l'afficher dans un salon.`,
          '• `/scan` pour importer l\'historique de ce salon.',
        ].filter(Boolean).join('\n'),
        ...EPHEMERAL,
      });
    }

    if (sub === 'coffre-retirer') {
      const coffre = findCoffre(gid, interaction.options.getString('coffre'));
      if (!coffre) return interaction.reply({ content: '❌ Coffre introuvable. Voir la liste : `/config voir`.', ...EPHEMERAL });
      if (coffre.main) return interaction.reply({ content: '❌ C\'est le coffre principal : change-le avec `/config salon`.', ...EPHEMERAL });
      setSetting(gid, 'extra_log_channels', (getSettings(gid).extra_log_channels ?? []).filter(c => c.id !== coffre.id));
      return interaction.reply({ content: `✅ Le bot ne lit plus <#${coffre.id}> (**${coffre.name}**). Les ventes déjà comptées restent.`, ...EPHEMERAL });
    }

    if (sub === 'salon') {
      const { channel, error } = await pickLogChannel(interaction);
      if (error) return interaction.reply({ content: error, ...EPHEMERAL });
      setSetting(gid, 'log_channel', channel.id);
      const name = interaction.options.getString('nom')?.trim();
      if (name) setSetting(gid, 'log_channel_name', name);
      // Le nouveau salon principal ne doit pas être aussi dans les autres coffres (il serait compté deux fois)
      const extras = getSettings(gid).extra_log_channels ?? [];
      if (extras.some(c => c.id === channel.id)) setSetting(gid, 'extra_log_channels', extras.filter(c => c.id !== channel.id));
      const missing = missingReadPerms(interaction, channel);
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

    let warning = '';
    if (sub === 'arrivee') {
      if (interaction.options.getBoolean('desactiver')) setSetting(gid, 'join_roles', []);
      else {
        const { role, error } = await pickRole(interaction);
        if (error) return interaction.reply({ content: error, ...EPHEMERAL });
        if (role) {
          if (role.managed) return interaction.reply({ content: `❌ ${role} est le rôle d'un bot / d'une intégration : il ne peut pas être donné.`, allowedMentions: { parse: [] }, ...EPHEMERAL });
          setSetting(gid, 'join_roles', [role.id]);
          // Le bot ne peut donner que les rôles placés EN DESSOUS de son propre rôle
          if (role.position >= interaction.guild.members.me.roles.highest.position) {
            warning = `⚠️ ${role} est **au-dessus** du rôle du bot : il ne pourra pas le donner. Paramètres du serveur → Rôles → monte le rôle du bot au-dessus de ${role}.\n\n`;
          }
        }
      }
    }

    if (sub === 'role') {
      const { role, error } = await pickRole(interaction);
      if (error || !role) return interaction.reply({ content: error ?? '❌ Choisis un `role` ou donne son `id`.', ...EPHEMERAL });
      setSetting(gid, 'manager_role', role.id);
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

    // ⏱️ Limite de temps sur l'argent sale repris dans un coffre
    if (sub === 'argent-sale') {
      const h = interaction.options.getInteger('heures');
      setSetting(gid, 'cash_hold_hours', h);
      scheduleDashboardUpdate(interaction.client, gid);
      return interaction.reply({
        content: h
          ? `✅ L'argent sale **repris dans un coffre** puis redéposé **moins de ${h} h après** n'est pas compté comme ramené.\nRedéposé **plus de ${h} h après**, il compte comme argent ramené.\n-# Recalculé tout de suite pour toute la semaine.`
          : '✅ L\'argent sale repris dans un coffre n\'est **jamais** compté comme ramené quand il est redéposé (même des jours après).',
        ...EPHEMERAL,
      });
    }

    // 🌿 Objets sans « Pure » comptés comme drogue
    if (sub === 'drogue-ajouter' || sub === 'drogue-retirer') {
      const nom = drugName(interaction.options.getString('nom').trim());
      const list = getSettings(gid).extra_drugs ?? [];
      const exists = list.find(n => normalize(n) === normalize(nom));
      if (sub === 'drogue-ajouter') {
        if (classify(nom) === 'drogue') return interaction.reply({ content: `ℹ️ **${nom}** contient « Pure » : c'est déjà compté comme drogue.`, ...EPHEMERAL });
        if (classify(nom) === 'argent') return interaction.reply({ content: '❌ L\'argent sale ne peut pas être une drogue.', ...EPHEMERAL });
        if (exists) return interaction.reply({ content: `ℹ️ **${exists}** est déjà compté comme drogue.`, ...EPHEMERAL });
        if (list.length >= 30) return interaction.reply({ content: '❌ 30 objets maximum.', ...EPHEMERAL });
        setSetting(gid, 'extra_drugs', [...list, nom]);
      } else {
        if (!exists) return interaction.reply({ content: `❌ **${nom}** n'est pas dans la liste.`, ...EPHEMERAL });
        setSetting(gid, 'extra_drugs', list.filter(n => n !== exists));
      }
      clearExtraDrugs(gid);
      scheduleDashboardUpdate(interaction.client, gid);
      const now = getSettings(gid).extra_drugs;
      return interaction.reply({
        content: (sub === 'drogue-ajouter'
          ? `✅ **${nom}** est maintenant compté comme une drogue : retraits = pris pour vendre, dépôts = invendus, salaire par unité vendue.\n-# Recalculé tout de suite pour toute la semaine. Pense à donner son prix avec \`/prix\` si tu veux la vérification de l'argent.`
          : `✅ **${exists}** n'est plus compté comme drogue.`)
          + `\n\n🌿 Drogues sans « Pure » : ${now.length ? now.map(n => `**${n}**`).join(', ') : 'aucune'}`,
        ...EPHEMERAL,
      });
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
      content: warning + [
        '⚙️ **Configuration**',
        `• Salon des récaps de fin de semaine : ${s.recap_channel ? `<#${s.recap_channel}>` : 'salon du tableau'}`,
        `• Rôle d'arrivée : ${s.join_roles.length ? s.join_roles.map(r => `<@&${r}>`).join(' ') : 'aucun'}`,
        `• Rôle de gestion : ${s.manager_role ? `<@&${s.manager_role}>` : 'admins seulement'}`,
        `• Salon des logs : ${s.log_channel ? `<#${s.log_channel}>` : '❌ non défini (`/config salon`)'}`,
        ...(getCoffres(gid).length > 1 ? [
          `• 📦 **${getCoffres(gid).length} coffres** (ventes et salaires : tous ensemble · stock : chacun le sien) :`,
          ...getCoffres(gid).map(c => `  ↳ **${c.name}** : <#${c.id}> · stock : ${s[coffreKey('stock_message', c)] ? `<#${s[coffreKey('stock_message', c)].channelId}>` : '`/stock salon`'}`),
        ] : []),
        `• Max par personne : **${s.max_carry}**`,
        `• Réappro : **${s.restock_threshold}** déposés par une personne, ou **${s.restock_global_threshold}** par tout le monde (même drogue, pauses < **${s.restock_window_min} min**)`,
        `• Salaire : **${s.salary_per_unit} $** par drogue vendue`,
        `• Clôture auto : ${s.weekly.enabled
          ? `chaque **${DAYS[s.weekly.day]} à ${s.weekly.hour}h** (prochaine : ${time(nextBoundary(s.weekly.day, s.weekly.hour))}) — bilan posté dans le salon du tableau`
          : '❌ désactivée'}`,
        `• Stock auto : ${s.stock_message ? `<#${s.stock_message.channelId}>` : 'dans le tableau (`/stock salon` pour un salon dédié)'}`,
        `• Tableau auto : ${s.dashboard ? `<#${s.dashboard.channelId}>` : '❌ aucun (`/tableau`)'}`,
        `• Drogues suivies : tous les items « … Pure » (pureté ignorée)${s.extra_drugs?.length ? ` + ${s.extra_drugs.map(n => `**${n}**`).join(', ')}` : ''}`,
        `• Argent sale repris dans un coffre puis redéposé : ${s.cash_hold_hours ? `pas compté s'il est redéposé dans les **${s.cash_hold_hours} h**, compté ensuite` : 'jamais compté comme ramené'} (\`/config argent-sale\`)`,
        `• Période en cours depuis : ${s.period_start ? time(s.period_start) : 'le début'}`,
      ].join('\n'),
      ...EPHEMERAL,
    });
  },
};
