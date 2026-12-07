// Accès à l'API de gestion (/api/librairie/gestion.php), par-dessus commun/http.js.

import { lire, envoyer, appeler, adresse, uuid, ErreurApi } from '../librairie/commun/http.js';

export { ErreurApi, uuid };

const POINT = 'gestion';

export function obtenir(route, params = {}, options = {}) {
  return lire(POINT, route, params, options);
}

export function poster(route, corps = {}, options = {}) {
  return envoyer(POINT, route, corps, options);
}

export function televerser(route, formulaire) {
  return appeler(POINT, route, { methode: 'POST', formulaire });
}

/** Adresse d'une route de gestion (téléchargements : exports, pièces). */
export function lien(route, params = {}) {
  return adresse(POINT, route, params);
}

/**
 * Vrai si l'erreur laisse un doute sur ce que le serveur a fait (réseau coupé,
 * panne). Un 503 « indisponible » vient du limiteur, avant tout traitement :
 * la demande a été refusée, il n'y a rien à reprendre.
 */
function issueIncertaine(erreur) {
  if (!(erreur instanceof ErreurApi)) return false;
  if (erreur.statut === 503 && erreur.code === 'indisponible') return false;
  return erreur.horsLigne || erreur.statut >= 500;
}

/**
 * Opération qui déplace de l'argent ou du stock : elle porte une clé
 * d'idempotence. Si l'envoi échoue sans réponse claire du serveur, la même
 * demande (même clé, même corps) est renvoyée telle quelle au prochain essai :
 * le serveur ne la refera pas si elle avait déjà abouti.
 */
export class Operation {
  /**
   * etat : ce que renvoie exporter(), pour reprendre après un rechargement de
   * l'onglet la même demande avec la même clé.
   */
  constructor(etat = null) {
    const valide = etat && typeof etat.cle === 'string' && etat.enSuspens
      && typeof etat.enSuspens.route === 'string' && etat.enSuspens.corps && typeof etat.enSuspens.corps === 'object';
    this.cle = valide ? etat.cle : uuid();
    this.enSuspens = valide ? etat.enSuspens : null;
  }

  /** État à garder (sessionStorage) tant qu'un envoi attend une réponse ; null sinon. */
  exporter() {
    if (!this.enSuspens || !this.enSuspens.corps) return null;
    return { cle: this.cle, enSuspens: { route: this.enSuspens.route, corps: this.enSuspens.corps } };
  }

  /** Vrai si un envoi précédent est resté sans réponse : le formulaire doit rester figé. */
  get aReessayer() {
    return this.enSuspens !== null;
  }

  async poster(route, corps) {
    const envoi = this.enSuspens ?? { route, corps: { ...corps, cle_idempotence: this.cle } };
    try {
      const reponse = await poster(envoi.route, envoi.corps);
      this.terminer();
      return reponse;
    } catch (erreur) {
      if (issueIncertaine(erreur)) this.enSuspens = envoi;
      else this.terminer();
      throw erreur;
    }
  }

  /** Téléversement (dépense avec pièce) : même principe, le FormData est gardé tel quel. */
  async televerser(route, formulaire) {
    if (!this.enSuspens) {
      formulaire.set('cle_idempotence', this.cle);
    }
    const envoi = this.enSuspens ?? { route, formulaire };
    try {
      const reponse = await televerser(envoi.route, envoi.formulaire);
      this.terminer();
      return reponse;
    } catch (erreur) {
      if (issueIncertaine(erreur)) this.enSuspens = envoi;
      else this.terminer();
      throw erreur;
    }
  }

  /** Abandonne l'opération en cours et prépare une nouvelle clé. */
  terminer() {
    this.enSuspens = null;
    this.cle = uuid();
  }
}
