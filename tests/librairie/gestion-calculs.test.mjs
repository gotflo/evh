// Calculs purs de la gestion (src/scripts/librairie-gestion/calculs.js) :
// adresses internes, totaux de vente sans taxe, rabais plafonné, paiements et
// monnaie à rendre, écart de caisse, remboursement venu du serveur, périodes,
// pagination, inventaire.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  lireHash,
  construireHash,
  somme,
  sousTotal,
  rabaisMaximal,
  rabaisDepuisPourcent,
  totauxVente,
  bilanPaiements,
  ecartCaisse,
  remboursementDu,
  normaliserIsbn,
  estIsbn,
  decalerJour,
  periode,
  pagesAAfficher,
  initiales,
  ecartInventaire,
  effetPaiement,
  texteSigne,
  minusculeInitiale,
  normaliserComptes,
  stockABouge,
  dureeAttente,
  messageAttente,
  serieLivre,
  titreAvecSerie,
} from '../../src/scripts/librairie-gestion/calculs.js';

test('lireHash : chemin et paramètres', () => {
  assert.deepEqual(lireHash('#/commandes?statut=recue&commande=12'), { chemin: '/commandes', params: { statut: 'recue', commande: '12' } });
  assert.deepEqual(lireHash(''), { chemin: '/', params: {} });
  assert.deepEqual(lireHash('#/stock/'), { chemin: '/stock', params: {} });
  assert.deepEqual(lireHash('#caisse'), { chemin: '/caisse', params: {} });
});

test('construireHash : ignore les valeurs vides et revient à lireHash', () => {
  assert.equal(construireHash('/commandes', { statut: 'prete', q: '', page: null, x: undefined, y: false }), '#/commandes?statut=prete');
  assert.equal(construireHash('/'), '#/');
  const hash = construireHash('/clients', { q: 'Marie Tremblay', page: 2 });
  assert.deepEqual(lireHash(hash), { chemin: '/clients', params: { q: 'Marie Tremblay', page: '2' } });
});

test('somme et sousTotal en cents', () => {
  assert.equal(somme([100, 250, Number.NaN, undefined, 50]), 400);
  assert.equal(sousTotal([{ prix_unitaire_cents: 3000, quantite: 2 }, { prix_unitaire_cents: 1999, quantite: 1 }]), 7999);
  assert.equal(sousTotal([]), 0);
});

test('rabais : pourcentage et plafond arrondis sans dépasser', () => {
  assert.equal(rabaisMaximal(3333, 10), 333);
  assert.equal(rabaisMaximal(10000, 150), 10000);
  assert.equal(rabaisMaximal(10000, -5), 0);
  assert.equal(rabaisDepuisPourcent(3333, 10), 333);
  assert.equal(rabaisDepuisPourcent(1005, 50), 503);
  assert.equal(rabaisDepuisPourcent(1000, 0), 0);
});

test('totauxVente : total = sous-total - rabais, aucune taxe', () => {
  assert.deepEqual(totauxVente(7000, { type: 'montant', valeur: 500 }), {
    brut: 7000, rabais: 500, total: 6500, plafond: 7000, plafonne: false,
  });
  assert.equal(totauxVente(7000, { type: 'pourcent', valeur: 10 }).total, 6300);
  assert.equal(totauxVente(7000, {}).total, 7000);
  assert.equal(totauxVente(7000).rabais, 0);
  // Un rabais plus grand que la vente ne donne jamais un total négatif.
  assert.equal(totauxVente(2000, { type: 'montant', valeur: 5000 }).total, 0);
  assert.equal(totauxVente(2000, { type: 'montant', valeur: -300 }).rabais, 0);
});

test('totauxVente : rabais plafonné pour le rôle vendeur', () => {
  const plafonne = totauxVente(10000, { type: 'montant', valeur: 2500 }, 10);
  assert.equal(plafonne.plafond, 1000);
  assert.equal(plafonne.rabais, 1000);
  assert.equal(plafonne.total, 9000);
  assert.equal(plafonne.plafonne, true);
  const permis = totauxVente(10000, { type: 'pourcent', valeur: 10 }, 10);
  assert.equal(permis.plafonne, false);
  assert.equal(permis.total, 9000);
  // Sans plafond (gestionnaire), le rabais demandé est appliqué.
  assert.equal(totauxVente(10000, { type: 'pourcent', valeur: 40 }, null).total, 6000);
});

test('bilanPaiements : monnaie à rendre sur le comptant seulement', () => {
  assert.deepEqual(bilanPaiements([{ mode: 'comptant', montant_cents: 2650, recu_cents: 5000 }], 2650), {
    applique: 2650, reste: 0, surplus: 0, monnaie: 2350,
  });
  // Paiement mixte : carte + comptant.
  const mixte = bilanPaiements([
    { mode: 'carte', montant_cents: 2000 },
    { mode: 'comptant', montant_cents: 650, recu_cents: 1000 },
  ], 2650);
  assert.equal(mixte.applique, 2650);
  assert.equal(mixte.reste, 0);
  assert.equal(mixte.monnaie, 350);
  // Pas de monnaie sur une carte, même si un « reçu » traîne.
  assert.equal(bilanPaiements([{ mode: 'carte', montant_cents: 1000, recu_cents: 2000 }], 1000).monnaie, 0);
  // Paiement partiel au retrait d'une commande.
  assert.deepEqual(bilanPaiements([{ mode: 'interac', montant_cents: 1000 }], 4000), {
    applique: 1000, reste: 3000, surplus: 0, monnaie: 0,
  });
  assert.equal(bilanPaiements([{ mode: 'carte', montant_cents: 5000 }], 4000).surplus, 1000);
});

test('ecartCaisse : compté moins attendu', () => {
  assert.equal(ecartCaisse(15000, 15000), 0);
  assert.equal(ecartCaisse(14500, 15000), -500);
  assert.equal(ecartCaisse(15200, 15000), 200);
  assert.equal(ecartCaisse(null, 1000), -1000);
});

test('remboursementDu : seulement le montant calculé par le serveur', () => {
  assert.equal(remboursementDu({ remboursement_du_cents: 4000, paye_cents: 10000 }), 4000);
  assert.equal(remboursementDu({ remboursement_du_cents: 0, paye_cents: 10000 }), 0);
  assert.equal(remboursementDu({ remboursement_du_cents: -50, paye_cents: 0 }), 0);
  // Rien de payé : rien à rembourser, même sans le champ.
  assert.equal(remboursementDu({ paye_cents: 0 }), 0);
  // Payé mais champ absent : l'interface ne devine pas.
  assert.equal(remboursementDu({ paye_cents: 3000 }), null);
  assert.equal(remboursementDu(null), 0);
});

test('ISBN et code-barres', () => {
  assert.equal(normaliserIsbn('978-2-07-036024-5'), '9782070360245');
  assert.equal(normaliserIsbn('2-07-036024-x'), '207036024X');
  assert.equal(estIsbn('978 2 07 036024 5'), true);
  assert.equal(estIsbn('207036024X'), true);
  assert.equal(estIsbn('12345'), false);
});

test('decalerJour : changements de mois et d\'année', () => {
  assert.equal(decalerJour('2026-12-31', 1), '2027-01-01');
  assert.equal(decalerJour('2026-03-01', -1), '2026-02-28');
  assert.equal(decalerJour('2028-03-01', -1), '2028-02-29');
});

test('periode : bornes des périodes de la comptabilité', () => {
  assert.deepEqual(periode('jour', '2026-12-05'), { du: '2026-12-05', au: '2026-12-05' });
  assert.deepEqual(periode('mois', '2026-12-05'), { du: '2026-12-01', au: '2026-12-05' });
  assert.deepEqual(periode('mois_precedent', '2026-12-05'), { du: '2026-11-01', au: '2026-11-30' });
  assert.deepEqual(periode('mois_precedent', '2027-01-15'), { du: '2026-12-01', au: '2026-12-31' });
  assert.deepEqual(periode('mois_precedent', '2028-03-10'), { du: '2028-02-01', au: '2028-02-29' });
  assert.deepEqual(periode('annee', '2026-12-05'), { du: '2026-01-01', au: '2026-12-05' });
  assert.deepEqual(periode('annee_precedente', '2026-12-05'), { du: '2025-01-01', au: '2025-12-31' });
  // Semaine du dimanche au samedi : le 5 décembre 2026 est un samedi.
  assert.deepEqual(periode('semaine', '2026-12-05'), { du: '2026-11-29', au: '2026-12-05' });
  assert.deepEqual(periode('semaine', '2026-11-29'), { du: '2026-11-29', au: '2026-11-29' });
  assert.deepEqual(periode('trente_jours', '2026-12-05'), { du: '2026-11-06', au: '2026-12-05' });
});

test('pagesAAfficher : première, dernière, voisines et sauts', () => {
  assert.deepEqual(pagesAAfficher(1, 1), [1]);
  assert.deepEqual(pagesAAfficher(1, 3), [1, 2, 3]);
  assert.deepEqual(pagesAAfficher(5, 10), [1, null, 4, 5, 6, null, 10]);
  assert.deepEqual(pagesAAfficher(1, 10), [1, 2, null, 10]);
  assert.deepEqual(pagesAAfficher(10, 10), [1, null, 9, 10]);
  assert.deepEqual(pagesAAfficher(3, 10), [1, 2, 3, 4, null, 10]);
  assert.deepEqual(pagesAAfficher(99, 4), [1, null, 3, 4]);
  assert.deepEqual(pagesAAfficher(1, 0), []);
});

test('initiales et écart d\'inventaire', () => {
  assert.equal(initiales('Marie Tremblay'), 'MT');
  assert.equal(initiales('élise'), 'É');
  assert.equal(initiales('  '), '?');
  assert.equal(initiales('Jean de La Fontaine'), 'JF');
  assert.equal(ecartInventaire('', 4), null);
  assert.equal(ecartInventaire('abc', 4), null);
  assert.equal(ecartInventaire('3', 4), -1);
  assert.equal(ecartInventaire(' 6 ', 4), 2);
});

test("effet d'un paiement sur la caisse, contre-écritures comprises", () => {
  assert.equal(effetPaiement({ type: 'encaissement', montant_cents: 3000 }), 3000);
  assert.equal(effetPaiement({ type: 'remboursement', montant_cents: 1500 }), -1500);
  // Annulation d'un encaissement : même type, montant négatif, l'argent sort.
  assert.equal(effetPaiement({ type: 'encaissement', montant_cents: -3000 }), -3000);
  // Annulation d'un remboursement : l'argent revient.
  assert.equal(effetPaiement({ type: 'remboursement', montant_cents: -1500 }), 1500);
  assert.equal(effetPaiement(null), 0);
});

test('montant signé et initiale en minuscule', () => {
  const format = (c) => `${(c / 100).toFixed(2)} $`;
  assert.equal(texteSigne(-3000, format), '- 30.00 $');
  assert.equal(texteSigne(3000, format), '30.00 $');
  assert.equal(texteSigne(0, format), '0.00 $');
  assert.equal(minusculeInitiale('Virement Interac'), 'virement Interac');
  assert.equal(minusculeInitiale('Comptant'), 'comptant');
  assert.equal(minusculeInitiale(''), '');
  assert.equal(minusculeInitiale(null), '');
});

test("comptes d'inventaire gardés : stock de départ et mouvements", () => {
  const comptes = normaliserComptes({
    4: '3',
    5: { compte: ' 2 ', physique: 6, date: '2026-12-04T15:00:00-05:00' },
    6: { compte: '', physique: 1 },
    7: null,
  });
  assert.deepEqual(Object.keys(comptes), ['4', '5']);
  assert.deepEqual(comptes[4], { compte: '3', physique: null, date: null });
  assert.deepEqual(comptes[5], { compte: '2', physique: 6, date: '2026-12-04T15:00:00-05:00' });
  assert.deepEqual(normaliserComptes(null), {});
  // Un ancien compte sans stock de départ ne déclenche pas d'alerte.
  assert.equal(stockABouge(comptes[4], 9), false);
  assert.equal(stockABouge(comptes[5], 6), false);
  assert.equal(stockABouge(comptes[5], 5), true);
  assert.equal(stockABouge(undefined, 5), false);
});

test("délai d'attente d'un 429 ou d'un 503 (Retry-After)", () => {
  assert.equal(dureeAttente(1), '1 seconde');
  assert.equal(dureeAttente(30), '30 secondes');
  assert.equal(dureeAttente(60), '1 minute');
  assert.equal(dureeAttente(120), '2 minutes');
  assert.equal(dureeAttente(61), '2 minutes');
  const indisponible = 'Le service est momentanément indisponible. Réessayez dans quelques minutes.';
  assert.equal(messageAttente(indisponible, 120), 'Le service est momentanément indisponible. Réessayez dans 2 minutes.');
  assert.equal(messageAttente(indisponible, null), indisponible);
  assert.equal(messageAttente('Trop de connexions en même temps. Patientez quelques secondes, puis réessayez.', 5),
    'Trop de connexions en même temps. Réessayez dans 5 secondes.');
});

test('titreAvecSerie : distingue deux tomes au même titre', () => {
  assert.equal(titreAvecSerie({ titre: 'À son image pour dominer', collection: 'Boost', tome: 4 }), 'À son image pour dominer (Boost, tome 4)');
  assert.equal(titreAvecSerie({ titre: 'Hors série', collection: 'Boost', tome: null }), 'Hors série (Boost)');
  assert.equal(titreAvecSerie({ titre: 'Seul', collection: null }), 'Seul');
  assert.equal(serieLivre({ titre: 'Seul' }), null);
});
