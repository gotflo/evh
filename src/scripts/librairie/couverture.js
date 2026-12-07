// Couverture d'un livre : l'image publiée dans un cadre au format 2:3, posée sur
// sa couleur dominante, ou une couverture typographique quand il n'y a pas d'image.

import { h } from './commun/dom.js';

const COULEUR = /^#[0-9a-f]{6}$/i;
const FOND_DEFAUT = '#0a4a44';
// Images servies par le site lui-même (chemin absolu, jamais une autre adresse).
const cheminLocal = (adresse) => typeof adresse === 'string' && /^\/(?!\/)/.test(adresse);

/**
 * @param {object} livre  LivreCarte, LivreFiche ou ligne de commande (titre, auteur, couverture)
 * @param {object} options
 *   taille     « petite » (cartes, panier) ou « grande » (fiche, livre du moment)
 *   sizes      attribut sizes de l'image
 *   alt        texte de remplacement ('' quand le titre est écrit juste à côté)
 *   prioritaire  charge l'image tout de suite (haut de page)
 */
export function couverture(livre, { taille = 'petite', sizes = '(max-width: 560px) 45vw, 240px', alt = '', prioritaire = false } = {}) {
  const image = livre?.couverture;
  const fond = image && COULEUR.test(image.couleur || '') ? image.couleur : FOND_DEFAUT;
  const cadre = h('div', { class: ['lib-couv', `lib-couv--${taille}`], style: { '--couv-fond': fond } });

  if (cheminLocal(image?.petite)) {
    const sources = [`${image.petite} 360w`];
    if (cheminLocal(image.grande)) sources.push(`${image.grande} 720w`);
    const ratio = Number.isFinite(image.ratio) && image.ratio > 0 ? image.ratio : 2 / 3;
    // Image presque carrée : photo du livre plutôt que couverture à plat. Le cadre
    // prend la couleur dominante telle quelle, ou du blanc quand elle est claire
    // (photo prise sur fond blanc), pour que l'image et le cadre ne fassent qu'un.
    if (ratio > 0.78) {
      cadre.classList.add('lib-couv--photo');
      if (luminance(fond) > 0.55) cadre.style.setProperty('--couv-fond', '#ffffff');
    }
    const img = h('img', {
      src: taille === 'grande' && cheminLocal(image.grande) ? image.grande : image.petite,
      srcset: sources.join(', '),
      sizes,
      alt,
      width: 360,
      height: Math.round(360 / ratio),
      loading: prioritaire ? 'eager' : 'lazy',
      decoding: 'async',
      fetchpriority: prioritaire ? 'high' : null,
    });
    img.addEventListener('error', () => {
      cadre.classList.add('lib-couv--typo');
      img.replaceWith(...couvertureTypo(livre));
    }, { once: true });
    cadre.append(img);
  } else {
    cadre.classList.add('lib-couv--typo');
    cadre.append(...couvertureTypo(livre));
  }
  return cadre;
}

/** Titre et auteur composés comme une couverture sobre, sur fond teal ou crème. */
function couvertureTypo(livre) {
  const titre = String(livre?.titre ?? '');
  const auteur = String(livre?.auteur?.nom ?? livre?.auteur ?? '');
  const id = Number(livre?.id ?? livre?.livre_id ?? 0);
  const longueur = titre.length > 80 ? 'tres-long' : titre.length > 42 ? 'long' : 'court';
  return [h('div', {
    class: ['lib-couv-typo', id % 3 === 2 ? 'lib-couv-typo--creme' : 'lib-couv-typo--teal'],
    'aria-hidden': 'true',
  },
  h('span', { class: 'lib-couv-typo-filet' }),
  h('span', { class: ['lib-couv-typo-titre', `lib-couv-typo-titre--${longueur}`], text: titre }),
  auteur ? h('span', { class: 'lib-couv-typo-auteur', text: auteur }) : null)];
}

/** Luminance relative d'une couleur #rrggbb (0 noir, 1 blanc). */
function luminance(couleur) {
  const canal = (debut) => {
    const v = parseInt(couleur.slice(debut, debut + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * canal(1) + 0.7152 * canal(3) + 0.0722 * canal(5);
}
