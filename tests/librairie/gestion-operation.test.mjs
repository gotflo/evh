// Opérations à clé d'idempotence de la gestion (src/scripts/librairie-gestion/api.js) :
// quand un envoi reste « en attente » (même clé au prochain essai) et quand il
// est terminé. Le réseau est simulé : aucun serveur n'est appelé.

import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = { location: { origin: 'http://127.0.0.1' } };

const { Operation } = await import('../../src/scripts/librairie-gestion/api.js');

function repondre(statut, corps) {
  globalThis.fetch = async () => new Response(JSON.stringify(corps), {
    status: statut,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

async function essayer(operation) {
  try {
    await operation.poster('caisse/vente', { lignes: [] });
    return null;
  } catch (erreur) {
    return erreur;
  }
}

test('coupure réseau ou panne 500 : la même demande attend un nouvel essai', async () => {
  globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
  const operation = new Operation();
  const cle = operation.cle;
  const erreur = await essayer(operation);
  assert.equal(erreur.statut, 0);
  assert.equal(operation.aReessayer, true);
  assert.equal(operation.cle, cle);
  assert.equal(operation.exporter().enSuspens.corps.cle_idempotence, cle);

  repondre(500, { ok: false, message: 'Un problème technique est survenu.' });
  const panne = new Operation();
  await essayer(panne);
  assert.equal(panne.aReessayer, true);
});

test('503 « indisponible » et 429 : rien n\'a été fait, la clé est renouvelée', async () => {
  repondre(503, { ok: false, message: 'Le service est momentanément indisponible. Réessayez dans quelques minutes.', code: 'indisponible' });
  const indisponible = new Operation();
  const cle = indisponible.cle;
  const erreur = await essayer(indisponible);
  assert.equal(erreur.statut, 503);
  assert.equal(erreur.code, 'indisponible');
  assert.equal(indisponible.aReessayer, false);
  assert.notEqual(indisponible.cle, cle);

  repondre(429, { ok: false, message: 'Trop de connexions en même temps. Patientez quelques secondes, puis réessayez.' });
  const sature = new Operation();
  await essayer(sature);
  assert.equal(sature.aReessayer, false);
});

test('reprise après rechargement : même clé, même corps', async () => {
  globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
  const premiere = new Operation();
  await essayer(premiere);
  const reprise = new Operation(JSON.parse(JSON.stringify(premiere.exporter())));
  assert.equal(reprise.aReessayer, true);
  assert.equal(reprise.cle, premiere.cle);

  let corpsEnvoye = null;
  globalThis.fetch = async (_url, options) => {
    corpsEnvoye = JSON.parse(options.body);
    return new Response(JSON.stringify({ ok: true }), { status: 201, headers: { 'Content-Type': 'application/json' } });
  };
  await reprise.poster('autre/route', { autre: true });
  assert.equal(corpsEnvoye.cle_idempotence, premiere.cle);
  assert.equal(corpsEnvoye.autre, undefined);
  assert.equal(reprise.aReessayer, false);
  assert.equal(new Operation({ cle: 3 }).aReessayer, false);
});
