// Fiche affichée sans attendre : la carte cliquée est gardée le temps de la
// session, et la fiche complète est demandée au survol (le navigateur la garde
// en cache et la fiche n'a plus qu'à la faire revalider).

import { adresse } from './commun/http.js';

const CLE = 'evh-lib-apercus';
const MAX = 30;
const dejaDemandes = new Set();

export function memoriserApercu(livre) {
  if (!livre?.slug) return;
  try {
    const apercus = JSON.parse(sessionStorage.getItem(CLE) || '{}');
    delete apercus[livre.slug];
    apercus[livre.slug] = livre;
    const cles = Object.keys(apercus);
    for (const cle of cles.slice(0, Math.max(0, cles.length - MAX))) delete apercus[cle];
    sessionStorage.setItem(CLE, JSON.stringify(apercus));
  } catch {
    // Stockage indisponible : la fiche se chargera simplement un peu moins vite.
  }
}

export function lireApercu(slug) {
  try {
    return JSON.parse(sessionStorage.getItem(CLE) || '{}')[slug] ?? null;
  } catch {
    return null;
  }
}

export function prechargerFiche(slug) {
  if (!slug || dejaDemandes.has(slug) || navigator.connection?.saveData) return;
  dejaDemandes.add(slug);
  fetch(adresse('public', 'livre', { slug }), {
    headers: { Accept: 'application/json' },
    credentials: 'same-origin',
    cache: 'no-cache',
  }).catch(() => dejaDemandes.delete(slug));
}
