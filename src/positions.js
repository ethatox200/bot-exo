import { readFileSync } from 'node:fs';
import { ActionRowBuilder, AttachmentBuilder, EmbedBuilder, StringSelectMenuBuilder } from 'discord.js';
import { db, getSettings, setSetting } from './db.js';
import { EPHEMERAL } from './utils.js';

/**
 * 🗺️ Positions GPS : un message « panneau » avec la liste des lieux + un menu déroulant.
 * On choisit un lieu → sa capture de carte et sa description s'affichent (visible par soi seul).
 * Les images sont gardées dans la base (les liens Discord des pièces jointes expirent).
 */
db.exec(`
  CREATE TABLE IF NOT EXISTS positions (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id    TEXT NOT NULL,
    name        TEXT NOT NULL,
    description TEXT,
    image       BLOB,
    image_ext   TEXT,
    created_at  INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS positions_map (
    guild_id TEXT PRIMARY KEY,
    image    BLOB NOT NULL,
    ext      TEXT NOT NULL
  );
`);

/** Grande carte générale affichée dans le panneau (optionnelle). */
export const getMap = (guildId) => db.prepare('SELECT image, ext FROM positions_map WHERE guild_id = ?').get(guildId);
export function setMap(guildId, image, ext) {
  if (!image) return db.prepare('DELETE FROM positions_map WHERE guild_id = ?').run(guildId);
  db.prepare('INSERT INTO positions_map (guild_id, image, ext) VALUES (?, ?, ?) ON CONFLICT(guild_id) DO UPDATE SET image = excluded.image, ext = excluded.ext')
    .run(guildId, image, ext);
}

const MAX_PER_MENU = 25;

export const listPositions = (guildId) =>
  db.prepare('SELECT id, name, description FROM positions WHERE guild_id = ? ORDER BY name COLLATE NOCASE').all(guildId);
export const findPosition = (guildId, name) =>
  db.prepare('SELECT * FROM positions WHERE guild_id = ? AND lower(name) = lower(?)').get(guildId, name.trim());
const getPosition = (guildId, id) => db.prepare('SELECT * FROM positions WHERE guild_id = ? AND id = ?').get(guildId, id);

export function addPosition(guildId, name, description, image, ext) {
  return Number(db.prepare('INSERT INTO positions (guild_id, name, description, image, image_ext, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(guildId, name.trim(), description, image, ext, Date.now()).lastInsertRowid);
}
export function updatePosition(guildId, id, fields) {
  const cur = getPosition(guildId, id);
  if (!cur) return false;
  const next = { ...cur, ...fields };
  db.prepare('UPDATE positions SET name = ?, description = ?, image = ?, image_ext = ? WHERE id = ?')
    .run(next.name, next.description, next.image, next.image_ext, id);
  return true;
}
export const deletePosition = (guildId, id) => db.prepare('DELETE FROM positions WHERE guild_id = ? AND id = ?').run(guildId, id).changes > 0;

/** Télécharge une pièce jointe (image) → { buffer, ext } ou une erreur lisible. */
export async function downloadImage(attachment) {
  if (!attachment.contentType?.startsWith('image/')) return { error: '❌ Le fichier doit être une **image** (png, jpg…).' };
  if (attachment.size > 8 * 1024 * 1024) return { error: '❌ Image trop lourde (8 Mo max).' };
  const res = await fetch(attachment.url).catch(() => null);
  if (!res?.ok) return { error: '❌ Impossible de récupérer l\'image, réessaie.' };
  const ext = (attachment.name?.split('.').pop() || 'png').toLowerCase().replace(/[^a-z0-9]/g, '') || 'png';
  return { buffer: Buffer.from(await res.arrayBuffer()), ext };
}

/** Fiche d'un lieu : embed + image en pièce jointe. */
export function positionMessage(p) {
  const file = p.image ? new AttachmentBuilder(Buffer.from(p.image), { name: `position.${p.image_ext || 'png'}` }) : null;
  const embed = new EmbedBuilder()
    .setColor(0xe74c3c)
    .setTitle(`📍 ${p.name}`)
    .setDescription(p.description || '*Pas de description.*');
  if (file) embed.setImage(`attachment://position.${p.image_ext || 'png'}`);
  return { embeds: [embed], files: file ? [file] : [] };
}

/** Message panneau : liste numérotée + menus déroulants (25 lieux par menu, 5 menus max). */
function buildPanel(guild) {
  const list = listPositions(guild.id);
  const embed = new EmbedBuilder()
    .setColor(0xe74c3c)
    .setAuthor({ name: guild.name, iconURL: guild.iconURL() ?? undefined })
    .setTitle('🗺️ ━━ POSITIONS GPS ━━')
    .setDescription([
      list.length ? list.map((p, i) => `**${i + 1}.** 📍 ${p.name}`).join('\n').slice(0, 3800) : '*Aucune position pour l\'instant.*',
      '',
      '👇 **Choisis un lieu dans le menu** pour voir sa carte et sa description *(visible par toi seul)*.',
    ].join('\n'))
    .setFooter({ text: `${guild.name} • Positions` });

  const files = [];
  const map = getMap(guild.id); // grande carte générale (optionnelle)
  if (map) {
    files.push(new AttachmentBuilder(Buffer.from(map.image), { name: `carte.${map.ext}` }));
    embed.setImage(`attachment://carte.${map.ext}`);
  }

  const components = [];
  for (let i = 0; i < Math.min(list.length, MAX_PER_MENU * 5); i += MAX_PER_MENU) {
    const chunk = list.slice(i, i + MAX_PER_MENU);
    components.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
      .setCustomId(`pos:pick:${i}`)
      .setPlaceholder(list.length > MAX_PER_MENU ? `📍 Choisis un lieu (${i + 1}-${i + chunk.length})…` : '📍 Choisis un lieu…')
      .addOptions(chunk.map((p, j) => ({
        label: `${i + j + 1}. ${p.name}`.slice(0, 100),
        description: p.description ? p.description.replace(/\s+/g, ' ').slice(0, 100) : undefined,
        value: String(p.id),
      })))));
  }
  return { embeds: [embed], components, files, attachments: [] };
}

/** Poste un panneau dans un salon et le retient (mis à jour à chaque changement). */
export async function postPanel(channel) {
  const msg = await channel.send(buildPanel(channel.guild));
  const refs = (getSettings(channel.guildId).positions_panels ?? []).filter(r => r.messageId !== msg.id);
  setSetting(channel.guildId, 'positions_panels', [...refs, { channelId: channel.id, messageId: msg.id }].slice(-10));
  return msg;
}

/** Met à jour tous les panneaux déjà postés. Retourne le nombre modifié. */
export async function refreshPanels(client, guild) {
  const kept = [];
  let updated = 0;
  for (const ref of getSettings(guild.id).positions_panels ?? []) {
    const channel = await client.channels.fetch(ref.channelId).catch(() => null);
    const message = await channel?.messages.fetch(ref.messageId).catch(() => null);
    if (!message) continue; // supprimé : on l'oublie
    await message.edit(buildPanel(guild)).then(() => updated++).catch(err => console.error('Panneau positions :', err.message));
    kept.push(ref);
  }
  setSetting(guild.id, 'positions_panels', kept);
  return updated;
}

/** Menu du panneau (ouvert à tous) : affiche le lieu choisi, en privé. */
export async function handlePositionPick(interaction) {
  const p = getPosition(interaction.guildId, Number(interaction.values[0]));
  if (!p) return interaction.reply({ content: '❌ Ce lieu n\'existe plus.', ...EPHEMERAL });
  return interaction.reply({ ...positionMessage(p), ...EPHEMERAL });
}

/** Première fois : on ajoute « Fertilisant Nord » (image fournie avec le bot). */
export function seedPositions(guildId) {
  const s = getSettings(guildId);
  if (s.positions_seeded) return;
  setSetting(guildId, 'positions_seeded', true);
  if (findPosition(guildId, 'Fertilisant Nord')) return;
  try {
    const img = readFileSync(new URL('./assets/positions/fertilisant-nord.png', import.meta.url));
    addPosition(guildId, 'Fertilisant Nord', 'Position du **fertilisant** (nord).', img, 'png');
  } catch (err) {
    console.error('Position par défaut :', err.message);
  }
}
