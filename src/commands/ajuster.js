import { SlashCommandBuilder } from 'discord.js';
import { getSettings, searchPlayers } from '../db.js';
import { addAdjustment, deleteAdjustment, getAdjustment, getAdjustments } from '../corrections.js';
import { EPHEMERAL, fmt, money, time } from '../utils.js';

const sign = (n) => (n > 0 ? `+${fmt(n)}` : fmt(n));
const line = (a) => `\`#${a.id}\` **${a.player}** · ${a.kind === 'ventes' ? `${sign(a.amount)} vente(s)` : `${a.amount > 0 ? '+' : ''}${money(a.amount)} de salaire`} — ${time(a.ts, 'd')} par <@${a.by}>${a.reason ? ` · ${a.reason}` : ''}`;

export default {
  data: new SlashCommandBuilder()
    .setName('ajuster')
    .setDescription('Corrige à la main les ventes ou le salaire d\'un joueur (semaine en cours)')
    .addSubcommand(sc => sc.setName('ventes').setDescription('Ajoute ou retire des ventes à un joueur')
      .addStringOption(o => o.setName('joueur').setDescription('Nom RP').setRequired(true).setAutocomplete(true))
      .addIntegerOption(o => o.setName('quantite').setDescription('Ex : 20 (ajoute) ou -20 (retire)').setRequired(true).setMinValue(-100000).setMaxValue(100000))
      .addStringOption(o => o.setName('raison').setDescription('Pourquoi ?').setRequired(true).setMaxLength(150)))
    .addSubcommand(sc => sc.setName('salaire').setDescription('Prime ou retenue sur le salaire d\'un joueur ($)')
      .addStringOption(o => o.setName('joueur').setDescription('Nom RP').setRequired(true).setAutocomplete(true))
      .addIntegerOption(o => o.setName('montant').setDescription('Ex : 500 (prime) ou -500 (retenue / amende)').setRequired(true).setMinValue(-10_000_000).setMaxValue(10_000_000))
      .addStringOption(o => o.setName('raison').setDescription('Pourquoi ?').setRequired(true).setMaxLength(150)))
    .addSubcommand(sc => sc.setName('liste').setDescription('Corrections de la semaine en cours')
      .addStringOption(o => o.setName('joueur').setDescription('Seulement ce joueur').setAutocomplete(true)))
    .addSubcommand(sc => sc.setName('annuler').setDescription('Annule une correction')
      .addIntegerOption(o => o.setName('numero').setDescription('Numéro (voir /ajuster liste)').setRequired(true))),

  async autocomplete(interaction) {
    await interaction.respond(searchPlayers(interaction.guildId, interaction.options.getFocused()).map(n => ({ name: n, value: n })));
  },

  async execute(interaction) {
    const gid = interaction.guildId;
    const sub = interaction.options.getSubcommand();
    const player = interaction.options.getString('joueur')?.trim();
    const reason = interaction.options.getString('raison');

    if (sub === 'ventes' || sub === 'salaire') {
      const amount = interaction.options.getInteger(sub === 'ventes' ? 'quantite' : 'montant');
      if (!amount) return interaction.reply({ content: '❌ La valeur ne peut pas être 0.', ...EPHEMERAL });
      // Écriture exacte du nom si le joueur existe déjà dans les logs
      const exact = searchPlayers(gid, player).find(n => n.toLowerCase() === player.toLowerCase()) ?? player;
      const id = addAdjustment(gid, exact, sub, amount, reason, interaction.user.id);
      const rate = getSettings(gid).salary_per_unit;
      return interaction.reply({
        content: sub === 'ventes'
          ? `✏️ **#${id}** · **${exact}** : ${sign(amount)} vente(s) (= ${amount > 0 ? '+' : ''}${money(amount * rate)} de salaire)\n📝 ${reason}`
          : `✏️ **#${id}** · **${exact}** : ${amount > 0 ? 'prime de +' : 'retenue de '}${money(Math.abs(amount))} sur le salaire\n📝 ${reason}`,
        allowedMentions: { parse: [] },
      });
    }

    if (sub === 'liste') {
      const list = getAdjustments(gid, getSettings(gid).period_start)
        .filter(a => !player || a.player.toLowerCase() === player.toLowerCase()).reverse();
      return interaction.reply({
        content: list.length ? `✏️ **Corrections de la semaine**\n${list.slice(0, 20).map(line).join('\n')}`.slice(0, 2000) : 'Aucune correction cette semaine.',
        allowedMentions: { parse: [] },
        ...EPHEMERAL,
      });
    }

    const id = interaction.options.getInteger('numero');
    const a = getAdjustment(gid, id);
    if (!a || !deleteAdjustment(gid, id)) return interaction.reply({ content: '❌ Numéro introuvable (voir `/ajuster liste`).', ...EPHEMERAL });
    return interaction.reply({ content: `🗑️ Correction annulée : ${line(a)}`, allowedMentions: { parse: [] } });
  },
};
