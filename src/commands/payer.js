import { SlashCommandBuilder } from 'discord.js';
import { addPayment, getLinks, getPayments, getSettings, removePayment, searchPlayers } from '../db.js';
import { computeStats } from '../stats.js';
import { EPHEMERAL, fmt, money, time } from '../utils.js';

const WEEK_CHOICES = [
  { name: 'Dernière semaine clôturée', value: 'derniere' },
  { name: 'Semaine en cours', value: 'en-cours' },
];

/** Semaine visée : la dernière clôturée par défaut (on paie après la clôture). */
function periodFor(guildId, which) {
  const s = getSettings(guildId);
  const last = s.periods.at(-1);
  if (which !== 'en-cours' && last) return { start: last.start, end: last.end, label: 'dernière semaine clôturée' };
  return { start: s.period_start, end: undefined, label: 'semaine en cours' };
}

const range = (p) => `${p.start ? time(p.start, 'd') : 'le début'} → ${p.end ? time(p.end, 'd') : 'maintenant'}`;

async function notify(interaction, player, amount, period) {
  const userId = getLinks(interaction.guildId).get(player.toLowerCase());
  if (!userId) return '';
  const user = await interaction.client.users.fetch(userId).catch(() => null);
  const ok = await user?.send(
    `💵 **Salaire versé** — ${interaction.guild.name}\nTon salaire de **${money(amount)}** pour la période ${range(period)} a été versé. Merci pour ton travail !`,
  ).then(() => true).catch(() => false);
  return ok ? ' · 📩 prévenu en MP' : ' · ⚠️ MP impossible (MP fermés)';
}

export default {
  data: new SlashCommandBuilder()
    .setName('payer')
    .setDescription('Suivi des salaires versés')
    .addSubcommand(sc => sc
      .setName('membre')
      .setDescription('Marque le salaire d\'un membre comme payé')
      .addStringOption(o => o.setName('nom').setDescription('Nom RP').setRequired(true).setAutocomplete(true))
      .addIntegerOption(o => o.setName('montant').setDescription('Montant versé (défaut : son salaire calculé)').setMinValue(0))
      .addStringOption(o => o.setName('semaine').setDescription('Semaine (défaut : dernière clôturée)').addChoices(...WEEK_CHOICES)))
    .addSubcommand(sc => sc
      .setName('tous')
      .setDescription('Marque TOUS les salaires restants comme payés')
      .addStringOption(o => o.setName('semaine').setDescription('Semaine (défaut : dernière clôturée)').addChoices(...WEEK_CHOICES)))
    .addSubcommand(sc => sc
      .setName('annuler')
      .setDescription('Annule un paiement enregistré par erreur')
      .addStringOption(o => o.setName('nom').setDescription('Nom RP').setRequired(true).setAutocomplete(true))
      .addStringOption(o => o.setName('semaine').setDescription('Semaine (défaut : dernière clôturée)').addChoices(...WEEK_CHOICES)))
    .addSubcommand(sc => sc
      .setName('statut')
      .setDescription('Qui est payé / pas payé')
      .addStringOption(o => o.setName('semaine').setDescription('Semaine (défaut : dernière clôturée)').addChoices(...WEEK_CHOICES))),

  async autocomplete(interaction) {
    const q = interaction.options.getFocused();
    await interaction.respond(searchPlayers(interaction.guildId, q).map(n => ({ name: n, value: n })));
  },

  async execute(interaction) {
    const gid = interaction.guildId;
    const sub = interaction.options.getSubcommand();
    const period = periodFor(gid, interaction.options.getString('semaine'));
    const { players } = computeStats(gid, { since: period.start, until: period.end });
    const payments = getPayments(gid, period.start);
    const header = `📅 ${period.label} (${range(period)})`;

    if (sub === 'membre') {
      const name = interaction.options.getString('nom').trim();
      const p = players.find(x => x.name.toLowerCase() === name.toLowerCase());
      const amount = interaction.options.getInteger('montant') ?? p?.salary;
      if (amount == null) return interaction.reply({ content: `❌ **${name}** n'a aucune activité sur cette période. Indique un \`montant\`.`, ...EPHEMERAL });
      addPayment(gid, period.start, p?.name ?? name, amount, interaction.user.id);
      await interaction.deferReply(EPHEMERAL); // le MP peut prendre du temps
      const dm = await notify(interaction, p?.name ?? name, amount, period);
      return interaction.editReply(`✅ **${p?.name ?? name}** : ${money(amount)} marqué comme **payé**${dm}\n-# ${header}`);
    }

    if (sub === 'tous') {
      const todo = players.filter(p => p.salary > 0 && !payments.has(p.name.toLowerCase()));
      if (!todo.length) return interaction.reply({ content: `✅ Tout le monde est déjà payé.\n-# ${header}`, ...EPHEMERAL });
      await interaction.deferReply(EPHEMERAL);
      const lines = [];
      for (const p of todo) {
        addPayment(gid, period.start, p.name, p.salary, interaction.user.id);
        lines.push(`✅ **${p.name}** : ${money(p.salary)}${await notify(interaction, p.name, p.salary, period)}`);
      }
      const total = todo.reduce((sum, p) => sum + p.salary, 0);
      return interaction.editReply(`${lines.join('\n')}\n\n💵 **${todo.length}** salaire(s) payés · total **${money(total)}**\n-# ${header}`.slice(0, 2000));
    }

    if (sub === 'annuler') {
      const name = interaction.options.getString('nom').trim();
      const ok = removePayment(gid, period.start, name);
      return interaction.reply({ content: ok ? `↩️ Paiement de **${name}** annulé.\n-# ${header}` : `❌ Aucun paiement trouvé pour **${name}**.\n-# ${header}`, ...EPHEMERAL });
    }

    // statut
    const withSalary = players.filter(p => p.salary > 0);
    const paid = withSalary.filter(p => payments.has(p.name.toLowerCase()));
    const unpaid = withSalary.filter(p => !payments.has(p.name.toLowerCase()));
    const rest = unpaid.reduce((sum, p) => sum + p.salary, 0);
    return interaction.reply({
      content: [
        `🧾 **Salaires** — ${header}`,
        `Payés **${paid.length}/${withSalary.length}**${rest ? ` · reste **${money(rest)}**` : ''}`,
        '',
        ...unpaid.map(p => `⏳ **${p.name}** : ${money(p.salary)} (vendu ${fmt(p.totalSold)})`),
        ...paid.map(p => `✅ **${p.name}** : ${money(payments.get(p.name.toLowerCase()).amount)}`),
      ].join('\n').slice(0, 2000),
      ...EPHEMERAL,
    });
  },
};
