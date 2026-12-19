// Petits morceaux d'affichage communs à la vitrine, à la fiche et au panier :
// lien d'une fiche, prix, pastille et phrase de disponibilité.

import { h } from './commun/dom.js';
import { prix, prixOuConfirmer, date, pluriel } from './commun/format.js';
import { DISPONIBILITE, libelle } from './commun/libelles.js';

export const lienLivre = (slug) => `/librairie/${encodeURIComponent(slug)}`;

/** Prix, avec l'ancien prix barré s'il y a une promotion ; « Prix à confirmer » s'il n'est pas fixé. */
export function prixLivre(livre, { classe = '' } = {}) {
  const fixe = Number.isInteger(livre.prix_cents);
  const promo = fixe && Number.isInteger(livre.prix_barre_cents) && livre.prix_barre_cents > livre.prix_cents;
  return h('p', { class: ['lib-prix', promo && 'lib-prix--promo', !fixe && 'lib-prix--attente', classe] },
    h('span', { class: 'lib-prix-actuel', text: prixOuConfirmer(livre.prix_cents) }),
    promo ? h('s', { class: 'lib-prix-barre' },
      h('span', { class: 'sr-only', text: 'au lieu de ' }),
      prix(livre.prix_barre_cents)) : null);
}

/** Une seule pastille par carte, la plus utile : épuisé, à paraître, précommande, derniers exemplaires, nouveau. */
export function pastille(livre) {
  const cle = livre.disponibilite;
  if (['epuise', 'a_paraitre', 'precommande', 'stock_limite'].includes(cle)) {
    return { cle, texte: libelle(DISPONIBILITE, cle) };
  }
  if (livre.nouveau) return { cle: 'nouveau', texte: 'Nouveau' };
  return null;
}

/** Ligne d'information courte sous l'auteur, dans une carte. */
export function infoCourte(livre) {
  if (livre.disponibilite === 'a_paraitre') {
    return livre.date_sortie ? `Paraît le ${date(livre.date_sortie)}` : 'Date de sortie à venir';
  }
  // Le tome passe avant le nombre restant : deux tomes de Boost portent le même
  // titre, et la pastille « Derniers exemplaires » dit déjà que le stock est bas.
  if (livre.collection) return livre.tome ? `${livre.collection}, tome ${livre.tome}` : livre.collection;
  if (livre.disponibilite === 'stock_limite' && Number.isInteger(livre.restants)) {
    return livre.restants > 1 ? `Plus que ${livre.restants} exemplaires` : 'Plus qu\'un exemplaire';
  }
  return '';
}

/** Phrase complète de disponibilité, pour la fiche. */
export function phraseDispo(livre, boutiqueOuverte = true) {
  let texte;
  switch (livre.disponibilite) {
    case 'en_stock':
      texte = 'En stock, prêt à être réservé.';
      break;
    case 'disponible':
      texte = 'Disponible à la réservation.';
      break;
    case 'stock_limite':
      texte = Number.isInteger(livre.restants) && livre.restants > 1
        ? `Plus que ${livre.restants} exemplaires.`
        : 'Plus qu\'un exemplaire.';
      break;
    case 'precommande':
      texte = 'En précommande : nous vous le réservons dès son arrivée.';
      break;
    case 'a_paraitre':
      texte = livre.date_sortie ? `À paraître le ${date(livre.date_sortie)}.` : 'À paraître, date de sortie à venir.';
      if (livre.reservable) texte += ' Vous pouvez déjà le réserver.';
      break;
    case 'epuise':
      texte = 'Épuisé pour le moment.';
      break;
    default:
      texte = libelle(DISPONIBILITE, livre.disponibilite);
  }
  if (!boutiqueOuverte) texte += ' Les réservations sont en pause.';
  return texte;
}

/** Détail d'une ligne de panier telle que le serveur l'a vérifiée. */
export function etatLigne(ligneServeur) {
  if (!ligneServeur) return '';
  const { reservee = 0, en_attente: attente = 0 } = ligneServeur;
  if (attente > 0 && reservee > 0) {
    return `${pluriel(reservee, 'exemplaire réservé', 'exemplaires réservés')}, ${attente} à son arrivée`;
  }
  if (attente > 0) {
    return ligneServeur.livre?.disponibilite === 'a_paraitre'
      ? 'Réservé pour sa sortie'
      : 'Réservé dès son arrivée';
  }
  return 'Disponible';
}
