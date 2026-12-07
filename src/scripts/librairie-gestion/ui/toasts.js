// Messages brefs en bas de l'écran (enregistré, nouvelle commande, erreur).

import { h } from '../../librairie/commun/dom.js';
import { icone } from '../../librairie/commun/icones.js';

let zone = null;

function zoneToasts() {
  if (zone && document.body.contains(zone)) return zone;
  // Une seule annonce par message : la zone est la région vivante, les messages n'ont pas de rôle en plus.
  zone = h('div', { class: 'g-toasts', 'aria-live': 'polite', 'aria-relevant': 'additions' });
  document.body.append(zone);
  return zone;
}

const ICONES = { succes: 'coche', erreur: 'attention', attention: 'attention', info: 'info', nouveau: 'cloche' };

/**
 * toast('Commande marquée prête', { type: 'succes' })
 * toast('Nouvelle commande', { type: 'nouveau', texte: 'LIB-2026-0042', action: { texte: 'Ouvrir', fn } })
 */
export function toast(titre, { type = 'info', texte, action, duree } = {}) {
  const conteneur = zoneToasts();
  const delai = duree ?? (type === 'erreur' ? 8000 : action ? 9000 : 4500);
  let minuterie = 0;
  let retenu = false;

  const fermer = () => {
    clearTimeout(minuterie);
    document.removeEventListener('visibilitychange', surVisibilite);
    element.classList.add('est-sortant');
    setTimeout(() => element.remove(), 220);
  };

  const element = h('div', { class: ['g-toast', `g-toast-${type}`] },
    h('span', { class: 'g-toast-icone' }, icone(ICONES[type] ?? 'info', { taille: 18 })),
    h('div', { class: 'g-toast-texte' },
      h('strong', {}, titre),
      texte ? h('span', {}, texte) : null),
    action ? h('button', {
      type: 'button',
      class: 'g-toast-action',
      onClick: () => {
        fermer();
        action.fn();
      },
    }, action.texte) : null,
    h('button', { type: 'button', class: 'g-toast-fermer', 'aria-label': 'Fermer ce message', onClick: fermer }, icone('fermer', { taille: 16 })));

  // Garder la zone lisible : quatre messages au plus.
  while (conteneur.children.length >= 4) conteneur.firstElementChild.remove();
  conteneur.append(element);

  // Le temps ne compte ni sous la souris ou le doigt, ni pendant que l'onglet est caché.
  function programmer() {
    clearTimeout(minuterie);
    if (retenu || document.hidden) return;
    minuterie = setTimeout(fermer, delai);
  }
  function retenir() {
    retenu = true;
    clearTimeout(minuterie);
  }
  function relacher() {
    retenu = false;
    programmer();
  }
  function surVisibilite() {
    programmer();
  }
  element.addEventListener('mouseenter', retenir);
  element.addEventListener('mouseleave', relacher);
  element.addEventListener('focusin', retenir);
  element.addEventListener('focusout', (e) => {
    if (!element.contains(e.relatedTarget)) relacher();
  });
  element.addEventListener('touchstart', retenir, { passive: true });
  document.addEventListener('visibilitychange', surVisibilite);
  programmer();
  return fermer;
}

export const succes = (titre, options = {}) => toast(titre, { ...options, type: 'succes' });
export const erreurToast = (titre, options = {}) => toast(titre, { ...options, type: 'erreur' });
