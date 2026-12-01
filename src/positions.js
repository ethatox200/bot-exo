import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, StringSelectMenuBuilder } from 'discord.js';
import { db, getSettings, setSetting } from './db.js';
import { EPHEMERAL } from './utils.js';

/**
 * 🗺️ Positions GPS, comme la carte de GTA :
 *  - un grand message avec la carte et des points numérotés dessus (le bot dessine l'image)
 *  - un menu déroulant : on choisit un lieu → sa capture et sa description (visible par soi seul)
 * Chaque point est placé sur une grille (ex : F4), voir /position grille.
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
const cols = db.prepare('PRAGMA table_info(positions)').all().map(c => c.name);
if (!cols.includes('x')) db.exec('ALTER TABLE positions ADD COLUMN x REAL'); // 0 → 1 (gauche → droite)
if (!cols.includes('y')) db.exec('ALTER TABLE positions ADD COLUMN y REAL'); // 0 → 1 (haut → bas)
if (!cols.includes('photo')) db.exec('ALTER TABLE positions ADD COLUMN photo BLOB'); // photo de l'endroit (en plus de la capture GPS)
if (!cols.includes('photo_ext')) db.exec('ALTER TABLE positions ADD COLUMN photo_ext TEXT');
if (!cols.includes('emoji')) db.exec('ALTER TABLE positions ADD COLUMN emoji TEXT'); // emoji du lieu (carte + bouton)

const MAX_PER_MENU = 25;
const DEFAULT_MAP = readFileSync(new URL('./assets/positions/carte-gta.png', import.meta.url));

// ─── Grille : colonnes A → T, lignes 1 → 14 ───────────────────────────────────
export const GRID_COLS = 20;
export const GRID_ROWS = 14;
const LETTERS = 'ABCDEFGHIJKLMNOPQRST';

/** "F4" → { x, y } (centre de la case), sinon null. */
export function parseCell(text) {
  const m = /^\s*([a-t])\s*-?\s*(\d{1,2})\s*$/i.exec(text ?? '');
  if (!m) return null;
  const col = LETTERS.indexOf(m[1].toUpperCase());
  const row = Number(m[2]);
  if (row < 1 || row > GRID_ROWS) return null;
  return { x: (col + 0.5) / GRID_COLS, y: (row - 0.5) / GRID_ROWS };
}
export const cellOf = (p) => (p.x == null ? null
  : `${LETTERS[Math.min(GRID_COLS - 1, Math.floor(p.x * GRID_COLS))]}${Math.min(GRID_ROWS, Math.floor(p.y * GRID_ROWS) + 1)}`);

// ─── Données ──────────────────────────────────────────────────────────────────
export const listPositions = (guildId) =>
  db.prepare('SELECT id, name, description, x, y, emoji FROM positions WHERE guild_id = ? ORDER BY name COLLATE NOCASE').all(guildId);
export const findPosition = (guildId, name) =>
  db.prepare('SELECT * FROM positions WHERE guild_id = ? AND lower(name) = lower(?)').get(guildId, name.trim());
const getPosition = (guildId, id) => db.prepare('SELECT * FROM positions WHERE guild_id = ? AND id = ?').get(guildId, id);

export function addPosition(guildId, name, description, image, ext, spot = null, photo = null, emoji = null) {
  return Number(db.prepare('INSERT INTO positions (guild_id, name, description, image, image_ext, created_at, x, y, photo, photo_ext, emoji) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(guildId, name.trim(), description, image, ext, Date.now(), spot?.x ?? null, spot?.y ?? null, photo?.buffer ?? null, photo?.ext ?? null, emoji).lastInsertRowid);
}
export function updatePosition(guildId, id, fields) {
  const cur = getPosition(guildId, id);
  if (!cur) return false;
  const n = { ...cur, ...fields };
  db.prepare('UPDATE positions SET name = ?, description = ?, image = ?, image_ext = ?, x = ?, y = ?, photo = ?, photo_ext = ?, emoji = ? WHERE id = ?')
    .run(n.name, n.description, n.image, n.image_ext, n.x, n.y, n.photo, n.photo_ext, n.emoji, id);
  return true;
}

// ─── Emojis des lieux ─────────────────────────────────────────────────────────
export const DEFAULT_EMOJI = '📍';
export const emojiOf = (p) => p.emoji || DEFAULT_EMOJI;

/** Texte tapé → emoji valide (emoji classique ou emoji du serveur <:nom:id>), sinon null. */
export function parseEmoji(text) {
  const t = (text ?? '').trim();
  const custom = /^<a?:\w{2,32}:\d{15,25}>$/.exec(t);
  if (custom) return t;
  // Un seul emoji (avec ses variantes : couleur de peau, drapeaux, ZWJ…)
  const seg = [...new Intl.Segmenter('fr', { granularity: 'grapheme' }).segment(t)];
  if (seg.length !== 1 || !/\p{Extended_Pictographic}|\p{Regional_Indicator}|[\u{1F1E6}-\u{1F1FF}]/u.test(t)) return null;
  return t;
}

/**
 * Image d'un emoji pour la dessiner sur la carte : dessins Twemoji (libres) ou emoji du serveur.
 * Gardée en mémoire. null si téléchargement impossible (on dessine alors un rond de couleur).
 */
const emojiCache = new Map();
async function emojiPng(emoji, size) {
  const key = `${emoji}|${size}`;
  if (emojiCache.has(key)) return emojiCache.get(key);
  let url;
  const custom = /^<(a?):\w+:(\d+)>$/.exec(emoji);
  if (custom) {
    url = `https://cdn.discordapp.com/emojis/${custom[2]}.png?size=96`;
  } else {
    let cps = [...emoji].map(c => c.codePointAt(0).toString(16));
    if (!cps.includes('200d')) cps = cps.filter(c => c !== 'fe0f'); // règle des noms de fichiers Twemoji
    url = `https://cdn.jsdelivr.net/gh/jdecked/twemoji@latest/assets/svg/${cps.join('-')}.svg`;
  }
  let png = null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (res.ok) png = await sharp(Buffer.from(await res.arrayBuffer()), { density: 300 }).resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
  } catch { /* pas d'internet / emoji inconnu : rond de couleur */ }
  if (png && emojiCache.size < 500) emojiCache.set(key, png); // échec : on réessaiera la prochaine fois
  return png;
}
export const deletePosition = (guildId, id) => db.prepare('DELETE FROM positions WHERE guild_id = ? AND id = ?').run(guildId, id).changes > 0;

/** Carte de fond : celle envoyée avec /position carte, sinon la carte GTA fournie avec le bot. */
export const getMap = (guildId) => db.prepare('SELECT image, ext FROM positions_map WHERE guild_id = ?').get(guildId);
export function setMap(guildId, image, ext) {
  if (!image) return db.prepare('DELETE FROM positions_map WHERE guild_id = ?').run(guildId);
  db.prepare('INSERT INTO positions_map (guild_id, image, ext) VALUES (?, ?, ?) ON CONFLICT(guild_id) DO UPDATE SET image = excluded.image, ext = excluded.ext')
    .run(guildId, image, ext);
}
const baseMap = (guildId) => (getMap(guildId)?.image ? Buffer.from(getMap(guildId).image) : DEFAULT_MAP);

/** Télécharge une pièce jointe (image) → { buffer, ext } ou une erreur lisible. */
export async function downloadImage(attachment) {
  if (!attachment.contentType?.startsWith('image/')) return { error: '❌ Le fichier doit être une **image** (png, jpg…).' };
  if (attachment.size > 25 * 1024 * 1024) return { error: '❌ Image trop lourde (25 Mo max).' };
  const res = await fetch(attachment.url).catch(() => null);
  if (!res?.ok) return { error: '❌ Impossible de récupérer l\'image, réessaie.' };
  const ext = (attachment.name?.split('.').pop() || 'png').toLowerCase().replace(/[^a-z0-9]/g, '') || 'png';
  return { buffer: Buffer.from(await res.arrayBuffer()), ext };
}

// ─── Dessin de la carte ───────────────────────────────────────────────────────
const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&apos;' }[c]));
const FONT = 'DejaVu Sans, Arial, sans-serif';

/** Carte avec les points numérotés (style GTA) → PNG. Avec `grid`, ajoute la grille A-T / 1-14. */
export async function renderMap(guildId, { grid = false } = {}) {
  const img = sharp(baseMap(guildId));
  const { width: W, height: H } = await img.metadata();
  const s = Math.max(0.6, W / 1460); // taille des points proportionnelle à l'image
  const parts = [];

  if (grid) {
    for (let c = 0; c <= GRID_COLS; c++) {
      const x = (c / GRID_COLS) * W;
      parts.push(`<line x1="${x}" y1="0" x2="${x}" y2="${H}" stroke="#ffffff" stroke-opacity="0.35" stroke-width="${1.5 * s}"/>`);
      if (c < GRID_COLS) parts.push(`<text x="${x + W / GRID_COLS / 2}" y="${18 * s}" fill="#ffd400" font-family="${FONT}" font-weight="bold" font-size="${17 * s}" text-anchor="middle" stroke="#000" stroke-width="${3 * s}" paint-order="stroke">${LETTERS[c]}</text>`);
    }
    for (let r = 0; r <= GRID_ROWS; r++) {
      const y = (r / GRID_ROWS) * H;
      parts.push(`<line x1="0" y1="${y}" x2="${W}" y2="${y}" stroke="#ffffff" stroke-opacity="0.35" stroke-width="${1.5 * s}"/>`);
      if (r < GRID_ROWS) parts.push(`<text x="${6 * s}" y="${y + H / GRID_ROWS / 2 + 6 * s}" fill="#ffd400" font-family="${FONT}" font-weight="bold" font-size="${17 * s}" stroke="#000" stroke-width="${3 * s}" paint-order="stroke">${r + 1}</text>`);
    }
  }

  // Points : pastille sombre bordée de blanc + emoji du lieu dessus + étiquette avec le nom
  const emojis = [];
  const r = Math.round(19 * s);
  const ePx = Math.round(26 * s);
  for (const p of listPositions(guildId)) {
    if (p.x == null) continue;
    const x = p.x * W;
    const y = p.y * H;
    const label = esc(p.name.slice(0, 30));
    const tw = (label.length * 8.2 + 14) * s; // largeur approximative de l'étiquette
    const lx = x + tw + r + 8 * s > W ? x - r - 6 * s - tw : x + r + 6 * s; // étiquette à gauche si trop près du bord
    const png = await emojiPng(emojiOf(p), ePx);
    parts.push(
      `<circle cx="${x}" cy="${y}" r="${r + 4 * s}" fill="#000000" fill-opacity="0.35"/>`,
      `<circle cx="${x}" cy="${y}" r="${r}" fill="${png ? '#1e1f22' : '#e74c3c'}" fill-opacity="0.92" stroke="#ffffff" stroke-width="${2.5 * s}"/>`,
      `<rect x="${lx}" y="${y - 12 * s}" width="${tw}" height="${24 * s}" rx="${5 * s}" fill="#000000" fill-opacity="0.78"/>`,
      `<text x="${lx + 7 * s}" y="${y + 5 * s}" fill="#ffffff" font-family="${FONT}" font-weight="bold" font-size="${14 * s}">${label}</text>`,
    );
    if (png) {
      emojis.push({
        input: png,
        left: Math.max(0, Math.min(W - ePx, Math.round(x - ePx / 2))),
        top: Math.max(0, Math.min(H - ePx, Math.round(y - ePx / 2))),
      });
    }
  }

  if (!parts.length) return img.jpeg({ quality: 88 }).toBuffer();
  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${parts.join('')}</svg>`);
  return img.composite([{ input: svg, top: 0, left: 0 }, ...emojis]).jpeg({ quality: 88 }).toBuffer();
}

// ─── Messages ─────────────────────────────────────────────────────────────────
/** Fiche d'un lieu : capture GPS + photo de l'endroit (si elle existe) + description. */
export function positionMessage(p) {
  const files = [];
  const cell = cellOf(p);
  const embed = new EmbedBuilder()
    .setColor(0xe74c3c)
    .setTitle(`${emojiOf(p)} ${p.name}`)
    .setDescription([p.description || '*Pas de description.*', cell ? `\n🗺️ Sur la carte : case **${cell}**` : null].filter(Boolean).join('\n'));
  if (p.image) {
    const name = `gps.${p.image_ext || 'png'}`;
    files.push(new AttachmentBuilder(Buffer.from(p.image), { name }));
    embed.setImage(`attachment://${name}`);
  }
  const embeds = [embed];
  if (p.photo) {
    const name = `photo.${p.photo_ext || 'jpg'}`;
    files.push(new AttachmentBuilder(Buffer.from(p.photo), { name }));
    embeds.push(new EmbedBuilder().setColor(0xe74c3c).setDescription('📸 **Sur place**').setImage(`attachment://${name}`));
  }
  return { embeds, files };
}

/** Grand message : la carte en image (affichée en grand, sans cadre) + un bouton par lieu (ou des menus si > 25). */
async function buildPanel(guild) {
  const list = listPositions(guild.id);
  const useButtons = list.length <= 25;
  const content = [
    '# 🗺️ POSITIONS GPS',
    list.length ? list.map(p => `${emojiOf(p)} **${p.name}**${p.x == null ? ' *(pas sur la carte)*' : ''}`).join('\n') : '*Aucune position pour l\'instant.*',
    '',
    `-# 👇 ${useButtons ? 'Clique sur un lieu' : 'Choisis un lieu dans le menu'} pour voir ses photos et sa description (visible par toi seul).`,
  ].join('\n');

  const components = [];
  if (useButtons) {
    for (let i = 0; i < list.length; i += 5) {
      components.push(new ActionRowBuilder().addComponents(list.slice(i, i + 5).map(p => new ButtonBuilder()
        .setCustomId(`pos:show:${p.id}`).setEmoji(emojiOf(p)).setLabel(p.name.slice(0, 80)).setStyle(ButtonStyle.Secondary))));
    }
  }
  for (let i = 0; !useButtons && i < Math.min(list.length, MAX_PER_MENU * 5); i += MAX_PER_MENU) {
    const chunk = list.slice(i, i + MAX_PER_MENU);
    components.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
      .setCustomId(`pos:pick:${i}`)
      .setPlaceholder(list.length > MAX_PER_MENU ? `📍 Choisis un lieu (${i + 1}-${i + chunk.length})…` : '📍 Choisis un lieu…')
      .addOptions(chunk.map(p => ({
        label: p.name.slice(0, 100),
        emoji: emojiOf(p),
        description: p.description ? p.description.replace(/[*_`]/g, '').replace(/\s+/g, ' ').slice(0, 100) : undefined,
        value: String(p.id),
      })))));
  }
  const map = new AttachmentBuilder(await renderMap(guild.id), { name: 'carte-positions.jpg' });
  return { content: content.length > 2000 ? `${content.slice(0, 1990)}…` : content, embeds: [], components, files: [map], attachments: [], allowedMentions: { parse: [] } };
}

/** Poste un panneau dans un salon et le retient (mis à jour à chaque changement). */
export async function postPanel(channel) {
  const msg = await channel.send(await buildPanel(channel.guild));
  const refs = (getSettings(channel.guildId).positions_panels ?? []).filter(r => r.messageId !== msg.id);
  setSetting(channel.guildId, 'positions_panels', [...refs, { channelId: channel.id, messageId: msg.id }].slice(-10));
  return msg;
}

/** Met à jour tous les panneaux déjà postés. Retourne le nombre modifié. */
export async function refreshPanels(client, guild) {
  const refs = getSettings(guild.id).positions_panels ?? [];
  if (!refs.length) return 0;
  const payload = await buildPanel(guild);
  const kept = [];
  let updated = 0;
  for (const ref of refs) {
    const channel = await client.channels.fetch(ref.channelId).catch(() => null);
    const message = await channel?.messages.fetch(ref.messageId).catch(() => null);
    if (!message) continue; // supprimé : on l'oublie
    await message.edit(payload).then(() => updated++).catch(err => console.error('Panneau positions :', err.message));
    kept.push(ref);
  }
  setSetting(guild.id, 'positions_panels', kept);
  return updated;
}

/** Bouton ou menu du panneau (ouvert à tous) : affiche le lieu choisi, en privé. */
export async function handlePositionPick(interaction) {
  const id = interaction.isButton?.() ? interaction.customId.split(':')[2] : interaction.values[0];
  const p = getPosition(interaction.guildId, Number(id));
  if (!p) return interaction.reply({ content: '❌ Ce lieu n\'existe plus.', ...EPHEMERAL });
  return interaction.reply({ ...positionMessage(p), ...EPHEMERAL });
}

const GO_FAST_BOAT = [
  'Point de rendez-vous du **go fast en bateau** : sur la plage de **Marina Beach**, au nord de Paleto Bay.',
  '📍 Le contact attend **sous le ponton en bois**, à l\'abri des regards.',
  '🚤 Arrive par la mer ou par la plage, discrètement, sans attirer la police.',
].join('\n');

const BURGLARY_SALE = [
  'Revente des **objets de cambriolage**, sur la plage près du ponton de **Del Perro**.',
  '📍 C\'est **à l\'intérieur du tunnel** (le canal) : le **premier PNJ à gauche** en rentrant.',
].join('\n');

const CONTAINER_PLAN = [
  'Récupération du **plan de conteneur**, au port de Los Santos (sud).',
  '📍 Entre dans le **grand hangar** : le PNJ est **à gauche en rentrant**, **entre le bois et le conteneur bleu**.',
].join('\n');

const FERTILIZER = [
  'Récupération du **fertilisant** (nord).',
  '📍 Au **camp de caravanes** : voir la photo pour repérer l\'endroit.',
].join('\n');

// Corrections apportées après coup aux lieux fournis (photo ajoutée, description complétée)
const SEED_UPDATES = [
  {
    key: 'go-fast-bateaux-photo', name: 'Go fast bateaux', photo: 'go-fast-bateaux-photo.jpg',
    oldDescription: 'Départ du **go fast en bateau** (Marina Beach, nord de Paleto Bay).', description: GO_FAST_BOAT,
  },
  {
    key: 'vente-cambriolage-photo', name: 'Vente objet cambriolage', photo: 'vente-cambriolage-photo.jpg',
    oldDescription: 'Revente des **objets de cambriolage** (ponton de Del Perro).', description: BURGLARY_SALE,
  },
  {
    key: 'plan-conteneur-photo', name: 'Plan de conteneur', photo: 'plan-conteneur-photo.jpg',
    oldDescription: 'Position du **plan de conteneur** (port de Los Santos, sud).', description: CONTAINER_PLAN,
  },
  {
    key: 'fertilisant-nord-photo', name: 'Fertilisant Nord', photo: 'fertilisant-nord-photo.jpg',
    oldDescription: 'Position du **fertilisant** (nord).', description: FERTILIZER,
  },
];

// Emoji de chaque lieu fourni (carte + bouton)
const SEED_EMOJIS = {
  'Fertilisant Nord': '🌱',
  'Plan de conteneur': '📦',
  'Vente objet cambriolage': '💰',
  'Go fast voiture': '🚗',
  'Go fast bateaux': '🚤',
  'Zone de purification de drogue': '🧪',
  'Revente objet conteneurs': '🏷️',
};

// Lieux fournis avec le bot : ajoutés UNE fois (si supprimés ensuite, ils ne reviennent pas)
const SEEDS = [
  { name: 'Fertilisant Nord', file: 'fertilisant-nord.png', photo: 'fertilisant-nord-photo.jpg', description: FERTILIZER },
  { name: 'Plan de conteneur', file: 'plan-conteneur.png', photo: 'plan-conteneur-photo.jpg', description: CONTAINER_PLAN },
  { name: 'Vente objet cambriolage', file: 'vente-objet-cambriolage.png', photo: 'vente-cambriolage-photo.jpg', description: BURGLARY_SALE },
  { name: 'Go fast voiture', file: 'go-fast-voiture.png', description: 'Récupération de la **voiture du go fast** (sud de Los Santos).' },
  { name: 'Go fast bateaux', file: 'go-fast-bateaux.png', photo: 'go-fast-bateaux-photo.jpg', description: GO_FAST_BOAT },
  {
    name: 'Zone de purification de drogue', file: 'zone-purification.png', photo: 'zone-purification-photo.jpg',
    description: 'Zone de **purification de la drogue**.\n⚠️ La zone est amenée à **changer souvent**, selon si la position est trop repérée par la police.',
  },
  {
    name: 'Revente objet conteneurs', file: 'revente-conteneurs.png', photo: 'revente-conteneurs-photo.jpg',
    description: 'Revente des **objets de conteneurs**.\n📍 Le vendeur se trouve **derrière le diner**, dans une **tente blanche**.\n👤 C\'est le vendeur **du fond** (assis derrière la table).',
  },
];

export function seedPositions(guildId) {
  const s = getSettings(guildId);
  // Ancienne version : seul « Fertilisant Nord » existait
  const done = new Set(s.positions_seeds ?? (s.positions_seeded ? ['Fertilisant Nord'] : []));
  let changed = false;
  for (const seed of SEEDS) {
    if (done.has(seed.name)) continue;
    done.add(seed.name);
    changed = true;
    if (findPosition(guildId, seed.name)) continue;
    try {
      const img = readFileSync(new URL(`./assets/positions/${seed.file}`, import.meta.url));
      const photo = seed.photo ? { buffer: readFileSync(new URL(`./assets/positions/${seed.photo}`, import.meta.url)), ext: seed.photo.split('.').pop() } : null;
      addPosition(guildId, seed.name, seed.description, img, 'png', null, photo, SEED_EMOJIS[seed.name] ?? null);
    } catch (err) {
      console.error('Position par défaut :', err.message);
    }
  }
  if (changed) setSetting(guildId, 'positions_seeds', [...done]);

  // Mises à jour des lieux déjà ajoutés (une seule fois chacune, sans écraser ce que le staff a changé)
  const updates = new Set(getSettings(guildId).positions_seed_updates ?? []);
  let updChanged = false;
  for (const u of SEED_UPDATES) {
    if (updates.has(u.key)) continue;
    updates.add(u.key);
    updChanged = true;
    const p = findPosition(guildId, u.name);
    if (!p) continue; // supprimé par le staff : on ne le recrée pas
    try {
      const fields = {};
      if (u.photo && !p.photo) Object.assign(fields, { photo: readFileSync(new URL(`./assets/positions/${u.photo}`, import.meta.url)), photo_ext: u.photo.split('.').pop() });
      if (u.description && p.description === u.oldDescription) fields.description = u.description;
      if (Object.keys(fields).length) updatePosition(guildId, p.id, fields);
    } catch (err) {
      console.error('Mise à jour position :', err.message);
    }
  }
  // Emojis : donnés une fois aux lieux fournis qui n'en ont pas encore
  if (!updates.has('emojis-v1')) {
    updates.add('emojis-v1');
    updChanged = true;
    for (const [name, emoji] of Object.entries(SEED_EMOJIS)) {
      const p = findPosition(guildId, name);
      if (p && !p.emoji) updatePosition(guildId, p.id, { emoji });
    }
  }
  if (updChanged) setSetting(guildId, 'positions_seed_updates', [...updates]);
}

/** Carte de fond envoyée (souvent énorme, ex : 8000 px) → réduite à 2400 px max, en JPEG (léger pour Discord). */
export async function prepareMap(buffer) {
  const out = await sharp(buffer, { limitInputPixels: false })
    .resize({ width: 2400, height: 2400, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 90 }).toBuffer();
  return { buffer: out, ext: 'jpg' };
}
