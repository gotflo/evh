// Carte d'un livre dans les listes de la vitrine (catalogue, nouveautés, à paraître,
// livres semblables). Toute la carte mène à la fiche ; le bouton « Ajouter »
// met le livre au panier sans quitter la page.

import { h } from './commun/dom.js';
import { icone } from './commun/icones.js';
import { couverture } from './couverture.js';
import { lienLivre, prixLivre, pastille, infoCourte } from './livre-infos.js';
import { memoriserApercu, prechargerFiche } from './apercu.js';

/** Ce qui, s'il change, demande de redessiner la carte. */
export function signatureCarte(livre, boutiqueOuverte) {
  return JSON.stringify([
    livre.titre, livre.auteur?.nom, livre.prix_cents, livre.prix_barre_cents, livre.disponibilite,
    livre.restants, livre.reservable, livre.nouveau, livre.date_sortie, livre.couverture?.petite,
    livre.collection, livre.tome, boutiqueOuverte,
  ]);
}

/**
 * @param {object} livre LivreCarte
 * @param {object} options
 *   surAjouter(livre, bouton)  appelé par le bouton « Ajouter »
 *   boutiqueOuverte            false : pas de bouton d'ajout
 *   titreNiveau                balise du titre (h3 par défaut)
 *   sizes                      attribut sizes de la couverture
 */
export function carteLivre(livre, { surAjouter, boutiqueOuverte = true, titreNiveau = 'h3', sizes } = {}) {
  const lien = lienLivre(livre.slug);
  const marque = pastille(livre);
  const info = infoCourte(livre);

  let action = null;
  if (livre.reservable && boutiqueOuverte) {
    action = h('button', {
      type: 'button',
      class: 'lib-ajout',
      'aria-label': `Ajouter « ${livre.titre} » au panier`,
      onClick: (evenement) => surAjouter?.(livre, evenement.currentTarget),
    }, icone('plus', { taille: 18 }), h('span', { class: 'lib-ajout-texte', text: 'Ajouter' }));
  } else if (livre.disponibilite === 'epuise' || livre.disponibilite === 'a_paraitre') {
    action = h('a', {
      class: 'lib-ajout lib-ajout--discret',
      href: `${lien}#alerte`,
      'aria-label': `Être prévenu quand « ${livre.titre} » sera disponible`,
    }, icone('cloche', { taille: 18 }), h('span', { class: 'lib-ajout-texte', text: 'Me prévenir' }));
  }

  const carte = h('article', {
    class: ['lib-carte', `lib-carte--${livre.disponibilite}`],
    dataset: { id: livre.id, signature: signatureCarte(livre, boutiqueOuverte) },
  },
  h('div', { class: 'lib-carte-visuel' },
    couverture(livre, { sizes }),
    marque ? h('span', { class: ['lib-pastille', `lib-pastille--${marque.cle}`], text: marque.texte }) : null),
  h('div', { class: 'lib-carte-corps' },
    h(titreNiveau, { class: 'lib-carte-nom' },
      h('a', { class: 'lib-carte-lien', href: lien, text: livre.titre })),
    livre.auteur?.nom ? h('p', { class: 'lib-carte-auteur', text: livre.auteur.nom }) : null,
    info ? h('p', { class: 'lib-carte-info', text: info }) : null,
    h('div', { class: 'lib-carte-pied' }, prixLivre(livre), action)));

  // Fiche prête à s'afficher : l'aperçu est gardé pour la page suivante et les
  // données complètes sont demandées dès que la souris s'attarde sur la carte.
  const lienTitre = carte.querySelector('.lib-carte-lien');
  let minuterie = 0;
  carte.addEventListener('pointerenter', () => {
    minuterie = setTimeout(() => prechargerFiche(livre.slug), 120);
  });
  carte.addEventListener('pointerleave', () => clearTimeout(minuterie));
  lienTitre.addEventListener('focus', () => prechargerFiche(livre.slug));
  lienTitre.addEventListener('click', () => memoriserApercu(livre));

  return carte;
}
