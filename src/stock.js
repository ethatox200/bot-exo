import { EmbedBuilder } from 'discord.js';
import { coffreKey, getCoffreEvents, getCoffres, getEvents, getSettings } from './db.js';
import { classify, drugName } from './parser.js';
import { fmt, money } from './utils.js';
import { getWeaponConfig, weaponKind } from './weapons.js';

// 🍔 Mots qui identifient de la nourriture / des boissons
const FOOD_WORDS = [
  'menu', 'burger', 'pain', 'sandwich', 'hot dog', 'hotdog', 'frite', 'frites', 'pizza', 'taco', 'tacos', 'kebab',
  'salade', 'donut', 'gateau', 'cookie', 'chips', 'barre', 'chocolat', 'bonbon', 'glace', 'croissant', 'nugget', 'nuggets',
  'soda', 'eau', 'bouteille', 'cola', 'cafe', 'the', 'biere', 'vin', 'whisky', 'vodka', 'jus', 'boisson', 'lait', 'smoothie', 'energy',
];
const foodRe = new RegExp(`(?<![a-z0-9])(${FOOD_WORDS.map(w => w.replace(' ', '\\s?')).join('|')})s?(?![a-z0-9])`);
const plain = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
/** Nourriture / boisson ? (les "Table De Jus…" sont des tables de fabrication, pas de la nourriture) */
export const isFood = (item) => !/\btable\b/.test(plain(item)) && foodRe.test(plain(item));

// 🧰 Mots qui identifient du matériel de braquage
const HEIST_WORDS = [
  'disqueuse', 'perceuse', 'foreuse', 'perforeuse', 'crochetage', 'crochettage', 'crochet', 'lockpick',
  'piratage', 'hack', 'coupe vitre', 'thermite', 'c4', 'explosif', 'dynamite', 'pied de biche', 'chalumeau',
  'carte fleeca', 'carte piratage', 'cle usb', 'brouilleur', 'sac de braquage',
];
const heistRe = new RegExp(`(?<![a-z0-9])(${HEIST_WORDS.map(w => w.replace(/ /g, '[\\s-]?')).join('|')})s?(?![a-z0-9])`);
export const isHeist = (item) => heistRe.test(plain(item));

// 👕 Vêtements et accessoires de tenue
const CLOTHES_WORDS = [
  'tenue', 'haut', 'pantalon', 'chaussure', 'chaussures', 'chapeau', 'casquette', 'bonnet', 'lunettes', 'masque',
  'sac', 'collier', 'bracelet', 'montre', 'bague', 'boucle', 'boucles', 'gants', 'veste', 'pull', 'tshirt', 't-shirt',
  'chemise', 'short', 'jupe', 'robe', 'accessoire', 'gilet', 'echarpe', 'cravate',
];
const clothesRe = new RegExp(`(?<![a-z0-9])(${CLOTHES_WORDS.join('|')})(?![a-z0-9])`);
export const isClothes = (item) => clothesRe.test(plain(item));

/** "Cran d'arrêt (F8TC2UT4W2)" -> "Cran d'arrêt" (on regroupe les armes numérotées) */
export const baseItemName = (item) => item.replace(/\s*\([A-Z0-9]{5,}\)\s*$/i, '').trim();

/**
 * Stock du coffre, par item exact, pour TOUS les items :
 * stock réel donné via /stock corriger ou /stock inventaire (si existant)
 * + tous les dépôts − tous les retraits lus depuis.
 * Le stock ne descend jamais sous 0 : retirer un item inconnu ne change rien,
 * le remettre le fait apparaître (+X), puis on corrige la quantité.
 */
export function rawStock(guildId, coffre = null) {
  const coffres = getCoffres(guildId);
  // 📦 Plusieurs coffres et aucun précisé : total de tous les coffres
  if (!coffre && coffres.length > 1) {
    const total = new Map();
    for (const c of coffres) for (const [item, q] of rawStock(guildId, c)) total.set(item, (total.get(item) ?? 0) + q);
    return total;
  }
  coffre ??= coffres[0] ?? null;
  // Les armes numérotées ("Pistolet SNS (13K8NDVCZJ6)") sont comptées par nom, sans le numéro
  const base = {};
  for (const [item, b] of Object.entries(getSettings(guildId)[coffreKey('stock_baseline', coffre)] ?? {})) {
    const key = baseItemName(item);
    base[key] = base[key] && base[key].ts === b.ts ? { qty: base[key].qty + b.qty, ts: b.ts } : b;
  }
  const stock = new Map(Object.entries(base).map(([item, b]) => [item, b.qty]));
  for (const e of coffre ? getCoffreEvents(guildId, coffre) : getEvents(guildId, 0)) {
    if (e.override === 'ignorer') continue;
    const key = baseItemName(e.item);
    const b = base[key];
    if (b && e.ts <= b.ts) continue; // déjà inclus dans le stock réel donné
    const next = (stock.get(key) ?? 0) + (e.action === 'depot' ? e.qty : -e.qty);
    stock.set(key, Math.max(0, next));
  }
  // On n'affiche pas les items à 0 jamais renseignés
  for (const [item, q] of stock) if (q === 0 && !base[item]) stock.delete(item);
  return stock;
}

/** Regroupe le stock : argent sale, drogues (par pureté), armes, autres items. */
export function computeStock(guildId, coffre = null) {
  const s = getSettings(guildId);
  const coffres = getCoffres(guildId);
  const calibrated = coffre ? Object.keys(s[coffreKey('stock_baseline', coffre)] ?? {}).length > 0
    : coffres.length ? coffres.some(c => Object.keys(s[coffreKey('stock_baseline', c)] ?? {}).length) : Object.keys(s.stock_baseline ?? {}).length > 0;
  const { words } = getWeaponConfig(guildId);
  const stock = rawStock(guildId, coffre);

  let cash = 0;
  const drugs = new Map();
  const weapons = new Map();
  const food = new Map();
  const heist = new Map();
  const clothes = new Map();
  const others = new Map();
  for (const [item, qty] of stock) {
    const cat = classify(item, guildId);
    if (cat === 'argent') { cash += qty; continue; }
    if (cat === 'drogue') {
      const name = drugName(item);
      if (!drugs.has(name)) drugs.set(name, { name, total: 0, variants: [] });
      const d = drugs.get(name);
      d.total += qty;
      d.variants.push({ item, purity: item.slice(name.length).trim() || '—', qty });
      continue;
    }
    const target = weaponKind(item, words) ? weapons
      : isHeist(item) ? heist
        : isFood(item) ? food
          : isClothes(item) ? clothes
            : others;
    const name = baseItemName(item);
    target.set(name, (target.get(name) ?? 0) + qty);
  }
  for (const d of drugs.values()) d.variants.sort((a, b) => b.qty - a.qty);
  const sorted = (m) => [...m].filter(([, q]) => q > 0).sort((a, b) => b[1] - a[1]).map(([name, qty]) => ({ name, qty }));

  return {
    cash,
    drugs: [...drugs.values()].sort((a, b) => b.total - a.total),
    weapons: sorted(weapons),
    food: sorted(food),
    heist: sorted(heist),
    // Matériel y compris à 0 (pour l'alerte stock bas)
    heistAll: [...heist].map(([name, qty]) => ({ name, qty })),
    clothes: sorted(clothes),
    others: sorted(others),
    calibrated,
  };
}

const cut = (text, max) => (text.length > max ? `${text.slice(0, max - 20)}\n*… (voir /stock inventaire)*` : text);

/** Stock d'un coffre, ou de tous les coffres réunis si aucun n'est précisé (et qu'il y en a plusieurs). */
export function buildStockEmbed(guildId, coffre = null) {
  const { cash, drugs, weapons, food, heist, clothes, others, calibrated } = computeStock(guildId, coffre);
  const coffres = getCoffres(guildId);
  const title = coffre && coffres.length > 1 ? `📦 Stock — ${coffre.name}`
    : coffres.length > 1 ? `📦 Stock total (${coffres.length} coffres)` : '📦 Stock du coffre';

  const drugLines = drugs.filter(d => d.total > 0).map(d => {
    const detail = d.variants.length > 1 || d.variants[0].purity !== '—'
      ? ` *(${d.variants.filter(v => v.qty > 0).map(v => `${v.purity} : ${fmt(v.qty)}`).join(' · ')})*`
      : '';
    return `🌿 **${d.name}** — **${fmt(d.total)}**${detail}`;
  });

  const embed = new EmbedBuilder()
    .setColor(0xf1c40f)
    .setTitle(title)
    .setDescription(`💰 **Argent sale : ${money(cash)}**\n\n${cut(drugLines.join('\n') || '*Aucune drogue en stock.*', 1500)}`)
    .setFooter({ text: 'Mis à jour à chaque log' })
    .setTimestamp();

  const sections = [
    ['🔫 Armes & munitions', weapons], ['🧰 Matériel de braquage', heist], ['🍔 Nourriture & boissons', food],
    ['👕 Vêtements', clothes], ['📦 Autres items', others],
  ].filter(([, list]) => list.length);
  // Discord : 6000 caractères max par message → on partage la place restante entre les catégories
  const room = Math.floor((5600 - embed.data.description.length - 200) / Math.max(1, sections.length));
  for (const [name, list] of sections) {
    embed.addFields({ name, value: cut(list.map(x => `${fmt(x.qty)}x ${x.name}`).join('\n'), Math.max(100, Math.min(1000, room))), inline: true });
  }
  if (!calibrated) {
    embed.addFields({ name: '​', value: `-# Calculé à partir des logs lus. Pour partir du contenu réel : \`/stock inventaire\`.${!coffre && coffres.length > 1 ? ' Détail par coffre : \`/stock voir coffre\`.' : ''}` });
  }
  return embed;
}
