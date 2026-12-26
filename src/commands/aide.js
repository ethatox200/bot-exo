import { SlashCommandBuilder, EmbedBuilder } from 'discord.js';
import { getSettings } from '../db.js';
import { EPHEMERAL, isAdmin } from '../utils.js';

/**
 * Niveaux d'accès :
 *  tous     = tout le monde
 *  ticket   = staff des tickets (recruteurs, Leads…)
 *  mod      = modérateurs (/automod moderateurs) + rôle de gestion
 *  gestion  = rôle de gestion du bot
 *  journal  = rôles qui lisent le journal des actions
 */
const SECTIONS = [
  {
    title: '🏖️ Absences', level: 'tous',
    lines: [
      '`/absence declarer` — déclarer une absence (ou le bouton dans le salon absences)',
      '`/absence mes-absences` — voir tes absences',
      '`/absence annuler` — annuler une absence',
      '`/atm` · `/superette` · `/cambriolage` · `/gofast` — déclarer un braquage (+ salaire, max 1/heure par type, Go Fast 1/24 h)',
      '`/braquages recap` — récap de la semaine · `/braquages annuler` — annuler une erreur',
      '`/mes-stats` — ton détail de la semaine : ventes, salaire, paie, braquages (visible par toi seul)',
      '`/musique jouer` — 🎵 musique dans ton salon vocal (titre ou lien YouTube / SoundCloud / Spotify) · `passer` `pause` `stop` `file` `volume` `boucle`',
      '`/aide` — cette aide',
    ],
  },
  {
    title: '🎫 Tickets', level: 'ticket',
    lines: [
      'Boutons dans le ticket : 🙋 Prendre en charge · 🔒 Fermer · ✅ Accepter / ❌ Refuser (recrutement)',
      '`/ticket ajouter` · `/ticket retirer` — ajouter / retirer un membre du ticket',
      '`/ticket fermer` — fermer le ticket (transcript envoyé)',
      '`/ticket renommer` ou bouton ✏️ — renommer le ticket (le numéro est gardé)',
    ],
  },
  {
    title: '🛡️ Modération', level: 'mod',
    lines: [
      '`/mod avertir` · `/mod mute` · `/mod unmute` — avertir / rendre muet',
      '`/mod expulser` · `/mod bannir` · `/mod debannir`',
      '`/mod clear` — supprimer des messages',
      '`/mod sanctions` · `/mod retirer-sanction` — historique d\'un membre',
      '`/automod` — filtres auto (insultes, liens, spam…), mots interdits, salons ignorés',
      '`/antiraid` — protection contre les raids et les comptes trop récents',
      '`/sanction donner|liste|salon` — sanctions internes du groupe (annonce + MP)',
    ],
  },
  {
    title: '💊 Drogue & salaires', level: 'gestion',
    lines: [
      '`/bilan` — bilan de la semaine (ventes, salaires, argent sale)',
      '`/joueur` — détail d\'un nom RP · `/historique` — semaines passées',
      '`/payer membre|tous|statut|annuler` — suivi des salaires versés',
      '`/objectif` — objectifs de la semaine · `/prix` — prix de vente (vérif. argent)',
      '`/reappro lancer|periode|terminer` — déclarer / arrêter une réappro (les dépôts ne comptent pas dans les ventes)',
      "`/ajuster ventes|salaire|argent|braquage` — modifier les stats d'un joueur (ventes, salaire, argent sale, ATM / supérette / cambriolage / go fast)",
      "`/classement retirer|remettre|fusionner|separer|liste` — retirer quelqu'un du classement, fusionner 2 noms de la même personne",
      '`/corriger` — reclasser un log · `/scan` — importer l\'historique · `/nouvelle-periode` — clôture manuelle',
    ],
  },
  {
    title: '🛒 Mode vente / réappro & 📢 annonces', level: 'gestion',
    lines: [
      '`/mode salon|voir|duree` — message avec tout le monde : 🟢 mode vente / 🔴 mode réappro, statut de chacun',
      '`/mode joueur` — passer un membre en 📦 réappro ou en 🛒 vente',
      '`/patchnote publier|modifier|salon` — 📢 annoncer les nouveautés (formulaire déjà pré-rempli avec les dernières nouveautés du bot)',
    ],
  },
  {
    title: '📦 Stock & alertes', level: 'gestion',
    lines: [
      "`/stock voir|inventaire|corriger|salon` — stock du coffre (`inventaire` = tout remettre à jour d'un coup · option `coffre` si plusieurs coffres)",
      '`/armes qui-a-quoi|joueur|alerte|mots` — suivi des armes du coffre',
      '`/alertes` — stock bas, gros retraits, argent pas ramené, inactivité · `/alertes inactifs` — liste',
      '`/alertes argent-coffre` — alerte si de l\'argent sale sorti d\'un coffre n\'est redéposé nulle part après X h',
      '`/config drogue-ajouter|drogue-retirer` — compter un objet sans « Pure » comme drogue · `/config argent-sale` — délai pour l\'argent repris dans un coffre',
    ],
  },
  {
    title: '👥 Membres & recrutement', level: 'gestion',
    lines: [
      '`/membre` — fiche complète d\'un membre',
      '`/lier` — lier un nom RP à un compte Discord',
      '`/absence liste` — qui est absent',
      '`/candidature on|off` — ouvrir / fermer les candidatures',
    ],
  },
  {
    title: '📅 Vie du groupe', level: 'gestion',
    lines: [
      '`/event creer|annuler|liste` — événements avec inscriptions + rappel',
      '`/position ajouter|modifier|supprimer|panneau|carte` — positions GPS : message avec menu, carte et description de chaque lieu',
      '`/sondage creer|terminer` — sondages',
    ],
  },
  {
    title: '⚙️ Configuration', level: 'gestion',
    lines: [
      '`/config` — salon des logs, seuils, salaire, semaine, rôle d\'accès, rôle d\'arrivée',
      '`/config coffre-ajouter|coffre-retirer` — 📦 plusieurs salons de logs (un coffre = un stock, ventes comptées partout)',
      '`/tableau` · `/stock salon` — messages auto-mis à jour',
      '`/ticket config|categorie|roles|roles-tous|recrutement-roles|panneau`',
      '`/vocal` — salons vocaux temporaires · `/bienvenue` — message d\'accueil · `/depart` — message quand un membre part',
      '`/absence guide|salon` — message explicatif / annonces des absences',
      '`/braquages guide` — message explicatif des braquages avec boutons · `/braquages paie` — salaire par type',
      '`/logs salon|categorie|ignorer|voir` — 🕵️ logs du serveur : messages supprimés / modifiés, vocal, arrivées, bans, rôles, salons… (avec qui a fait quoi)',
      '`/logs vocal` — qui est en vocal maintenant · historique d\'un membre ou d\'un salon vocal',
      '`/sauvegarde telecharger|restaurer` — copie de la base / restaurer une base (le bot redémarre)',
      '`/statut` — vérifier que le bot lit bien tous les logs (sécurités, erreurs)',
    ],
  },
  {
    title: '📜 Journal', level: 'journal',
    lines: ['`/journal salon` — salon du journal des actions (lecture seule)'],
  },
];

const has = (member, id) => !!id && member.roles.cache.has(id);

function levelsOf(member, guildId) {
  const s = getSettings(guildId);
  const t = s.tickets ?? {};
  const gestion = has(member, s.manager_role) || isAdmin(member);
  const ticketRoles = [t.staffRole, ...(t.allRoles ?? []), ...Object.values(t.roles ?? {}).flat()];
  return {
    tous: true,
    gestion,
    mod: gestion || (s.mod_roles ?? []).some(r => has(member, r)),
    ticket: gestion || ticketRoles.some(r => has(member, r)),
    journal: (s.audit_readers ?? []).some(r => has(member, r)),
  };
}

/** Discord refuse un champ de plus de 1024 caractères : une partie trop longue est coupée en plusieurs champs. */
function fieldsOf(sec) {
  const fields = [];
  let cur = '';
  for (const line of sec.lines) {
    if (cur && cur.length + line.length + 1 > 1024) { fields.push(cur); cur = ''; }
    cur += (cur ? '\n' : '') + line.slice(0, 1024);
  }
  if (cur) fields.push(cur);
  return fields.map((value, i) => ({ name: i ? `${sec.title} (suite)` : sec.title, value }));
}

export default {
  data: new SlashCommandBuilder()
    .setName('aide')
    .setDescription('Liste des commandes que tu peux utiliser'),

  async execute(interaction) {
    const levels = levelsOf(interaction.member, interaction.guildId);
    const visible = SECTIONS.filter(sec => levels[sec.level]);
    const embed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setAuthor({ name: interaction.guild.name, iconURL: interaction.guild.iconURL() ?? undefined })
      .setTitle('❓ Aide — tes commandes')
      .setDescription(levels.gestion ? 'Tu as accès à **toutes** les commandes du bot.' : 'Voici les commandes auxquelles **tu** as accès.')
      .addFields(visible.flatMap(sec => fieldsOf(sec)))
      .setFooter({ text: 'Tape / puis le nom de la commande pour voir ses options' });
    return interaction.reply({ embeds: [embed], ...EPHEMERAL });
  },
};
