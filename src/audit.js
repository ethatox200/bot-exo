import { EmbedBuilder } from 'discord.js';
import { getSettings } from './db.js';

// Commandes de simple consultation : pas journalisées
const READ_ONLY = new Set([
  'bilan', 'joueur', 'historique',
  'stock voir', 'payer statut', 'config voir', 'alertes voir', 'prix voir', 'lier liste',
]);

// Actions les plus sensibles (mises en rouge)
const SENSITIVE = new Set([
  'corriger', 'nouvelle-periode', 'stock corriger', 'payer membre', 'payer tous', 'payer annuler',
  'config role', 'config salaire', 'config seuils', 'prix definir', 'prix supprimer', 'prix tolerance', 'journal salon',
]);

/** "payer membre" à partir d'une interaction */
function commandPath(interaction) {
  const group = interaction.options.getSubcommandGroup(false);
  const sub = interaction.options.getSubcommand(false);
  return [interaction.commandName, group, sub].filter(Boolean).join(' ');
}

/** "nom:Ruben montant:500" */
function formatOptions(options = []) {
  const out = [];
  for (const o of options) {
    if (o.options) { out.push(...formatOptions(o.options).split(' ').filter(Boolean)); continue; }
    let v = o.value;
    if (o.user) v = `@${o.user.username}`;
    else if (o.role) v = `@${o.role.name}`;
    else if (o.channel) v = `#${o.channel.name}`;
    else if (o.attachment) v = `📎${o.attachment.name}`;
    out.push(`${o.name}:${String(v).slice(0, 80)}`);
  }
  return out.join(' ');
}

async function send(client, guildId, embed) {
  const channelId = getSettings(guildId).audit_channel;
  if (!channelId) return;
  const channel = await client.channels.fetch(channelId).catch(() => null);
  await channel?.send({ embeds: [embed.setTimestamp()], allowedMentions: { parse: [] } }).catch(() => {});
}

/** Journalise une commande exécutée avec succès. */
export async function logCommand(interaction) {
  const path = commandPath(interaction);
  if (READ_ONLY.has(path)) return;
  const opts = formatOptions(interaction.options.data);
  await send(interaction.client, interaction.guildId, new EmbedBuilder()
    .setColor(SENSITIVE.has(path) || SENSITIVE.has(interaction.commandName) ? 0xe74c3c : 0x95a5a6)
    .setAuthor({ name: interaction.member?.displayName ?? interaction.user.username, iconURL: interaction.user.displayAvatarURL() })
    .setDescription(`<@${interaction.user.id}> a utilisé **/${path}**${opts ? `\n\`${opts.slice(0, 900)}\`` : ''}\n-# dans <#${interaction.channelId}>`));
}

/** Message système dans le journal (ex : ligne de log non comprise). */
export async function logSystem(client, guildId, text, color = 0xe67e22) {
  await send(client, guildId, new EmbedBuilder().setColor(color).setDescription(text));
}

/** Journalise une action faite par bouton (ex : candidature acceptée). */
export async function logAction(client, guildId, user, text, color = 0x95a5a6) {
  await send(client, guildId, new EmbedBuilder()
    .setColor(color)
    .setAuthor({ name: user.username, iconURL: user.displayAvatarURL?.() })
    .setDescription(`<@${user.id}> ${text}`));
}
