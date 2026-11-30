import { SlashCommandBuilder, EmbedBuilder } from 'discord.js';
import { getSettings, setSetting } from '../db.js';
import { addHeist, deleteHeist, getHeist, getHeistPay, getHeists, HEIST_TYPES, nameFor } from '../heists.js';
import { EPHEMERAL, fmt, money, time } from '../utils.js';

/** Fabrique /atm et /superette (même fonctionnement). */
function declareCommand(type) {
  const t = HEIST_TYPES[type];
  return {
    data: new SlashCommandBuilder()
      .setName(type)
      .setDescription(`Déclare ${type === 'atm' ? 'un ATM' : 'une supérette'} fait(e) + l'argent sale récupéré`)
      .addIntegerOption(o => o.setName('montant').setDescription('Argent sale récupéré, ex : 5000').setRequired(true).setMinValue(1).setMaxValue(10_000_000)),

    async execute(interaction) {
      const gid = interaction.guildId;
      const amount = interaction.options.getInteger('montant');
      const name = nameFor(gid, interaction.user.id, interaction.member?.displayName ?? interaction.user.username);
      const id = addHeist(gid, interaction.user.id, name, type, amount);
      const pay = getHeistPay(gid)[type];

      // Total de la semaine pour ce membre
      const mine = getHeists(gid, getSettings(gid).period_start).filter(h => h.user_id === interaction.user.id);
      const atm = mine.filter(h => h.type === 'atm').length;
      const sup = mine.filter(h => h.type === 'superette').length;
      const bonus = atm * getHeistPay(gid).atm + sup * getHeistPay(gid).superette;

      return interaction.reply({
        embeds: [new EmbedBuilder()
          .setColor(0xf39c12)
          .setAuthor({ name: interaction.member?.displayName ?? interaction.user.username, iconURL: interaction.user.displayAvatarURL() })
          .setTitle(`${t.emoji} ${t.label} enregistré${type === 'superette' ? 'e' : ''}`)
          .setDescription([
            `**${name}** a fait **1 ${t.label}** · 💰 **${money(amount)}** d'argent sale`,
            `💵 **+${money(pay)}** de salaire`,
            '',
            `📊 Cette semaine : 🏧 **${atm}** ATM · 🏪 **${sup}** supérette · **+${money(bonus)}** de salaire`,
          ].join('\n'))
          .setFooter({ text: `#${id} · erreur ? /braquages annuler numero:${id}` })
          .setTimestamp()],
      });
    },
  };
}

export const atm = declareCommand('atm');
export const superette = declareCommand('superette');

export default {
  data: new SlashCommandBuilder()
    .setName('braquages')
    .setDescription('ATM et supérettes déclarés')
    .addSubcommand(sc => sc.setName('recap').setDescription('Récap de la semaine pour tout le monde'))
    .addSubcommand(sc => sc.setName('annuler').setDescription('Annule une déclaration (erreur de montant, doublon…)')
      .addIntegerOption(o => o.setName('numero').setDescription('Numéro affiché en bas de la déclaration').setRequired(true)))
    .addSubcommand(sc => sc.setName('paie').setDescription('Salaire donné par ATM / supérette (staff)')
      .addIntegerOption(o => o.setName('atm').setDescription('$ par ATM (défaut 300)').setMinValue(0))
      .addIntegerOption(o => o.setName('superette').setDescription('$ par supérette (défaut 300)').setMinValue(0))),

  async execute(interaction) {
    const gid = interaction.guildId;
    const sub = interaction.options.getSubcommand();
    const s = getSettings(gid);
    const staff = [s.manager_role, ...(s.mod_roles ?? [])].some(r => r && interaction.member.roles.cache.has(r));

    if (sub === 'recap') {
      const list = getHeists(gid, s.period_start);
      const pay = getHeistPay(gid);
      const by = new Map();
      for (const h of list) {
        if (!by.has(h.name)) by.set(h.name, { name: h.name, user: h.user_id, atm: 0, superette: 0, money: 0 });
        const r = by.get(h.name);
        r[h.type]++;
        r.money += h.amount;
      }
      const rows = [...by.values()].map(r => ({ ...r, bonus: r.atm * pay.atm + r.superette * pay.superette }))
        .sort((a, b) => b.bonus - a.bonus || b.money - a.money);
      const medals = ['🥇', '🥈', '🥉'];
      const total = rows.reduce((acc, r) => ({ atm: acc.atm + r.atm, sup: acc.sup + r.superette, money: acc.money + r.money, bonus: acc.bonus + r.bonus }), { atm: 0, sup: 0, money: 0, bonus: 0 });
      return interaction.reply({
        embeds: [new EmbedBuilder()
          .setColor(0xf39c12)
          .setTitle('🏧🏪 Récap des braquages de la semaine')
          .setDescription(rows.length
            ? rows.map((r, i) => `${medals[i] ?? `**${i + 1}.**`} **${r.name}** (<@${r.user}>) — 🏧 ${r.atm} · 🏪 ${r.superette} · 💰 ${money(r.money)} · 💵 **+${money(r.bonus)}**`).join('\n').slice(0, 4000)
            : '*Aucun ATM ni supérette cette semaine.*')
          .addFields(
            { name: '🏧 ATM', value: fmt(total.atm), inline: true },
            { name: '🏪 Supérettes', value: fmt(total.sup), inline: true },
            { name: '💰 Argent récupéré', value: money(total.money), inline: true },
          )
          .setFooter({ text: `Depuis le ${new Date(s.period_start || Date.now()).toLocaleDateString('fr-FR')} · ${money(pay.atm)} / ATM · ${money(pay.superette)} / supérette` })],
        allowedMentions: { parse: [] },
      });
    }

    if (sub === 'annuler') {
      const id = interaction.options.getInteger('numero');
      const h = getHeist(gid, id);
      if (!h || (h.user_id !== interaction.user.id && !staff)) {
        return interaction.reply({ content: '❌ Déclaration introuvable (tu ne peux annuler que les tiennes).', ...EPHEMERAL });
      }
      deleteHeist(gid, id);
      return interaction.reply({ content: `🗑️ Déclaration #${id} annulée : ${HEIST_TYPES[h.type].label} de **${h.name}** (${money(h.amount)}, ${time(h.ts, 'f')}).`, allowedMentions: { parse: [] } });
    }

    if (sub === 'paie') {
      if (!staff) return interaction.reply({ content: '⛔ Réservé au staff.', ...EPHEMERAL });
      const p = { ...getHeistPay(gid) };
      const a = interaction.options.getInteger('atm');
      const b = interaction.options.getInteger('superette');
      if (a !== null) p.atm = a;
      if (b !== null) p.superette = b;
      setSetting(gid, 'heist_pay', p);
      return interaction.reply({ content: `💵 Salaire : **${money(p.atm)}** par ATM · **${money(p.superette)}** par supérette.`, ...EPHEMERAL });
    }
  },
};
