import { SlashCommandBuilder, ChannelType } from 'discord.js';
import { getSettings, setSetting } from '../db.js';
import { AUTOMOD_DEFAULTS, getAutomod } from '../moderation.js';
import { EPHEMERAL, resolvePostChannel } from '../utils.js';
import { TEXT_CHANNELS } from './tableau.js';

const FILTERS = {
  insultes: ['insults', '🤬 Insultes'],
  invitations: ['invites', '🔗 Invitations Discord'],
  liens: ['links', '🌐 Tous les liens'],
  spam: ['spam', '📢 Spam'],
  mentions: ['mentions', '👥 Mentions de masse'],
};

function describe(cfg, s) {
  const on = (v) => (v ? '✅' : '❌');
  return [
    `🛡️ **Modération automatique** : ${cfg.enabled ? '✅ activée' : '❌ désactivée'}`,
    ...Object.values(FILTERS).map(([key, label]) => `• ${on(cfg[key])} ${label}`),
    `• 📝 ${cfg.words.length} mots interdits (\`/automod mots liste\`)`,
    `• 📈 Escalade : ${cfg.escalation.map(e => `${e.warns} avert. → mute ${e.minutes >= 1440 ? `${e.minutes / 1440} j` : `${e.minutes / 60} h`}`).join(' · ')} (sur 7 jours)`,
    `• 👮 Modérateurs : ${s.mod_roles?.length ? s.mod_roles.map(r => `<@&${r}>`).join(' ') : '*rôle de gestion seulement*'}`,
    `• 🙈 Rôles ignorés : ${cfg.exemptRoles.length ? cfg.exemptRoles.map(r => `<@&${r}>`).join(' ') : '*aucun*'} · Salons ignorés : ${cfg.exemptChannels.length ? cfg.exemptChannels.map(c => `<#${c}>`).join(' ') : '*aucun*'}`,
    `• 📜 Logs : ${cfg.logChannelId ? `<#${cfg.logChannelId}>` : s.audit_channel ? `<#${s.audit_channel}> (journal)` : '❌ aucun salon'}`,
    '-# Le staff, les admins, les bots et les logs du coffre ne sont jamais filtrés.',
  ].join('\n');
}

export default {
  data: new SlashCommandBuilder()
    .setName('automod')
    .setDescription('Modération automatique')
    .addSubcommand(sc => sc.setName('voir').setDescription('Affiche la configuration'))
    .addSubcommand(sc => sc.setName('activer').setDescription('Active ou désactive toute la modération automatique')
      .addBooleanOption(o => o.setName('etat').setDescription('Activée ?').setRequired(true)))
    .addSubcommand(sc => sc.setName('filtre').setDescription('Active ou désactive un filtre')
      .addStringOption(o => o.setName('filtre').setDescription('Filtre').setRequired(true)
        .addChoices(...Object.entries(FILTERS).map(([value, [, name]]) => ({ name, value }))))
      .addBooleanOption(o => o.setName('etat').setDescription('Activé ?').setRequired(true)))
    .addSubcommandGroup(g => g.setName('mots').setDescription('Liste des mots interdits')
      .addSubcommand(sc => sc.setName('ajouter').setDescription('Ajoute un mot ou une expression')
        .addStringOption(o => o.setName('mot').setDescription('Mot ou expression').setRequired(true).setMaxLength(60)))
      .addSubcommand(sc => sc.setName('retirer').setDescription('Retire un mot')
        .addStringOption(o => o.setName('mot').setDescription('Mot').setRequired(true)))
      .addSubcommand(sc => sc.setName('liste').setDescription('Affiche les mots interdits'))
      .addSubcommand(sc => sc.setName('reinitialiser').setDescription('Remet la liste par défaut')))
    .addSubcommand(sc => sc.setName('ignorer').setDescription('Ignore (ou ne plus ignorer) un rôle ou un salon')
      .addRoleOption(o => o.setName('role').setDescription('Rôle à ignorer'))
      .addChannelOption(o => o.setName('salon').setDescription('Salon ou catégorie à ignorer').addChannelTypes(...TEXT_CHANNELS, ChannelType.GuildCategory)))
    .addSubcommand(sc => sc.setName('moderateurs').setDescription('Rôles qui peuvent utiliser /mod et /automod')
      .addRoleOption(o => o.setName('role').setDescription('Rôle 1').setRequired(true))
      .addRoleOption(o => o.setName('role2').setDescription('Rôle 2'))
      .addRoleOption(o => o.setName('role3').setDescription('Rôle 3')))
    .addSubcommand(sc => sc.setName('logs').setDescription('Salon des logs de modération (défaut : journal des actions)')
      .addChannelOption(o => o.setName('salon').setDescription('Salon').addChannelTypes(...TEXT_CHANNELS))
      .addStringOption(o => o.setName('id').setDescription('…ou l\'identifiant du salon'))),

  async execute(interaction) {
    const gid = interaction.guildId;
    const group = interaction.options.getSubcommandGroup(false);
    const sub = interaction.options.getSubcommand();
    const cfg = { ...(getSettings(gid).automod ?? {}) };
    const full = () => ({ ...AUTOMOD_DEFAULTS, ...cfg });

    if (group === 'mots') {
      const words = [...full().words];
      if (sub === 'liste') {
        return interaction.reply({ content: `📝 **Mots interdits (${words.length})** :\n||${words.join(', ')}||`.slice(0, 2000), ...EPHEMERAL });
      }
      if (sub === 'reinitialiser') cfg.words = AUTOMOD_DEFAULTS.words;
      const mot = interaction.options.getString('mot')?.trim().toLowerCase();
      if (sub === 'ajouter') cfg.words = [...new Set([...words, mot])];
      if (sub === 'retirer') {
        cfg.words = words.filter(w => w !== mot);
        if (cfg.words.length === words.length) return interaction.reply({ content: `❌ « ${mot} » n'est pas dans la liste.`, ...EPHEMERAL });
      }
      setSetting(gid, 'automod', cfg);
      return interaction.reply({ content: `✅ Liste mise à jour (${cfg.words.length} mots).`, ...EPHEMERAL });
    }

    if (sub === 'activer') cfg.enabled = interaction.options.getBoolean('etat');
    if (sub === 'filtre') cfg[FILTERS[interaction.options.getString('filtre')][0]] = interaction.options.getBoolean('etat');
    if (sub === 'logs') {
      const ch = await resolvePostChannel(interaction); // salon OU id
      if (!ch) return;
      cfg.logChannelId = ch.id;
    }
    if (sub === 'ignorer') {
      const toggle = (list, id) => (list.includes(id) ? list.filter(x => x !== id) : [...list, id]);
      const role = interaction.options.getRole('role');
      const channel = interaction.options.getChannel('salon');
      if (!role && !channel) return interaction.reply({ content: '❌ Choisis un rôle ou un salon.', ...EPHEMERAL });
      if (role) cfg.exemptRoles = toggle(full().exemptRoles, role.id);
      if (channel) cfg.exemptChannels = toggle(full().exemptChannels, channel.id);
    }
    if (sub === 'moderateurs') {
      setSetting(gid, 'mod_roles', [...new Set(['role', 'role2', 'role3'].map(n => interaction.options.getRole(n)).filter(Boolean).map(r => r.id))]);
    }
    if (sub !== 'voir') setSetting(gid, 'automod', cfg);
    return interaction.reply({ content: describe(getAutomod(gid), getSettings(gid)), allowedMentions: { parse: [] }, ...EPHEMERAL });
  },
};
