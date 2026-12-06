/**
 * 📝 Brouillon du prochain patchnote : pré-rempli dans /patchnote publier.
 * Changer `id` à chaque nouveau brouillon : une fois publié, il n'est plus proposé.
 */
export const PATCHNOTE_DRAFT = {
  id: '2026-12-04-musique',
  title: '🎵 La musique arrive sur le serveur',
  news: [
    '🎶 Le bot peut maintenant mettre de la musique dans les salons vocaux, pour tout le monde',
    '▶️ /musique jouer : tape un titre, un artiste, ou colle un lien YouTube, SoundCloud ou Spotify',
    '➕ Si une musique est déjà en cours, la tienne est ajoutée à la file d\'attente',
    '🎛️ Un panneau « En cours » s\'affiche avec la pochette, la suite de la file et 4 boutons : ⏯️ pause · ⏭️ passer · 🔁 boucle · ⏹️ stop',
    '📜 /musique file : voir ce qui passe et ce qui arrive ensuite',
    '🔊 /musique volume : régler le volume de 1 à 150 %',
    '🔀 /musique melanger : mélanger la file · 🗑️ /musique retirer : enlever un morceau',
  ].join('\n'),
  changes: [
    '🎧 Il faut être dans le même salon vocal que le bot pour le contrôler',
    '👋 Le bot quitte le vocal tout seul après 3 min sans musique ou s\'il reste seul',
    '🏴 Le tableau de la semaine et le bilan de fin de semaine affichent le total des braquages : ATM, supérettes, cambriolages, Go Fast',
  ].join('\n'),
  fixes: '',
};
