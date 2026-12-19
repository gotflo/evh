// Recherche, filtres et tri du catalogue, faits dans le navigateur à partir du
// catalogue complet (un seul appel à l'API). Fonctions pures, testées avec node --test.

import { normaliser } from './commun/format.js';

export const TRIS = {
  nouveautes: 'Nouveautés',
  titre: 'Titre, de A à Z',
  prix_croissant: 'Prix croissant',
  prix_decroissant: 'Prix décroissant',
  sortie: 'Date de sortie',
};

export const DISPOS = {
  maintenant: 'Disponible maintenant',
  precommande: 'En précommande',
  a_paraitre: 'À paraître',
};

const GROUPES_DISPO = {
  maintenant: ['en_stock', 'stock_limite', 'disponible'],
  precommande: ['precommande'],
  a_paraitre: ['a_paraitre'],
};

const TRI_DEFAUT = 'nouveautes';
const SLUG = /^[a-z0-9-]{1,190}$/;

export function etatVide() {
  return { q: '', categorie: '', auteur: '', collection: '', dispo: '', tri: TRI_DEFAUT };
}

/** Lit l'état de la recherche dans l'adresse (« ?q=boost&tri=prix_croissant »). */
export function lireEtat(recherche) {
  const params = new URLSearchParams(recherche || '');
  const etat = etatVide();
  etat.q = (params.get('q') || '').trim().slice(0, 100);
  const categorie = params.get('categorie') || '';
  const auteur = params.get('auteur') || '';
  if (SLUG.test(categorie)) etat.categorie = categorie;
  if (SLUG.test(auteur)) etat.auteur = auteur;
  etat.collection = (params.get('collection') || '').trim().slice(0, 120);
  const dispo = params.get('dispo') || '';
  if (Object.hasOwn(DISPOS, dispo)) etat.dispo = dispo;
  const tri = params.get('tri') || '';
  if (Object.hasOwn(TRIS, tri)) etat.tri = tri;
  return etat;
}

/** Chaîne de requête à mettre dans l'adresse, vide quand rien n'est choisi. */
export function ecrireEtat(etat) {
  const params = new URLSearchParams();
  if (etat.q?.trim()) params.set('q', etat.q.trim());
  for (const cle of ['categorie', 'auteur', 'collection', 'dispo']) {
    if (etat[cle]) params.set(cle, etat[cle]);
  }
  if (etat.tri && etat.tri !== TRI_DEFAUT) params.set('tri', etat.tri);
  const texte = params.toString();
  return texte ? `?${texte}` : '';
}

/** Nombre de filtres choisis (recherche et tri non compris). */
export function nombreFiltres(etat) {
  return ['categorie', 'auteur', 'collection', 'dispo'].filter((cle) => etat[cle]).length;
}

/** Vrai si une recherche ou un filtre réduit la liste. */
export function rechercheActive(etat) {
  return Boolean(etat.q?.trim()) || nombreFiltres(etat) > 0;
}

const chiffres = (texte) => String(texte ?? '').replace(/\D/g, '');

/** Texte dans lequel on cherche : titre, sous-titre, auteur, collection, ISBN. */
export function texteRecherche(livre) {
  return normaliser([
    livre.titre,
    livre.sous_titre,
    livre.auteur?.nom,
    livre.collection,
    livre.collection && livre.tome ? `${livre.collection} ${livre.tome}` : '',
    livre.isbn,
  ].filter(Boolean).join(' '));
}

function correspond(livre, mots, chiffresCherches) {
  if (chiffresCherches) {
    const isbn = chiffres(livre.isbn);
    if (isbn && isbn.includes(chiffresCherches)) return true;
  }
  const texte = texteRecherche(livre);
  return mots.every((mot) => texte.includes(mot));
}

export function filtrer(livres, etat) {
  const recherche = normaliser(etat.q);
  const mots = recherche ? recherche.split(' ') : [];
  // Une saisie faite surtout de chiffres ressemble à un ISBN (avec ou sans tirets).
  const chiffresCherches = /^[\d\s-]{4,}$/.test(etat.q?.trim() || '') ? chiffres(etat.q) : '';
  const groupe = etat.dispo ? GROUPES_DISPO[etat.dispo] : null;

  return livres.filter((livre) => {
    if (etat.categorie && livre.categorie?.slug !== etat.categorie) return false;
    if (etat.auteur && livre.auteur?.slug !== etat.auteur) return false;
    if (etat.collection && livre.collection !== etat.collection) return false;
    if (groupe && !groupe.includes(livre.disponibilite)) return false;
    if (mots.length && !correspond(livre, mots, chiffresCherches)) return false;
    return true;
  });
}

const comparateurTitres = new Intl.Collator('fr', { sensitivity: 'base', numeric: true });
const parTitre = (a, b) => comparateurTitres.compare(a.titre ?? '', b.titre ?? '');
const temps = (valeur) => {
  const t = Date.parse(valeur ?? '');
  return Number.isNaN(t) ? null : t;
};

/** Plus récent d'abord ; les valeurs absentes vont à la fin. */
function parDateDecroissante(cle) {
  return (a, b) => {
    const ta = temps(a[cle]);
    const tb = temps(b[cle]);
    if (ta === tb) return parTitre(a, b);
    if (ta === null) return 1;
    if (tb === null) return -1;
    return tb - ta;
  };
}

// Les livres sans prix passent toujours à la fin d'un tri par prix.
function parPrix(sens) {
  return (a, b) => {
    const fixeA = Number.isFinite(a.prix_cents);
    const fixeB = Number.isFinite(b.prix_cents);
    if (fixeA !== fixeB) return fixeA ? -1 : 1;
    return (fixeA ? sens * (a.prix_cents - b.prix_cents) : 0) || parTitre(a, b);
  };
}

/** Tris proposés : ceux par prix seulement si au moins un livre a un prix. */
export function trisPossibles(livres) {
  const avecPrix = livres.some((l) => Number.isFinite(l.prix_cents));
  return Object.entries(TRIS).filter(([cle]) => avecPrix || !cle.startsWith('prix_'));
}

const TRIEURS = {
  nouveautes: parDateDecroissante('publie_le'),
  titre: parTitre,
  prix_croissant: parPrix(1),
  prix_decroissant: parPrix(-1),
  sortie: parDateDecroissante('date_sortie'),
};

export function trier(livres, tri) {
  return [...livres].sort(TRIEURS[tri] ?? TRIEURS[TRI_DEFAUT]);
}

/** Liste affichée pour un état donné. */
export function appliquer(livres, etat) {
  return trier(filtrer(livres, etat), etat.tri);
}

/** Nouveautés pour le rang du haut de la vitrine (les plus récentes d'abord). */
export function nouveautes(livres, max = 8) {
  return trier(livres.filter((l) => l.nouveau && l.disponibilite !== 'a_paraitre'), 'nouveautes').slice(0, max);
}

/** Livres à paraître, du plus proche au plus lointain, sans date en dernier. */
export function aParaitre(livres) {
  return livres
    .filter((l) => l.disponibilite === 'a_paraitre')
    .sort((a, b) => {
      const ta = temps(a.date_sortie);
      const tb = temps(b.date_sortie);
      if (ta === tb) return parTitre(a, b);
      if (ta === null) return 1;
      if (tb === null) return -1;
      return ta - tb;
    });
}
