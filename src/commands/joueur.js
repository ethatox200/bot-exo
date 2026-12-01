import { SlashCommandBuilder, PermissionFlagsBits } from 'discord.js';
import { computeStats } from '../stats.js';
import { searchPlayers } from '../db.js';
import { moneyCheck, purityLines } from '../report.js';
import { buildEmbeds, sendPages, fmt, money, time, EPHEMERAL } from '../utils.js';

export default {
  data: new SlashCommandBuilder()
    .setName('joueur')
    .setDescription('Détail des mouvements d\'un membre sur la période')
    .addStringOption(o => o.setName('nom').setDescription('Nom RP').setRequired(true).setAutocomplete(true))
    .addBooleanOption(o => o.setName('logs').setDescription('Afficher CHAQUE log de drogue et comment il a été compté (pour vérifier)')),

  async autocomplete(interaction) {
    const q = interaction.options.getFocused();
    await interaction.respond(searchPlayers(interaction.guildId, q).map(n => ({ name: n, value: n })));
  },

  async execute(interaction) {
    const name = interaction.options.getString('nom');
    const { players } = computeStats(interaction.guildId);
    const p = players.find(x => x.name.toLowerCase() === name.toLowerCase());
    if (!p) return interaction.reply({ content: `❌ Aucun log pour **${name}** sur la période.`, ...EPHEMERAL });

    const blocks = [
      `💰 Argent sale déposé : **${money(p.cashIn)}** · retiré : ${money(p.cashOut)}\n🌿 Total vendu : **${fmt(p.totalSold)}** · 💵 Salaire : **${money(p.salary)}**${moneyCheck(p) ? `\n${moneyCheck(p)}` : ''}`,
    ];
    for (const d of p.drugs.values()) {
      blocks.push([
        `**${d.item}**`,
        `Pris ${fmt(d.taken)} · Rendu ${fmt(d.returned)} · **Vendu ${fmt(d.sold)}**`,
        ...purityLines(d),
        d.restocked ? `📦 Réappro : ${fmt(d.restocked)}` : null,
        d.extra ? `📥 Déposé sans l'avoir pris (hors ventes) : ${fmt(d.extra)}` : null,
        d.moved ? `🚚 Gros retraits (non comptés) : ${fmt(d.moved)}` : null,
      ].filter(Boolean).join('\n'));
    }
    if (p.restocks.length) {
      blocks.push('**📦 Dépôts classés en réappro**\n' + p.restocks.map(r =>
        `${time(r.ts, 'g')} — ${fmt(r.qty)}x ${r.item} · \`${r.message_id}\``).join('\n'));
    }
    if (p.extras.length) {
      blocks.push('**📥 Déposé sans l\'avoir pris** *(ni vente, ni invendu)*\n' + p.extras.map(r =>
        `${time(r.ts, 'g')} — ${fmt(r.qty)}x ${r.rawItem ?? r.item} · \`${r.message_id}\``).join('\n'));
    }
    if (p.moves.length) {
      blocks.push('**🚚 Gros retraits**\n' + p.moves.map(r =>
        `${time(r.ts, 'g')} — ${fmt(r.qty)}x ${r.item} · \`${r.message_id}\``).join('\n'));
    }
    // 📜 Tous les logs de drogue, dans l'ordre, avec la raison
    if (interaction.options.getBoolean('logs')) {
      const log = [...p.log].sort((a, b) => a.ts - b.ts);
      const taken = log.filter(l => l.action === 'retrait' && l.status.startsWith('✅')).reduce((t, l) => t + l.qty, 0);
      blocks.push(`**📜 Tous les logs de drogue (${log.length})** — retraits comptés : **${fmt(taken)}**`);
      for (const l of log) {
        blocks.push(`${time(l.ts, 'f')} · ${l.action === 'retrait' ? '📤 **a pris**' : '📥 **a déposé**'} ${fmt(l.qty)}x ${l.item}\n└ ${l.status} · \`${l.id}\``);
      }
    }

    return sendPages(interaction, buildEmbeds(`👤 ${p.name}`, blocks, {
      footer: 'Erreur de classement ? /corriger <id du message>',
    }));
  },
};
