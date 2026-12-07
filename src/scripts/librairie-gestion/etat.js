// État partagé de la gestion : personne connectée, permissions, temps réel
// (pouls), compteurs du menu, préférences de cet appareil et synchronisation
// des onglets ouverts.

import { definirJetonCsrf } from '../librairie/commun/http.js';
import { demarrerPouls } from '../librairie/commun/pouls.js';
import { obtenir, lien } from './api.js';
import { CLE_ANNONCE } from './stockage.js';

export const etat = {
  utilisateur: null,
  permissions: new Set(),
  compteurs: { non_vues: 0, a_preparer: 0, messages_non_lus: 0 },
  derniere: null,
  // enLigne : Internet présent ET serveur qui répond au pouls. Les deux causes
  // sont gardées à part pour que le bandeau dise la bonne.
  enLigne: typeof navigator === 'undefined' ? true : navigator.onLine,
  internet: typeof navigator === 'undefined' ? true : navigator.onLine,
  serveurRepond: true,
};

/* ---------- Événements internes ---------- */

const ecouteurs = new Map();

/** S'abonne à un événement ('pouls', 'compteurs', 'utilisateur', 'reseau', 'nouvelle', 'message'). */
export function ecouter(nom, fonction) {
  if (!ecouteurs.has(nom)) ecouteurs.set(nom, new Set());
  ecouteurs.get(nom).add(fonction);
  return () => ecouteurs.get(nom)?.delete(fonction);
}

export function emettre(nom, donnees) {
  for (const fonction of ecouteurs.get(nom) ?? []) {
    try {
      fonction(donnees);
    } catch (erreur) {
      console.error(erreur);
    }
  }
}

/* ---------- Personne connectée et permissions ---------- */

export function definirUtilisateur(utilisateur, csrf) {
  etat.utilisateur = utilisateur;
  etat.permissions = new Set(utilisateur?.permissions ?? []);
  if (csrf !== undefined) definirJetonCsrf(csrf);
  emettre('utilisateur', utilisateur);
}

export function oublierUtilisateur() {
  etat.utilisateur = null;
  etat.permissions = new Set();
  definirJetonCsrf('');
  reglagesEnCache = null;
}

/** L'interface masque ce qui n'est pas permis ; le serveur reste seul juge. */
export function peut(...permissions) {
  return permissions.some((p) => etat.permissions.has(p));
}

export function estVendeur() {
  return etat.utilisateur?.role === 'vendeur';
}

/* ---------- Réglages publics (caisse, saisie au téléphone) ---------- */

let reglagesEnCache = null;

export async function reglagesPublics(forcer = false) {
  if (!reglagesEnCache || forcer) {
    reglagesEnCache = obtenir('reglages/publics').catch((erreur) => {
      reglagesEnCache = null;
      throw erreur;
    });
  }
  return reglagesEnCache;
}

/* ---------- Préférences de cet appareil ---------- */

const CLE_PREFERENCES = 'evh-lib-gestion-preferences';

export function preferences() {
  try {
    return { son: false, notifications: false, ...JSON.parse(localStorage.getItem(CLE_PREFERENCES) || '{}') };
  } catch {
    return { son: false, notifications: false };
  }
}

export function enregistrerPreferences(modifs) {
  const nouvelles = { ...preferences(), ...modifs };
  try {
    localStorage.setItem(CLE_PREFERENCES, JSON.stringify(nouvelles));
  } catch {
    // Stockage indisponible (navigation privée) : la préférence vaut pour cette visite.
  }
  return nouvelles;
}

/** Petit son discret, produit sur place (aucun fichier à charger). */
export function jouerSon() {
  try {
    const Contexte = window.AudioContext || window.webkitAudioContext;
    if (!Contexte) return;
    const contexte = new Contexte();
    const notes = [880, 1174.7];
    notes.forEach((frequence, i) => {
      const oscillateur = contexte.createOscillator();
      const volume = contexte.createGain();
      oscillateur.type = 'sine';
      oscillateur.frequency.value = frequence;
      const debut = contexte.currentTime + i * 0.16;
      volume.gain.setValueAtTime(0.0001, debut);
      volume.gain.exponentialRampToValueAtTime(0.12, debut + 0.02);
      volume.gain.exponentialRampToValueAtTime(0.0001, debut + 0.32);
      oscillateur.connect(volume).connect(contexte.destination);
      oscillateur.start(debut);
      oscillateur.stop(debut + 0.35);
    });
    setTimeout(() => contexte.close(), 900);
  } catch {
    // Le navigateur refuse le son tant qu'on n'a pas touché la page : rien de grave.
  }
}

/** Son et notification du navigateur, une seule fois pour tous les onglets ouverts. */
function annoncer(cle, titre, texte) {
  try {
    const deja = localStorage.getItem(CLE_ANNONCE);
    if (deja === cle) return;
    localStorage.setItem(CLE_ANNONCE, cle);
  } catch {
    // Sans stockage, chaque onglet annonce de son côté.
  }
  const prefs = preferences();
  if (prefs.son) jouerSon();
  if (prefs.notifications && 'Notification' in window && Notification.permission === 'granted' && document.hidden) {
    try {
      const notification = new Notification(titre, { body: texte, icon: '/img/logo/icone-vh--150x150.png', tag: cle });
      notification.onclick = () => {
        window.focus();
        notification.close();
      };
    } catch {
      // Certaines tablettes n'autorisent les notifications que par un service worker.
    }
  }
}

/* ---------- Temps réel ---------- */

let pouls = null;
let premierBattement = true;

export function demarrerTempsReel() {
  arreterTempsReel();
  premierBattement = true;
  pouls = demarrerPouls({
    url: lien('pouls'),
    visible: 4000,
    cache: 30000,
    surDonnees: recevoirPouls,
    surChangement: (cles) => emettre('pouls', cles),
    // 'hors_ligne' : le serveur ne répond plus (bandeau « Hors ligne ») ;
    // 'en_ligne' : il répond de nouveau. 401 : la session a pris fin (le pouls
    // s'arrête de lui-même) ; l'application le vérifie et affiche la connexion,
    // au lieu de rester « En direct » sans rien recevoir.
    surStatut: (statut) => {
      if (statut === 'hors_ligne') majLiaison({ serveurRepond: false });
      else if (statut === 'en_ligne') majLiaison({ serveurRepond: true });
      else if (statut === 401) emettre('session-perdue');
    },
  });
}

export function arreterTempsReel() {
  pouls?.arreter();
  pouls = null;
  // Sans pouls, plus rien ne dit que le serveur est injoignable.
  majLiaison({ serveurRepond: true });
}

/** Interroge le pouls tout de suite (après une écriture, pour les compteurs du menu). */
export function poulsMaintenant() {
  pouls?.maintenant();
}

function recevoirPouls(donnees) {
  const avant = etat.compteurs;
  const apres = {
    non_vues: donnees.non_vues ?? 0,
    a_preparer: donnees.a_preparer ?? 0,
    messages_non_lus: donnees.messages_non_lus ?? 0,
  };
  etat.compteurs = apres;
  emettre('compteurs', apres);

  const derniere = donnees.derniere ?? null;
  if (!premierBattement) {
    if (derniere && derniere.id && (!etat.derniere || derniere.id > etat.derniere.id)) {
      emettre('nouvelle', derniere);
      // Sans le nom du client : la notification peut s'afficher sur un écran verrouillé.
      annoncer(`commande-${derniere.id}`, 'Nouvelle commande', `Commande ${derniere.reference}`);
    }
    if (apres.messages_non_lus > avant.messages_non_lus && peut('commandes.voir')) {
      emettre('message', apres.messages_non_lus);
      // Même clé pour tous les onglets qui voient ce compteur dans la même minute.
      annoncer(`messages-${apres.messages_non_lus}-${Math.floor(Date.now() / 60000)}`, 'Nouveau message', 'Un client a écrit à la librairie.');
    }
  }
  if (derniere) etat.derniere = derniere;
  premierBattement = false;
}

/* ---------- Réseau ---------- */

/** Met à jour la liaison ; prévient les écrans seulement si quelque chose change. */
function majLiaison(changements) {
  const avant = [etat.internet, etat.serveurRepond];
  Object.assign(etat, changements);
  etat.enLigne = etat.internet && etat.serveurRepond;
  if (avant[0] !== etat.internet || avant[1] !== etat.serveurRepond) emettre('reseau', etat.enLigne);
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => majLiaison({ internet: true }));
  window.addEventListener('offline', () => majLiaison({ internet: false }));
}

/* ---------- Onglets ouverts ---------- */

let canal = null;
try {
  canal = typeof BroadcastChannel === 'function' ? new BroadcastChannel('evh-lib-gestion') : null;
} catch {
  canal = null;
}

/** Prévient les autres onglets (connexion, déconnexion). */
export function diffuser(type) {
  try {
    canal?.postMessage({ type });
  } catch {
    // Canal fermé : sans conséquence.
  }
}

export function surDiffusion(fonction) {
  if (!canal) return () => {};
  const ecoute = (evenement) => {
    if (evenement?.data && typeof evenement.data.type === 'string') fonction(evenement.data.type);
  };
  canal.addEventListener('message', ecoute);
  return () => canal.removeEventListener('message', ecoute);
}
