// Démarrage de la gestion de la librairie : session, coquille, routeur
// (#/...), temps réel et tiroirs de détail.

import { h, remplacer } from '../librairie/commun/dom.js';
import { surNonConnecte } from '../librairie/commun/http.js';
import { prix } from '../librairie/commun/format.js';
import { obtenir, poster } from './api.js';
import { comptesInventaire, effacerDonneesAppareil, operationsEnAttente } from './stockage.js';
import {
  etat, definirUtilisateur, oublierUtilisateur, peut, ecouter, demarrerTempsReel, arreterTempsReel,
  diffuser, surDiffusion, reglagesPublics,
} from './etat.js';
import {
  emplacement, paramsVue, ouvrirCommande, naviguer,
} from './routeur.js';
import { construireCoquille } from './coquille.js';
import { toast } from './ui/toasts.js';
import { confirmer } from './ui/modale.js';
import { entetePage, vide, bouton } from './ui/elements.js';
import { montrerConnexion, montrerOubli, montrerJeton } from './vues/connexion.js';
import * as tableauBord from './vues/tableau-bord.js';
import * as commandes from './vues/commandes.js';
import * as commandeNouvelle from './vues/commande-nouvelle.js';
import * as caisse from './vues/caisse.js';
import * as catalogue from './vues/catalogue.js';
import * as livreEdition from './vues/livre-edition.js';
import * as referentiels from './vues/referentiels.js';
import * as stock from './vues/stock.js';
import * as reception from './vues/reception.js';
import * as inventaire from './vues/inventaire.js';
import * as clients from './vues/clients.js';
import * as messages from './vues/messages.js';
import * as attente from './vues/attente.js';
import * as compta from './vues/compta.js';
import * as reglages from './vues/reglages.js';
import * as equipe from './vues/equipe.js';
import * as journal from './vues/journal.js';
import * as compte from './vues/compte.js';
import { tiroirCommande } from './vues/commande-detail.js';
import { tiroirClient } from './vues/client-detail.js';

/** Écrans : motif du chemin, module, titre, permissions (une suffit). */
const ROUTES = [
  { motif: /^\/$/, module: tableauBord, titre: 'Tableau de bord', perm: ['tableau.voir'] },
  { motif: /^\/commandes$/, module: commandes, titre: 'Commandes', perm: ['commandes.voir'] },
  { motif: /^\/commandes\/nouvelle$/, module: commandeNouvelle, titre: 'Nouvelle commande', perm: ['commandes.gerer'] },
  { motif: /^\/caisse$/, module: caisse, titre: 'Caisse', perm: ['caisse.utiliser'] },
  { motif: /^\/catalogue$/, module: catalogue, titre: 'Catalogue', perm: ['catalogue.voir'] },
  { motif: /^\/catalogue\/(nouveau|\d+)$/, module: livreEdition, titre: 'Fiche du livre', perm: ['catalogue.voir'] },
  { motif: /^\/referentiels$/, module: referentiels, titre: 'Auteurs et catégories', perm: ['catalogue.voir'] },
  { motif: /^\/stock$/, module: stock, titre: 'Stock', perm: ['catalogue.voir'] },
  { motif: /^\/stock\/reception$/, module: reception, titre: 'Recevoir des livres', perm: ['stock.gerer'] },
  { motif: /^\/stock\/inventaire$/, module: inventaire, titre: 'Compter le stock', perm: ['stock.gerer'] },
  { motif: /^\/clients$/, module: clients, titre: 'Clients', perm: ['clients.voir'] },
  { motif: /^\/messages$/, module: messages, titre: 'Messages', perm: ['commandes.voir'] },
  { motif: /^\/attente$/, module: attente, titre: "Listes d'attente", perm: ['alertes.gerer'] },
  { motif: /^\/compta$/, module: compta, titre: 'Comptabilité', perm: ['compta.voir'] },
  { motif: /^\/reglages$/, module: reglages, titre: 'Réglages', perm: ['reglages.gerer'] },
  { motif: /^\/equipe$/, module: equipe, titre: 'Équipe', perm: ['equipe.gerer'] },
  { motif: /^\/journal$/, module: journal, titre: "Journal d'activité", perm: ['journal.voir'] },
  { motif: /^\/compte$/, module: compte, titre: 'Mon compte', perm: null },
];

const racine = document.getElementById('g-app');
let coquille = null;
let instance = null;
let cheminCourant = null;
let paramsCourants = {};
let hashCourant = window.location.hash;
let premierAffichage = true;
const nettoyagesSession = [];

/*
 * Rang de l'entrée d'historique courante, gardé dans son état par le
 * navigateur. Il permet, quand on reste sur un écran après « Quitter sans
 * enregistrer ? », de revenir à son entrée (history.go) au lieu d'en
 * réécrire une autre : plus d'entrée en double dans l'historique (P26).
 */
let rangCourant = 0;

function marquerRang() {
  const etatHistoire = window.history.state;
  if (Number.isInteger(etatHistoire?.rang)) {
    rangCourant = etatHistoire.rang;
    return;
  }
  rangCourant += 1;
  window.history.replaceState({ ...(etatHistoire || {}), rang: rangCourant }, '');
}

/** Change l'adresse sur place (écran d'accès, déconnexion) en gardant le rang de l'entrée. */
function remplacerAdresse(hash) {
  const rang = window.history.state?.rang;
  window.history.replaceState(Number.isInteger(rang) ? { rang } : null, '', hash);
}

marquerRang();

/* ---------- Affichage d'un écran ---------- */

function trouverRoute(chemin) {
  for (const route of ROUTES) {
    const correspondance = route.motif.exec(chemin);
    if (correspondance) return { route, correspondance };
  }
  return null;
}

function memesParams(a, b) {
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k]);
}

function demonterVue() {
  try {
    instance?.demonter?.();
  } catch (erreur) {
    console.error(erreur);
  }
  instance = null;
}

function monterVue(chemin, params) {
  demonterVue();
  const conteneur = coquille.contenu;
  remplacer(conteneur);
  const trouve = trouverRoute(chemin);

  if (!trouve) {
    coquille.activer(chemin, 'Page introuvable');
    conteneur.append(h('div', { class: 'g-page' },
      entetePage('Page introuvable'),
      vide('Cette page n\'existe pas', 'Le lien est peut-être incomplet. Revenez au tableau de bord.', h('a', { class: 'g-btn g-btn-primaire', href: '#/' }, 'Tableau de bord'))));
    return;
  }

  const { route, correspondance } = trouve;
  coquille.activer(chemin, route.titre);

  if (route.perm && !peut(...route.perm)) {
    conteneur.append(h('div', { class: 'g-page' },
      entetePage(route.titre),
      vide('Cet écran est réservé', 'Votre rôle ne donne pas accès à cette partie de la gestion. Un administrateur peut changer votre rôle au besoin.')));
    return;
  }

  try {
    instance = route.module.monter(conteneur, { chemin, params, correspondance }) ?? null;
  } catch (erreur) {
    console.error(erreur);
    conteneur.append(vide('Cet écran n\'a pas pu s\'afficher', 'Rechargez la page. Si le problème revient, prévenez un administrateur.'));
  }

  if (!premierAffichage) {
    window.scrollTo({ top: 0 });
    conteneur.focus({ preventScroll: true });
  }
  premierAffichage = false;
}

function afficher() {
  if (!coquille) return;
  const { chemin, params } = emplacement();
  const vueParams = paramsVue(params);
  if (chemin !== cheminCourant) {
    cheminCourant = chemin;
    paramsCourants = vueParams;
    monterVue(chemin, vueParams);
  } else if (!memesParams(vueParams, paramsCourants)) {
    paramsCourants = vueParams;
    if (instance?.surParams) instance.surParams(vueParams);
    else monterVue(chemin, vueParams);
  }
  tiroirCommande.synchroniser(params.commande ? Number(params.commande) : null, params.action ? {
    action: params.action, montant: params.montant, mode: params.mode, reference: params.reference,
  } : null);
  tiroirClient.synchroniser(params.client ? Number(params.client) : null);
}

async function surHash() {
  if (!etat.utilisateur) {
    routerAcces();
    return;
  }
  const { chemin, params } = emplacement();
  // L'écran sera remonté (autre chemin, ou paramètres qu'il ne sait pas suivre) : on protège sa saisie.
  const remonte = chemin !== cheminCourant || (!memesParams(paramsVue(params), paramsCourants) && !instance?.surParams);
  if (remonte && instance?.peutQuitter && !instance.peutQuitter()) {
    // Rang de l'entrée demandée : absent pour une entrée neuve (lien suivi),
    // plus petit pour un retour arrière, égal pour un remplacement sur place.
    const rang = window.history.state?.rang;
    const garde = instance;
    const ok = await confirmer({
      titre: 'Quitter sans enregistrer ?',
      message: 'Des changements ne sont pas encore enregistrés sur cet écran. Ils seront perdus.',
      ok: 'Quitter sans enregistrer',
      annuler: 'Rester sur la page',
      danger: true,
    });
    if (!ok) {
      // On reste : retour à l'entrée de l'écran courant, sans en écrire une autre.
      const ecart = Number.isInteger(rang) ? rangCourant - rang : -1;
      if (ecart !== 0) window.history.go(ecart);
      else window.history.replaceState(window.history.state, '', hashCourant);
      return;
    }
    if (garde === instance) instance.peutQuitter = null;
  }
  hashCourant = window.location.hash;
  marquerRang();
  afficher();
}

/* ---------- Accès (non connecté) ---------- */

function routerAcces(message) {
  const { chemin } = emplacement();
  const jeton = /^\/jeton\/([A-Za-z0-9_-]{16,200})$/.exec(chemin);
  if (jeton) {
    montrerJeton(racine, jeton[1]);
  } else if (chemin === '/oubli') {
    montrerOubli(racine);
  } else {
    montrerConnexion(racine, { surConnecte: connecte, message });
  }
}

/* ---------- Session ---------- */

function connecte(utilisateur, csrf) {
  definirUtilisateur(utilisateur, csrf);
  diffuser('connexion');
  installerSession();
}

function installerSession() {
  fermerSession({ garderUtilisateur: true });
  // Après la connexion, on revient à l'écran demandé (sauf écrans d'accès).
  const { chemin } = emplacement();
  if (chemin === '/oubli' || chemin === '/nouveau-mot-de-passe' || chemin.startsWith('/jeton/')) {
    remplacerAdresse('#/');
  }
  hashCourant = window.location.hash;
  coquille = construireCoquille(racine, { surDeconnexion: deconnecter });
  cheminCourant = null;
  paramsCourants = {};
  premierAffichage = true;
  afficher();
  demarrerTempsReel();

  nettoyagesSession.push(ecouter('pouls', surPouls));
  nettoyagesSession.push(ecouter('csrf', () => relireSession()));
  nettoyagesSession.push(ecouter('session-perdue', verifierSession));
  nettoyagesSession.push(ecouter('nouvelle', (derniere) => {
    if (!peut('commandes.voir')) return;
    // Gardé au moins 20 secondes, et tant que la souris, le doigt ou le focus est dessus.
    toast('Nouvelle commande', {
      type: 'nouveau',
      texte: [derniere.reference, derniere.client, Number.isFinite(derniere.total_cents) ? prix(derniere.total_cents) : null].filter(Boolean).join(', '),
      action: { texte: 'Ouvrir', fn: () => ouvrirCommande(derniere.id) },
      duree: 20000,
    });
  }));
  nettoyagesSession.push(ecouter('message', () => {
    if (emplacement().chemin === '/messages') return;
    toast('Nouveau message', {
      type: 'nouveau',
      texte: 'Un client a écrit à la librairie.',
      action: { texte: 'Voir', fn: () => naviguer('/messages', { non_lus: 1 }) },
    });
  }));
}

function fermerSession({ garderUtilisateur = false } = {}) {
  arreterTempsReel();
  nettoyagesSession.splice(0).forEach((n) => n());
  demonterVue();
  tiroirCommande.synchroniser(null);
  tiroirClient.synchroniser(null);
  document.querySelectorAll('dialog[open]').forEach((d) => {
    d.close();
    d.remove();
  });
  coquille?.detruire();
  coquille = null;
  cheminCourant = null;
  if (!garderUtilisateur) oublierUtilisateur();
}

async function deconnecter() {
  const envoi = operationsEnAttente();
  const comptes = comptesInventaire();
  if (envoi || comptes) {
    const raisons = [];
    if (envoi) {
      raisons.push("Une vente ou un paiement est resté sans réponse du serveur. Après la déconnexion, il ne pourra plus être renvoyé depuis cet appareil. Vérifiez d'abord la caisse ou la commande concernée.");
    }
    if (comptes) {
      raisons.push(`Les comptes d'inventaire saisis sur cet appareil (${comptes} livre${comptes > 1 ? 's' : ''}) seront effacés. Validez l'inventaire avant de partir pour les garder.`);
    }
    const ok = await confirmer({
      titre: envoi ? 'Un envoi attend encore une réponse' : 'Un inventaire est en cours',
      message: raisons.join(' '),
      ok: 'Me déconnecter quand même',
      annuler: 'Rester connecté',
      danger: true,
    });
    if (!ok) return;
  }
  try {
    await poster('auth/deconnexion', {});
  } catch {
    // Même si le serveur ne répond pas, on ferme l'écran sur cet appareil.
  }
  diffuser('deconnexion');
  fermerSession();
  // Tablette partagée : panier (avec les coordonnées du client), comptes
  // d'inventaire et envois en attente ne restent pas pour la personne suivante.
  effacerDonneesAppareil();
  remplacerAdresse('#/');
  montrerConnexion(racine, { surConnecte: connecte, message: 'Vous êtes déconnecté. À bientôt.' });
}

/**
 * Le pouls a reçu 401 : on vérifie la session par une vraie requête. Si elle
 * a pris fin, surNonConnecte affiche la connexion (le panier de caisse reste
 * gardé pour reprendre). Sinon, le pouls repart.
 */
async function verifierSession() {
  try {
    await obtenir('auth/moi');
    demarrerTempsReel();
  } catch (erreur) {
    if (erreur?.statut !== 401 && etat.utilisateur) demarrerTempsReel();
  }
}

/** Relit la session (rôle ou permissions changés par un administrateur). */
async function relireSession() {
  try {
    const reponse = await obtenir('auth/moi');
    const avant = [...etat.permissions].sort().join(',');
    definirUtilisateur(reponse.utilisateur, reponse.csrf);
    const apres = [...etat.permissions].sort().join(',');
    if (avant !== apres) {
      toast('Vos accès ont changé', { type: 'info', texte: 'Le menu a été mis à jour.' });
      installerSession();
    }
  } catch {
    // Un 401 réaffiche la connexion (surNonConnecte).
  }
}

function surPouls(cles) {
  try {
    instance?.surPouls?.(cles);
  } catch (erreur) {
    console.error(erreur);
  }
  tiroirCommande.surPouls(cles);
  tiroirClient.surPouls(cles);
  if (cles.includes('reglages')) reglagesPublics(true).catch(() => {});
  if (cles.includes('equipe')) relireSession();
}

surNonConnecte(() => {
  if (!etat.utilisateur) return;
  fermerSession();
  montrerConnexion(racine, {
    surConnecte: connecte,
    message: 'Votre session a pris fin (2 heures sans activité, ou fermée depuis un autre appareil). Reconnectez-vous pour reprendre où vous étiez.',
  });
});

surDiffusion((type) => {
  if (type === 'deconnexion' && etat.utilisateur) {
    fermerSession();
    effacerDonneesAppareil();
    remplacerAdresse('#/');
    montrerConnexion(racine, { surConnecte: connecte, message: 'Vous avez été déconnecté depuis un autre onglet.' });
  } else if (type === 'connexion' && !etat.utilisateur) {
    demarrer();
  }
});

window.addEventListener('hashchange', surHash);

window.addEventListener('beforeunload', (evenement) => {
  if (instance?.peutQuitter && !instance.peutQuitter()) {
    evenement.preventDefault();
    evenement.returnValue = '';
  }
});

async function demarrer() {
  const { chemin } = emplacement();
  if (chemin.startsWith('/jeton/') || chemin === '/oubli') {
    routerAcces();
    return;
  }
  try {
    const reponse = await obtenir('auth/moi');
    definirUtilisateur(reponse.utilisateur, reponse.csrf);
    installerSession();
  } catch (erreur) {
    if (erreur.statut === 401) {
      routerAcces();
      return;
    }
    remplacer(racine, h('div', { class: 'g-demarrage' },
      h('p', { class: 'g-demarrage-titre' }, 'La gestion ne répond pas pour le moment'),
      h('p', { class: 'g-demarrage-texte' }, erreur.message || 'Vérifiez votre connexion Internet.'),
      bouton('Réessayer', { type: 'primaire', icone: 'actualiser', onClick: () => demarrer() })));
  }
}

demarrer();
