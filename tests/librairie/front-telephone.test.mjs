// Champ Téléphone : formes reconnues, mise en forme et messages, les mêmes
// que le serveur (Validateur::telephone).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyserTelephone, erreurTelephone, formaterTelephone } from '../../src/scripts/librairie/commun/telephone.js';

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

test('les lettres sont ignorées par la mise en forme et refusées par la règle', () => {
  assert.equal(formaterTelephone('418abc5550123'), '418 555-0123');
  assert.equal(erreurTelephone('418 555 O123'), 'Le numéro ne peut contenir que des chiffres.');
  assert.equal(analyserTelephone('Tél. 418 555 0123').lettres, true);
});

test('numéros incomplets, trop longs ou impossibles : message précis', () => {
  assert.equal(erreurTelephone(''), 'Indiquez un numéro de téléphone.');
  assert.match(erreurTelephone('418 555 012'), /^Il manque des chiffres/);
  assert.match(erreurTelephone('418 555 01234'), /trop de chiffres/);
  assert.match(erreurTelephone('018 555 0123'), /3 premiers chiffres/);
  assert.match(erreurTelephone('418 155 0123'), /après l'indicatif régional/);
});

test('numéros d\'autres pays : +, 00 ou 011 puis l\'indicatif', () => {
  assert.equal(final('+33 6 12 34 56 78'), '+33 6 12 34 56 78');
  assert.equal(final('0033 6 12 34 56 78'), '+33 6 12 34 56 78');
  assert.equal(final('011 33 6 12 34 56 78'), '+33 6 12 34 56 78');
  assert.equal(final('+225 07 07 07 07 07'), '+225 07 07 07 07 07');
  assert.equal(erreurTelephone('+33 6 12 34 56 78'), '');
  assert.equal(erreurTelephone('+225 0707070707'), '');
  assert.match(erreurTelephone('+33 6 12'), /international ne semble pas complet/);
  assert.match(erreurTelephone('+0 612345678'), /international ne semble pas complet/);
});
