// 📋 État de santé du bot (en mémoire) : affiché par /statut
export const health = {
  startedAt: Date.now(),
  lastLiveLog: null,        // dernier log lu EN DIRECT
  liveActions: 0,           // actions lues en direct depuis le démarrage
  catchUpRecovered: 0,      // actions récupérées au démarrage
  watchdogLastRun: null,
  watchdogRecovered: 0,     // actions rattrapées par le filet de sécurité (2 min)
  deepLastRun: null,
  deepRecovered: 0,         // actions rattrapées par la vérification profonde (1 h)
  unknownLines: 0,          // lignes au format inconnu
  logChannelOk: null,       // le bot peut-il lire le salon des logs ?
  errors: [],               // dernières erreurs (max 10)
};

export function noteError(label, err) {
  health.errors.unshift({ at: Date.now(), label, msg: String(err?.message ?? err).slice(0, 150) });
  health.errors.length = Math.min(health.errors.length, 10);
}
