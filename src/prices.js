import { getSettings } from './db.js';

/**
 * Prix de revente aux PNJ ($ par unité) : { "Nom Pure": { "50": [min, max], ..., "any": [min, max] } }
 * "any" = prix quelle que soit la pureté.
 */
export const DEFAULT_PRICES = {
  'Cocaine Pure':  { 50: [329, 359], 70: [409, 439], 90: [449, 479], 99: [509, 539] },
  'Weed Pure':     { 50: [408, 441], 70: [492, 525], 90: [528, 561], 99: [588, 621] },
  'Mexicana Pure': { 50: [314, 344], 70: [394, 424], 90: [434, 464], 99: [494, 524] },
  'Ecstasy Pure':  { any: [180, 300] },
  'Lean Pure':     { any: [300, 350] },
  'BMagic Pure':   { any: [450, 470] },
};

/** "B-Magic Pure" et "BMagic Pure" -> "bmagicpure" */
export const priceKey = (name) =>
  name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

export function getPrices(guildId) {
  return getSettings(guildId).prices ?? DEFAULT_PRICES;
}

/** Prix [min, max] pour un item brut ("Weed Pure À 99"), ou null si inconnu. */
export function priceFor(prices, drug, rawItem) {
  const entry = Object.entries(prices).find(([name]) => priceKey(name) === priceKey(drug))?.[1];
  if (!entry) return null;
  const purity = rawItem.match(/(\d+)\s*%?\s*$/)?.[1];
  return (purity && entry[purity]) || entry.any || null;
}
