// Section « La librairie » de l'accueil : le livre du moment et les dernières
// parutions, en quatre couvertures. Rien ne s'affiche si l'API ne répond pas.

import { h, remplacer } from './commun/dom.js';
import { lire } from './commun/http.js';
import { couverture } from './couverture.js';
import { lienLivre } from './livre-infos.js';

const section = document.querySelector('[data-lib-accueil]');
const liste = document.querySelector('[data-lib-accueil-livres]');

function choisir(catalogue) {
  const livres = catalogue.livres ?? [];
  const recents = [...livres].sort((a, b) => (Date.parse(b.publie_le ?? '') || 0) - (Date.parse(a.publie_le ?? '') || 0));
  // Les livres avec une vraie couverture d'abord : c'est ce qui donne envie.
  const avecImage = recents.filter((l) => l.couverture?.petite);
  const ordre = [catalogue.vedette, ...avecImage, ...recents].filter(Boolean);
  const vus = new Set();
  return ordre.filter((l) => !vus.has(l.id) && vus.add(l.id)).slice(0, 4);
}

async function afficher() {
  if (!section || !liste) return;
  let catalogue;
  try {
    catalogue = await lire('public', 'catalogue', {}, { cache: 'no-cache' });
  } catch {
    return;
  }
  const livres = choisir(catalogue);
  if (!livres.length) return;
  remplacer(liste, livres.map((livre) => h('li', {},
    h('a', { href: lienLivre(livre.slug) },
      couverture(livre, { sizes: '(max-width: 560px) 44vw, 160px' }),
      h('span', { class: 'lib-maison-livre-titre', text: livre.titre })))));
  section.hidden = false;
}

afficher();
