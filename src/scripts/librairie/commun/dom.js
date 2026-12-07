// Construction d'éléments sans jamais passer par innerHTML : les textes venus de
// l'API (titres, noms, notes) deviennent toujours des nœuds texte.

/**
 * h('a', { href: '/x', class: 'lien', onClick: fn, dataset: { id: 3 } }, 'Texte', autreNoeud)
 *
 * Attributs reconnus : class / className (chaîne ou tableau), text, dataset,
 * style (objet), on<Evenement> (fonction), booléens (disabled, hidden...),
 * le reste passe par setAttribute. Les enfants peuvent être des chaînes, des
 * nombres, des nœuds, des tableaux ; null, undefined et false sont ignorés.
 */
export function h(balise, attributs = {}, ...enfants) {
  const el = document.createElement(balise);
  appliquer(el, attributs);
  ajouter(el, enfants);
  return el;
}

/** Même chose pour le SVG. */
export function hs(balise, attributs = {}, ...enfants) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', balise);
  appliquer(el, attributs);
  ajouter(el, enfants);
  return el;
}

function appliquer(el, attributs) {
  for (const [cle, valeur] of Object.entries(attributs || {})) {
    if (valeur === undefined || valeur === null || valeur === false) continue;
    if (cle === 'innerHTML' || cle === 'outerHTML') {
      throw new Error('innerHTML est interdit : utiliser des nœuds texte.');
    }
    if (cle === 'class' || cle === 'className') {
      const classes = Array.isArray(valeur) ? valeur.filter(Boolean).join(' ') : String(valeur);
      if (classes) el.setAttribute('class', classes);
    } else if (cle === 'text') {
      el.textContent = String(valeur);
    } else if (cle === 'dataset') {
      for (const [k, v] of Object.entries(valeur)) {
        if (v !== undefined && v !== null) el.dataset[k] = String(v);
      }
    } else if (cle === 'style' && typeof valeur === 'object') {
      for (const [k, v] of Object.entries(valeur)) {
        if (k.startsWith('--')) el.style.setProperty(k, String(v));
        else el.style[k] = v;
      }
    } else if (/^on[A-Z]/.test(cle) && typeof valeur === 'function') {
      el.addEventListener(cle.slice(2).toLowerCase(), valeur);
    } else if (valeur === true) {
      el.setAttribute(cle, '');
    } else {
      if ((cle === 'href' || cle === 'src' || cle === 'action') && !adresseSure(String(valeur))) continue;
      el.setAttribute(cle, String(valeur));
    }
  }
}

function ajouter(el, enfants) {
  for (const enfant of enfants.flat(Infinity)) {
    if (enfant === undefined || enfant === null || enfant === false) continue;
    el.append(enfant instanceof Node ? enfant : document.createTextNode(String(enfant)));
  }
}

/** Refuse javascript:, data: (hors images) et autres schémas inattendus dans les liens. */
export function adresseSure(url) {
  const propre = url.trim().toLowerCase();
  if (propre.startsWith('/') || propre.startsWith('#') || propre.startsWith('?')) return true;
  if (propre.startsWith('data:image/')) return true;
  return /^(https?:|mailto:|tel:|blob:)/.test(propre);
}

/** Vide un élément. */
export function vider(el) {
  while (el.firstChild) el.firstChild.remove();
  return el;
}

/** Remplace le contenu d'un élément par de nouveaux enfants. */
export function remplacer(el, ...enfants) {
  vider(el);
  ajouter(el, enfants);
  return el;
}

/** Retarde un appel tant que l'utilisateur tape. */
export function differer(fonction, delai = 150) {
  let minuterie = 0;
  return (...args) => {
    clearTimeout(minuterie);
    minuterie = setTimeout(() => fonction(...args), delai);
  };
}
