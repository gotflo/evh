// Tiroir latéral pour les détails (commande, client) : glisse depuis la
// droite, plein écran sur téléphone. Construit sur <dialog> pour garder le
// focus à l'intérieur et rendre le reste de la page inerte.

import { h, remplacer } from '../../librairie/commun/dom.js';
import { icone } from '../../librairie/commun/icones.js';

/**
 * creerTiroir({ etiquette, surFermer }) : surFermer est appelé quand la
 * personne ferme le tiroir (bouton, Échap, clic sur le voile).
 */
export function creerTiroir({ etiquette = 'Détails', surFermer, large = false } = {}) {
  const titre = h('div', { class: 'g-tiroir-titre' });
  const outils = h('div', { class: 'g-tiroir-outils' });
  const corps = h('div', { class: 'g-tiroir-corps' });
  let precedent = null;

  const boutonFermer = h('button', {
    type: 'button',
    class: 'g-btn g-btn-fantome g-btn-icone',
    'aria-label': 'Fermer le panneau',
    onClick: () => demanderFermeture(),
  }, icone('fermer', { taille: 20 }));

  const element = h('dialog', { class: ['g-tiroir', large && 'g-tiroir-large'], 'aria-label': etiquette },
    h('div', { class: 'g-tiroir-boite' },
      h('div', { class: 'g-tiroir-entete' }, titre, outils, boutonFermer),
      corps));

  function demanderFermeture() {
    surFermer?.();
  }

  element.addEventListener('cancel', (evenement) => {
    evenement.preventDefault();
    demanderFermeture();
  });
  element.addEventListener('mousedown', (evenement) => {
    if (evenement.target === element) demanderFermeture();
  });

  return {
    element,
    corps,
    get estOuvert() {
      return element.open;
    },
    ouvrir() {
      if (!element.isConnected) document.body.append(element);
      if (!element.open) {
        precedent = document.activeElement;
        element.classList.remove('est-sortant');
        element.showModal();
        boutonFermer.focus();
      }
    },
    fermer() {
      if (!element.open) return;
      element.classList.add('est-sortant');
      const finir = () => {
        element.classList.remove('est-sortant');
        if (element.open) element.close();
        if (precedent && document.contains(precedent)) precedent.focus?.();
      };
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) finir();
      else setTimeout(finir, 180);
    },
    definirTitre: (...enfants) => remplacer(titre, ...enfants),
    definirOutils: (...enfants) => remplacer(outils, ...enfants),
    definirCorps: (...enfants) => remplacer(corps, ...enfants),
  };
}
