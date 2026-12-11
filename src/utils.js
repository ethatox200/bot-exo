import { EmbedBuilder, MessageFlags, PermissionFlagsBits } from 'discord.js';

const POST_PERMS = [
  [PermissionFlagsBits.ViewChannel, 'Voir le salon'],
  [PermissionFlagsBits.SendMessages, 'Envoyer des messages'],
  [PermissionFlagsBits.EmbedLinks, 'Intégrer des liens'],
  [PermissionFlagsBits.ReadMessageHistory, 'Voir les anciens messages'],
];

/**
 * Récupère le salon donné via l'option `salon` ou `id`, et vérifie que le bot peut y poster.
 * Retourne le salon, ou null après avoir répondu avec l'erreur.
 */
export async function resolvePostChannel(interaction) {
  const rawId = interaction.options.getString('id')?.replace(/\D/g, '');
  const channel = interaction.options.getChannel('salon')
    ?? (rawId ? await interaction.client.channels.fetch(rawId).catch(() => null) : null);

  let error = null;
  if (!channel) {
    error = rawId
      ? `❌ Le bot ne trouve pas le salon \`${rawId}\`. Donne au rôle **MBC** la permission **Voir le salon**, puis réessaie.`
      : '❌ Choisis un `salon` ou donne son `id`.';
  } else if (channel.guildId !== interaction.guildId || !channel.isTextBased()) {
    error = '❌ Ce salon n\'est pas un salon texte de ce serveur.';
  } else {
    const perms = channel.permissionsFor(interaction.guild.members.me);
    const missing = POST_PERMS.filter(([flag]) => !perms?.has(flag)).map(([, label]) => `**${label}**`);
    if (missing.length) {
      error = `⚠️ Le bot ne peut pas poster dans ${channel}.\nIl lui manque : ${missing.join(', ')}.\n→ Modifier le salon/la catégorie → Permissions → ajoute le rôle **MBC** et coche ces cases.`;
    }
  }

  if (error) {
    await interaction.reply({ content: error, flags: MessageFlags.Ephemeral });
    return null;
  }
  return channel;
}

export const fmt = (n) => n.toLocaleString('fr-FR');
export const money = (n) => `${fmt(n)} $`;
export const time = (ts, style = 'f') => `<t:${Math.floor(ts / 1000)}:${style}>`;
export const EPHEMERAL = { flags: MessageFlags.Ephemeral };

/** Membre avec la permission Administrateur sur le serveur : mêmes droits que le rôle de gestion du bot. */
export const isAdmin = (member) => !!member?.permissions?.has?.(PermissionFlagsBits.Administrator);

/**
 * "25/12" ou "25/12/2026" (+ "21h", "21:30") -> timestamp (heure locale du serveur, Europe/Paris en prod).
 * Retourne null si invalide.
 */
export function parseDate(dateStr, timeStr = '00:00') {
  const d = dateStr?.trim().match(/^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2,4}))?$/);
  const t = timeStr?.trim().toLowerCase().match(/^(\d{1,2})(?:[h:](\d{2})?)?$/);
  if (!d || !t) return null;
  let year = d[3] ? Number(d[3]) : new Date().getFullYear();
  if (year < 100) year += 2000;
  const date = new Date(year, Number(d[2]) - 1, Number(d[1]), Number(t[1]), Number(t[2] ?? 0));
  if (date.getMonth() !== Number(d[2]) - 1 || Number(t[1]) > 23) return null;
  // Sans année : une date passée depuis plus de 2 mois = l'année prochaine (en décembre, "05/01" = janvier prochain)
  if (!d[3] && date.getTime() < Date.now() - 60 * 86_400_000) date.setFullYear(year + 1);
  return date.getTime();
}

/** Découpe des blocs de texte en plusieurs embeds (limite Discord ~4096 caractères). */
export function buildEmbeds(title, blocks, { color = 0x5865f2, footer } = {}) {
  const pages = [];
  let current = '';
  // Un bloc trop long pour une page est découpé ligne par ligne (une ligne seule est tronquée)
  const pieces = blocks.flatMap((block) => {
    if (block.length <= 3900) return [block];
    const out = [];
    let chunk = '';
    for (const line of block.split('\n').map(l => l.slice(0, 3900))) {
      if (chunk && chunk.length + line.length + 1 > 3900) { out.push(chunk); chunk = ''; }
      chunk += (chunk ? '\n' : '') + line;
    }
    if (chunk) out.push(chunk);
    return out;
  });
  for (const block of pieces) {
    if (current && current.length + block.length + 2 > 3900) {
      pages.push(current);
      current = '';
    }
    current += (current ? '\n\n' : '') + block;
  }
  if (current || !pages.length) pages.push(current || '*Aucune donnée.*');

  return pages.map((desc, i) => {
    const e = new EmbedBuilder()
      .setColor(color)
      .setTitle(pages.length > 1 ? `${title} (${i + 1}/${pages.length})` : title)
      .setDescription(desc);
    if (footer) e.setFooter({ text: footer });
    return e;
  });
}

/** Envoie la première page en réponse, les suivantes en followUp. */
export async function sendPages(interaction, embeds) {
  const [first, ...rest] = embeds;
  const payload = { embeds: [first] };
  if (interaction.deferred || interaction.replied) await interaction.editReply(payload);
  else await interaction.reply(payload);
  // Les pages suivantes restent privées si la réponse l'était
  const flags = interaction.ephemeral ? MessageFlags.Ephemeral : undefined;
  for (const e of rest) await interaction.followUp({ embeds: [e], flags });
}
