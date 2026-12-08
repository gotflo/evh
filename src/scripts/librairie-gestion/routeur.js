// Navigation par fragment (#/commandes?statut=recue). Les paramètres
// « commande » et « client » ouvrent un tiroir par-dessus l'écran courant,
// ce qui permet de le fermer avec le bouton Retour du téléphone.

import { lireHash, construireHash } from './calculs.js';

export const CLES_TIROIR = ['commande', 'client'];
// Action demandée par un lien d'un courriel (#/commandes?commande=12&action=encaisser...) :
// jouée une fois à l'ouverture du tiroir, puis retirée de l'adresse.
export const CLES_ACTION = ['action', 'montant', 'mode', 'reference'];

export function emplacement() {
  return lireHash(window.location.hash);
}

function signaler() {
  window.dispatchEvent(new HashChangeEvent('hashchange'));
}

/** Change d'écran. remplacer : sans ajouter d'entrée dans l'historique. */
export function naviguer(chemin, params = {}, { remplacer = false } = {}) {
  const hash = construireHash(chemin, params);
  if (hash === window.location.hash) return;
  if (remplacer) {
    window.history.replaceState(window.history.state, '', hash);
    signaler();
  } else {
    window.location.hash = hash;
  }
}

function fusion(params, modifs) {
  const nouveaux = { ...params };
  for (const [cle, valeur] of Object.entries(modifs)) {
    if (valeur === null || valeur === undefined || valeur === '') delete nouveaux[cle];
    else nouveaux[cle] = String(valeur);
  }
  return nouveaux;
}

/** Modifie quelques paramètres de l'écran courant (null retire le paramètre). */
export function majParams(modifs, options = {}) {
  const { chemin, params } = emplacement();
  naviguer(chemin, fusion(params, modifs), options);
}

/** Paramètres de l'écran, sans ceux des tiroirs ni des actions. */
export function paramsVue(params) {
  const copie = { ...params };
  for (const cle of [...CLES_TIROIR, ...CLES_ACTION]) delete copie[cle];
  return copie;
}

/** Retire l'action jouée de l'adresse (sans nouvelle entrée d'historique). */
export function effacerAction() {
  majParams(Object.fromEntries(CLES_ACTION.map((cle) => [cle, null])), { remplacer: true });
}

/**
 * Ouvre un tiroir : une entrée d'historique marquée « tiroir » est ajoutée,
 * pour que Retour (ou la croix) referme simplement le tiroir.
 */
function ouvrirTiroir(modifs) {
  const { chemin, params } = emplacement();
  const hash = construireHash(chemin, fusion(params, modifs));
  if (hash === window.location.hash) return;
  const dejaOuvert = CLES_TIROIR.some((cle) => params[cle]);
  if (dejaOuvert) window.history.replaceState(window.history.state, '', hash);
  else window.history.pushState({ tiroir: true }, '', hash);
  signaler();
}

export function ouvrirCommande(id) {
  ouvrirTiroir({ commande: id, client: null });
}

export function ouvrirClient(id) {
  ouvrirTiroir({ client: id, commande: null });
}

export function fermerTiroirs() {
  const { params } = emplacement();
  if (!CLES_TIROIR.some((cle) => params[cle])) return;
  if (window.history.state?.tiroir) window.history.back();
  else majParams({ commande: null, client: null }, { remplacer: true });
}

/** Lien vers une commande depuis n'importe quel écran (garde l'écran courant). */
export function hrefCommande(id) {
  const { chemin, params } = emplacement();
  return construireHash(chemin, { ...paramsVue(params), commande: id });
}
