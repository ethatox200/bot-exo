import { SlashCommandBuilder } from 'discord.js';
import { db, getAliases, getSettings, realName, searchPlayers, setSetting } from '../db.js';
import { logAction } from '../audit.js';
import { computeStats } from '../stats.js';
import { EPHEMERAL } from '../utils.js';

/**
 * 🚫 Retirer un joueur du classement (tableau, bilan, récaps, salaires).
 * Ses logs restent enregistrés et le stock du coffre ne change pas : on peut le remettre à tout moment.
 */
export default {
  data: new SlashCommandBuilder()
    .setName('classement')
    .setDescription('Retire / remet un joueur dans le classement (tableau, bilan, salaires)')
    .addSubcommand(sc => sc.setName('retirer').setDescription('Retire un joueur du classement (ex : a quitté le groupe, compte test)')
      .addStringOption(o => o.setName('joueur').setDescription('Nom RP').setRequired(true).setAutocomplete(true)))
    .addSubcommand(sc => sc.setName('remettre').setDescription('Remet un joueur dans le classement')
      .addStringOption(o => o.setName('joueur').setDescription('Nom RP').setRequired(true).setAutocomplete(true)))
    .addSubcommand(sc => sc.setName('fusionner').setDescription('2 noms = la même personne : tout ce qui est fait sous l\'ancien nom compte pour le bon')
      .addStringOption(o => o.setName('ancien').setDescription('Nom à faire disparaître (ex : Mamade)').setRequired(true).setAutocomplete(true))
      .addStringOption(o => o.setName('garder').setDescription('Nom à garder (ex : Mamadou)').setRequired(true).setAutocomplete(true)))
    .addSubcommand(sc => sc.setName('separer').setDescription('Annule une fusion de noms')
      .addStringOption(o => o.setName('ancien').setDescription('Nom fusionné').setRequired(true).setAutocomplete(true)))
    .addSubcommand(sc => sc.setName('liste').setDescription('Joueurs retirés du classement et noms fusionnés')),

  async autocomplete(interaction) {
    const sub = interaction.options.getSubcommand();
    const q = interaction.options.getFocused().toLowerCase();
    const s = getSettings(interaction.guildId);
    // Les noms déjà fusionnés n'apparaissent plus dans la recherche : on les propose pour « separer » / « ancien »
    const raw = db.prepare('SELECT DISTINCT player FROM events WHERE guild_id = ? AND player LIKE ? ORDER BY player LIMIT 25')
      .all(interaction.guildId, `%${q}%`).map(r => r.player);
    // Noms tels qu'ils apparaissent dans le classement de la semaine (logs + braquages + corrections)
    const ranked = () => [...new Set([...computeStats(interaction.guildId).players.map(p => p.name), ...raw])]
      .filter(n => n.toLowerCase().includes(q));
    const list = sub === 'remettre' ? (s.hidden_players ?? []).filter(n => n.toLowerCase().includes(q))
      : sub === 'retirer' ? ranked()
      : sub === 'separer' ? Object.keys(s.player_aliases ?? {}).filter(n => n.includes(q))
        : sub === 'fusionner' && interaction.options.getFocused(true).name === 'ancien' ? ranked()
          : searchPlayers(interaction.guildId, q);
    await interaction.respond(list.slice(0, 25).map(n => ({ name: n.slice(0, 100), value: n.slice(0, 100) })));
  },

  async execute(interaction) {
    const gid = interaction.guildId;
    const sub = interaction.options.getSubcommand();
    const hidden = getSettings(gid).hidden_players ?? [];

    const aliases = getAliases(gid);

    if (sub === 'liste') {
      const merged = Object.entries(aliases);
      return interaction.reply({
        content: [
          hidden.length ? `🚫 **Retirés du classement** :\n${hidden.map(n => `• ${n}`).join('\n')}` : '🚫 Personne n\'est retiré du classement.',
          merged.length ? `🔗 **Noms fusionnés** :\n${merged.map(([a, b]) => `• ${a} → **${b}**`).join('\n')}` : '🔗 Aucun nom fusionné.',
        ].join('\n\n').slice(0, 2000),
        allowedMentions: { parse: [] },
        ...EPHEMERAL,
      });
    }

    if (sub === 'fusionner') {
      const typed = interaction.options.getString('ancien').trim();
      // Orthographe exacte vue dans les logs (majuscules)
      const oldName = db.prepare('SELECT player FROM events WHERE guild_id = ? AND lower(player) = lower(?) LIMIT 1').get(gid, typed)?.player ?? typed;
      const keep = interaction.options.getString('garder').trim();
      const target = realName(aliases, keep); // si « garder » est lui-même fusionné, on suit jusqu'au vrai nom
      if (target.toLowerCase() === oldName.toLowerCase()) return interaction.reply({ content: '❌ Ce sont déjà les mêmes noms.', ...EPHEMERAL });
      const next = { ...aliases, [oldName.toLowerCase()]: target };
      // Ceux qui pointaient vers l'ancien nom pointent maintenant vers le bon
      for (const [k, v] of Object.entries(next)) if (v.toLowerCase() === oldName.toLowerCase()) next[k] = target;
      setSetting(gid, 'player_aliases', next);
      logAction(interaction.client, gid, interaction.user, `a fusionné **${oldName}** dans **${target}**`, 0x3498db).catch(() => {});
      return interaction.reply({
        content: `🔗 **${oldName}** → **${target}** : c'est la même personne.\nTout ce qui est fait sous le nom **${oldName}** (ventes, argent sale, armes, braquages, corrections) compte maintenant pour **${target}**, aussi les prochains logs.\n-# Erreur ? \`/classement separer ancien:${oldName}\``,
        allowedMentions: { parse: [] },
      });
    }

    if (sub === 'separer') {
      const oldName = interaction.options.getString('ancien').trim().toLowerCase();
      if (!aliases[oldName]) return interaction.reply({ content: '❌ Ce nom n\'est pas fusionné (voir `/classement liste`).', ...EPHEMERAL });
      const { [oldName]: was, ...rest } = aliases;
      setSetting(gid, 'player_aliases', rest);
      logAction(interaction.client, gid, interaction.user, `a séparé **${oldName}** de **${was}**`, 0x3498db).catch(() => {});
      return interaction.reply({ content: `✂️ **${oldName}** n'est plus fusionné avec **${was}** : ils comptent de nouveau séparément.`, allowedMentions: { parse: [] } });
    }

    const input = interaction.options.getString('joueur').trim();
    const exists = (n) => n.toLowerCase() === input.toLowerCase();

    if (sub === 'retirer') {
      if (hidden.some(exists)) return interaction.reply({ content: `**${input}** est déjà retiré du classement.`, ...EPHEMERAL });
      const name = searchPlayers(gid, input).find(exists) ?? input;
      setSetting(gid, 'hidden_players', [...hidden, name]);
      logAction(interaction.client, gid, interaction.user, `a retiré **${name}** du classement`, 0xe74c3c).catch(() => {});
      return interaction.reply({
        content: `🚫 **${name}** est retiré du classement (tableau, bilan, récaps, salaires).\n-# Ses logs restent enregistrés. Pour le remettre : \`/classement remettre joueur:${name}\``,
        allowedMentions: { parse: [] },
      });
    }

    if (!hidden.some(exists)) return interaction.reply({ content: `**${input}** n'est pas retiré du classement.`, ...EPHEMERAL });
    setSetting(gid, 'hidden_players', hidden.filter(n => !exists(n)));
    logAction(interaction.client, gid, interaction.user, `a remis **${input}** dans le classement`, 0x2ecc71).catch(() => {});
    return interaction.reply({ content: `✅ **${input}** est de nouveau dans le classement.`, allowedMentions: { parse: [] } });
  },
};
