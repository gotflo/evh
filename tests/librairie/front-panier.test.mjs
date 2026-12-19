// Règles du panier de la vitrine (src/scripts/librairie/panier-etat.js).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_LIGNES,
  LIMITE_DEFAUT,
  apercuDe,
  normaliserPanier,
  ajouterLigne,
  fixerQuantite,
  retirerLigne,
  compterArticles,
  sousTotalEstime,
  corpsLignes,
  appliquerRevalidation,
  avertissementTitre,
  memesLignes,
} from '../../src/scripts/librairie/panier-etat.js';

const livre = (id, extra = {}) => ({
  id,
  slug: `livre-${id}`,
  titre: `Livre ${id}`,
  auteur: { id: 1, nom: 'Pasteure Lilliane Sanogo', slug: 'pasteure-lilliane-sanogo' },
  prix_cents: 1500,
  couverture: null,
  ...extra,
});

test('apercuDe garde seulement ce qui sert à afficher le panier', () => {
  const apercu = apercuDe(livre(3, { couverture: { petite: '/medias/librairie/3-a-360.webp', grande: null, couleur: '#112233', ratio: 0.7, partage: 'x' } }));
  assert.equal(apercu.titre, 'Livre 3');
  assert.equal(apercu.auteur, 'Pasteure Lilliane Sanogo');
  assert.equal(apercu.prix_cents, 1500);
  assert.deepEqual(apercu.couverture, { petite: '/medias/librairie/3-a-360.webp', grande: null, couleur: '#112233', ratio: 0.7 });
});

test('apercuDe garde la collection et le tome : deux tomes peuvent avoir le même titre', () => {
  const apercu = apercuDe(livre(4, { titre: 'À son image pour dominer', collection: 'Boost', tome: 4 }));
  assert.equal(apercu.serie, 'Boost, tome 4');
  assert.equal(apercuDe(livre(5, { collection: 'Boost', tome: null })).serie, 'Boost');
  assert.equal(apercuDe(livre(6)).serie, '');
  // Relu depuis le stockage : l'aperçu gardé redonne la même série.
  const relu = normaliserPanier([{ livre_id: 4, quantite: 1, apercu }]);
  assert.equal(relu[0].apercu.serie, 'Boost, tome 4');
});

test('ajouter un livre, puis le même : la quantité s\'additionne', () => {
  let r = ajouterLigne([], livre(1));
  assert.equal(r.ajoutee, 1);
  assert.equal(r.refus, null);
  r = ajouterLigne(r.lignes, livre(1), 2);
  assert.equal(r.lignes.length, 1);
  assert.equal(r.lignes[0].quantite, 3);
  assert.equal(compterArticles(r.lignes), 3);
});

test('la limite par livre est respectée et signalée', () => {
  let r = ajouterLigne([], livre(1, { limite_par_commande: 3 }), 2);
  r = ajouterLigne(r.lignes, livre(1, { limite_par_commande: 3 }), 5);
  assert.equal(r.lignes[0].quantite, 3);
  assert.equal(r.ajoutee, 1);
  assert.equal(r.refus, 'limite');
  const sansLimite = ajouterLigne([], livre(2), 50);
  assert.equal(sansLimite.lignes[0].quantite, LIMITE_DEFAUT);
});

test('pas plus de 20 titres différents', () => {
  let lignes = [];
  for (let i = 1; i <= MAX_LIGNES; i += 1) lignes = ajouterLigne(lignes, livre(i)).lignes;
  const r = ajouterLigne(lignes, livre(99));
  assert.equal(r.refus, 'plein');
  assert.equal(r.lignes.length, MAX_LIGNES);
});

test('fixer une quantité, la ramener à zéro retire la ligne', () => {
  let lignes = ajouterLigne([], livre(1)).lignes;
  lignes = ajouterLigne(lignes, livre(2)).lignes;
  lignes = fixerQuantite(lignes, 1, 4);
  assert.equal(lignes.find((l) => l.livre_id === 1).quantite, 4);
  lignes = fixerQuantite(lignes, 1, 0);
  assert.deepEqual(lignes.map((l) => l.livre_id), [2]);
  assert.deepEqual(retirerLigne(lignes, 2), []);
});

test('un panier abîmé dans le stockage est remis d\'aplomb', () => {
  const propre = normaliserPanier([
    { livre_id: 4, quantite: 2, apercu: { titre: 'Bon' } },
    { livre_id: 4, quantite: 1 },
    { livre_id: 'x', quantite: 1 },
    { livre_id: 5, quantite: -3 },
    { livre_id: 6, quantite: 500, apercu: {} },
    null,
  ]);
  assert.deepEqual(propre.map((l) => [l.livre_id, l.quantite]), [[4, 2], [6, LIMITE_DEFAUT]]);
  assert.deepEqual(normaliserPanier('pas un tableau'), []);
});

test('sous-total estimé et corps envoyé au serveur', () => {
  let lignes = ajouterLigne([], livre(1), 2).lignes;
  lignes = ajouterLigne(lignes, livre(2, { prix_cents: 3000 })).lignes;
  assert.equal(sousTotalEstime(lignes), 6000);
  assert.deepEqual(corpsLignes(lignes), [{ livre_id: 1, quantite: 2 }, { livre_id: 2, quantite: 1 }]);
});

test('la vérification du serveur corrige le panier et l\'explique', () => {
  let lignes = ajouterLigne([], livre(1), 3).lignes;
  lignes = ajouterLigne(lignes, livre(2)).lignes;
  lignes = ajouterLigne(lignes, livre(3)).lignes;
  lignes = ajouterLigne(lignes, livre(4)).lignes;
  const reponse = {
    lignes: [
      { livre_id: 1, quantite: 3, quantite_ok: 2, reservee: 2, en_attente: 0, prix_unitaire_cents: 1500, total_cents: 3000, livre: livre(1), avertissement: 'Il ne reste que 2 exemplaires.' },
      { livre_id: 2, quantite: 1, quantite_ok: 1, reservee: 1, en_attente: 0, prix_unitaire_cents: 1200, total_cents: 1200, livre: livre(2, { prix_cents: 1200 }), avertissement: null },
      { livre_id: 3, quantite: 1, quantite_ok: 0, reservee: 0, en_attente: 0, prix_unitaire_cents: 1500, total_cents: 0, livre: livre(3), avertissement: null },
    ],
  };
  const { lignes: corrigees, messages } = appliquerRevalidation(lignes, reponse);
  assert.deepEqual(corrigees.map((l) => [l.livre_id, l.quantite]), [[1, 2], [2, 1]]);
  assert.equal(corrigees[1].apercu.prix_cents, 1200);
  assert.ok(messages.includes('« Livre 1 » : il ne reste que 2 exemplaires. La quantité passe à 2.'));
  assert.ok(messages.some((m) => m.startsWith('Le prix de « Livre 2 » est maintenant de 12,00')));
  assert.ok(messages.some((m) => m.includes('« Livre 3 »') && m.includes('retiré')));
  assert.ok(messages.some((m) => m.includes('« Livre 4 »') && m.includes('plus proposé')));
  assert.equal(memesLignes(lignes, corrigees), false);
  assert.equal(memesLignes(corrigees, corrigees.map((l) => ({ ...l }))), true);
});

test('prix retiré depuis l\'ajout au panier : « à confirmer », sans garder l\'ancien prix', () => {
  const lignes = ajouterLigne([], livre(1), 2).lignes;
  const { lignes: corrigees, messages } = appliquerRevalidation(lignes, {
    lignes: [{ livre_id: 1, quantite: 2, quantite_ok: 2, reservee: 0, en_attente: 2, prix_unitaire_cents: null, total_cents: null, livre: livre(1, { prix_cents: null }), avertissement: null }],
  });
  assert.equal(corrigees[0].apercu.prix_cents, null);
  assert.equal(corrigees[0].quantite, 2);
  assert.deepEqual(messages, ['Le prix de « Livre 1 » est à confirmer pour le moment.']);
  assert.equal(sousTotalEstime(corrigees), 0);
});

test('un avertissement du serveur nomme toujours le livre concerné', () => {
  assert.equal(avertissementTitre('Le fruit', 'Ce livre est épuisé pour le moment.', 'Nous l\'avons retiré de votre panier.'),
    '« Le fruit » : ce livre est épuisé pour le moment. Nous l\'avons retiré de votre panier.');
  assert.equal(avertissementTitre('Le fruit', 'Au plus 10 exemplaires par commande pour ce livre'),
    '« Le fruit » : au plus 10 exemplaires par commande pour ce livre.');
  // Réponse réelle du serveur : livre épuisé et livre retiré du catalogue (livre: null).
  let lignes = ajouterLigne([], livre(5)).lignes;
  lignes = ajouterLigne(lignes, livre(6)).lignes;
  const { lignes: restantes, messages } = appliquerRevalidation(lignes, {
    lignes: [
      { livre_id: 5, quantite: 1, quantite_ok: 0, reservee: 0, en_attente: 0, prix_unitaire_cents: 1500, total_cents: 0, livre: livre(5), avertissement: 'Ce livre est épuisé pour le moment.' },
      { livre_id: 6, quantite: 1, quantite_ok: 0, reservee: 0, en_attente: 0, prix_unitaire_cents: 0, total_cents: 0, livre: null, avertissement: 'Ce livre n\'est plus proposé à la librairie.' },
    ],
  });
  assert.equal(restantes.length, 0);
  assert.deepEqual(messages, [
    '« Livre 5 » : ce livre est épuisé pour le moment. Nous l\'avons retiré de votre panier.',
    '« Livre 6 » : ce livre n\'est plus proposé à la librairie. Nous l\'avons retiré de votre panier.',
  ]);
});
