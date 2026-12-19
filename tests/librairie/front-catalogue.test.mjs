// Recherche, filtres, tri et état dans l'adresse de la vitrine
// (src/scripts/librairie/catalogue-filtres.js).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  lireEtat,
  ecrireEtat,
  etatVide,
  filtrer,
  trier,
  trisPossibles,
  appliquer,
  nombreFiltres,
  rechercheActive,
  nouveautes,
  aParaitre,
} from '../../src/scripts/librairie/catalogue-filtres.js';

const apotre = { id: 1, nom: 'Apôtre Mohammed Sanogo', slug: 'apotre-mohammed-sanogo' };
const pasteure = { id: 2, nom: 'Pasteure Lilliane Sanogo', slug: 'pasteure-lilliane-sanogo' };

const LIVRES = [
  { id: 1, titre: 'Boost 10 : Découvrir et comprendre la Sagesse divine', auteur: apotre, collection: 'Boost', tome: 10, prix_cents: 1500, disponibilite: 'en_stock', publie_le: '2026-11-20T10:00:00-05:00', date_sortie: '2024-05-01', nouveau: true, isbn: null, categorie: null },
  { id: 2, titre: 'Boost 3 : Les fruits d\'une vie ordonnée, la paix', auteur: apotre, collection: 'Boost', tome: 3, prix_cents: 1500, disponibilite: 'stock_limite', publie_le: '2026-11-18T10:00:00-05:00', date_sortie: '2021-02-01', nouveau: true, isbn: null, categorie: null },
  { id: 3, titre: 'Les 4 M de la femme de Dieu', auteur: pasteure, collection: null, prix_cents: 4000, disponibilite: 'precommande', publie_le: '2026-10-01T10:00:00-04:00', date_sortie: '2023-03-08', nouveau: false, isbn: '978-2-1234-5678-9', categorie: { id: 1, nom: 'Famille', slug: 'famille' } },
  { id: 4, titre: 'Insatisfait', auteur: apotre, collection: null, prix_cents: 3500, disponibilite: 'a_paraitre', publie_le: '2026-11-25T10:00:00-05:00', date_sortie: '2027-02-15', nouveau: true, isbn: null, categorie: null },
  { id: 5, titre: 'Devenir un porteur de Gloire', auteur: apotre, collection: null, prix_cents: 3000, disponibilite: 'epuise', publie_le: null, date_sortie: null, nouveau: false, isbn: null, categorie: null },
];

const ids = (liste) => liste.map((l) => l.id);

test('l\'état se lit et s\'écrit dans l\'adresse', () => {
  const etat = lireEtat('?q=sagesse&auteur=apotre-mohammed-sanogo&collection=Boost&dispo=maintenant&tri=prix_croissant');
  assert.deepEqual(etat, { q: 'sagesse', categorie: '', auteur: 'apotre-mohammed-sanogo', collection: 'Boost', dispo: 'maintenant', tri: 'prix_croissant' });
  assert.equal(ecrireEtat(etat), '?q=sagesse&auteur=apotre-mohammed-sanogo&collection=Boost&dispo=maintenant&tri=prix_croissant');
  assert.equal(ecrireEtat(etatVide()), '');
  assert.deepEqual(lireEtat(ecrireEtat(etat)), etat);
});

test('les valeurs inconnues ou dangereuses de l\'adresse sont ignorées', () => {
  const etat = lireEtat('?auteur=<script>&categorie=Famille!&dispo=tout&tri=hasard');
  assert.deepEqual(etat, etatVide());
  assert.equal(lireEtat(`?q=${'a'.repeat(300)}`).q.length, 100);
});

test('recherche sans accents ni majuscules, sur titre, auteur, collection', () => {
  assert.deepEqual(ids(filtrer(LIVRES, { ...etatVide(), q: 'SAGESSE divine' })), [1]);
  assert.deepEqual(ids(filtrer(LIVRES, { ...etatVide(), q: 'lilliane' })), [3]);
  assert.deepEqual(ids(filtrer(LIVRES, { ...etatVide(), q: 'boost 3' })), [2]);
  assert.deepEqual(ids(filtrer(LIVRES, { ...etatVide(), q: 'ordonnee' })), [2]);
  assert.deepEqual(ids(filtrer(LIVRES, { ...etatVide(), q: 'introuvable' })), []);
});

test('recherche par ISBN, avec ou sans tirets', () => {
  assert.deepEqual(ids(filtrer(LIVRES, { ...etatVide(), q: '9782123456789' })), [3]);
  assert.deepEqual(ids(filtrer(LIVRES, { ...etatVide(), q: '978-2-1234' })), [3]);
});

test('filtres par auteur, catégorie, collection et disponibilité', () => {
  assert.deepEqual(ids(filtrer(LIVRES, { ...etatVide(), auteur: 'pasteure-lilliane-sanogo' })), [3]);
  assert.deepEqual(ids(filtrer(LIVRES, { ...etatVide(), categorie: 'famille' })), [3]);
  assert.deepEqual(ids(filtrer(LIVRES, { ...etatVide(), collection: 'Boost' })), [1, 2]);
  assert.deepEqual(ids(filtrer(LIVRES, { ...etatVide(), dispo: 'maintenant' })), [1, 2]);
  assert.deepEqual(ids(filtrer(LIVRES, { ...etatVide(), dispo: 'a_paraitre' })), [4]);
  const etat = { ...etatVide(), collection: 'Boost', dispo: 'maintenant' };
  assert.equal(nombreFiltres(etat), 2);
  assert.equal(rechercheActive(etat), true);
  assert.equal(rechercheActive({ ...etatVide(), tri: 'titre' }), false);
});

test('tris : nouveautés, titre (numérique), prix, date de sortie', () => {
  assert.deepEqual(ids(trier(LIVRES, 'nouveautes')), [4, 1, 2, 3, 5]);
  assert.deepEqual(ids(trier(LIVRES, 'titre')), [2, 1, 5, 4, 3]);
  assert.deepEqual(ids(trier(LIVRES, 'prix_croissant')), [2, 1, 5, 4, 3]);
  assert.deepEqual(ids(trier(LIVRES, 'prix_decroissant')), [3, 4, 5, 2, 1]);
  // Un livre sans prix passe à la fin, dans les deux sens.
  const avecSansPrix = [{ ...LIVRES[0], id: 9, prix_cents: null }, ...LIVRES];
  assert.equal(ids(trier(avecSansPrix, 'prix_croissant')).at(-1), 9);
  assert.equal(ids(trier(avecSansPrix, 'prix_decroissant')).at(-1), 9);
  const proposes = (livres) => trisPossibles(livres).some(([cle]) => cle.startsWith('prix_'));
  assert.equal(proposes(avecSansPrix), true);
  assert.equal(proposes([avecSansPrix[0]]), false);
  assert.deepEqual(ids(trier(LIVRES, 'sortie')), [4, 1, 3, 2, 5]);
  assert.deepEqual(ids(appliquer(LIVRES, { ...etatVide(), collection: 'Boost', tri: 'titre' })), [2, 1]);
  assert.deepEqual(ids(LIVRES), [1, 2, 3, 4, 5], 'le tri ne modifie pas la liste reçue');
});

test('rangs de la vitrine : nouveautés et à paraître', () => {
  assert.deepEqual(ids(nouveautes(LIVRES)), [1, 2]);
  assert.deepEqual(ids(aParaitre(LIVRES)), [4]);
});
