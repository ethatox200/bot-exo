/**
 * 📝 Brouillons des prochains patchnotes : pré-remplis dans /patchnote publier.
 * Chaque brouillon a un `id` unique : une fois publié, il n'est plus proposé.
 * Sans choix, /patchnote publier prend le premier brouillon pas encore publié.
 */
export const PATCHNOTE_DRAFTS = [
  {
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
    ].join('\n'),
    fixes: '',
  },
  {
    id: '2026-12-06-totaux-braquages',
    title: '🏴 Les totaux des braquages dans le tableau',
    news: [
      '📊 Le tableau de la semaine affiche maintenant le total des braquages de tout le groupe',
      '🏧 ATM · 🏪 Supérettes · 🏠 Cambriolages · 🚗 Go Fast : le nombre de chaque, plus le total',
      '🔄 Mis à jour tout seul à chaque déclaration, comme le reste du tableau',
      '🧾 Le bilan de fin de semaine (clôture du lundi) affiche aussi ces totaux',
    ].join('\n'),
    changes: '',
    fixes: '',
  },
  {
    id: '2026-12-12-sanction-admins',
    title: '🛡️ Les commandes de gestion ouvertes à tous les admins',
    news: '',
    changes: [
      '🛡️ Tous les membres qui ont un rôle administrateur sur le serveur ont maintenant accès à toutes les commandes de gestion du bot (/joueur, /bilan, /payer, /sanction…)',
      '🎫 Ils peuvent aussi gérer les tickets et annuler les déclarations de braquage',
    ].join('\n'),
    fixes: [
      '⚖️ Quand une sanction est retirée (/sanction retirer, /sanction reset ou /mod retirer-sanction), son annonce est supprimée du salon des sanctions',
      '🎭 Le rôle sanction est enlevé (ou redescend d\'un niveau) et le bot prévient s\'il n\'a pas pu changer le rôle',
      '❓ /aide remarche pour le staff',
    ].join('\n'),
  },
  {
    id: '2026-12-24-plusieurs-coffres',
    title: '📦 Plusieurs coffres, plusieurs salons de logs',
    news: [
      '📦 Le bot peut lire plusieurs salons de logs en même temps : un salon = un coffre',
      '➕ /config coffre-ajouter : ajoute un salon de logs avec son nom (ex : Labo, Entrepôt) · /config coffre-retirer pour l\'enlever',
      '💊 Les ventes de drogue et les salaires comptent TOUS les salons de logs ensemble',
      '🗃️ Chaque coffre a son propre stock : /stock salon coffre:… pour l\'afficher dans son propre salon, mis à jour à chaque log',
      '🔎 /stock voir : le total de tous les coffres, ou un seul coffre avec l\'option coffre',
    ].join('\n'),
    changes: [
      '✏️ /stock inventaire, corriger et annuler : option coffre pour choisir quel stock modifier',
      '🔄 /scan, le rattrapage au démarrage et le filet de sécurité relisent tous les salons de logs',
      '🩺 /statut et /config voir affichent chaque coffre et son salon de stock',
    ].join('\n'),
    fixes: '',
  },
  {
    id: '2026-12-24-departs',
    title: '👋 Les départs du serveur annoncés',
    news: [
      '👋 Comme pour les arrivées, le bot peut annoncer quand un membre quitte le serveur',
      '📍 /depart salon : choisir le salon des départs',
      '🕒 Le message montre depuis combien de temps la personne était là et ses rôles',
      '🔨 Il indique aussi si elle a été expulsée ou bannie, et par qui',
      '✏️ /depart texte et /depart image pour personnaliser · /depart test pour un aperçu · /depart desactiver',
    ].join('\n'),
    changes: '',
    fixes: '',
  },
  {
    id: '2026-12-24-logs-serveur',
    title: '🕵️ Logs complets du serveur',
    news: [
      '🕵️ /logs salon : le bot enregistre tout ce qui se passe sur le serveur dans un salon privé',
      '💬 Messages supprimés (avec le texte et les images) et modifiés (avant / après), et qui les a supprimés',
      '🔊 Vocal : qui rejoint, quitte ou change de salon, avec qui, combien de temps · micro, caméra, stream',
      '📥 Arrivées : âge du compte et invitation utilisée (qui a invité qui) · 📤 départs avec le temps passé',
      '🛡️ Bans, expulsions, timeouts, mute vocal, rôles donnés / retirés : toujours avec le nom de qui l\'a fait',
      '📁 Salons, 🎭 rôles, permissions, emojis, webhooks, bots ajoutés, invitations : tout est suivi',
      '🔎 /logs vocal : qui est en vocal maintenant, et l\'historique d\'un membre ou d\'un salon vocal',
    ].join('\n'),
    changes: '⚙️ /logs categorie : envoyer une catégorie dans son propre salon ou la couper · /logs ignorer : ne pas suivre un salon',
    fixes: [
      '💰 Argent sale ramené : l\'argent pris dans un coffre puis redéposé (dans le même coffre ou un autre) n\'est plus compté comme ramené',
      '➕ Seul ce qui est déposé EN PLUS de ce qui a été pris compte (pris 10, déposé 11 → 1 ramené)',
      '🔎 /joueur montre le détail : déposé, dont déjà pris dans un coffre',
      '🔄 Au démarrage, le bot relit toute la semaine en cours dans chaque salon de logs : les compteurs sont toujours complets',
    ].join('\n'),
  },
  {
    id: '2026-12-26-argent-drogues',
    title: '💸 Argent sale surveillé et nouvelles drogues',
    news: [
      '💸 /alertes argent-coffre : alerte quand quelqu\'un sort de l\'argent sale d\'un coffre et ne le redépose dans aucun coffre après X h (avec un montant minimum)',
      '🌿 /config drogue-ajouter : compter un objet sans « Pure » comme une drogue (ventes et salaires), /config drogue-retirer pour l\'enlever',
      '⏱️ /config argent-sale : l\'argent repris dans un coffre puis redéposé longtemps après (plus de X h) compte comme ramené',
    ].join('\n'),
    changes: '🔁 Les deux réglages recalculent tout de suite toute la semaine',
    fixes: '',
  },
];
