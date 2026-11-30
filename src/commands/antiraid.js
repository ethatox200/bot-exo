import { SlashCommandBuilder } from 'discord.js';
import { getSettings, setSetting } from '../db.js';
import { endRaid, getAntiraid, raidStatus } from '../antiraid.js';
import { EPHEMERAL, time } from '../utils.js';

const ACTIONS = [
  { name: '🔔 Alerte seulement', value: 'alerte' },
  { name: '🔇 Mute 1 h', value: 'mute' },
  { name: '👢 Expulser', value: 'expulser' },
];
const label = (v) => ACTIONS.find(a => a.value === v)?.name ?? v;

function describe(c) {
  return [
    `🛡️ **Anti-raid** : ${c.enabled ? '✅ activé' : '❌ désactivé'}`,
    `• 🚨 Raid = **${c.joins} arrivées** en moins de **${c.seconds} s** → ${label(c.action)} (pendant ${c.raid_minutes} min)`,
    `• 🆕 Compte de moins de **${c.new_account_days} jours** → ${c.new_account_days ? label(c.new_account_action) : 'désactivé'}`,
    '-# Les alertes vont dans les logs de modération (sinon le journal, sinon les alertes) et mentionnent les modérateurs.',
  ].join('\n');
}

export default {
  data: new SlashCommandBuilder()
    .setName('antiraid')
    .setDescription('Protection contre les raids')
    .addSubcommand(sc => sc.setName('voir').setDescription('Configuration'))
    .addSubcommand(sc => sc.setName('activer').setDescription('Active / désactive l\'anti-raid')
      .addBooleanOption(o => o.setName('etat').setDescription('Activé ?').setRequired(true)))
    .addSubcommand(sc => sc.setName('seuil').setDescription('Combien d\'arrivées en combien de temps = raid')
      .addIntegerOption(o => o.setName('arrivees').setDescription('Ex : 5').setRequired(true).setMinValue(2).setMaxValue(50))
      .addIntegerOption(o => o.setName('secondes').setDescription('Ex : 30').setRequired(true).setMinValue(5).setMaxValue(600)))
    .addSubcommand(sc => sc.setName('action').setDescription('Que faire des comptes qui arrivent pendant un raid')
      .addStringOption(o => o.setName('action').setDescription('Action').setRequired(true).addChoices(...ACTIONS)))
    .addSubcommand(sc => sc.setName('compte-recent').setDescription('Comptes Discord trop récents')
      .addIntegerOption(o => o.setName('jours').setDescription('Âge minimum du compte en jours (0 = désactivé)').setRequired(true).setMinValue(0).setMaxValue(60))
      .addStringOption(o => o.setName('action').setDescription('Action').addChoices(...ACTIONS)))
    .addSubcommand(sc => sc.setName('statut').setDescription('Raid en cours ?'))
    .addSubcommand(sc => sc.setName('fin').setDescription('Arrête le mode raid (fausse alerte ou raid terminé)')),

  async execute(interaction) {
    const gid = interaction.guildId;
    const sub = interaction.options.getSubcommand();
    const c = { ...(getSettings(gid).antiraid ?? {}) };

    if (sub === 'statut') {
      const st = raidStatus(gid);
      return interaction.reply({
        content: st.active
          ? `🚨 **Raid en cours** jusqu'à ${time(st.until, 't')} — ${st.joiners.length} compte(s) :\n${st.joiners.map(id => `<@${id}>`).join(' ')}`.slice(0, 2000)
          : '✅ Aucun raid en cours.',
        allowedMentions: { parse: [] },
        ...EPHEMERAL,
      });
    }
    if (sub === 'fin') {
      endRaid(gid);
      return interaction.reply({ content: '✅ Mode raid arrêté.', ...EPHEMERAL });
    }

    if (sub === 'activer') c.enabled = interaction.options.getBoolean('etat');
    if (sub === 'seuil') {
      c.joins = interaction.options.getInteger('arrivees');
      c.seconds = interaction.options.getInteger('secondes');
    }
    if (sub === 'action') c.action = interaction.options.getString('action');
    if (sub === 'compte-recent') {
      c.new_account_days = interaction.options.getInteger('jours');
      const action = interaction.options.getString('action');
      if (action) c.new_account_action = action;
    }
    if (sub !== 'voir') setSetting(gid, 'antiraid', c);
    return interaction.reply({ content: describe(getAntiraid(gid)), ...EPHEMERAL });
  },
};
