/**
 * 📝 Brouillon du prochain patchnote : pré-rempli dans /patchnote publier.
 * Changer `id` à chaque nouveau brouillon : une fois publié, il n'est plus proposé.
 */
export const PATCHNOTE_DRAFT = {
  id: '2026-12-04',
  title: 'Mode vente / réappro, musique et plus',
  news: [
    '🚦 Nouveau salon de statut : on voit en direct qui est en 🛒 mode vente et qui est en 📦 mode réappro',
    '📦 Quand une réappro arrive (300 en 15 min), ceux qui déposent passent tout seuls en mode réappro (30 min max) ; les autres restent en mode vente',
    '🛒📦 Deux boutons dans le message des braquages : « Mode vente » et « Mode réappro » pour changer ton mode toi-même (avant de déposer une réappro)',
    '🔔 Tu es pingé quand ton mode change',
    '🎵 Musique en vocal : /musique jouer (titre ou lien YouTube, SoundCloud, Spotify) avec pause, passer, boucle, volume et file d\'attente',
    '📜 /joueur logs : tous les logs du coffre d\'un membre, jour par jour avec l\'heure',
    '📢 Les patchnotes arrivent dans ce salon à chaque nouveauté',
  ].join('\n'),
  changes: [
    '⏳ Le délai entre 2 déclarations de braquage est maintenant réglable pour chaque type',
    '🧾 La fiche /joueur est plus courte (la liste détaillée des dépôts avec details:True)',
  ].join('\n'),
  fixes: [
    '📅 Les dates qui s\'affichaient en <t:…:g> dans /joueur et /armes s\'affichent correctement',
  ].join('\n'),
};
