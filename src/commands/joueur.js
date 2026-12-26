import { SlashCommandBuilder, PermissionFlagsBits } from 'discord.js';
import { computeStats } from '../stats.js';
import { getEvents, getSettings, searchPlayers } from '../db.js';
import { classify } from '../parser.js';
import { moneyCheck, purityLines } from '../report.js';
import { buildEmbeds, sendPages, fmt, money, time, EPHEMERAL } from '../utils.js';

export default {
  data: new SlashCommandBuilder()
    .setName('joueur')
    .setDescription('Détail des mouvements d\'un membre sur la période')
    .addStringOption(o => o.setName('nom').setDescription('Nom RP').setRequired(true).setAutocomplete(true))
    .addStringOption(o => o.setName('logs').setDescription("Voir ses logs du coffre, jour par jour avec l'heure").addChoices(
      { name: '📜 Tous ses logs (drogue, argent sale, armes, objets…)', value: 'tout' },
      { name: "🌿 Seulement la drogue (avec comment c'est compté)", value: 'drogue' },
      { name: "💰 Seulement l'argent sale", value: 'argent' }))
    .addBooleanOption(o => o.setName('details').setDescription('Lister chaque dépôt classé en réappro / déposé sans l’avoir pris / gros retrait (défaut : non)'))
    .addIntegerOption(o => o.setName('jours').setDescription('Remonter X jours en arrière (défaut : la semaine en cours)').setMinValue(1).setMaxValue(60)),

  async autocomplete(interaction) {
    const q = interaction.options.getFocused();
    await interaction.respond(searchPlayers(interaction.guildId, q).map(n => ({ name: n, value: n })));
  },

  async execute(interaction) {
    const name = interaction.options.getString('nom');
    const days = interaction.options.getInteger('jours');
    const since = days ? Date.now() - days * 86_400_000 : undefined;
    const { players } = computeStats(interaction.guildId, { since });
    const p = players.find(x => x.name.toLowerCase() === name.toLowerCase());
    if (!p) return interaction.reply({ content: `❌ Aucun log pour **${name}** sur ${days ? `les ${days} derniers jours` : 'la semaine'}.`, ...EPHEMERAL });

    const blocks = [
      `💰 Argent sale ramené : **${money(p.cashIn)}**${p.cashMoved ? ` *(déposé ${money(p.cashDeposited)} dont ${money(p.cashMoved)} déjà pris dans un coffre : pas compté)*` : ''} · retiré : ${money(p.cashOut)}${p.cashExpired ? `\n-# ⏱️ ${money(p.cashExpired)} repris dans un coffre il y a trop longtemps (/config argent-sale) : redéposé, il compte comme ramené` : ''}\n🌿 Total vendu : **${fmt(p.totalSold)}** · 💵 Salaire : **${money(p.salary)}**${moneyCheck(p) ? `\n${moneyCheck(p)}` : ''}`,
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
    const details = interaction.options.getBoolean('details') ?? false;
    if (details && p.restocks.length) {
      blocks.push('**📦 Dépôts classés en réappro**\n' + p.restocks.map(r =>
        `${time(r.ts, 'f')} — ${fmt(r.qty)}x ${r.item} · \`${r.message_id}\``).join('\n'));
    }
    if (details && p.extras.length) {
      blocks.push('**📥 Déposé sans l\'avoir pris** *(ni vente, ni invendu)*\n' + p.extras.map(r =>
        `${time(r.ts, 'f')} — ${fmt(r.qty)}x ${r.rawItem ?? r.item} · \`${r.message_id}\``).join('\n'));
    }
    if (details && p.moves.length) {
      blocks.push('**🚚 Gros retraits**\n' + p.moves.map(r =>
        `${time(r.ts, 'f')} — ${fmt(r.qty)}x ${r.item} · \`${r.message_id}\``).join('\n'));
    }
    // 📜 Ses logs du coffre, jour par jour, avec l'heure
    const mode = interaction.options.getString('logs');
    if (mode) blocks.push(...logBlocks(interaction.guildId, p, mode, since));

    return sendPages(interaction, buildEmbeds(`👤 ${p.name}${days ? ` — ${days} derniers jours` : ''}`, blocks, {
      footer: details ? 'Erreur de classement ? /corriger <id du message>' : 'Liste de chaque dépôt réappro : details:True · Tous ses logs : logs:…',
    }));
  },
};

const DAY = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Paris' });
const HOUR = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Europe/Paris' });
const ICON = { drogue: '🌿', argent: '💰' };

/** Tous les logs du joueur, regroupés par jour : heure · a pris / a déposé · quantité · objet (+ comment c'est compté). */
function logBlocks(guildId, p, mode, since) {
  const status = new Map(p.log.map(l => [l.id, l.status]));
  const start = since ?? getSettings(guildId).period_start;
  const events = getEvents(guildId, start)
    .filter(e => e.player.toLowerCase() === p.name.toLowerCase())
    .filter(e => mode === 'tout' || classify(e.item, guildId) === mode)
    .sort((a, b) => a.ts - b.ts);
  if (!events.length) return ['**📜 Logs** : aucun.'];

  const taken = events.filter(e => e.action === 'retrait'), given = events.filter(e => e.action !== 'retrait');
  const title = { tout: 'du coffre', drogue: 'de drogue', argent: "d'argent sale" }[mode];
  const out = [`## 📜 Logs ${title} (${events.length})\n📤 ${taken.length} retrait(s) · 📥 ${given.length} dépôt(s) · heures de Paris`];
  let day = null, lines = [];
  const flush = () => {
    if (lines.length) out.push(`### 📅 ${day.charAt(0).toUpperCase()}${day.slice(1)}\n${lines.join('\n')}`);
    lines = [];
  };
  for (const e of events) {
    const d = DAY.format(e.ts);
    if (d !== day) { flush(); day = d; }
    const icon = ICON[classify(e.item, guildId)] ?? '📦';
    const verb = e.action === 'retrait' ? '📤 a pris' : '📥 a déposé';
    const st = status.get(e.message_id);
    lines.push(`\`${HOUR.format(e.ts)}\` ${verb} **${fmt(e.qty)}x** ${icon} ${e.rawItem ?? e.item}${e.override === 'ignorer' ? ' · 🚫 ignoré' : ''}${st ? `\n-# └ ${st}` : ''}`);
  }
  flush();
  return out;
}
