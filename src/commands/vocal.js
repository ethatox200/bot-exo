import { SlashCommandBuilder, ChannelType, PermissionFlagsBits as P } from 'discord.js';
import { getSettings, setSetting } from '../db.js';
import { EPHEMERAL } from '../utils.js';

function describe(v) {
  if (!v?.hubId) return '🔇 Salons vocaux automatiques **désactivés**. Utilise `/vocal installer`.';
  return [
    '🔊 **Salons vocaux automatiques**',
    `• Salon à rejoindre : <#${v.hubId}>`,
    `• Catégorie des salons créés : ${v.categoryId ? `<#${v.categoryId}>` : 'la même que le salon à rejoindre'}`,
    `• Nom : \`${v.nameTemplate ?? '🔊・{pseudo}'}\` · Limite par défaut : ${v.defaultLimit ? `${v.defaultLimit} places` : 'aucune'}`,
  ].join('\n');
}

export default {
  data: new SlashCommandBuilder()
    .setName('vocal')
    .setDescription('Salons vocaux temporaires (rejoindre pour créer)')
    .addSubcommand(sc => sc
      .setName('installer')
      .setDescription('Crée le salon « ➕ Créer ton salon » dans une catégorie')
      .addChannelOption(o => o.setName('categorie').setDescription('Catégorie où mettre le salon et les vocaux créés').addChannelTypes(ChannelType.GuildCategory).setRequired(true))
      .addStringOption(o => o.setName('nom').setDescription('Nom du salon à rejoindre (défaut : ➕ Créer ton salon)').setMaxLength(90)))
    .addSubcommand(sc => sc
      .setName('config')
      .setDescription('Utiliser un salon vocal existant comme « salon à rejoindre », et options')
      .addChannelOption(o => o.setName('salon').setDescription('Salon vocal à rejoindre pour créer').addChannelTypes(ChannelType.GuildVoice))
      .addChannelOption(o => o.setName('categorie').setDescription('Catégorie des salons créés (défaut : celle du salon à rejoindre)').addChannelTypes(ChannelType.GuildCategory))
      .addStringOption(o => o.setName('nom').setDescription('Nom des salons créés, {pseudo} = pseudo du créateur (ex : 🔊・{pseudo})').setMaxLength(80))
      .addIntegerOption(o => o.setName('limite').setDescription('Places par défaut (0 = illimité)').setMinValue(0).setMaxValue(99)))
    .addSubcommand(sc => sc.setName('desactiver').setDescription('Désactive la création de salons vocaux'))
    .addSubcommand(sc => sc.setName('voir').setDescription('Affiche la configuration')),

  async execute(interaction) {
    const gid = interaction.guildId;
    const sub = interaction.options.getSubcommand();
    const v = { ...getSettings(gid).voice };

    if (sub === 'installer') {
      const category = interaction.options.getChannel('categorie');
      const perms = category.permissionsFor(interaction.guild.members.me);
      if (!perms?.has([P.ViewChannel, P.ManageChannels, P.ManageRoles, P.MoveMembers])) {
        return interaction.reply({ content: `⚠️ Il manque des permissions au bot dans **${category.name}** : Gérer les salons, Gérer les permissions, Déplacer des membres.`, ...EPHEMERAL });
      }
      const hub = await interaction.guild.channels.create({
        name: interaction.options.getString('nom') ?? '➕ Créer ton salon',
        type: ChannelType.GuildVoice,
        parent: category.id,
        reason: 'Salon « rejoindre pour créer »',
      });
      await hub.lockPermissions().catch(() => {}); // mêmes accès que la catégorie
      Object.assign(v, { hubId: hub.id, categoryId: category.id });
    }

    if (sub === 'config') {
      const hub = interaction.options.getChannel('salon');
      const category = interaction.options.getChannel('categorie');
      const name = interaction.options.getString('nom');
      const limit = interaction.options.getInteger('limite');
      if (hub) v.hubId = hub.id;
      if (category) v.categoryId = category.id;
      if (name) v.nameTemplate = name.includes('{pseudo}') ? name : `${name} {pseudo}`;
      if (limit !== null) v.defaultLimit = limit;
    }

    if (sub === 'desactiver') {
      setSetting(gid, 'voice', null);
      return interaction.reply({ content: '🔇 Création de salons vocaux désactivée. (Le salon « Créer ton salon » n\'est pas supprimé.)', ...EPHEMERAL });
    }

    if (sub !== 'voir') setSetting(gid, 'voice', v);
    return interaction.reply({
      content: describe(sub === 'voir' ? getSettings(gid).voice : v)
        + (sub === 'installer' ? '\n\n✅ Rejoins le salon pour tester ! Les salons créés ont les mêmes accès que la catégorie.' : ''),
      ...EPHEMERAL,
    });
  },
};
