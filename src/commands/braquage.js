import { SlashCommandBuilder, EmbedBuilder } from 'discord.js';
import { getSettings, setSetting } from '../db.js';
import { addHeist, deleteHeist, getHeist, getHeistPay, getHeists, HEIST_TYPES, heistCounts, nameFor } from '../heists.js';
import { EPHEMERAL, fmt, money, time } from '../utils.js';

/** Fabrique /atm, /superette, /cambriolage (même fonctionnement). */
function declareCommand(type) {
  const t = HEIST_TYPES[type];
  return {
    data: new SlashCommandBuilder()
      .setName(type)
      .setDescription(`Déclare ${t.article} fait(e) + l'argent sale récupéré`)
      .addIntegerOption(o => o.setName('montant').setDescription('Argent sale récupéré, ex : 5000').setRequired(true).setMinValue(1).setMaxValue(10_000_000)),

    async execute(interaction) {
      const gid = interaction.guildId;
      const amount = interaction.options.getInteger('montant');
      const name = nameFor(gid, interaction.user.id, interaction.member?.displayName ?? interaction.user.username);
      const id = addHeist(gid, interaction.user.id, name, type, amount);
      const pay = getHeistPay(gid);

      // Total de la semaine pour ce membre
      const mine = getHeists(gid, getSettings(gid).period_start).filter(h => h.user_id === interaction.user.id);
      const counts = {};
      for (const h of mine) counts[h.type] = (counts[h.type] ?? 0) + 1;
      const bonus = Object.entries(counts).reduce((s, [k, n]) => s + n * (pay[k] ?? 0), 0);

      return interaction.reply({
        embeds: [new EmbedBuilder()
          .setColor(0xf39c12)
          .setAuthor({ name: interaction.member?.displayName ?? interaction.user.username, iconURL: interaction.user.displayAvatarURL() })
          .setTitle(`${t.emoji} ${t.label} enregistré${t.feminine ? 'e' : ''}`)
          .setDescription([
            `**${name}** a fait **${t.article}** · 💰 **${money(amount)}** d'argent sale`,
            `💵 **+${money(pay[type])}** de salaire`,
            '',
            `📊 Cette semaine : ${heistCounts(counts)} · **+${money(bonus)}** de salaire`,
          ].join('\n'))
          .setFooter({ text: `#${id} · erreur ? /braquages annuler numero:${id}` })
          .setTimestamp()],
      });
    },
  };
}

export const atm = declareCommand('atm');
export const superette = declareCommand('superette');
export const cambriolage = declareCommand('cambriolage');

const paieCommand = (sc) => {
  sc.setName('paie').setDescription('Salaire donné par action (modifiable à tout moment, staff)');
  for (const [k, t] of Object.entries(HEIST_TYPES)) {
    sc.addIntegerOption(o => o.setName(k).setDescription(`$ par ${t.label} (défaut 300)`).setMinValue(0).setMaxValue(1_000_000));
  }
  return sc;
};

export default {
  data: new SlashCommandBuilder()
    .setName('braquages')
    .setDescription('ATM, supérettes et cambriolages déclarés')
    .addSubcommand(sc => sc.setName('recap').setDescription('Récap de la semaine pour tout le monde'))
    .addSubcommand(sc => sc.setName('annuler').setDescription('Annule une déclaration (erreur de montant, doublon…)')
      .addIntegerOption(o => o.setName('numero').setDescription('Numéro affiché en bas de la déclaration').setRequired(true)))
    .addSubcommand(paieCommand),

  async execute(interaction) {
    const gid = interaction.guildId;
    const sub = interaction.options.getSubcommand();
    const s = getSettings(gid);
    const staff = [s.manager_role, ...(s.mod_roles ?? [])].some(r => r && interaction.member.roles.cache.has(r));
    const pay = getHeistPay(gid);

    if (sub === 'recap') {
      const by = new Map();
      for (const h of getHeists(gid, s.period_start)) {
        if (!by.has(h.name)) by.set(h.name, { name: h.name, user: h.user_id, money: 0, bonus: 0 });
        const r = by.get(h.name);
        r[h.type] = (r[h.type] ?? 0) + 1;
        r.money += h.amount;
        r.bonus += pay[h.type] ?? 0;
      }
      const rows = [...by.values()].sort((a, b) => b.bonus - a.bonus || b.money - a.money);
      const medals = ['🥇', '🥈', '🥉'];
      const totals = { money: 0 };
      for (const r of rows) {
        totals.money += r.money;
        for (const k of Object.keys(HEIST_TYPES)) totals[k] = (totals[k] ?? 0) + (r[k] ?? 0);
      }
      return interaction.reply({
        embeds: [new EmbedBuilder()
          .setColor(0xf39c12)
          .setTitle('🏧🏪🏠 Récap des braquages de la semaine')
          .setDescription(rows.length
            ? rows.map((r, i) => `${medals[i] ?? `**${i + 1}.**`} **${r.name}** (<@${r.user}>) — ${heistCounts(r)} · 💰 ${money(r.money)} · 💵 **+${money(r.bonus)}**`).join('\n').slice(0, 4000)
            : '*Aucun braquage cette semaine.*')
          .addFields(
            ...Object.entries(HEIST_TYPES).map(([k, t]) => ({ name: `${t.emoji} ${t.label}`, value: fmt(totals[k] ?? 0), inline: true })),
            { name: '💰 Argent récupéré', value: money(totals.money), inline: true },
          )
          .setFooter({ text: `Depuis le ${new Date(s.period_start || Date.now()).toLocaleDateString('fr-FR')} · ${Object.entries(HEIST_TYPES).map(([k, t]) => `${money(pay[k])} / ${t.label}`).join(' · ')}` })],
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
      return interaction.reply({ content: `🗑️ Déclaration #${id} annulée : ${HEIST_TYPES[h.type]?.label ?? h.type} de **${h.name}** (${money(h.amount)}, ${time(h.ts, 'f')}).`, allowedMentions: { parse: [] } });
    }

    if (sub === 'paie') {
      if (!staff) return interaction.reply({ content: '⛔ Réservé au staff.', ...EPHEMERAL });
      const p = { ...pay };
      let changed = 0;
      for (const k of Object.keys(HEIST_TYPES)) {
        const v = interaction.options.getInteger(k);
        if (v !== null) { p[k] = v; changed++; }
      }
      if (changed) setSetting(gid, 'heist_pay', p);
      return interaction.reply({
        content: `💵 **Salaire par action** ${changed ? '(mis à jour, appliqué immédiatement aux salaires de la semaine)' : ''} :\n${Object.entries(HEIST_TYPES).map(([k, t]) => `${t.emoji} ${t.label} : **${money(p[k])}**`).join('\n')}`,
        ...EPHEMERAL,
      });
    }
  },
};
