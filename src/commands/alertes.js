import { SlashCommandBuilder } from 'discord.js';
import { getLinks, getSettings, setSetting } from '../db.js';
import { playerLabel } from '../report.js';
import { ALERT_DEFAULTS, getAlertConfig, testPlayer, suspiciousEmbed, findInactive } from '../alerts.js';
import { computeStock } from '../stock.js';
import { EPHEMERAL, fmt, resolvePostChannel, time } from '../utils.js';
import { TEXT_CHANNELS } from './tableau.js';

function describe(a) {
  if (!a) return '🔕 Alertes **désactivées**. Active-les avec `/alertes salon`.';
  const perDrug = Object.entries(a.low_stock).map(([d, v]) => `\`${d}\` ${v ? `< ${fmt(v)}` : 'désactivé'}`).join(', ');
  return [
    `🔔 **Alertes** dans <#${a.channelId}>${a.ping_role ? ` · mentionne <@&${a.ping_role}>` : ''}`,
    `• 🚨 Gros retrait : ${a.big_withdrawal ? `≥ **${fmt(a.big_withdrawal)}**` : 'désactivé'}`,
    `• 📉 Stock bas : ${a.low_stock_default != null ? `< **${fmt(a.low_stock_default)}** par drogue` : 'désactivé par défaut'}${perDrug ? ` · spécifiques : ${perDrug}` : ''}`,
    `• ⏰ Argent pas ramené : ${a.money_hours ? `après **${a.money_hours} h**` : 'désactivé'}`,
    `• 💸 Argent sale sorti d'un coffre et pas redéposé : ${a.cash_hours ? `après **${a.cash_hours} h**${a.cash_min ? ` (à partir de **${fmt(a.cash_min)} $**)` : ''}` : 'désactivé (`/alertes argent-coffre`)'}`,
    `• 🧰 Matériel de braquage bas : ${a.heist_low_default ? `< **${a.heist_low_default}** par outil` : 'désactivé'}`,
    `• 😴 Inactivité : ${a.inactivity_days ? `aucun mouvement au coffre depuis **${a.inactivity_days} jours** (sans absence déclarée)` : 'désactivé'}`,
  ].join('\n');
}

export default {
  data: new SlashCommandBuilder()
    .setName('alertes')
    .setDescription('Alertes automatiques (stock bas, gros retrait, argent pas ramené, inactivité)')
    .addSubcommand(sc => sc
      .setName('salon')
      .setDescription('Active les alertes dans un salon')
      .addChannelOption(o => o.setName('salon').setDescription('Salon des alertes').addChannelTypes(...TEXT_CHANNELS))
      .addStringOption(o => o.setName('id').setDescription('…ou l\'identifiant du salon')))
    .addSubcommand(sc => sc
      .setName('stock-bas')
      .setDescription('Seuil d\'alerte de stock bas (pour toutes les drogues ou une seule)')
      .addIntegerOption(o => o.setName('seuil').setDescription('Alerte quand le stock passe sous ce nombre (0 = désactivé)').setRequired(true).setMinValue(0))
      .addStringOption(o => o.setName('drogue').setDescription('Une drogue ou un matériel précis (sinon : toutes les drogues)').setAutocomplete(true)))
    .addSubcommand(sc => sc
      .setName('materiel-bas')
      .setDescription('Seuil d\'alerte pour le matériel de braquage (disqueuse, crochetage…)')
      .addIntegerOption(o => o.setName('seuil').setDescription('Alerte sous ce nombre, ex : 2 (0 = désactivé)').setRequired(true).setMinValue(0)))
    .addSubcommand(sc => sc
      .setName('gros-retrait')
      .setDescription('Quantité à partir de laquelle un retrait déclenche une alerte')
      .addIntegerOption(o => o.setName('seuil').setDescription('Ex : 100 (0 = désactivé)').setRequired(true).setMinValue(0)))
    .addSubcommand(sc => sc
      .setName('argent')
      .setDescription('Alerte si quelqu\'un prend de la drogue et ne ramène pas d\'argent sale après X heures')
      .addIntegerOption(o => o.setName('heures').setDescription('Ex : 24 (0 = désactivé)').setRequired(true).setMinValue(0).setMaxValue(168)))
    .addSubcommand(sc => sc
      .setName('argent-coffre')
      .setDescription('Alerte si quelqu\'un sort de l\'argent sale d\'un coffre et ne le redépose dans aucun coffre après X h')
      .addIntegerOption(o => o.setName('heures').setDescription('Ex : 6 (0 = désactivé)').setRequired(true).setMinValue(0).setMaxValue(168))
      .addIntegerOption(o => o.setName('minimum').setDescription('Seulement à partir de ce montant, ex : 10000 (défaut : tout montant)').setMinValue(0)))
    .addSubcommand(sc => sc
      .setName('inactivite')
      .setDescription('Alerte si un membre ne fait aucun mouvement au coffre pendant X jours (sans absence)')
      .addIntegerOption(o => o.setName('jours').setDescription('Ex : 4 (0 = désactivé)').setRequired(true).setMinValue(0).setMaxValue(30)))
    .addSubcommand(sc => sc
      .setName('inactifs')
      .setDescription('Liste des membres inactifs en ce moment')
      .addIntegerOption(o => o.setName('jours').setDescription('Depuis combien de jours (défaut : le réglage des alertes)').setMinValue(1).setMaxValue(30)))
    .addSubcommand(sc => sc.setName('mention').setDescription('Rôle mentionné à chaque alerte (vide = aucun)')
      .addRoleOption(o => o.setName('role').setDescription('Rôle à mentionner')))
    .addSubcommand(sc => sc.setName('test').setDescription('Envoie une fausse alerte « argent suspect » pour tester'))
    .addSubcommand(sc => sc.setName('voir').setDescription('Affiche la configuration des alertes'))
    .addSubcommand(sc => sc.setName('desactiver').setDescription('Coupe toutes les alertes')),

  async autocomplete(interaction) {
    const q = interaction.options.getFocused().toLowerCase();
    const st = computeStock(interaction.guildId);
    const names = [...st.drugs.map(d => d.name), ...st.heistAll.map(h => h.name)].filter(n => n.toLowerCase().includes(q));
    await interaction.respond(names.slice(0, 25).map(n => ({ name: n, value: n })));
  },

  async execute(interaction) {
    const gid = interaction.guildId;
    const sub = interaction.options.getSubcommand();
    const current = getSettings(gid).alerts;

    if (sub === 'voir') return interaction.reply({ content: describe(getAlertConfig(gid)), ...EPHEMERAL });

    if (sub === 'inactifs') {
      const days = interaction.options.getInteger('jours') ?? getAlertConfig(gid)?.inactivity_days ?? ALERT_DEFAULTS.inactivity_days;
      const links = getLinks(gid);
      const list = findInactive(gid, days);
      return interaction.reply({
        content: list.length
          ? `😴 **Inactifs depuis ${days} jours ou plus** (sans absence déclarée) — ${list.length}\n${list.map(p =>
            `• ${playerLabel(p.player, links)} — dernier mouvement ${time(p.ts, 'R')}${p.linked ? '' : ' *(non lié)*'}`).join('\n')}`.slice(0, 2000)
          : `✅ Personne n'est inactif depuis ${days} jours.`,
        allowedMentions: { parse: [] },
        ...EPHEMERAL,
      });
    }

    if (sub === 'test') {
      const a = getAlertConfig(gid);
      const channel = a && await interaction.client.channels.fetch(a.channelId).catch(() => null);
      if (!channel) return interaction.reply({ content: "❌ Aucun salon d'alertes. Utilise d'abord `/alertes salon`.", ...EPHEMERAL });
      await channel.send({
        content: a.ping_role ? `<@&${a.ping_role}>` : undefined,
        embeds: [suspiciousEmbed(testPlayer(), getSettings(gid).money_check_percent, { test: true }).setTimestamp()],
        allowedMentions: { roles: a.ping_role ? [a.ping_role] : [] },
      });
      return interaction.reply({ content: `✅ Alerte de test envoyée dans ${channel}.`, ...EPHEMERAL });
    }

    if (sub === 'desactiver') {
      setSetting(gid, 'alerts', null);
      return interaction.reply({ content: '🔕 Alertes désactivées.', ...EPHEMERAL });
    }

    if (sub === 'salon') {
      const channel = await resolvePostChannel(interaction);
      if (!channel) return;
      setSetting(gid, 'alerts', { ...ALERT_DEFAULTS, ...current, channelId: channel.id, since: current?.since ?? Date.now() });
      return interaction.reply({ content: `✅ Alertes activées.\n\n${describe(getAlertConfig(gid))}`, ...EPHEMERAL });
    }

    if (!current) return interaction.reply({ content: '❌ Active d\'abord les alertes avec `/alertes salon`.', ...EPHEMERAL });
    const a = { ...ALERT_DEFAULTS, ...current };

    if (sub === 'stock-bas') {
      const seuil = interaction.options.getInteger('seuil') || null;
      const drogue = interaction.options.getString('drogue');
      if (drogue) {
        a.low_stock = { ...a.low_stock };
        if (seuil) a.low_stock[drogue] = seuil;
        else a.low_stock[drogue] = 0; // 0 = jamais d'alerte pour cette drogue
      } else {
        a.low_stock_default = seuil;
      }
      // On réévalue tout au prochain log
      setSetting(gid, 'alerts_low_state', {});
    }
    if (sub === 'gros-retrait') a.big_withdrawal = interaction.options.getInteger('seuil') || null;
    if (sub === 'materiel-bas') {
      a.heist_low_default = interaction.options.getInteger('seuil');
      setSetting(gid, 'alerts_low_state', {}); // on réévalue tout au prochain mouvement
    }
    if (sub === 'argent') a.money_hours = interaction.options.getInteger('heures');
    if (sub === 'inactivite') a.inactivity_days = interaction.options.getInteger('jours');
    if (sub === 'argent-coffre') {
      a.cash_hours = interaction.options.getInteger('heures');
      a.cash_min = interaction.options.getInteger('minimum') ?? a.cash_min ?? 0;
      // Pas d'alertes sur les retraits faits avant l'activation
      if (a.cash_hours && !current.cash_hours) a.cash_since = Date.now();
    }
    if (sub === 'mention') a.ping_role = interaction.options.getRole('role')?.id ?? null;

    setSetting(gid, 'alerts', a);
    return interaction.reply({ content: `✅ Modifié.\n\n${describe(a)}`, ...EPHEMERAL });
  },
};
