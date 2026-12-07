// Mise à jour d'une liste de cartes sur place : seules les cartes qui ont changé
// sont redessinées, les autres ne bougent pas (pas de saut, pas de focus perdu).

import { carteLivre, signatureCarte } from './carte-livre.js';

/**
 * @param {HTMLElement} conteneur
 * @param {object[]} livres   LivreCarte dans l'ordre voulu
 * @param {object} options    options de carteLivre (surAjouter, boutiqueOuverte, sizes...)
 */
export function majListe(conteneur, livres, options = {}) {
  const actif = document.activeElement;
  const classeActive = actif && conteneur.contains(actif)
    ? ['lib-carte-lien', 'lib-ajout'].find((c) => actif.classList.contains(c))
    : null;
  const carteActive = classeActive ? actif.closest('.lib-carte')?.dataset.id : null;

  const existantes = new Map();
  for (const enfant of [...conteneur.children]) {
    if (enfant.dataset.id) existantes.set(enfant.dataset.id, enfant);
    else enfant.remove();
  }

  const premierAffichage = existantes.size === 0;
  const voulues = livres.map((livre) => {
    const id = String(livre.id);
    const signature = signatureCarte(livre, options.boutiqueOuverte !== false);
    const existante = existantes.get(id);
    existantes.delete(id);
    if (existante && existante.dataset.signature === signature) return existante;
    const carte = carteLivre(livre, options);
    if (!premierAffichage) carte.classList.add('lib-apparait');
    if (existante) existante.replaceWith(carte);
    return carte;
  });

  for (const restante of existantes.values()) restante.remove();
  voulues.forEach((carte, i) => {
    if (conteneur.children[i] !== carte) conteneur.insertBefore(carte, conteneur.children[i] ?? null);
  });

  // Le focus suit la carte, même si elle a été redessinée ou déplacée.
  if (carteActive && document.activeElement !== actif) {
    conteneur.querySelector(`.lib-carte[data-id="${CSS.escape(carteActive)}"] .${classeActive}`)?.focus({ preventScroll: true });
  }
}
