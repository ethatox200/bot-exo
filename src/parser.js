import { getSettings, insertEvent } from './db.js';

// Exemple : "**Jude Westwood** a retiré 2x Weed Pure À 99"
const LOG_RE = /^\s*\**\s*(.+?)\s*\**\s+a\s+(retir[ée]e?s?|d[ée]pos[ée]e?s?)\s+([\d\s.,  ]+?)\s*[x×]\s*(.+?)\s*$/i;

/** Ligne qui RESSEMBLE à une action ("… a <verbe> 3x …") : sert à repérer un format inconnu. */
export const looksLikeAction = (line) => /\sa\s+\S+\s+[\d\s.,]+\s*[x×]\s*\S/i.test(line);

export const normalize = (s) =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

const clean = (s) => s.replace(/[*_`~]/g, '').trim();

export function parseLine(line) {
  const m = line.normalize('NFC').match(LOG_RE);
  if (!m) return null;
  const qty = parseInt(m[3].replace(/\D/g, ''), 10);
  if (!qty) return null;
  return {
    player: clean(m[1]),
    action: normalize(m[2]).startsWith('retir') ? 'retrait' : 'depot',
    qty,
    item: clean(m[4]),
  };
}

/**
 * Un message Discord peut contenir PLUSIEURS actions (plusieurs embeds regroupés par le jeu) :
 * on les lit TOUTES, dans l'ordre.
 */
/** Lignes d'un message qui ressemblent à une action mais que le bot n'a PAS comprises. */
export function unparsedActionLines(message) {
  const texts = [message.content, ...(message.embeds ?? []).flatMap(e => [e.title, e.description, ...(e.fields ?? []).map(f => `${f.name} ${f.value}`)])];
  return texts.filter(Boolean).flatMap(t => t.split('\n')).filter(l => looksLikeAction(l) && !parseLine(l));
}

export function parseMessage(message) {
  const texts = [message.content];
  for (const e of message.embeds ?? []) {
    texts.push(e.title, e.description, ...(e.fields ?? []).map(f => `${f.name} ${f.value}`));
  }
  const out = [];
  for (const t of texts.filter(Boolean)) {
    for (const line of t.split('\n')) {
      const parsed = parseLine(line);
      if (parsed) out.push(parsed);
    }
  }
  return out;
}

/**
 * Enregistre toutes les actions d'un message de log.
 * Identifiant : 1re action = id du message, suivantes = "id#1", "id#2"…
 * Retourne la liste des NOUVEAUX événements (vide si déjà connus / pas un log).
 */
export function recordMessage(message) {
  const created = [];
  let actions;
  try {
    actions = parseMessage(message);
  } catch (err) {
    console.error('Lecture log :', err.message); // un log bizarre ne doit jamais faire planter le bot
    return created;
  }
  actions.forEach((parsed, i) => {
    const event = {
      message_id: i === 0 ? message.id : `${message.id}#${i}`,
      guild_id: message.guildId,
      channel_id: message.channelId, // 📦 coffre d'où vient l'action
      ts: message.createdTimestamp + i, // garde l'ordre des actions du message
      ...parsed,
    };
    if (insertEvent(event)) created.push(event);
  });
  return created;
}

// 🌿 Drogues ajoutées à la main (/config drogue-ajouter) : objets SANS « Pure » comptés comme drogue.
// Petit cache (lu à chaque log, des milliers de fois par calcul).
const extraCache = new Map(); // guildId -> { ts, names: Set(nom normalisé) }
export function extraDrugs(guildId) {
  if (!guildId) return new Set();
  const c = extraCache.get(guildId);
  if (c && Date.now() - c.ts < 10_000) return c.names;
  const names = new Set((getSettings(guildId).extra_drugs ?? []).map(normalize));
  extraCache.set(guildId, { ts: Date.now(), names });
  return names;
}
export const clearExtraDrugs = (guildId) => extraCache.delete(guildId);

/**
 * 'argent' | 'drogue' | null (ignoré). Une drogue = un item avec le mot "Pure" (ex: "Weed Pure À 99"),
 * ou un objet ajouté avec /config drogue-ajouter (si guildId est donné).
 */
export function classify(item, guildId = null) {
  const n = normalize(item);
  if (n.includes('argent sale')) return 'argent';
  if (/\bpure\b/.test(n)) return 'drogue';
  if (guildId) {
    const extra = extraDrugs(guildId);
    if (extra.size && (extra.has(n) || extra.has(normalize(drugName(item))))) return 'drogue';
  }
  return null;
}

/** "Weed Pure À 99" / "Cocaine Pure à 50%" -> "Weed Pure" / "Cocaine Pure" (on ignore la pureté). */
export function drugName(item) {
  return item.replace(/\s*(?:[àa@]\s*)?\d+\s*%?\s*$/i, '').trim();
}
