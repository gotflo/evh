// Tableau de données qui devient une liste de cartes sous 720 px (CSS :
// chaque cellule porte son intitulé dans data-label). Sélection multiple
// facultative et ligne cliquable, accessibles au clavier.

import { h, remplacer } from '../../librairie/commun/dom.js';

/**
 * colonnes : [{ cle, titre, rendu(ligne), classe, droite, principale, mobile: false }]
 * options : lignes, idLigne(ligne), surClic(ligne), selection { choisis: Set, surChange(set) },
 *           legende, classeLigne(ligne), vide (nœud affiché sans ligne),
 *           nomLigne(ligne) (nom lu par la case de sélection : « Sélectionner LIB-2026-0042 »)
 */
export function tableau({
  colonnes, lignes, idLigne = (l) => l.id, surClic, selection, legende, classeLigne, vide, nomLigne,
} = {}) {
  if (!lignes.length && vide) return vide;

  const cases = new Map();
  let caseTout = null;

  const majCaseTout = () => {
    if (!caseTout) return;
    const total = lignes.length;
    const choisis = lignes.filter((l) => selection.choisis.has(idLigne(l))).length;
    caseTout.checked = total > 0 && choisis === total;
    caseTout.indeterminate = choisis > 0 && choisis < total;
  };

  if (selection) {
    caseTout = h('input', {
      type: 'checkbox',
      'aria-label': 'Tout sélectionner',
      onChange: () => {
        for (const ligne of lignes) {
          const id = idLigne(ligne);
          if (caseTout.checked) selection.choisis.add(id);
          else selection.choisis.delete(id);
          const c = cases.get(id);
          if (c) c.checked = caseTout.checked;
        }
        selection.surChange?.(selection.choisis);
      },
    });
  }

  const entete = h('thead', {},
    h('tr', {},
      selection ? h('th', { class: 'g-col-choix', scope: 'col' }, h('label', { class: 'g-choix-zone' }, caseTout)) : null,
      colonnes.map((c) => h('th', { scope: 'col', class: [c.classe, c.droite && 'g-droite', c.mobile === false && 'g-cache-mobile'] }, c.titre))));

  const corps = h('tbody', {},
    lignes.map((ligne) => {
      const id = idLigne(ligne);
      const cellules = colonnes.map((c) => {
        let contenu = c.rendu ? c.rendu(ligne) : ligne[c.cle];
        if (c.principale && surClic) {
          contenu = h('button', { type: 'button', class: 'g-lien-ligne', onClick: (e) => { e.stopPropagation(); surClic(ligne, e); } }, contenu);
        }
        return h('td', {
          class: [c.classe, c.droite && 'g-droite', c.principale && 'g-cellule-principale', c.mobile === false && 'g-cache-mobile'],
          'data-label': c.principale ? null : c.titre,
        }, contenu ?? '');
      });

      let caseLigne = null;
      if (selection) {
        const nom = nomLigne ? nomLigne(ligne) : (ligne.reference ?? ligne.titre ?? ligne.nom ?? null);
        caseLigne = h('input', {
          type: 'checkbox',
          checked: selection.choisis.has(id),
          'aria-label': nom ? `Sélectionner ${nom}` : 'Sélectionner cette ligne',
          onChange: () => {
            if (caseLigne.checked) selection.choisis.add(id);
            else selection.choisis.delete(id);
            majCaseTout();
            selection.surChange?.(selection.choisis);
          },
        });
        cases.set(id, caseLigne);
      }

      const tr = h('tr', {
        class: [surClic && 'est-cliquable', classeLigne?.(ligne)],
        dataset: { id },
      },
      selection ? h('td', { class: 'g-col-choix' }, h('label', { class: 'g-choix-zone' }, caseLigne)) : null,
      cellules);

      if (surClic) {
        tr.addEventListener('click', (evenement) => {
          // Un clic sur un contrôle de la ligne (case, lien, bouton) garde son propre effet.
          if (evenement.target.closest('a, button, input, select, textarea, label')) return;
          surClic(ligne, evenement);
        });
      }
      return tr;
    }));

  majCaseTout();

  return h('div', { class: 'g-tableau-conteneur' },
    h('table', { class: ['g-tableau', selection && 'avec-choix'] },
      legende ? h('caption', { class: 'g-visuel-cache' }, legende) : null,
      entete,
      corps));
}

/* ---------- Tableau mis à jour en direct ---------- */

const FOCUSABLES = 'button, a[href], input, select, textarea, summary';

function memoriserFocus(racine) {
  const actif = document.activeElement;
  if (!actif || !racine.contains(actif)) return null;
  const tr = actif.closest('tr[data-id]');
  if (!tr) return { entete: Boolean(actif.closest('thead')) };
  return { id: tr.dataset.id, index: [...tr.querySelectorAll(FOCUSABLES)].indexOf(actif) };
}

function rendreFocus(racine, memoire) {
  if (!memoire) return;
  let cible = null;
  if (memoire.entete) {
    cible = racine.querySelector(`thead ${FOCUSABLES.split(', ').join(', thead ')}`);
  } else {
    const tr = [...racine.querySelectorAll('tr[data-id]')].find((l) => l.dataset.id === memoire.id);
    cible = tr ? [...tr.querySelectorAll(FOCUSABLES)][memoire.index] : null;
  }
  (cible ?? racine).focus({ preventScroll: true });
}

/**
 * Zone de tableau que le pouls peut mettre à jour sans gêner la personne :
 * - pendant qu'un doigt ou la souris agit sur la liste (et un court instant
 *   après), la mise à jour attend : une ligne ne glisse jamais sous le clic ;
 * - après la mise à jour, le focus revient sur le même contrôle de la même ligne.
 * dessiner(options, { direct: true }) applique tout de suite (filtre, page).
 */
export function tableauVivant() {
  const element = h('div', { class: 'g-tableau-vivant', tabindex: '-1' });
  let enAttente = null;
  let appui = false;
  let dernierGeste = 0;
  let minuterie = 0;

  const occupe = () => appui || Date.now() - dernierGeste < 1200;

  function appliquer(contenu) {
    const memoire = memoriserFocus(element);
    remplacer(element, contenu);
    rendreFocus(element, memoire);
  }

  function planifier(delai = 1250) {
    clearTimeout(minuterie);
    if (enAttente) minuterie = setTimeout(vider, delai);
  }

  function vider() {
    if (!enAttente) return;
    if (occupe()) {
      planifier();
      return;
    }
    const contenu = enAttente;
    enAttente = null;
    appliquer(contenu());
  }

  element.addEventListener('pointermove', () => { dernierGeste = Date.now(); });
  element.addEventListener('pointerdown', () => {
    appui = true;
    dernierGeste = Date.now();
  });
  const relacher = () => {
    appui = false;
    dernierGeste = Date.now();
    planifier();
  };
  element.addEventListener('pointerup', relacher);
  element.addEventListener('pointercancel', relacher);
  element.addEventListener('pointerleave', (e) => {
    // Souris sortie de la liste : plus de risque de clic sur une ligne qui bouge.
    if (e.pointerType !== 'mouse' || appui) return;
    dernierGeste = 0;
    planifier(0);
  });

  return {
    element,
    /** construire : fonction qui rend le contenu (tableau ou état vide), appelée au moment d'afficher. */
    dessiner(construire, { direct = false } = {}) {
      if (!direct && element.firstChild && occupe()) {
        enAttente = construire;
        planifier();
        return;
      }
      enAttente = null;
      clearTimeout(minuterie);
      appliquer(construire());
    },
  };
}
