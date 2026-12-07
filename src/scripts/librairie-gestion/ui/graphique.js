// Graphique en barres SVG fait maison (ventes des 30 derniers jours) : pas de
// bibliothèque, lisible au clavier et par les lecteurs d'écran.
//
// Le dessin suit la largeur réelle du cadre (ResizeObserver) : le viewBox vaut
// la taille affichée, si bien que le texte des axes n'est jamais étiré ni
// écrasé. Le graphique est un seul arrêt de tabulation ; les flèches gauche et
// droite parcourent les jours. Un tableau des chiffres reste à portée de main.

import { h, hs, remplacer } from '../../librairie/commun/dom.js';
import { prix, dateCourte, date } from '../../librairie/commun/format.js';

/** Arrondit le maximum de l'axe à une valeur ronde (en cents). */
function maximumRond(max) {
  if (max <= 0) return 1000;
  const dollars = max / 100;
  const puissance = 10 ** Math.floor(Math.log10(dollars));
  const etapes = [1, 2, 2.5, 5, 10];
  const facteur = etapes.find((e) => e * puissance >= dollars) ?? 10;
  return facteur * puissance * 100;
}

/** Écart entre deux dates sous l'axe, pour qu'elles ne se chevauchent jamais. */
function ecartDates(pas) {
  const besoin = Math.ceil(58 / Math.max(1, pas));
  return [1, 2, 3, 5, 7, 10, 15, 30].find((e) => e >= besoin) ?? 30;
}

const nbVentes = (point) => {
  const nb = point.nb || 0;
  return `${nb} vente${nb > 1 ? 's' : ''}`;
};

/**
 * barres(serie : [{ date, ventes_cents, nb }])
 * Une infobulle suit le survol, le toucher et les flèches du clavier.
 */
export function barres(serie, { etiquette = 'Ventes des 30 derniers jours' } = {}) {
  const max = maximumRond(Math.max(0, ...serie.map((p) => p.ventes_cents || 0)));
  const total = serie.reduce((t, p) => t + (p.ventes_cents || 0), 0);
  let largeur = 0;
  let geometrie = null;
  let actif = null;
  let groupes = [];

  const bulle = h('div', { class: 'g-graph-bulle', hidden: true, role: 'status' });
  const dessin = h('div', { class: 'g-graph-dessin' });
  const cadre = h('div', {
    class: 'g-graph',
    tabindex: serie.length ? '0' : null,
    role: 'group',
    'aria-label': `${etiquette}. Total : ${prix(total)}. Flèches gauche et droite pour lire chaque jour.`,
  }, dessin, bulle);

  function dessiner() {
    const hauteur = largeur < 520 ? 180 : 230;
    const marge = { haut: 12, droite: 8, bas: 28, gauche: 56 };
    const zoneL = Math.max(10, largeur - marge.gauche - marge.droite);
    const zoneH = hauteur - marge.haut - marge.bas;
    const pas = serie.length ? zoneL / serie.length : zoneL;
    const largeurBarre = Math.max(2, Math.min(18, pas * 0.62));
    geometrie = { marge, pas, largeurBarre };

    const grille = [0, 0.25, 0.5, 0.75, 1].map((f) => {
      const y = marge.haut + zoneH - f * zoneH;
      return hs('g', {},
        hs('line', { x1: marge.gauche, x2: largeur - marge.droite, y1: y, y2: y, class: 'g-graph-grille' }),
        hs('text', { x: marge.gauche - 8, y: y + 4, class: 'g-graph-axe', 'text-anchor': 'end' }, prix(Math.round(max * f)).replace(/,00\s?\$/, ' $')));
    });

    groupes = serie.map((point, i) => {
      const valeur = point.ventes_cents || 0;
      const hauteurBarre = valeur > 0 ? Math.max(2, (valeur / max) * zoneH) : 0;
      const x = marge.gauche + i * pas + (pas - largeurBarre) / 2;
      return hs('g', { class: ['g-graph-point', i === actif && 'est-actif'] },
        hs('rect', { x: marge.gauche + i * pas, y: marge.haut, width: pas, height: zoneH, class: 'g-graph-zone' }),
        hs('rect', {
          x, y: marge.haut + zoneH - hauteurBarre, width: largeurBarre, height: hauteurBarre, rx: Math.min(4, largeurBarre / 2), class: 'g-graph-barre',
        }));
    });

    // Dates sous l'axe, comptées depuis aujourd'hui pour que le dernier jour soit toujours nommé.
    const ecart = ecartDates(pas);
    const dates = serie.map((point, i) => ((serie.length - 1 - i) % ecart === 0
      ? hs('text', { x: marge.gauche + i * pas + pas / 2, y: hauteur - 8, class: 'g-graph-axe', 'text-anchor': 'middle' }, dateCourte(point.date))
      : null));

    remplacer(dessin, hs('svg', {
      viewBox: `0 0 ${largeur} ${hauteur}`,
      width: largeur,
      height: hauteur,
      class: 'g-graph-svg',
      'aria-hidden': 'true',
      focusable: 'false',
    }, grille, groupes, dates));
    if (actif !== null) placerBulle();
  }

  function placerBulle() {
    if (!geometrie || actif === null) return;
    const { marge, pas } = geometrie;
    const centre = marge.gauche + actif * pas + pas / 2;
    const demi = bulle.offsetWidth / 2;
    const gauche = largeur > demi * 2 ? Math.min(Math.max(centre, demi), largeur - demi) : largeur / 2;
    bulle.style.left = `${gauche}px`;
  }

  function montrer(index) {
    if (index === null || !serie[index]) return;
    if (actif !== null) groupes[actif]?.classList.remove('est-actif');
    actif = index;
    groupes[actif]?.classList.add('est-actif');
    const point = serie[index];
    bulle.hidden = false;
    bulle.textContent = `${date(point.date)} : ${prix(point.ventes_cents || 0)} (${nbVentes(point)})`;
    placerBulle();
  }

  function cacher() {
    if (actif !== null) groupes[actif]?.classList.remove('est-actif');
    actif = null;
    bulle.hidden = true;
  }

  function indexSous(evenement) {
    if (!geometrie) return null;
    const rect = dessin.getBoundingClientRect();
    const x = evenement.clientX - rect.left - geometrie.marge.gauche;
    const index = Math.floor(x / geometrie.pas);
    return index >= 0 && index < serie.length ? index : null;
  }

  dessin.addEventListener('pointermove', (e) => {
    const index = indexSous(e);
    if (index === null) cacher();
    else if (index !== actif) montrer(index);
  });
  dessin.addEventListener('pointerdown', (e) => {
    const index = indexSous(e);
    if (index !== null) montrer(index);
  });
  dessin.addEventListener('pointerleave', (e) => {
    if (e.pointerType === 'mouse' && document.activeElement !== cadre) cacher();
  });

  cadre.addEventListener('focus', () => {
    if (actif === null) montrer(serie.length - 1);
  });
  cadre.addEventListener('blur', cacher);
  cadre.addEventListener('keydown', (e) => {
    const dernier = serie.length - 1;
    const depart = actif ?? dernier;
    const cibles = {
      ArrowLeft: Math.max(0, depart - 1),
      ArrowRight: Math.min(dernier, depart + 1),
      Home: 0,
      End: dernier,
    };
    if (e.key in cibles) {
      e.preventDefault();
      montrer(cibles[e.key]);
    } else if (e.key === 'Escape' && actif !== null) {
      e.preventDefault();
      cacher();
    }
  });

  // Première mesure dès que le cadre est dans la page, puis à chaque changement de largeur.
  const mesurer = () => {
    const nouvelle = Math.round(dessin.clientWidth);
    if (nouvelle > 0 && nouvelle !== largeur) {
      largeur = nouvelle;
      dessiner();
    }
  };
  if (typeof ResizeObserver === 'function') {
    const observateur = new ResizeObserver(() => {
      if (!cadre.isConnected && largeur) {
        observateur.disconnect();
        return;
      }
      mesurer();
    });
    observateur.observe(dessin);
  } else {
    largeur = 720;
    dessiner();
  }

  // Les mêmes chiffres en tableau, pour qui préfère lire que survoler.
  const tableau = h('details', { class: 'g-graph-chiffres' },
    h('summary', {}, 'Voir les chiffres'),
    h('div', { class: 'g-graph-chiffres-defile' },
      h('table', { class: 'g-graph-table' },
        h('caption', { class: 'g-visuel-cache' }, etiquette),
        h('thead', {}, h('tr', {},
          h('th', { scope: 'col' }, 'Jour'),
          h('th', { scope: 'col', class: 'g-droite' }, 'Ventes'),
          h('th', { scope: 'col', class: 'g-droite' }, 'Montant'))),
        h('tbody', {}, [...serie].reverse().map((point) => h('tr', {},
          h('th', { scope: 'row' }, date(point.date)),
          h('td', { class: 'g-droite' }, String(point.nb || 0)),
          h('td', { class: 'g-droite' }, prix(point.ventes_cents || 0))))))));

  return h('div', { class: 'g-graph-bloc' }, cadre, tableau);
}
