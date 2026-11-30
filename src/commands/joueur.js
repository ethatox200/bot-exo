import { SlashCommandBuilder, PermissionFlagsBits } from 'discord.js';
import { computeStats } from '../stats.js';
import { searchPlayers } from '../db.js';
import { moneyCheck, purityLines } from '../report.js';
import { buildEmbeds, sendPages, fmt, money, time, EPHEMERAL } from '../utils.js';

export default {
  data: new SlashCommandBuilder()
    .setName('joueur')
    .setDescription('Détail des mouvements d\'un membre sur la période')
    .addStringOption(o => o.setName('nom').setDescription('Nom RP').setRequired(true).setAutocomplete(true)),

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
        d.moved ? `🚚 Gros retraits (non comptés) : ${fmt(d.moved)}` : null,
      ].filter(Boolean).join('\n'));
    }
    if (p.restocks.length) {
      blocks.push('**📦 Dépôts classés en réappro**\n' + p.restocks.map(r =>
        `${time(r.ts, 'g')} — ${fmt(r.qty)}x ${r.item}${r.partial ? ' *(surplus)*' : ''} · \`${r.message_id}\``).join('\n'));
    }
    if (p.moves.length) {
      blocks.push('**🚚 Gros retraits**\n' + p.moves.map(r =>
        `${time(r.ts, 'g')} — ${fmt(r.qty)}x ${r.item} · \`${r.message_id}\``).join('\n'));
    }

    return sendPages(interaction, buildEmbeds(`👤 ${p.name}`, blocks, {
      footer: 'Erreur de classement ? /corriger <id du message>',
    }));
  },
};
