import { SlashCommandBuilder, EmbedBuilder } from 'discord.js';
import { getLinks, getPayments, getSettings } from '../db.js';
import { computeStats } from '../stats.js';
import { getHeists, getHeistPay, HEIST_TYPES, heistCounts } from '../heists.js';
import { computeHoldings } from '../weapons.js';
import { puritiesOf } from '../report.js';
import { EPHEMERAL, fmt, money, time } from '../utils.js';

const pct = (v) => (v.purity === '?' ? '' : ` ${v.purity}%`);

export default {
  data: new SlashCommandBuilder()
    .setName('mes-stats')
    .setDescription('Ton détail de la semaine : ventes, salaire, braquages (visible par toi seul)')
    .addStringOption(o => o.setName('semaine').setDescription('Quelle semaine (défaut : en cours)')
      .addChoices({ name: 'Semaine en cours', value: 'en-cours' }, { name: 'Semaine dernière', value: 'derniere' })),

  async execute(interaction) {
    const gid = interaction.guildId;
    const uid = interaction.user.id;
    const s = getSettings(gid);
    await interaction.deferReply(EPHEMERAL);

    // Semaine visée
    const last = s.periods.at(-1);
    const wantLast = interaction.options.getString('semaine') === 'derniere';
    if (wantLast && !last) return interaction.editReply('Aucune semaine clôturée pour l\'instant.');
    const period = wantLast ? { start: last.start, end: last.end } : { start: s.period_start, end: undefined };

    // Ses noms RP (/lier) + les noms sous lesquels il a déclaré des braquages
    const rpNames = [...getLinks(gid)].filter(([, id]) => id === uid).map(([name]) => name);
    const heists = getHeists(gid, period.start, period.end ?? Number.MAX_SAFE_INTEGER).filter(h => h.user_id === uid);
    const names = new Set([...rpNames, ...heists.map(h => h.name.toLowerCase())]);

    if (!rpNames.length && !heists.length) {
      return interaction.editReply('🔗 Ton compte Discord n\'est pas encore relié à ton **nom RP**. Demande à un responsable de faire `/lier ajouter nom:<ton nom RP> membre:@toi`, puis réessaie.');
    }

    const rows = computeStats(gid, { since: period.start, until: period.end }).players.filter(p => names.has(p.name.toLowerCase()));
    const salary = rows.reduce((t, p) => t + p.salary, 0);
    const sold = rows.reduce((t, p) => t + p.totalSold, 0);
    const cash = rows.reduce((t, p) => t + p.cashIn, 0);
    const heistPay = rows.reduce((t, p) => t + p.heistPay, 0);
    const counts = {};
    for (const h of heists) counts[h.type] = (counts[h.type] ?? 0) + 1;

    // Paie
    const payments = getPayments(gid, period.start);
    const paid = rows.map(p => payments.get(p.name.toLowerCase())).filter(Boolean);
    const paidTotal = paid.reduce((t, p) => t + p.amount, 0);
    const payLine = salary <= 0 ? '—'
      : paid.length ? `✅ **Payé** (${money(paidTotal)})`
        : wantLast ? '⏳ **Pas encore payé**' : '⏳ Payé après la clôture de la semaine';

    // Détail des ventes par drogue et pureté
    const drugLines = [];
    for (const p of rows) {
      for (const d of p.drugs.values()) {
        if (!d.taken && !d.returned) continue;
        const detail = puritiesOf(d).filter(v => v.taken || v.returned)
          .map(v => `  ↳${pct(v)} : pris ${fmt(v.taken)} · rendu ${fmt(v.returned)} · **vendu ${fmt(v.sold)}**`);
        drugLines.push(`🌿 **${d.item}** — pris ${fmt(d.taken)} · rendu ${fmt(d.returned)} · **vendu ${fmt(d.sold)}**`, ...detail);
      }
    }

    const holding = computeHoldings(gid).filter(h => names.has(h.player.toLowerCase())).flatMap(h => h.items);
    const pay = getHeistPay(gid);

    const embed = new EmbedBuilder()
      .setColor(0x2ecc71)
      .setAuthor({ name: interaction.member?.displayName ?? interaction.user.username, iconURL: interaction.user.displayAvatarURL() })
      .setTitle(`📊 Tes stats — ${wantLast ? 'semaine dernière' : 'semaine en cours'}`)
      .setDescription([
        `📅 ${period.start ? time(period.start, 'D') : 'le début'} → ${period.end ? time(period.end, 'D') : 'maintenant'}`,
        rpNames.length ? `🎭 Nom RP : **${rows.map(p => p.name).filter(n => rpNames.includes(n.toLowerCase())).join(', ') || rpNames.join(', ')}**` : null,
      ].filter(Boolean).join('\n'))
      .addFields(
        { name: '💵 Salaire', value: `**${money(salary)}**\n-# ${fmt(sold)} × ${money(s.salary_per_unit)} + ${money(heistPay)} de braquages`, inline: true },
        { name: '🧾 Paie', value: payLine, inline: true },
        { name: '💰 Argent sale ramené', value: money(cash), inline: true },
        { name: `🌿 Ventes (${fmt(sold)} vendues)`, value: (drugLines.join('\n') || '*Aucune vente.*').slice(0, 1024) },
        {
          name: '🏧🏪🏠 Braquages',
          value: heists.length
            ? `${heistCounts(counts)} · **+${money(heistPay)}**\n-# ${Object.entries(HEIST_TYPES).map(([k, t]) => `${money(pay[k])} / ${t.label}`).join(' · ')}`
            : '*Aucun.*',
        },
      )
      .setFooter({ text: 'Visible par toi seul · /mes-stats semaine:Semaine dernière pour la précédente' });
    if (holding.length) {
      embed.addFields({ name: '🔫 Armes sur toi', value: holding.map(i => `${fmt(i.qty)}x ${i.item}`).join('\n').slice(0, 1024) });
    }
    return interaction.editReply({ embeds: [embed] });
  },
};
