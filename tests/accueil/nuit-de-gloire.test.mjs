// L'annonce de la Nuit de Gloire change toute seule, à l'heure du Québec.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { etape } from '../../src/scripts/nuit-de-gloire.js';

const a = (date) => etape(Date.parse(date));

test('l\'annonce reste jusqu\'à la fin de la soirée', () => {
  assert.equal(a('2026-12-19T12:00:00-05:00'), 'avant');
  assert.equal(a('2026-12-31T23:59:59-05:00'), 'avant');
  assert.equal(a('2027-01-01T03:59:59-05:00'), 'avant');
});

test('elle passe à l\'album le 1er janvier à 4 h', () => {
  assert.equal(a('2027-01-01T04:00:00-05:00'), 'apres');
  assert.equal(a('2027-01-31T23:59:59-05:00'), 'apres');
});

test('elle disparaît le 1er février', () => {
  assert.equal(a('2027-02-01T00:00:00-05:00'), 'fini');
  assert.equal(a('2028-01-01T00:00:00-05:00'), 'fini');
});
