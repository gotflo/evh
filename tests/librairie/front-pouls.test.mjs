// Pouls du temps réel (src/scripts/librairie/commun/pouls.js), sans navigateur :
// document, window et fetch sont remplacés par de petits doubles.

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { demarrerPouls } from '../../src/scripts/librairie/commun/pouls.js';

let reponses;
let appels;
const minuteries = [];

function reponse(statut, donnees = null, etag = '') {
  return {
    status: statut,
    ok: statut >= 200 && statut < 300,
    headers: { get: (nom) => (nom === 'ETag' ? etag : null) },
    json: async () => donnees,
  };
}

beforeEach(() => {
  reponses = [];
  appels = 0;
  minuteries.length = 0;
  globalThis.document = { hidden: false, addEventListener() {}, removeEventListener() {} };
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  globalThis.fetch = async () => {
    appels += 1;
    const suivante = reponses.shift();
    if (suivante instanceof Error) throw suivante;
    return suivante ?? reponse(304);
  };
  // Les battements suivants ne partent que si le test le demande.
  globalThis.__setTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fonction, delai) => {
    minuteries.push({ fonction, delai });
    return minuteries.length;
  };
});

afterEach(() => {
  globalThis.setTimeout = globalThis.__setTimeout;
  delete globalThis.document;
  delete globalThis.window;
  delete globalThis.fetch;
});

const attendre = () => new Promise((r) => { globalThis.__setTimeout(r, 0); });

test('le premier battement sert de référence, le suivant signale les changements', async () => {
  reponses.push(reponse(200, { catalogue: 1, stock: 4, jour: '2026-12-05' }, '"a"'));
  reponses.push(reponse(200, { catalogue: 1, stock: 5, jour: '2026-12-05' }, '"b"'));
  const changements = [];
  const pouls = demarrerPouls({ url: '/pouls', surChangement: (cles) => changements.push(cles) });
  await pouls.pret;
  assert.deepEqual(changements, []);
  pouls.maintenant();
  await attendre();
  await attendre();
  assert.deepEqual(changements, [['stock']]);
  pouls.arreter();
});

test('sans l\'option surStatut, un 401 ne change rien : le pouls réessaie', async () => {
  reponses.push(reponse(401, { ok: false }));
  const pouls = demarrerPouls({ url: '/pouls', visible: 4000, cache: 30000, surChangement() {} });
  await pouls.pret;
  assert.equal(minuteries.length, 1, 'un nouvel essai est planifié');
  pouls.arreter();
});

test('surStatut reçoit les erreurs HTTP et 0 hors ligne ; un 401 arrête le pouls', async () => {
  const statuts = [];
  reponses.push(reponse(503, null));
  const pouls = demarrerPouls({ url: '/pouls', visible: 4000, cache: 30000, surChangement() {}, surStatut: (s) => statuts.push(s) });
  await pouls.pret;
  assert.deepEqual(statuts, [503]);

  reponses.push(new TypeError('Failed to fetch'));
  pouls.maintenant();
  await attendre();
  assert.deepEqual(statuts, [503, 'hors_ligne', 0]);

  reponses.push(reponse(401, { ok: false }));
  pouls.maintenant();
  await attendre();
  assert.deepEqual(statuts, [503, 'hors_ligne', 0, 401]);
  const planifies = minuteries.length;
  const avant = appels;
  pouls.maintenant();
  await attendre();
  assert.equal(appels, avant, 'plus aucun appel après un 401');
  assert.equal(minuteries.length, planifies, 'aucun nouvel essai planifié');
});

test('un 304 n\'appelle pas surStatut', async () => {
  const statuts = [];
  reponses.push(reponse(304));
  const pouls = demarrerPouls({ url: '/pouls', surChangement() {}, surStatut: (s) => statuts.push(s) });
  await pouls.pret;
  assert.deepEqual(statuts, []);
  pouls.arreter();
});

test('onglet caché : en pause si cache vaut null, même après un échec', async () => {
  globalThis.document.hidden = true;
  reponses.push(reponse(500));
  const pouls = demarrerPouls({ url: '/pouls', visible: 15000, cache: null, surChangement() {} });
  await pouls.pret;
  assert.equal(minuteries.length, 0, 'aucun battement planifié dans un onglet caché');
  pouls.arreter();
});

test('onglet caché avec cache : l\'attente après un échec ne descend pas sous cache', async () => {
  globalThis.document.hidden = true;
  reponses.push(reponse(500));
  const pouls = demarrerPouls({ url: '/pouls', visible: 4000, cache: 30000, surChangement() {} });
  await pouls.pret;
  assert.equal(minuteries.at(-1).delai, 30000);
  pouls.arreter();
});

test('liaison perdue puis rétablie : hors_ligne une seule fois, puis en_ligne au premier succès', async () => {
  const statuts = [];
  reponses.push(reponse(200, { catalogue: 1 }, '"a"'));
  const pouls = demarrerPouls({ url: '/pouls', surChangement() {}, surStatut: (s) => statuts.push(s) });
  await pouls.pret;
  assert.deepEqual(statuts, [], 'rien tant que tout va bien');

  for (let i = 0; i < 2; i += 1) {
    reponses.push(new TypeError('Failed to fetch'));
    pouls.maintenant();
    await attendre();
  }
  assert.deepEqual(statuts, ['hors_ligne', 0, 0]);

  reponses.push(reponse(304));
  pouls.maintenant();
  await attendre();
  assert.deepEqual(statuts, ['hors_ligne', 0, 0, 'en_ligne']);

  reponses.push(reponse(304));
  pouls.maintenant();
  await attendre();
  assert.equal(statuts.length, 4, 'pas de nouveau signal tant que la liaison tient');

  // Un 503 puis un succès : en_ligne aussi, pour retirer un bandeau d'erreur.
  reponses.push(reponse(503));
  pouls.maintenant();
  await attendre();
  reponses.push(reponse(200, { catalogue: 1 }, '"b"'));
  pouls.maintenant();
  await attendre();
  await attendre();
  assert.deepEqual(statuts.slice(4), [503, 'en_ligne']);
  pouls.arreter();
});
