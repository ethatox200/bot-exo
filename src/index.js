import { Client, GatewayIntentBits, Events } from 'discord.js';
import { commands } from './commands/index.js';
import { getSettings, isLogChannel } from './db.js';
import { recordMessage, unparsedActionLines } from './parser.js';
import { scheduleDashboardUpdate } from './dashboard.js';
import { startWeeklyScheduler } from './weekly.js';
import { handleInactiveButton, onNewLog, startAlertScheduler } from './alerts.js';
import { handlePositionPick, refreshPanels, seedPositions } from './positions.js';
import { startRestockLiveTimer } from './restockLive.js';
import { handleModeButton, keepModeChannelClean, startModeTimer } from './mode.js';
import { onMusicVoiceUpdate } from './music.js';
import { handleMusicButton } from './commands/musique.js';
import { handlePatchnoteModal } from './commands/patchnote.js';
import { catchUpLogs, startBackups, startLogWatchdog } from './maintenance.js';
import { logCommand, logAction, logSystem } from './audit.js';
import { health, noteError } from './health.js';
import { handleStockInventory } from './commands/stock.js';
import { automodCheck } from './moderation.js';
import { getAntiraid, isRaid, onMemberJoin } from './antiraid.js';
import { handleEventInteraction, startEventScheduler } from './events.js';
import { sendWelcome } from './commands/bienvenue.js';
import { sendGoodbye } from './commands/depart.js';
import { startServerLogs } from './serverlogs.js';
import { PUBLIC_SUBCOMMANDS as ABSENCE_PUBLIC, handleAbsenceInteraction } from './commands/absence.js';
import { handleHeistButton, refreshGuides } from './commands/braquage.js';
import { onVoiceStateUpdate, handleVoiceInteraction, cleanupRooms } from './voice.js';
import { handleTicketInteraction, isTicketStaff, getTicket } from './tickets.js';
import { EPHEMERAL, isAdmin } from './utils.js';

if (!process.env.DISCORD_TOKEN) {
  console.error('❌ DISCORD_TOKEN manquant dans le fichier .env');
  process.exit(1);
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers, // arrivées sur le serveur (rôle automatique)
    GatewayIntentBits.GuildVoiceStates, // salons vocaux temporaires
    GatewayIntentBits.GuildModeration, // 🕵️ logs du serveur : bans + journal d'audit (qui a fait quoi)
    GatewayIntentBits.GuildInvites,    // 🕵️ logs du serveur : quelle invitation un nouveau membre a utilisée
  ],
});

async function registerCommands(guild) {
  try {
    await guild.commands.set([...commands.values()].map(c => c.data.toJSON()));
    console.log(`✅ Commandes enregistrées sur "${guild.name}"`);
  } catch (err) {
    console.error(`❌ Impossible d'enregistrer les commandes sur "${guild.name}" :`, err.message);
  }
}

client.once(Events.ClientReady, async (c) => {
  console.log(`🤖 Connecté en tant que ${c.user.tag}`);
  for (const guild of c.guilds.cache.values()) await registerCommands(guild);
  await catchUpLogs(client);   // logs postés pendant que le bot était éteint
  startWeeklyScheduler(client);
  startAlertScheduler(client);
  startRestockLiveTimer(client); // réappros en direct : « plus que 2 min » / « terminée »
  startModeTimer(client);        // salon statut : 🟢 mode vente / 🔴 mode réappro
  // 📊 Tableau de la semaine + stock : remis à jour au démarrage (nouvelle version = nouvel affichage tout de suite)
  for (const guild of c.guilds.cache.values()) scheduleDashboardUpdate(client, guild.id);
  startBackups();
  startLogWatchdog(client);   // relit les derniers logs toutes les 2 min
  startEventScheduler(client);
  cleanupRooms(client).catch(err => console.error('Nettoyage vocaux :', err.message));
  // Messages guide des braquages : boutons et montants toujours à jour (ex : nouveau type ajouté)
  for (const guild of c.guilds.cache.values()) refreshGuides(client, guild).catch(err => console.error('Guide braquages :', err.message));
  // 🗺️ Positions GPS : lieu par défaut (Fertilisant Nord) + messages des positions à jour
  for (const guild of c.guilds.cache.values()) {
    seedPositions(guild.id);
    refreshPanels(client, guild).catch(err => console.error('Positions :', err.message));
  }
});

client.on(Events.GuildCreate, registerCommands);

// 🕵️ Logs du serveur (/logs) : messages, vocal, membres, modération, rôles, salons…
startServerLogs(client);

// 🛡️ Messages modifiés : on revérifie (quelqu'un qui édite pour ajouter une insulte)
client.on(Events.MessageUpdate, async (old, message) => {
  // Aperçu de lien ajouté par Discord, épingle… : le texte n'a pas changé, rien à revérifier
  if (!old.partial && old.content === message.content) return;
  if (message.partial) message = await message.fetch().catch(() => null);
  if (message?.guildId) await automodCheck(message, { fromEdit: true }).catch(() => {});
});

// 🔊 Salons vocaux temporaires
client.on(Events.VoiceStateUpdate, (oldState, newState) => {
  onVoiceStateUpdate(oldState, newState).catch(err => console.error('Vocal :', err.message));
  try { onMusicVoiceUpdate(oldState, newState); } catch (err) { console.error('Musique :', err.message); }
});

// 👤 Rôle automatique à l'arrivée
// 👋 Départ d'un membre (quitte, expulsé ou banni) : message dans le salon choisi avec /depart salon
client.on(Events.GuildMemberRemove, (member) => {
  if (member.user?.bot) return;
  sendGoodbye(member).catch(err => console.error('Départ :', err.message));
});

client.on(Events.GuildMemberAdd, async (member) => {
  if (member.user.bot) return;
  // 🚨 Anti-raid d'abord : pas de bienvenue pour les arrivées expulsées
  const suspicious = await onMemberJoin(member).catch(err => { console.error('Anti-raid :', err.message); return false; });
  const ar = getAntiraid(member.guild.id);
  if (suspicious && (isRaid(member.guild.id) ? ar.action : ar.new_account_action) === 'expulser') return; // expulsé : ni bienvenue ni rôle
  sendWelcome(member).catch(err => console.error('Bienvenue :', err.message)); // aussi pour les comptes récents (alerte seulement)
  const roles = getSettings(member.guild.id).join_roles;
  if (!roles.length) return;
  await member.roles.add(roles, "Rôle automatique à l'arrivée")
    .catch(err => console.error(`Rôle d'arrivée (${member.user.tag}) :`, err.message));
});

// Lecture des logs en direct -> mise à jour du tableau de bord
client.on(Events.MessageCreate, async (message) => {
  if (!message.guildId) return;
  // 🧹 Salon du statut vente/réappro : aucun message à part le statut
  if (await keepModeChannelClean(message).catch(() => false)) return;
  // 🛡️ Modération automatique (ignore bots, webhooks = logs du coffre, staff)
  if (await automodCheck(message).catch(err => { console.error('Automod :', err.message); return false; })) return;
  if (!isLogChannel(message.guildId, message.channelId)) return; // 📦 n'importe quel salon de logs (coffre)
  warnUnknownLines(message);
  const events = recordMessage(message);
  if (!events.length) return;
  health.lastLiveLog = Date.now();
  health.liveActions += events.length;
  scheduleDashboardUpdate(client, message.guildId);
  // Une alerte par action (un message peut en contenir plusieurs), dans l'ordre
  (async () => {
    for (const event of events) await onNewLog(client, message.guildId, event);
  })().catch(err => console.error('Alertes :', err.message));
});

// Le jeu peut ajouter des actions à un message déjà posté (embeds regroupés) : on relit le message modifié
client.on(Events.MessageUpdate, async (_old, message) => {
  if (message.partial) message = await message.fetch().catch(() => null);
  if (!message?.guildId || !isLogChannel(message.guildId, message.channelId)) return;
  const events = recordMessage(message);
  if (!events.length) return;
  scheduleDashboardUpdate(client, message.guildId);
  for (const event of events) await onNewLog(client, message.guildId, event).catch(err => console.error('Alertes :', err.message));
});

/**
 * Accès : les membres ayant le rôle de gestion OU la permission Administrateur sur le serveur.
 * Anti-blocage : si le rôle n'existe plus, le propriétaire du serveur peut utiliser /config role.
 */
function hasAccess(interaction) {
  const settings = getSettings(interaction.guildId);
  // /journal : réservé aux rôles qui lisent le journal (une fois configuré)
  if (interaction.commandName === 'journal' && settings.audit_readers.length) {
    if (interaction.guild?.ownerId === interaction.user.id) return true; // le propriétaire n'est jamais bloqué
    // Si tous les rôles lecteurs ont été supprimés, on revient à la règle normale (rôle de gestion)
    const readersExist = settings.audit_readers.some(r => interaction.guild?.roles.cache.has(r));
    if (readersExist) return settings.audit_readers.some(r => memberHasRole(interaction.member, r));
  }
  // /sauvegarde : aussi le propriétaire du serveur (utile si la base est vide / rôle pas encore configuré)
  if (interaction.commandName === 'sauvegarde' && interaction.guild?.ownerId === interaction.user.id) return true;

  // /aide : tout le monde (elle n'affiche que les commandes accessibles)
  if (interaction.commandName === 'aide') return true;

  // /atm, /superette, /braquages : tous les membres (annuler / paie vérifient eux-mêmes le staff)
  if (['atm', 'superette', 'cambriolage', 'gofast', 'braquages', 'mes-stats', 'musique'].includes(interaction.commandName)) return true;

  // /absence declarer|annuler|mes-absences : ouvert à tous les membres
  if (interaction.commandName === 'absence' && ABSENCE_PUBLIC.includes(interaction.options.getSubcommand(false))) return true;

  // 🛡️ Admins du serveur (permission Administrateur) : mêmes droits que le rôle de gestion
  if (isAdmin(interaction.member)) return true;

  // /mod et /automod : aussi les rôles modérateurs
  if (['mod', 'automod', 'antiraid', 'sanction'].includes(interaction.commandName) && (settings.mod_roles ?? []).some(r => memberHasRole(interaction.member, r))) {
    return true;
  }
  const role = settings.manager_role;
  const roles = interaction.member?.roles;
  const hasRole = !!role && (Array.isArray(roles) ? roles.includes(role) : roles?.cache?.has(role));
  if (hasRole) return true;

  // Le staff des tickets peut utiliser /ticket ajouter|retirer|fermer dans les tickets
  const ticketSub = interaction.commandName === 'ticket' && interaction.options.getSubcommand(false);
  if (['ajouter', 'retirer', 'fermer', 'renommer'].includes(ticketSub)) {
    const ticket = getTicket(interaction.channel ?? interaction.channelId);
    if (ticket && isTicketStaff(interaction.member, interaction.guildId, ticket.type)) return true;
  }

  const roleExists = !!role && interaction.guild?.roles.cache.has(role);
  const isOwner = interaction.guild?.ownerId === interaction.user.id;
  const isConfigRole = interaction.commandName === 'config' && interaction.options.getSubcommand(false) === 'role';
  return !roleExists && isOwner && isConfigRole;
}

function memberHasRole(member, roleId) {
  const roles = member?.roles;
  return Array.isArray(roles) ? roles.includes(roleId) : !!roles?.cache?.has(roleId);
}

/** En cas d'erreur, on répond quand même (sinon Discord affiche « L'application ne répond pas »). */
async function replyError(interaction, label, err) {
  console.error(`${label} :`, err?.message ?? err);
  if (!interaction.isRepliable()) return;
  const msg = { content: '❌ Une erreur est survenue, réessaie dans un instant.', ...EPHEMERAL };
  if (interaction.deferred || interaction.replied) await interaction.followUp(msg).catch(() => {});
  else await interaction.reply(msg).catch(() => {});
}

// 📊 Toute commande / bouton / formulaire / menu peut changer des données (braquage, stock, ticket…) :
// on rafraîchit le tableau (regroupé, 3 s après, donc une fois l'action terminée).
client.on(Events.InteractionCreate, (interaction) => {
  if (interaction.guildId && (interaction.isChatInputCommand() || interaction.isButton() || interaction.isModalSubmit() || interaction.isAnySelectMenu())) {
    scheduleDashboardUpdate(client, interaction.guildId);
  }
});

client.on(Events.InteractionCreate, async (interaction) => {
  // Formulaire /patchnote (réservé à la gestion)
  if (interaction.isModalSubmit() && interaction.customId === 'patchnote:form') {
    if (!hasAccess(interaction)) return interaction.reply({ content: "⛔ Tu n'as pas accès à cette commande.", ...EPHEMERAL });
    return handlePatchnoteModal(interaction).catch(err => replyError(interaction, 'Patchnote', err));
  }

  // Formulaire /stock inventaire (réservé à la gestion)
  if (interaction.isModalSubmit() && (interaction.customId === 'stock:inventory' || interaction.customId.startsWith('stock:inventory:'))) {
    if (!hasAccess(interaction)) return interaction.reply({ content: '⛔ Tu n\'as pas accès à cette commande.', ...EPHEMERAL });
    return handleStockInventory(interaction)
      .then(() => logAction(client, interaction.guildId, interaction.user, 'a mis à jour **tout l\'inventaire du coffre** (`/stock inventaire`)', 0xe74c3c))
      .then(() => scheduleDashboardUpdate(client, interaction.guildId))
      .catch(err => replyError(interaction, 'Inventaire', err));
  }

  // 📩 « Prévenir en MP » sur l'alerte membre inactif (gestion + modérateurs)
  if (interaction.isButton() && interaction.customId.startsWith('inactive:dm:')) {
    const s = getSettings(interaction.guildId);
    const allowed = isAdmin(interaction.member) || [s.manager_role, ...(s.mod_roles ?? [])].some(r => r && memberHasRole(interaction.member, r));
    if (!allowed) return interaction.reply({ content: '⛔ Tu n\'as pas accès à cette action.', ...EPHEMERAL });
    return handleInactiveButton(interaction).catch(err => replyError(interaction, 'Inactif MP', err));
  }

  // 🎵 Boutons du panneau musique (ceux qui sont dans le vocal du bot)
  if (interaction.isButton() && interaction.customId.startsWith('music:')) {
    return handleMusicButton(interaction).catch(err => replyError(interaction, 'Musique', err));
  }

  // 🛒 / 📦 Boutons « Mode vente / Mode réappro » (ouverts à tous : chacun change son propre mode)
  if (interaction.isButton() && interaction.customId.startsWith('mode:')) {
    return handleModeButton(interaction)
      .then(() => scheduleDashboardUpdate(client, interaction.guildId))
      .catch(err => replyError(interaction, 'Mode', err));
  }

  // Boutons du message des braquages (ouverts à tous)
  if (interaction.isButton() && interaction.customId.startsWith('heist:')) {
    return handleHeistButton(interaction)
      .then(() => scheduleDashboardUpdate(client, interaction.guildId)) // le tableau affiche les braquages
      .catch(err => replyError(interaction, 'Braquage', err));
  }

  // Boutons / formulaire du message « Déclarer une absence » (ouverts à tous)
  if ((interaction.isButton() || interaction.isModalSubmit()) && interaction.customId.startsWith('absence:')) {
    return handleAbsenceInteraction(interaction).catch(err => replyError(interaction, 'Absence', err));
  }

  // 🗺️ Boutons / menu du message des positions GPS (ouverts à tous)
  if ((interaction.isStringSelectMenu() && interaction.customId.startsWith('pos:pick'))
    || (interaction.isButton() && interaction.customId.startsWith('pos:show:'))) {
    return handlePositionPick(interaction).catch(err => replyError(interaction, 'Position', err));
  }

  // Inscriptions aux événements (ouvertes à tous)
  if (interaction.isButton() && interaction.customId.startsWith('event:')) {
    return handleEventInteraction(interaction).catch(err => replyError(interaction, 'Événement', err));
  }

  // Boutons / formulaires / menus des salons vocaux
  if ((interaction.isButton() || interaction.isModalSubmit() || interaction.isUserSelectMenu()) && interaction.customId.startsWith('voice:')) {
    return handleVoiceInteraction(interaction).catch(async (err) => {
      console.error('Vocal :', err);
      const msg = { content: '❌ Une erreur est survenue.', ...EPHEMERAL };
      if (interaction.deferred || interaction.replied) await interaction.followUp(msg).catch(() => {});
      else await interaction.reply(msg).catch(() => {});
    });
  }

  // Boutons / formulaires des tickets (ouverts à tous : chaque action vérifie ses propres droits)
  if ((interaction.isButton() || interaction.isModalSubmit()) && interaction.customId.startsWith('ticket:')) {
    return handleTicketInteraction(interaction).catch(async (err) => {
      console.error('Ticket :', err);
      const msg = { content: '❌ Une erreur est survenue.', ...EPHEMERAL };
      if (interaction.deferred || interaction.replied) await interaction.followUp(msg).catch(() => {});
      else await interaction.reply(msg).catch(() => {});
    });
  }

  const command = commands.get(interaction.commandName);
  if (!command || !interaction.inGuild()) return;

  if (!hasAccess(interaction)) {
    if (interaction.isAutocomplete()) return interaction.respond([]).catch(() => {});
    if (interaction.isRepliable()) {
      return interaction.reply({ content: '⛔ Tu n\'as pas accès à cette commande.', ...EPHEMERAL }).catch(() => {});
    }
    return;
  }

  try {
    if (interaction.isAutocomplete()) return await command.autocomplete?.(interaction);
    if (interaction.isChatInputCommand()) {
      await command.execute(interaction);
      logCommand(interaction).catch(err => console.error('Journal :', err.message));
      // config, scan, corrections, nouvelle période... -> on rafraîchit le tableau
      scheduleDashboardUpdate(client, interaction.guildId);
    }
  } catch (err) {
    console.error(`Erreur /${interaction.commandName} :`, err);
    if (!interaction.isRepliable()) return;
    const msg = { content: '❌ Une erreur est survenue.', ...EPHEMERAL };
    if (interaction.deferred || interaction.replied) await interaction.followUp(msg).catch(() => {});
    else await interaction.reply(msg).catch(() => {});
  }
});

/** ⚠️ Une ligne ressemble à une action mais le bot ne la comprend pas : on prévient dans le journal. */
function warnUnknownLines(message) {
  const unknown = unparsedActionLines(message);
  if (!unknown.length) return;
  health.unknownLines += unknown.length;
  console.warn('⚠️ Log non compris :', unknown);
  const lines = unknown.map(l => `\`${l.slice(0, 150)}\``).join('\n');
  logSystem(client, message.guildId, [
    "⚠️ **Ligne de log non comprise** (format inconnu) — elle n'a PAS été comptée :",
    lines,
    `-# Envoie-la au développeur pour l'ajouter. [Voir le log](${message.url})`,
  ].join('\n')).catch(() => {});
}

// 🛡️ Le bot ne doit jamais s'arrêter sur une erreur imprévue
process.on('unhandledRejection', (err) => { noteError('Erreur non gérée', err); console.error('Erreur non gérée :', err?.message ?? err); });
process.on('uncaughtException', (err) => { noteError('Exception', err); console.error('Exception :', err?.message ?? err); });

client.login(process.env.DISCORD_TOKEN);
