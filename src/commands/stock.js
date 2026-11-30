import { SlashCommandBuilder, ActionRowBuilder, ModalBuilder, TextInputBuilder, TextInputStyle } from 'discord.js';
import { allItems, getSettings, setSetting, searchItems } from '../db.js';
import { buildStockEmbed, rawStock } from '../stock.js';
import { EPHEMERAL, fmt, resolvePostChannel } from '../utils.js';
import { TEXT_CHANNELS } from './tableau.js';

/** "Weed Pure À 99 : 430", "Weed Pure À 99 = 430", "430x Weed Pure À 99", "Weed Pure À 99 x430" */
function parseLine(line) {
  const l = line.trim();
  if (!l || l.startsWith('#')) return null;
  const num = (s) => Number.parseInt(s.replace(/[\s.,_]/g, ''), 10);
  let m = l.match(/^(.+?)\s*[:=]\s*(-?[\d\s.,_]+)\s*\$?$/);
  if (m) return { name: m[1].trim(), qty: num(m[2]) };
  m = l.match(/^([\d\s.,_]+)\s*x\s+(.+)$/i);
  if (m) return { name: m[2].trim(), qty: num(m[1]) };
  m = l.match(/^(.+?)\s+x\s*([\d\s.,_]+)$/i);
  if (m) return { name: m[1].trim(), qty: num(m[2]) };
  return { error: true };
}

/** Garde une copie du stock avant chaque modification (pour /stock annuler). */
function saveUndo(gid) {
  setSetting(gid, 'stock_baseline_prev', { base: getSettings(gid).stock_baseline ?? {}, at: Date.now() });
}

/**
 * Validation du formulaire /stock inventaire : met à jour SEULEMENT les items écrits.
 * Les items absents du formulaire ne sont PAS touchés (évite de tout remettre à 0 par erreur).
 */
export async function handleStockInventory(interaction) {
  const gid = interaction.guildId;
  const before = rawStock(gid);
  // Noms exacts des items connus (pour corriger majuscules / espaces)
  const known = new Map([...new Set([...allItems(gid), ...before.keys()])].map(i => [norm(i), i]));
  const target = new Map();
  const errors = [];
  for (const raw of interaction.fields.getTextInputValue('lines').split('\n')) {
    const p = parseLine(raw);
    if (!p) continue;
    if (p.error || !Number.isInteger(p.qty) || p.qty < 0) { errors.push(`\`${raw.trim().slice(0, 60)}\` (format)`); continue; }
    const name = known.get(norm(p.name)) ?? p.name;
    target.set(name, p.qty);
  }
  if (errors.length && !target.size) {
    return interaction.reply({ content: `❌ Rien n'a été modifié. Lignes incorrectes :\n${errors.join('\n')}`.slice(0, 2000), ...EPHEMERAL });
  }

  // Seuls les items écrits sont modifiés ; les autres gardent leur valeur actuelle
  const now = Date.now();
  saveUndo(gid);
  const base = { ...getSettings(gid).stock_baseline };
  for (const [item, qty] of target) base[item] = { qty, ts: now };
  setSetting(gid, 'stock_baseline', base);

  const changes = [...target]
    .filter(([item, qty]) => (before.get(item) ?? 0) !== qty)
    .map(([item, qty]) => `• ${item} : ${fmt(before.get(item) ?? 0)} → **${fmt(qty)}**`);
  return interaction.reply({
    content: [
      `✅ **Inventaire mis à jour** (${changes.length} changement${changes.length > 1 ? 's' : ''}). Les items non écrits n'ont pas été touchés.`,
      '-# Erreur ? `/stock annuler` remet le stock comme avant.',
      ...changes.slice(0, 25),
      changes.length > 25 ? `*… et ${changes.length - 25} autres*` : '',
      errors.length ? `\n⚠️ Lignes ignorées :\n${errors.join('\n')}` : '',
    ].filter(Boolean).join('\n').slice(0, 2000),
    embeds: [buildStockEmbed(gid)],
    ...EPHEMERAL,
  });
}

const norm = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

export default {
  data: new SlashCommandBuilder()
    .setName('stock')
    .setDescription('Stock du coffre (tous les items)')
    .addSubcommand(sc => sc.setName('voir').setDescription('Affiche le stock actuel du coffre'))
    .addSubcommand(sc => sc.setName('annuler').setDescription('Annule la dernière correction du stock (inventaire ou corriger)'))
    .addSubcommand(sc => sc
      .setName('salon')
      .setDescription('Choisis le salon où le stock est affiché et mis à jour automatiquement')
      .addChannelOption(o => o.setName('salon').setDescription('Salon du stock').addChannelTypes(...TEXT_CHANNELS))
      .addStringOption(o => o.setName('id').setDescription('…ou l\'identifiant du salon (clic droit → Copier l\'identifiant)')))
    .addSubcommand(sc => sc
      .setName('inventaire')
      .setDescription("Corrige plusieurs items d'un coup (seuls les items écrits sont modifiés)"))
    .addSubcommand(sc => sc
      .setName('corriger')
      .setDescription('Indique la quantité RÉELLE d\'un item dans le coffre (le bot repart de là)')
      .addStringOption(o => o.setName('item').setDescription('Ex : Weed Pure À 99, Argent Sale, Boîtier Darknet').setRequired(true).setAutocomplete(true))
      .addIntegerOption(o => o.setName('quantite').setDescription('Quantité réelle actuellement dans le coffre').setRequired(true).setMinValue(0))),

  async autocomplete(interaction) {
    const q = interaction.options.getFocused();
    const items = searchItems(interaction.guildId, q).slice(0, 25);
    await interaction.respond(items.map(i => ({ name: i, value: i })));
  },

  async execute(interaction) {
    const gid = interaction.guildId;
    const sub = interaction.options.getSubcommand();
    if (sub === 'voir') {
      return interaction.reply({ embeds: [buildStockEmbed(gid)] });
    }

    if (sub === 'salon') {
      const channel = await resolvePostChannel(interaction);
      if (!channel) return;
      const message = await channel.send({ embeds: [buildStockEmbed(gid)] });
      setSetting(gid, 'stock_message', { channelId: channel.id, messageId: message.id });
      return interaction.reply({
        content: `✅ Le stock est maintenant affiché dans ${channel} et se met à jour à chaque log.\n*(Il est retiré du tableau des ventes. Épingle le message ; pour le déplacer, relance \`/stock salon\`.)*`,
        ...EPHEMERAL,
      });
    }

    if (sub === 'annuler') {
      const prev = getSettings(gid).stock_baseline_prev;
      if (!prev) return interaction.reply({ content: '❌ Rien à annuler.', ...EPHEMERAL });
      setSetting(gid, 'stock_baseline', prev.base);
      setSetting(gid, 'stock_baseline_prev', null);
      return interaction.reply({ content: '↩️ Dernière correction du stock annulée.', embeds: [buildStockEmbed(gid)], ...EPHEMERAL });
    }

    if (sub === 'inventaire') {
      // Pré-rempli avec ce que le bot pense qu'il y a dans le coffre
      const current = [...rawStock(gid)].sort(([a], [b]) => a.localeCompare(b, 'fr'));
      // On s'arrête avant 4000 caractères SUR UNE LIGNE COMPLÈTE (jamais "430" coupé en "43")
      let text = '';
      for (const [item, q] of current) {
        const line = `${item} : ${Math.max(0, q)}`;
        if (text.length + line.length + 1 > 4000) break;
        text += (text ? '\n' : '') + line;
      }
      return interaction.showModal(new ModalBuilder().setCustomId('stock:inventory').setTitle('📦 Contenu réel du coffre')
        .addComponents(new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('lines').setStyle(TextInputStyle.Paragraph).setMaxLength(4000)
            .setLabel('Nom : quantité (seules ces lignes changent)')
            .setPlaceholder('Weed Pure À 99 : 430\nCocaine Pure À 90 : 120\nArgent Sale : 45000')
            .setRequired(false)
            .setValue(text),
        )));
    }

    // Nom exact tel que dans les logs (majuscules / accents corrigés)
    const typed = interaction.options.getString('item').trim();
    const item = allItems(gid).find(i => norm(i) === norm(typed)) ?? typed;
    const qty = interaction.options.getInteger('quantite');
    saveUndo(gid);
    const base = { ...getSettings(gid).stock_baseline, [item]: { qty, ts: Date.now() } };
    setSetting(gid, 'stock_baseline', base);
    return interaction.reply({
      content: `✅ Stock de **${item}** fixé à **${fmt(qty)}**. Le bot suit les mouvements à partir de maintenant.`,
      embeds: [buildStockEmbed(gid)],
      ...EPHEMERAL,
    });
  },
};
