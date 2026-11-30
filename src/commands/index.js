import config from './config.js';
import scan from './scan.js';
import bilan from './bilan.js';
import joueur from './joueur.js';
import corriger from './corriger.js';
import periode from './periode.js';
import tableau from './tableau.js';
import stock from './stock.js';
import historique from './historique.js';
import alertes from './alertes.js';
import prix from './prix.js';
import ticket from './ticket.js';
import candidature from './candidature.js';
import payer from './payer.js';
import lier from './lier.js';
import sondage from './sondage.js';
import journal from './journal.js';
import vocal from './vocal.js';
import mod from './mod.js';
import automod from './automod.js';
import absence from './absence.js';
import membre from './membre.js';
import objectif from './objectif.js';
import event from './event.js';
import bienvenue from './bienvenue.js';
import aide from './aide.js';
import armes from './armes.js';
import antiraid from './antiraid.js';
import braquages, { atm, superette, cambriolage, gofast } from './braquage.js';
import sanction from './sanction.js';
import sauvegarde from './sauvegarde.js';
import statut from './statut.js';
import mesStats from './messtats.js';
import reappro from './reappro.js';
import ajuster from './ajuster.js';

export const commands = new Map(
  [config, scan, bilan, joueur, corriger, periode, tableau, stock, historique, alertes, prix, ticket, candidature, payer, lier, sondage, journal, vocal, mod, automod, absence, membre, objectif, event, bienvenue, aide, armes, antiraid, braquages, atm, superette, cambriolage, gofast, sanction, sauvegarde, statut, mesStats, reappro, ajuster].map(c => [c.data.name, c]),
);
