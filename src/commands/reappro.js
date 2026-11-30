import { SlashCommandBuilder } from 'discord.js';
import { searchPlayers } from '../db.js';
import { addRestockCut, addRestockWindow, getRestockWindows, removeRestockWindow } from '../corrections.js';
import { activeDrugs, finishLive } from '../restockLive.js';
import { EPHEMERAL, parseDate, time } from '../utils.js';

const line = (w) => `\`#${w.id}\` ${time(w.start, 'f')} → ${time(w.end, 't')} · ${w.player ? `**${w.player}**` : '**tout le monde**'}${w.reason ? ` · ${w.reason}` : ''}`;

export default {
  data: new SlashCommandBuilder()
    .setName('reappro')
    .setDescription('Déclare une réappro : les dépôts de drogue pendant ce temps ne comptent pas dans les ventes')
    .addSubcommand(sc => sc.setName('lancer').setDescription('Réappro qui commence MAINTENANT (avant de déposer)')
      .addIntegerOption(o => o.setName('duree').setDescription('Durée en minutes (défaut 30)').setMinValue(5).setMaxValue(240))
      .addStringOption(o => o.setName('joueur').setDescription('Seulement ce joueur (sinon : tout le monde)').setAutocomplete(true))
      .addStringOption(o => o.setName('raison').setDescription('Ex : achat 1 t de weed').setMaxLength(100)))
    .addSubcommand(sc => sc.setName('periode').setDescription('Corrige après coup : une plage horaire passée était une réappro')
      .addStringOption(o => o.setName('debut').setDescription('Heure de début, ex : 21h30').setRequired(true))
      .addStringOption(o => o.setName('fin').setDescription('Heure de fin, ex : 22h10').setRequired(true))
      .addStringOption(o => o.setName('date').setDescription('Jour (défaut : aujourd\'hui), ex : 30/11'))
      .addStringOption(o => o.setName('joueur').setDescription('Seulement ce joueur (sinon : tout le monde)').setAutocomplete(true))
      .addStringOption(o => o.setName('raison').setDescription('Raison').setMaxLength(100)))
    .addSubcommand(sc => sc.setName('terminer').setDescription('Arrête la réappro en cours : les dépôts suivants ne comptent plus en réappro')
      .addStringOption(o => o.setName('drogue').setDescription('Une seule drogue (sinon : toutes)').setAutocomplete(true)))
    .addSubcommand(sc => sc.setName('liste').setDescription('Réappros déclarées récemment'))
    .addSubcommand(sc => sc.setName('supprimer').setDescription('Supprime une réappro déclarée par erreur')
      .addIntegerOption(o => o.setName('numero').setDescription('Numéro (voir /reappro liste)').setRequired(true))),

  async autocomplete(interaction) {
    const focused = interaction.options.getFocused(true);
    if (focused.name === 'drogue') {
      const drugs = activeDrugs(interaction.guildId).filter(d => d.toLowerCase().includes(focused.value.toLowerCase()));
      return interaction.respond(drugs.slice(0, 25).map(d => ({ name: `${d} (en cours)`, value: d })));
    }
    await interaction.respond(searchPlayers(interaction.guildId, focused.value).map(n => ({ name: n, value: n })));
  },

  async execute(interaction) {
    const gid = interaction.guildId;
    const sub = interaction.options.getSubcommand();
    const player = interaction.options.getString('joueur')?.trim() || null;
    const reason = interaction.options.getString('raison') ?? null;
    const by = interaction.user.id;

    if (sub === 'lancer') {
      const minutes = interaction.options.getInteger('duree') ?? 30;
      const start = Date.now() - 60_000; // 1 min de marge si quelqu'un a déjà commencé à déposer
      const end = Date.now() + minutes * 60_000;
      const id = addRestockWindow(gid, { start, end, player, reason, by });
      return interaction.reply({
        content: `📦 **Réappro #${id} lancée** jusqu'à ${time(end, 't')} (${minutes} min) pour ${player ? `**${player}**` : '**tout le monde**'}.\nTous les dépôts de drogue pendant ce temps comptent en **réappro** (pas dans les ventes).`,
      });
    }

    if (sub === 'periode') {
      const dateStr = interaction.options.getString('date') ?? new Date().toLocaleDateString('fr-FR').slice(0, 5);
      const start = parseDate(dateStr, interaction.options.getString('debut'));
      let end = parseDate(dateStr, interaction.options.getString('fin'));
      if (start == null || end == null) return interaction.reply({ content: '❌ Heure ou date invalide. Exemple : `debut:21h30 fin:22h10 date:30/11`.', ...EPHEMERAL });
      if (end <= start) end += 86_400_000; // ex : 23h30 → 00h30 le lendemain
      if (end - start > 12 * 3_600_000) return interaction.reply({ content: '❌ 12 heures maximum.', ...EPHEMERAL });
      const id = addRestockWindow(gid, { start, end: end + 59_999, player, reason, by });
      return interaction.reply({
        content: `📦 **Réappro #${id} enregistrée** : ${time(start, 'f')} → ${time(end, 't')} pour ${player ? `**${player}**` : '**tout le monde**'}.\n✅ Les ventes, salaires et le tableau sont **recalculés** : ces dépôts ne comptent plus comme invendus.`,
      });
    }

    if (sub === 'terminer') {
      const drug = interaction.options.getString('drogue')?.trim() || null;
      addRestockCut(gid, drug);
      const ended = await finishLive(gid, drug);
      return interaction.reply({
        content: `⏹️ **Réappro terminée**${drug ? ` pour **${drug}**` : ''} : les prochains dépôts ${drug ? `de ${drug} ` : 'de drogue '}compteront de nouveau normalement (invendus).${ended.length ? `
📦 Clôturé : ${ended.join(', ')}` : ''}`,
      });
    }

    if (sub === 'liste') {
      const list = getRestockWindows(gid).slice(-15).reverse();
      return interaction.reply({ content: list.length ? `📦 **Réappros déclarées**\n${list.map(line).join('\n')}` : 'Aucune réappro déclarée.', ...EPHEMERAL });
    }

    const id = interaction.options.getInteger('numero');
    return interaction.reply({
      content: removeRestockWindow(gid, id) ? `🗑️ Réappro #${id} supprimée : les ventes sont recalculées.` : '❌ Numéro introuvable (voir `/reappro liste`).',
      ...EPHEMERAL,
    });
  },
};
