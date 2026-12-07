// Règle des prénoms et noms (décision du 5 décembre, API.md section 8) côté
// navigateur : src/scripts/librairie/formulaires.js. Le serveur reste juge.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifier, normaliserNom, NOM_MAX } from '../../src/scripts/librairie/formulaires.js';

const APOSTROPHE_COURBE = '\u2019';

test('les prénoms et noms de toutes les langues sont acceptés', () => {
  for (const nom of ['Marie', 'Jean-François', 'O\'Neil', 'D\'Amours', 'St. Pierre', 'Zoë', 'Nguyễn', 'Ægir', 'Łukasz', 'Ñúñez', 'Αλέξανδρος', 'Мария', 'José María']) {
    assert.equal(verifier.prenom(nom), '', nom);
    assert.equal(verifier.nom(nom), '', nom);
  }
});

test('un champ vide ou trop long est refusé avec un message clair', () => {
  assert.equal(verifier.prenom('   '), 'Indiquez votre prénom.');
  assert.equal(verifier.nom(''), 'Indiquez votre nom.');
  assert.equal(verifier.nom('a'.repeat(NOM_MAX)), '');
  assert.match(verifier.nom('a'.repeat(NOM_MAX + 1)), /60 caractères au plus/);
  // Les lettres accentuées comptent pour un caractère chacune.
  assert.equal(verifier.prenom('é'.repeat(NOM_MAX)), '');
});

test('chiffres, symboles et balises sont refusés', () => {
  for (const nom of ['Marie2', 'Jean@', '<b>Marie</b>', 'Marie_Ève', 'Pierre!', '---', '. \'']) {
    assert.match(verifier.prenom(nom), /seulement des lettres/, nom);
  }
});

test('l\'apostrophe courbe des téléphones devient une apostrophe droite', () => {
  const saisi = `D${APOSTROPHE_COURBE}Amours`;
  assert.equal(normaliserNom(saisi), 'D\'Amours');
  assert.equal(verifier.nom(saisi), '');
  assert.equal(normaliserNom('  Marie   Claire  '), 'Marie Claire');
});
