import { getEvents, getSettings } from './db.js';
import { normalize } from './parser.js';

/** Mots qui identifient une arme ou des munitions dans les logs du coffre (modifiable avec /armes mots). */
export const DEFAULT_WEAPON_WORDS = [
  'pistolet', 'revolver', 'deagle', 'glock', 'beretta', 'fusil', 'carabine', 'sniper', 'pompe', 'shotgun',
  'mitraillette', 'smg', 'uzi', 'mp5', 'tec', 'ak', 'ak47', 'ak-47', 'm4', 'ar15', 'thompson',
  'couteau', 'cran d arret', 'cran', 'machette', 'batte', 'poing americain', 'hache', 'arme', 'weapon',
  'taser', 'flingue', 'gun', 'grenade', 'molotov', 'lance-pierre', 'arbalete',
  'sns', 'pico', 'club de golf', 'drone explosif', 'matraque', 'poignard', 'katana',
  'chargeur', 'munition', 'munitions', 'balle', 'balles', 'ammo',
];

/** Armes à FEU (pas les armes blanches) : alerte à chaque sortie du coffre */
const FIREARM_WORDS = [
  'pistolet', 'revolver', 'deagle', 'glock', 'beretta', 'sns', 'pico', 'flingue', 'gun',
  'fusil', 'carabine', 'sniper', 'pompe', 'shotgun', 'mitraillette', 'smg', 'uzi', 'mp5', 'tec',
  'ak', 'ak47', 'ak-47', 'm4', 'ar15', 'thompson',
];
const firearmRe = new RegExp(`(?<![a-z0-9])(${FIREARM_WORDS.map(w => w.replace('-', '-?')).join('|')})s?(?![a-z0-9])`);
export const isFirearm = (item, words) => weaponKind(item, words) === 'arme' && firearmRe.test(normalize(item));

export const WEAPON_DEFAULTS = {
  alert_each_firearm: true, // alerte à CHAQUE arme à feu sortie du coffre
  words: DEFAULT_WEAPON_WORDS,
  alert_qty: 0,        // alerte si quelqu'un sort X armes ou plus… (0 = désactivé par défaut)
  alert_minutes: 60,   // …en moins de X minutes
};

export function getWeaponConfig(guildId) {
  return { ...WEAPON_DEFAULTS, ...(getSettings(guildId).weapons ?? {}) };
}

const AMMO = ['chargeur', 'munition', 'balle', 'ammo'];
const wordRe = new Map();
const re = (w) => {
  if (!wordRe.has(w)) wordRe.set(w, new RegExp(`(?<![a-z0-9])${normalize(w).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}s?(?![a-z0-9])`));
  return wordRe.get(w);
};

/** 'arme' | 'munition' | null */
export function weaponKind(item, words) {
  const n = normalize(item);
  if (/\bpure\b/.test(n) || n.includes('argent sale')) return null; // drogue / argent
  if (/\b(joint|graine|pochon|plant)/.test(n)) return null; // "Joint D AK47" = drogue, pas une arme
  if (!words.some(w => re(w).test(n))) return null;
  return AMMO.some(a => n.includes(a)) ? 'munition' : 'arme';
}

/**
 * Qui a quoi sur lui : retraits - dépôts d'armes, par membre et par arme (sur tout l'historique).
 * Retourne [{ player, items: [{ item, qty }], total, lastTs }]
 */
export function computeHoldings(guildId) {
  const { words } = getWeaponConfig(guildId);
  const map = new Map();
  for (const e of getEvents(guildId, 0)) {
    if (e.override === 'ignorer' || weaponKind(e.item, words) !== 'arme') continue;
    if (!map.has(e.player)) map.set(e.player, { items: new Map(), lastTs: 0 });
    const p = map.get(e.player);
    p.items.set(e.item, (p.items.get(e.item) ?? 0) + (e.action === 'retrait' ? e.qty : -e.qty));
    p.lastTs = Math.max(p.lastTs, e.ts);
  }
  return [...map].map(([player, p]) => {
    const items = [...p.items].filter(([, q]) => q > 0).map(([item, qty]) => ({ item, qty })).sort((a, b) => b.qty - a.qty);
    return { player, items, total: items.reduce((s, i) => s + i.qty, 0), lastTs: p.lastTs };
  }).filter(p => p.total > 0).sort((a, b) => b.total - a.total);
}

/** Mouvements d'armes / munitions d'un membre (les plus récents d'abord). */
export function weaponHistory(guildId, player, limit = 25) {
  const { words } = getWeaponConfig(guildId);
  return getEvents(guildId, 0)
    .filter(e => e.player.toLowerCase() === player.toLowerCase() && e.override !== 'ignorer' && weaponKind(e.item, words))
    .reverse().slice(0, limit);
}

/** Nombre d'armes sorties par ce membre dans la fenêtre d'alerte (événement inclus). */
export function recentWeaponWithdrawals(guildId, player, sinceTs) {
  const { words } = getWeaponConfig(guildId);
  return getEvents(guildId, sinceTs)
    .filter(e => e.player === player && e.action === 'retrait' && e.override !== 'ignorer' && weaponKind(e.item, words) === 'arme');
}
