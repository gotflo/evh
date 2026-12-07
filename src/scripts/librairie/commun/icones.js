// Jeu d'icônes de la librairie : trait fin, grille de 24, mêmes proportions
// partout (vitrine et gestion). Chaque icône est une liste de tracés SVG.

import { hs } from './dom.js';

const TRACES = {
  panier: ['M3 4h2.2l2.1 11.2a1.5 1.5 0 0 0 1.5 1.3h8.6a1.5 1.5 0 0 0 1.5-1.2L20.5 8H6.1', 'M9.5 20.2h.01', 'M17 20.2h.01'],
  recherche: ['M10.8 18a7.2 7.2 0 1 0 0-14.4 7.2 7.2 0 0 0 0 14.4Z', 'M16 16l4.5 4.5'],
  livre: ['M4.5 5.5A2.5 2.5 0 0 1 7 3h12.5v15H7a2.5 2.5 0 0 0-2.5 2.5v-15Z', 'M4.5 20.5A2.5 2.5 0 0 0 7 23h12.5', 'M9 7.5h6.5'],
  livres: ['M4 4.5h4v15H4z', 'M8 6.5h4v13H8z', 'M13.2 6.9l3.8-1 3.6 13.6-3.8 1z'],
  fermer: ['M6 6l12 12', 'M18 6L6 18'],
  plus: ['M12 5v14', 'M5 12h14'],
  moins: ['M5 12h14'],
  corbeille: ['M4 7h16', 'M9.5 7V4.8h5V7', 'M6.5 7l.9 12.2a1.5 1.5 0 0 0 1.5 1.3h6.2a1.5 1.5 0 0 0 1.5-1.3L17.5 7', 'M10 11v6', 'M14 11v6'],
  coche: ['M5 12.5l4.2 4.2L19 7'],
  horloge: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z', 'M12 7.5V12l3 2'],
  calendrier: ['M4.5 6.5h15v13h-15z', 'M4.5 10.5h15', 'M8.5 4v4', 'M15.5 4v4'],
  personne: ['M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z', 'M4.5 20.5c1.2-3.6 4-5.5 7.5-5.5s6.3 1.9 7.5 5.5'],
  courriel: ['M3.5 6h17v12h-17z', 'M4 6.5l8 6.5 8-6.5'],
  telephone: ['M6.6 3.5h2.8l1.4 4.2-2 1.3a11 11 0 0 0 6.2 6.2l1.3-2 4.2 1.4v2.8a2 2 0 0 1-2.1 2A16.5 16.5 0 0 1 4.6 5.6a2 2 0 0 1 2-2.1Z'],
  lieu: ['M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11Z', 'M12 12.2a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4Z'],
  info: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z', 'M12 11v5.5', 'M12 7.8h.01'],
  attention: ['M12 4l9 15.5H3L12 4Z', 'M12 10v4.2', 'M12 17.2h.01'],
  cloche: ['M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15L6 16.5Z', 'M10 20.5a2.2 2.2 0 0 0 4 0'],
  imprimer: ['M7 9V3.5h10V9', 'M7 17.5H4.5v-8.5h15v8.5H17', 'M7 14h10v6.5H7z'],
  partager: ['M12 15V3.5', 'M8 7.5l4-4 4 4', 'M5.5 12.5v7h13v-7'],
  filtres: ['M4 6.5h16', 'M7 12h10', 'M10 17.5h4'],
  menu: ['M4 7h16', 'M4 12h16', 'M4 17h16'],
  chevronGauche: ['M14.5 6l-6 6 6 6'],
  chevronDroite: ['M9.5 6l6 6-6 6'],
  chevronBas: ['M6 9.5l6 6 6-6'],
  chevronHaut: ['M6 14.5l6-6 6 6'],
  retour: ['M10 6l-6 6 6 6', 'M4.5 12H20'],
  sortie: ['M14 4.5h4.5v15H14', 'M10 16l4-4-4-4', 'M14 12H4'],
  reglages: ['M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z', 'M19 12a7 7 0 0 0-.1-1.2l2-1.5-2-3.4-2.3.9a7 7 0 0 0-2.1-1.2L14 3h-4l-.5 2.6a7 7 0 0 0-2.1 1.2l-2.3-.9-2 3.4 2 1.5A7 7 0 0 0 5 12c0 .4 0 .8.1 1.2l-2 1.5 2 3.4 2.3-.9a7 7 0 0 0 2.1 1.2L10 21h4l.5-2.6a7 7 0 0 0 2.1-1.2l2.3.9 2-3.4-2-1.5c.1-.4.1-.8.1-1.2Z'],
  tableau: ['M4 4h7v7H4z', 'M13 4h7v4h-7z', 'M13 10h7v10h-7z', 'M4 13h7v7H4z'],
  commandes: ['M6 3.5h12v17l-3-2-3 2-3-2-3 2z', 'M9 8h6', 'M9 12h6'],
  caisse: ['M4 10h16v10H4z', 'M7 10V5.5h10V10', 'M9 14h.01', 'M12 14h.01', 'M15 14h.01', 'M9 17h6'],
  stock: ['M3.5 8l8.5-4.5L20.5 8v9L12 21.5 3.5 17z', 'M3.5 8L12 12.5 20.5 8', 'M12 12.5v9'],
  clients: ['M9 11.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z', 'M3 20c.9-3.2 3.2-5 6-5s5.1 1.8 6 5', 'M15.5 4.8a3.5 3.5 0 0 1 0 6.4', 'M17.5 15.3c1.7.6 2.9 2.2 3.5 4.7'],
  compta: ['M5 3.5h14v17H5z', 'M8 7.5h8', 'M8 11.5h.01', 'M12 11.5h.01', 'M16 11.5h.01', 'M8 15h.01', 'M12 15h.01', 'M16 15v2.5'],
  equipe: ['M12 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z', 'M5 20.5c1-3.5 3.8-5.5 7-5.5s6 2 7 5.5'],
  journal: ['M7 3.5h10a1.5 1.5 0 0 1 1.5 1.5v15.5H7a1.5 1.5 0 0 1-1.5-1.5V5A1.5 1.5 0 0 1 7 3.5Z', 'M9 8h6', 'M9 11.5h6', 'M9 15h3.5'],
  telecharger: ['M12 4v11', 'M7.5 10.5L12 15l4.5-4.5', 'M5 19.5h14'],
  televerser: ['M12 15V4', 'M7.5 8.5L12 4l4.5 4.5', 'M5 19.5h14'],
  oeil: ['M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z', 'M12 14.8a2.8 2.8 0 1 0 0-5.6 2.8 2.8 0 0 0 0 5.6Z'],
  crayon: ['M4 20l1-4.5L15.5 5a2.1 2.1 0 0 1 3 3L8 18.5 4 20Z', 'M13.5 7l3 3'],
  copier: ['M8.5 8.5h11v11h-11z', 'M15.5 8.5v-4h-11v11h4'],
  actualiser: ['M19.5 12a7.5 7.5 0 1 1-2.2-5.3', 'M19.5 4.5v4h-4'],
  cadeau: ['M4 9h16v4H4z', 'M5.5 13h13v7.5h-13z', 'M12 9v11.5', 'M12 9c-1.5-3.5-5-4-5-1.5S10 9 12 9Zm0 0c1.5-3.5 5-4 5-1.5S14 9 12 9Z'],
  argent: ['M3 6.5h18v11H3z', 'M12 14.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z', 'M6.5 12h.01', 'M17.5 12h.01'],
  carte: ['M3 5.5h18v13H3z', 'M3 9.5h18', 'M6.5 14.5h4'],
  codeBarres: ['M4 5v14', 'M7 5v14', 'M10 5v14', 'M14 5v14', 'M16.5 5v14', 'M20 5v14'],
  camera: ['M4 7.5h3.5L9 5h6l1.5 2.5H20v11H4z', 'M12 16a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z'],
  cadenas: ['M6 11h12v9.5H6z', 'M8.5 11V8a3.5 3.5 0 0 1 7 0v3'],
  lien: ['M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1', 'M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1'],
  graphique: ['M4 19.5h16', 'M7 16v-4', 'M11.5 16V8', 'M16 16v-6.5'],
  croissance: ['M4 16.5l5-5 3.5 3.5L20 7.5', 'M15 7.5h5v5'],
  baisse: ['M4 7.5l5 5 3.5-3.5L20 16.5', 'M15 16.5h5v-5'],
};

/**
 * Crée une icône SVG décorative.
 * @param {keyof TRACES} nom
 * @param {{ taille?: number, classe?: string, titre?: string }} options
 */
export function icone(nom, { taille = 20, classe = '', titre = '' } = {}) {
  const traces = TRACES[nom] ?? TRACES.info;
  const svg = hs('svg', {
    viewBox: '0 0 24 24',
    width: taille,
    height: taille,
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': 1.6,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    class: ['icone', classe].filter(Boolean).join(' '),
    'aria-hidden': titre ? null : 'true',
    role: titre ? 'img' : null,
    focusable: 'false',
  }, titre ? hs('title', { text: titre }) : null, traces.map((d) => hs('path', { d })));
  return svg;
}

/** Les tracés bruts, pour les composants Astro qui dessinent l'icône côté serveur. */
export const tracesIcones = TRACES;
