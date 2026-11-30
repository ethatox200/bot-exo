import { SlashCommandBuilder } from 'discord.js';
import { getSettings } from '../db.js';
import { buildReport } from '../report.js';
import { lastBoundary } from '../weekly.js';
import { sendPages, EPHEMERAL } from '../utils.js';

const WEEK = 7 * 86_400_000;
const day = (ts) => new Date(ts).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' });
const label = (p) => `Semaine du ${day(p.start)} au ${day(p.end)}`;

/**
 * Semaines passées, la plus récente en premier :
 * d'abord les semaines réellement clôturées, puis des semaines calendaires plus anciennes
 * (pour pouvoir consulter l'historique d'avant la mise en place des clôtures).
 */
function listPeriods(guildId) {
  const s = getSettings(guildId);
  const out = [...s.periods].filter(p => p.start > 0).reverse();
  let end = out.length
    ? out.at(-1).start
    : (s.period_start || lastBoundary(s.weekly.day, s.weekly.hour));
  while (out.length < 25) {
    out.push({ start: end - WEEK, end });
    end -= WEEK;
  }
  return out;
}

export default {
  data: new SlashCommandBuilder()
    .setName('historique')
    .setDescription('Bilan d\'une semaine passée (ventes, salaires, argent sale)')
    .addStringOption(o => o.setName('semaine').setDescription('Semaine à afficher (défaut : la dernière)').setAutocomplete(true)),

  async autocomplete(interaction) {
    const q = interaction.options.getFocused().toLowerCase();
    const choices = listPeriods(interaction.guildId)
      .map(p => ({ name: label(p), value: `${p.start}-${p.end}` }))
      .filter(c => c.name.toLowerCase().includes(q))
      .slice(0, 25);
    await interaction.respond(choices);
  },

  async execute(interaction) {
    const raw = interaction.options.getString('semaine');
    let period;
    if (raw) {
      const [start, end] = raw.split('-').map(Number);
      if (!start || !end) {
        return interaction.reply({ content: '❌ Choisis une semaine dans la liste proposée.', ...EPHEMERAL });
      }
      period = { start, end };
    } else {
      period = listPeriods(interaction.guildId)[0];
    }

    await interaction.deferReply();
    const report = buildReport(interaction.guildId, `🗂️ ${label(period)}`, { since: period.start, until: period.end });
    return sendPages(interaction, report);
  },
};
