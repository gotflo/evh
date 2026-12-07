// Ce que la gestion garde sur cet appareil (panier de caisse, comptes
// d'inventaire, opérations qui attendent une réponse), et son effacement à la
// déconnexion : sur une tablette partagée, la personne suivante ne doit rien
// retrouver. Les préférences de l'appareil (son, notifications) restent.

import { Operation } from './api.js';

export const CLE_PANIER_CAISSE = 'evh-lib-caisse-panier'; // sessionStorage
export const CLE_OPERATIONS = 'evh-lib-gestion-operations'; // sessionStorage
export const CLE_INVENTAIRE = 'evh-lib-inventaire-comptes'; // localStorage
export const CLE_ANNONCE = 'evh-lib-gestion-annonce'; // localStorage

function zone(type) {
  try {
    return type === 'local' ? window.localStorage : window.sessionStorage;
  } catch {
    return null;
  }
}

export function lireJson(type, cle) {
  try {
    return JSON.parse(zone(type)?.getItem(cle) || 'null');
  } catch {
    return null;
  }
}

/** Écrit la valeur, ou efface la clé si la valeur est vide (null). */
export function ecrireJson(type, cle, valeur) {
  try {
    if (valeur === null || valeur === undefined) zone(type)?.removeItem(cle);
    else zone(type)?.setItem(cle, JSON.stringify(valeur));
  } catch {
    // Stockage plein ou interdit (navigation privée) : la donnée vit le temps de la page.
  }
}

/* ---------- Opérations du tiroir en attente d'une réponse ---------- */

/** { 'commande-12:paiement': { cle, enSuspens, libelle } } */
export function lireOperations() {
  const brut = lireJson('session', CLE_OPERATIONS);
  return brut && typeof brut === 'object' && !Array.isArray(brut) ? brut : {};
}

export function garderOperation(cle, etat) {
  const toutes = lireOperations();
  if (etat) toutes[cle] = etat;
  else delete toutes[cle];
  ecrireJson('session', CLE_OPERATIONS, Object.keys(toutes).length ? toutes : null);
}

/**
 * Opération d'argent ou de stock liée à une commande (encaissement,
 * remboursement, annulation, retour, retrait). Si l'envoi reste sans réponse,
 * sa clé et son corps sont gardés : rouvrir la fenêtre, ou recharger l'onglet,
 * propose de renvoyer exactement la même demande, jamais une deuxième.
 */
class OperationGardee extends Operation {
  constructor(cleStockage, etat) {
    super(etat);
    this.cleStockage = cleStockage;
    this.libelle = etat?.libelle || '';
  }

  sauver() {
    const etat = this.exporter();
    garderOperation(this.cleStockage, etat ? { ...etat, libelle: this.libelle } : null);
  }

  async poster(route, corps) {
    try {
      return await super.poster(route, corps);
    } finally {
      this.sauver();
    }
  }

  terminer() {
    super.terminer();
    if (this.cleStockage) this.sauver();
  }
}

const operations = new Map();

/** Même objet pour la même clé tant que la page vit ; repris du stockage après un rechargement. */
export function operationPour(cle) {
  let operation = operations.get(cle);
  if (!operation) {
    operation = new OperationGardee(cle, lireOperations()[cle] ?? null);
    operations.set(cle, operation);
  }
  return operation;
}

/** Opérations qui attendent une réponse, dont la clé commence par ce préfixe. */
export function operationsEnSuspens(prefixe) {
  const cles = new Set([...Object.keys(lireOperations()), ...operations.keys()]);
  return [...cles]
    .filter((cle) => cle.startsWith(prefixe))
    .map((cle) => operationPour(cle))
    .filter((operation) => operation.aReessayer);
}

/** Vrai si une vente ou une opération attend encore la réponse du serveur. */
export function operationsEnAttente() {
  const panier = lireJson('session', CLE_PANIER_CAISSE);
  return Boolean(panier?.operation) || Object.keys(lireOperations()).length > 0;
}

/** Nombre de livres comptés pour un inventaire pas encore validé. */
export function comptesInventaire() {
  const comptes = lireJson('local', CLE_INVENTAIRE);
  return comptes && typeof comptes === 'object' ? Object.keys(comptes).length : 0;
}

/* ---------- Effacement ---------- */

const oublis = new Set();

/** Un écran qui garde des données en mémoire s'inscrit ici pour les oublier à la déconnexion. */
export function surEffacement(fonction) {
  oublis.add(fonction);
  return () => oublis.delete(fonction);
}

export function effacerDonneesAppareil() {
  for (const [type, cle] of [
    ['session', CLE_PANIER_CAISSE],
    ['session', CLE_OPERATIONS],
    ['local', CLE_INVENTAIRE],
    ['local', CLE_ANNONCE],
  ]) {
    try {
      zone(type)?.removeItem(cle);
    } catch {
      // Rien à effacer.
    }
  }
  operations.clear();
  for (const fonction of oublis) {
    try {
      fonction();
    } catch (erreur) {
      console.error(erreur);
    }
  }
}
