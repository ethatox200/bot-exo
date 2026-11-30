import { SlashCommandBuilder } from 'discord.js';
import { getSettings, searchPlayers } from '../db.js';
import { addAdjustment, deleteAdjustment, getAdjustment, getAdjustments } from '../corrections.js';
import { EPHEMERAL, fmt, money, time } from '../utils.js';
import { addHeist, deleteHeist, getHeistPay, getHeists, HEIST_TYPES, nameFor } from '../heists.js';
import { logAction } from '../audit.js';

const sign = (n) => (n > 0 ? `+${fmt(n)}` : fmt(n));
const what = (a) => ({
  ventes: `${sign(a.amount)} vente(s)`,
  argent: `${a.amount > 0 ? '+' : ''}${money(a.amount)} d'argent sale`,
}[a.kind] ?? `${a.amount > 0 ? '+' : ''}${money(a.amount)} de salaire`);
const line = (a) => `\`#${a.id}\` **${a.player}** · ${what(a)} — ${time(a.ts, 'd')} par <@${a.by}>${a.reason ? ` · ${a.reason}` : ''}`;

export default {
  data: new SlashCommandBuilder()
    .setName('ajuster')
    .setDescription('Modifie les stats d\'un joueur : ventes, salaire, argent sale, braquages (semaine en cours)')
    .addSubcommand(sc => sc.setName('ventes').setDescription('Ajoute ou retire des ventes à un joueur')
      .addStringOption(o => o.setName('joueur').setDescription('Nom RP').setRequired(true).setAutocomplete(true))
      .addIntegerOption(o => o.setName('quantite').setDescription('Ex : 20 (ajoute) ou -20 (retire)').setRequired(true).setMinValue(-100000).setMaxValue(100000))
      .addStringOption(o => o.setName('raison').setDescription('Pourquoi ?').setRequired(true).setMaxLength(150)))
    .addSubcommand(sc => sc.setName('salaire').setDescription('Prime ou retenue sur le salaire d\'un joueur ($)')
      .addStringOption(o => o.setName('joueur').setDescription('Nom RP').setRequired(true).setAutocomplete(true))
      .addIntegerOption(o => o.setName('montant').setDescription('Ex : 500 (prime) ou -500 (retenue / amende)').setRequired(true).setMinValue(-10_000_000).setMaxValue(10_000_000))
      .addStringOption(o => o.setName('raison').setDescription('Pourquoi ?').setRequired(true).setMaxLength(150)))
    .addSubcommand(sc => sc.setName('argent').setDescription('Ajoute ou retire de l\'argent sale ramené par un joueur ($)')
      .addStringOption(o => o.setName('joueur').setDescription('Nom RP').setRequired(true).setAutocomplete(true))
      .addIntegerOption(o => o.setName('montant').setDescription('Ex : 15000 (ajoute) ou -15000 (retire)').setRequired(true).setMinValue(-100_000_000).setMaxValue(100_000_000))
      .addStringOption(o => o.setName('raison').setDescription('Pourquoi ?').setRequired(true).setMaxLength(150)))
    .addSubcommand(sc => sc.setName('braquage').setDescription('Ajoute ou retire des ATM / supérettes / cambriolages / go fast à un membre')
      .addUserOption(o => o.setName('membre').setDescription('Membre Discord').setRequired(true))
      .addStringOption(o => o.setName('type').setDescription('Type').setRequired(true)
        .addChoices(...Object.entries(HEIST_TYPES).map(([value, t]) => ({ name: `${t.emoji} ${t.label}`, value }))))
      .addIntegerOption(o => o.setName('nombre').setDescription('Ex : 2 (ajoute) ou -1 (retire), défaut 1').setMinValue(-20).setMaxValue(20)))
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

    if (sub === 'braquage') {
      const user = interaction.options.getUser('membre');
      const type = interaction.options.getString('type');
      const n = interaction.options.getInteger('nombre') ?? 1;
      if (!n) return interaction.reply({ content: '❌ Le nombre ne peut pas être 0.', ...EPHEMERAL });
      const t = HEIST_TYPES[type];
      const member = await interaction.guild.members.fetch(user.id).catch(() => null);
      const name = nameFor(gid, user.id, member?.displayName ?? user.username);
      let done = 0;
      if (n > 0) {
        for (let i = 0; i < n; i++) addHeist(gid, user.id, name, type, 0);
        done = n;
      } else {
        // Retire les plus récents de la semaine en cours
        const mine = getHeists(gid, getSettings(gid).period_start).filter(h => h.user_id === user.id && h.type === type).reverse();
        for (const h of mine.slice(0, -n)) if (deleteHeist(gid, h.id)) done++;
      }
      const pay = getHeistPay(gid)[type] ?? 0;
      const total = getHeists(gid, getSettings(gid).period_start).filter(h => h.user_id === user.id && h.type === type).length;
      logAction(interaction.client, gid, interaction.user, `a ${n > 0 ? 'ajouté' : 'retiré'} **${done} ${t.label}** à <@${user.id}>`, 0xf39c12).catch(() => {});
      return interaction.reply({
        content: done
          ? `${t.emoji} **${name}** : ${n > 0 ? '+' : '−'}${done} ${t.label} (${n > 0 ? '+' : '−'}${money(done * pay)} de salaire) · total cette semaine : **${total}**`
          : `❌ **${name}** n'a aucun ${t.label} cette semaine à retirer.`,
        allowedMentions: { parse: [] },
      });
    }

    if (sub === 'ventes' || sub === 'salaire' || sub === 'argent') {
      const amount = interaction.options.getInteger(sub === 'ventes' ? 'quantite' : 'montant');
      if (!amount) return interaction.reply({ content: '❌ La valeur ne peut pas être 0.', ...EPHEMERAL });
      // Écriture exacte du nom si le joueur existe déjà dans les logs
      const exact = searchPlayers(gid, player).find(n => n.toLowerCase() === player.toLowerCase()) ?? player;
      const id = addAdjustment(gid, exact, sub, amount, reason, interaction.user.id);
      const rate = getSettings(gid).salary_per_unit;
      return interaction.reply({
        content: sub === 'ventes'
          ? `✏️ **#${id}** · **${exact}** : ${sign(amount)} vente(s) (= ${amount > 0 ? '+' : ''}${money(amount * rate)} de salaire)\n📝 ${reason}`
          : sub === 'argent'
            ? `✏️ **#${id}** · **${exact}** : ${amount > 0 ? '+' : ''}${money(amount)} d'argent sale ramené (ne change pas le salaire)\n📝 ${reason}`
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
