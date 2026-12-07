// Pagination des listes longues (commandes, clients, mouvements, journal).

import { h } from '../../librairie/commun/dom.js';
import { icone } from '../../librairie/commun/icones.js';
import { nombre } from '../../librairie/commun/format.js';
import { pagesAAfficher } from '../calculs.js';

/** pagination({ page, pages, total }, (page) => ...) ; rien si une seule page. */
export function pagination(infos, allerA, { unite = 'résultats' } = {}) {
  if (!infos) return null;
  const { page = 1, pages = 1, total = 0 } = infos;
  const resume = h('p', { class: 'g-pagination-total' }, `${nombre(total)} ${unite}`);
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
