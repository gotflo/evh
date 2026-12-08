// Pagination des listes longues (commandes, clients, mouvements, journal).

import { h } from '../../librairie/commun/dom.js';
import { icone } from '../../librairie/commun/icones.js';
import { pluriel } from '../../librairie/commun/format.js';
import { pagesAAfficher } from '../calculs.js';

/**
 * pagination({ page, pages, total }, (page) => ...) ; seulement le total s'il
 * n'y a qu'une page. unite au singulier (« 1 commande »), unites si le pluriel
 * ne se forme pas en ajoutant un s à la fin.
 */
export function pagination(infos, allerA, { unite = 'résultat', unites } = {}) {
  if (!infos) return null;
  const { page = 1, pages = 1, total = 0 } = infos;
  const resume = h('p', { class: 'g-pagination-total' }, pluriel(total, unite, unites));
  if (pages <= 1) return h('nav', { class: 'g-pagination', 'aria-label': 'Pagination' }, resume);

  const elements = pagesAAfficher(page, pages).map((n) => {
    if (n === null) return h('span', { class: 'g-pagination-saut', 'aria-hidden': 'true' }, '...');
    return h('button', {
      type: 'button',
      class: ['g-pagination-num', n === page && 'est-actif'],
      'aria-current': n === page ? 'page' : null,
      'aria-label': `Page ${n}`,
      onClick: () => allerA(n),
    }, String(n));
  });

  return h('nav', { class: 'g-pagination', 'aria-label': 'Pagination' },
    resume,
    h('div', { class: 'g-pagination-pages' },
      h('button', {
        type: 'button', class: 'g-pagination-num', 'aria-label': 'Page précédente', disabled: page <= 1, onClick: () => allerA(page - 1),
      }, icone('chevronGauche', { taille: 16 })),
      elements,
      h('button', {
        type: 'button', class: 'g-pagination-num', 'aria-label': 'Page suivante', disabled: page >= pages, onClick: () => allerA(page + 1),
      }, icone('chevronDroite', { taille: 16 }))));
}
