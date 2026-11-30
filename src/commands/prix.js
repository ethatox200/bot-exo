import { SlashCommandBuilder } from 'discord.js';
import { setSetting } from '../db.js';
import { getPrices, priceKey } from '../prices.js';
import { EPHEMERAL, fmt } from '../utils.js';

function describe(prices) {
  return '💲 **Prix de revente aux PNJ** (par unité)\n' + Object.entries(prices).map(([name, entry]) => {
    const parts = Object.entries(entry).map(([pur, [min, max]]) =>
      `${pur === 'any' ? 'toutes puretés' : `${pur}%`} : ${fmt(min)}–${fmt(max)} $`);
    return `🌿 **${name}** — ${parts.join(' · ')}`;
  }).join('\n');
}

export default {
  data: new SlashCommandBuilder()
    .setName('prix')
    .setDescription('Prix de revente des drogues (sert à vérifier l\'argent ramené)')
    .addSubcommand(sc => sc.setName('voir').setDescription('Affiche les prix'))
    .addSubcommand(sc => sc
      .setName('definir')
      .setDescription('Définit le prix d\'une drogue')
      .addStringOption(o => o.setName('drogue').setDescription('Nom tel que dans les logs, ex : Weed Pure').setRequired(true).setAutocomplete(true))
      .addIntegerOption(o => o.setName('min').setDescription('Prix minimum par unité').setRequired(true).setMinValue(0))
      .addIntegerOption(o => o.setName('max').setDescription('Prix maximum par unité').setRequired(true).setMinValue(0))
      .addIntegerOption(o => o.setName('purete').setDescription('Pureté concernée (vide = toutes)')
        .addChoices(...[50, 70, 90, 99].map(v => ({ name: `${v}%`, value: v })))))
    .addSubcommand(sc => sc
      .setName('tolerance')
      .setDescription('Seuil de suspicion : ⚠️ si l\'argent ramené est sous X % du minimum possible')
      .addIntegerOption(o => o.setName('pourcentage').setDescription('Ex : 50 (0 = désactiver la vérification)').setRequired(true).setMinValue(0).setMaxValue(100)))
    .addSubcommand(sc => sc
      .setName('supprimer')
      .setDescription('Supprime le prix d\'une drogue')
      .addStringOption(o => o.setName('drogue').setDescription('Drogue').setRequired(true).setAutocomplete(true))),

  async autocomplete(interaction) {
    const q = interaction.options.getFocused().toLowerCase();
    const names = Object.keys(getPrices(interaction.guildId)).filter(n => n.toLowerCase().includes(q));
    await interaction.respond(names.slice(0, 25).map(n => ({ name: n, value: n })));
  },

  async execute(interaction) {
    const gid = interaction.guildId;
    const sub = interaction.options.getSubcommand();
    const prices = structuredClone(getPrices(gid));

    if (sub === 'tolerance') {
      const pct = interaction.options.getInteger('pourcentage');
      setSetting(gid, 'money_check_percent', pct);
      return interaction.reply({
        content: pct
          ? `✅ Un membre sera marqué ⚠️ **suspect** s'il ramène moins de **${pct} %** du minimum possible de ses ventes.`
          : '✅ Vérification de l\'argent désactivée.',
        ...EPHEMERAL,
      });
    }

    if (sub !== 'voir') {
      const input = interaction.options.getString('drogue').trim();
      const name = Object.keys(prices).find(n => priceKey(n) === priceKey(input)) ?? input;

      if (sub === 'supprimer') {
        delete prices[name];
      } else {
        const min = interaction.options.getInteger('min');
        const max = interaction.options.getInteger('max');
        if (max < min) return interaction.reply({ content: '❌ Le max doit être supérieur ou égal au min.', ...EPHEMERAL });
        const purete = interaction.options.getInteger('purete');
        prices[name] = { ...prices[name], [purete ?? 'any']: [min, max] };
      }
      setSetting(gid, 'prices', prices);
    }

    return interaction.reply({ content: describe(prices), ...EPHEMERAL });
  },
};
