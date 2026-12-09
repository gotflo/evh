// Champ Téléphone : formes reconnues, pays ou province, mise en forme
// pendant la frappe et messages (proches de Validateur::telephone).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyserTelephone, erreurTelephone, formaterTelephone, lieuTelephone } from '../../src/scripts/librairie/commun/telephone.js';

const final = (v) => formaterTelephone(v, { final: true });

test('les formes courantes d\'un numéro d\'ici donnent 418 555-0123', () => {
  for (const saisie of ['4185550123', '418 555 0123', '(418) 555-0123', '418.555.0123', '418-555-0123', '1 418 555 0123', '1-418-555-0123', '+1 418 555 0123', '+1 (418) 555-0123', '14185550123']) {
    assert.equal(final(saisie), '418 555-0123', saisie);
    assert.equal(erreurTelephone(saisie), '', saisie);
  }
});

test('mise en forme pendant la frappe, chiffre après chiffre', () => {
  const etapes = ['4', '41', '418', '418 5', '418 55', '418 555', '418 555-0', '418 555-01', '418 555-012', '418 555-0123'];
  let tape = '';
  for (const attendu of etapes) {
    tape = formaterTelephone(`${tape}${attendu.at(-1)}`);
    assert.equal(tape, attendu);
  }
  assert.equal(formaterTelephone('+1418'), '+1 418');
  assert.equal(formaterTelephone('1418555'), '1 418 555');
});

test('province ou pays reconnus dès l\'indicatif', () => {
  assert.equal(lieuTelephone('418'), 'Québec, Canada');
  assert.equal(lieuTelephone('581 555 0123'), 'Québec, Canada');
  assert.equal(lieuTelephone('+1 416 555 0123'), 'Ontario, Canada');
  assert.equal(lieuTelephone('212 555 0123'), 'États-Unis');
  assert.equal(lieuTelephone('1 800 555 0123'), 'numéro sans frais, Canada et États-Unis');
  assert.equal(lieuTelephone('809 555 0123'), 'République dominicaine');
  assert.equal(lieuTelephone('41'), '');
  assert.equal(lieuTelephone('+225 07'), 'Côte d\'Ivoire');
  assert.equal(lieuTelephone('00237 6'), 'Cameroun');
  assert.equal(lieuTelephone('+509'), 'Haïti');
  assert.equal(lieuTelephone('+22'), '');
});

test('numéros d\'autres pays écrits à la façon du pays, même tapés d\'un bloc', () => {
  assert.equal(final('+33612345678'), '+33 6 12 34 56 78');
  assert.equal(final('0033 6 12 34 56 78'), '+33 6 12 34 56 78');
  assert.equal(final('011 33 6 12 34 56 78'), '+33 6 12 34 56 78');
  assert.equal(formaterTelephone('+330612345678'), '+33 06 12 34 56 78');
  assert.equal(final('+330612345678'), '+33 6 12 34 56 78');
  assert.equal(final('+2250707070707'), '+225 07 07 07 07 07');
  assert.equal(final('+237671234567'), '+237 6 71 23 45 67');
  assert.equal(final('+243812345678'), '+243 812 345 678');
  assert.equal(final('+22177123456 7'), '+221 77 123 45 67');
  assert.equal(final('+50934123456'), '+509 3412 3456');
  assert.equal(final('+32470123456'), '+32 470 12 34 56');
  assert.equal(final('+3221234567'), '+32 2 123 45 67');
  assert.equal(formaterTelephone('+2'), '+2');
  assert.equal(formaterTelephone('+225'), '+225');
  assert.equal(formaterTelephone('+2250'), '+225 0');
  for (const bon of ['+33 6 12 34 56 78', '+225 07 07 07 07 07', '+237 6 71 23 45 67', '+49 151 2345 6789']) {
    assert.equal(erreurTelephone(bon), '', bon);
  }
});

test('les lettres sont ignorées par la mise en forme et refusées par la règle', () => {
  assert.equal(formaterTelephone('418abc5550123'), '418 555-0123');
  assert.equal(erreurTelephone('418 555 O123'), 'Le numéro ne peut contenir que des chiffres.');
  assert.equal(analyserTelephone('Tél. 418 555 0123').lettres, true);
});

test('numéros incomplets, trop longs ou impossibles : message précis', () => {
  assert.equal(erreurTelephone(''), 'Indiquez un numéro de téléphone.');
  assert.match(erreurTelephone('418 555 012'), /^Il manque des chiffres/);
  assert.match(erreurTelephone('418 555 01234'), /trop de chiffres/);
  assert.match(erreurTelephone('+1 018 555 0123'), /3 premiers chiffres/);
  assert.match(erreurTelephone('418 155 0123'), /après l'indicatif régional/);
  assert.match(erreurTelephone('06 12 34 56 78'), /ajoutez \+ et l'indicatif du pays/);
  assert.equal(erreurTelephone('+33 6 12'), 'Il manque des chiffres : après +33 (France), le numéro en compte 9.');
  assert.equal(erreurTelephone('+225 07 07 07 07 07 07'), 'Ce numéro a trop de chiffres : après +225 (Côte d\'Ivoire), il en compte 10.');
  assert.match(erreurTelephone('+0 612345678'), /Indicatif de pays inconnu/);
});
