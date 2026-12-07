// Erreurs de l'API (src/scripts/librairie/commun/http.js), sans navigateur :
// message lisible et délai Retry-After transmis à l'écran (reessayerDans).

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { lire, envoyer, ErreurApi } from '../../src/scripts/librairie/commun/http.js';

let suivante;

beforeEach(() => {
  globalThis.window = { location: { origin: 'http://127.0.0.1' } };
  globalThis.fetch = async () => suivante;
});

afterEach(() => {
  delete globalThis.window;
  delete globalThis.fetch;
});

const json = (statut, corps, entetes = {}) => new Response(JSON.stringify(corps), {
  status: statut,
  headers: { 'Content-Type': 'application/json; charset=utf-8', ...entetes },
});

async function erreurDe(promesse) {
  try {
    await promesse;
  } catch (erreur) {
    return erreur;
  }
  assert.fail('une erreur était attendue');
}

test('503 indisponible : message du serveur et délai Retry-After en secondes', async () => {
  suivante = json(503, { ok: false, code: 'indisponible', message: 'Le service est momentanément indisponible. Réessayez dans quelques minutes.' }, { 'Retry-After': '120' });
  const erreur = await erreurDe(envoyer('public', 'commande', {}));
  assert.ok(erreur instanceof ErreurApi);
  assert.equal(erreur.statut, 503);
  assert.equal(erreur.code, 'indisponible');
  assert.equal(erreur.reessayerDans, 120);
  assert.match(erreur.message, /momentanément indisponible/);
});

test('429 sans corps lisible : phrase par défaut, Retry-After transmis', async () => {
  suivante = new Response('', { status: 429, headers: { 'Content-Type': 'text/plain', 'Retry-After': '30' } });
  const erreur = await erreurDe(lire('public', 'catalogue'));
  assert.equal(erreur.statut, 429);
  assert.equal(erreur.reessayerDans, 30);
  assert.match(erreur.message, /Trop de demandes/);
});

test('503 d\'un relais (page HTML) : phrase humaine, sans délai', async () => {
  suivante = new Response('<h1>Service Unavailable</h1>', { status: 503, headers: { 'Content-Type': 'text/html' } });
  const erreur = await erreurDe(lire('public', 'catalogue'));
  assert.equal(erreur.reessayerDans, null);
  assert.equal(erreur.message, 'Le service est momentanément indisponible. Réessayez dans quelques minutes.');
});

test('422 par champ : les erreurs des noms arrivent telles quelles', async () => {
  suivante = json(422, { ok: false, message: 'Certains champs sont à corriger.', erreurs: { prenom: 'Utilisez seulement des lettres.', nom: 'Indiquez votre nom.' } });
  const erreur = await erreurDe(envoyer('public', 'commande', {}));
  assert.equal(erreur.statut, 422);
  assert.deepEqual(Object.keys(erreur.erreurs), ['prenom', 'nom']);
  assert.equal(erreur.reessayerDans, null);
});
