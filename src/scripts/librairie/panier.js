// Panier de la librairie, gardé sur cet appareil (localStorage) et partagé
// entre les onglets ouverts (événement « storage », BroadcastChannel en renfort).
// Les règles sont dans panier-etat.js.

import {
  normaliserPanier,
  ajouterLigne,
  fixerQuantite,
  retirerLigne,
  appliquerRevalidation,
  corpsLignes,
  compterArticles,
  memesLignes,
} from './panier-etat.js';
import { envoyer } from './commun/http.js';

const CLE = 'evh-lib-panier';
const canal = typeof BroadcastChannel === 'function' ? new BroadcastChannel('evh-lib-panier') : null;
const ecouteurs = new Set();

// Valeur du stockage telle que cet onglet l'a vue en dernier (lue ou écrite).
// Si le stockage dit autre chose au moment d'écrire, un autre onglet a écrit
// entre-temps : on reprend d'abord ses lignes (C-008). Si l'écriture a échoué
// (stockage plein ou refusé), le stockage ne bouge pas et le panier en mémoire
// est gardé.
let connu = brut();
let lignes = analyser(connu);
// Dernière réponse de la route « panier » pour les lignes actuelles (totaux, disponibilités).
let reponseServeur = null;

function brut() {
  try {
    return localStorage.getItem(CLE);
  } catch {
    return null;
  }
}

function analyser(texte) {
  try {
    return normaliserPanier(JSON.parse(texte || '[]'));
  } catch {
    return [];
  }
}

function ecrire() {
  try {
    if (lignes.length) {
      const texte = JSON.stringify(lignes);
      localStorage.setItem(CLE, texte);
      connu = texte;
    } else {
      localStorage.removeItem(CLE);
      connu = null;
    }
  } catch {
    // Stockage plein ou refusé (navigation privée) : le panier vit le temps de la page.
  }
}

function notifier(source) {
  for (const fonction of ecouteurs) fonction(lignes, { source });
}

function enregistrer(nouvelles, { reponse = null, source = 'local' } = {}) {
  lignes = nouvelles;
  reponseServeur = reponse;
  ecrire();
  canal?.postMessage('change');
  notifier(source);
}

/**
 * Reprend les lignes écrites par un autre onglet, s'il y en a. Appelée juste
 * avant chaque écriture, à l'événement « storage » et au message du canal.
 * Le message peut arriver avant que le stockage de cet onglet soit à jour :
 * rien ne change alors, et l'événement « storage » qui suit fait le travail.
 */
function synchroniser() {
  const texte = brut();
  if (texte === connu) return;
  connu = texte;
  const nouvelles = analyser(texte);
  if (JSON.stringify(nouvelles) === JSON.stringify(normaliserPanier(lignes))) return;
  lignes = nouvelles;
  reponseServeur = null;
  notifier('onglet');
}

canal?.addEventListener('message', synchroniser);
window.addEventListener('storage', (evenement) => {
  if (evenement.key === CLE || evenement.key === null) synchroniser();
});

export const panier = {
  lignes: () => lignes,
  nombre: () => compterArticles(lignes),
  reponseServeur: () => reponseServeur,

  /** fonction(lignes, { source }) ; source vaut « local », « serveur » ou « onglet ». */
  ecouter(fonction) {
    ecouteurs.add(fonction);
    return () => ecouteurs.delete(fonction);
  },

  ajouter(livre, quantite = 1, limite) {
    synchroniser();
    const resultat = ajouterLigne(lignes, livre, quantite, limite);
    if (resultat.ajoutee > 0) enregistrer(resultat.lignes);
    return resultat;
  },

  fixerQuantite(livreId, quantite) {
    synchroniser();
    enregistrer(fixerQuantite(lignes, livreId, quantite));
  },

  retirer(livreId) {
    synchroniser();
    enregistrer(retirerLigne(lignes, livreId));
  },

  vider() {
    enregistrer([]);
  },

  /**
   * Fait vérifier le panier par le serveur (prix, disponibilité, limites).
   * Renvoie { reponse, messages } ; reponse vaut null si le panier est vide ou
   * s'il a changé pendant la vérification (une autre vérification suivra).
   */
  async revalider() {
    if (!lignes.length) {
      reponseServeur = null;
      return { reponse: null, messages: [] };
    }
    const messages = [];
    let courantes = lignes;
    // Deux passages au plus : si des quantités ont dû baisser, les totaux du
    // premier passage ne correspondent plus et on redemande.
    for (let passage = 0; passage < 2; passage += 1) {
      const reponse = await envoyer('public', 'panier', { lignes: corpsLignes(courantes) });
      synchroniser();
      if (lignes !== courantes) return { reponse: null, messages, perime: true };
      const resultat = appliquerRevalidation(courantes, reponse);
      messages.push(...resultat.messages);
      if (memesLignes(courantes, resultat.lignes) || !resultat.lignes.length) {
        enregistrer(resultat.lignes, { reponse: resultat.lignes.length ? reponse : null, source: 'serveur' });
        return { reponse: resultat.lignes.length ? reponse : null, messages };
      }
      courantes = resultat.lignes;
      enregistrer(courantes, { source: 'serveur' });
    }
    return { reponse: null, messages };
  },
};
