// Panier ouvert dans deux onglets (src/scripts/librairie/panier.js, constat C-008).
// Deux copies du module jouent les deux onglets ; elles partagent un faux
// stockage local, une fausse fenêtre et un faux BroadcastChannel dont on choisit
// le moment de livraison.

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const CLE = 'evh-lib-panier';

// Stockage partagé. « gele » imite le retard de Chrome : l'autre onglet lit
// encore l'ancienne valeur alors que l'écriture est faite.
const stockage = {
  valeurs: new Map(),
  gele: null,
  refuse: false,
  getItem(cle) {
    const source = this.gele ?? this.valeurs;
    return source.has(cle) ? source.get(cle) : null;
  },
  setItem(cle, valeur) {
    if (this.refuse) throw new Error('QuotaExceededError');
    this.valeurs.set(cle, String(valeur));
  },
  removeItem(cle) {
    if (this.refuse) throw new Error('QuotaExceededError');
    this.valeurs.delete(cle);
  },
};

const canaux = [];
const enAttente = [];
class CanalFactice extends EventTarget {
  constructor(nom) {
    super();
    this.nom = nom;
    canaux.push(this);
  }
  postMessage(donnees) {
    for (const autre of canaux) {
      if (autre !== this && autre.nom === this.nom) {
        enAttente.push(() => autre.dispatchEvent(new MessageEvent('message', { data: donnees })));
      }
    }
  }
}

globalThis.localStorage = stockage;
globalThis.window = new EventTarget();
globalThis.BroadcastChannel = CanalFactice;

let numero = 0;
async function onglet() {
  numero += 1;
  const { panier } = await import(`../../src/scripts/librairie/panier.js?onglet=${numero}`);
  const sources = [];
  panier.ecouter((_lignes, { source }) => sources.push(source));
  return { panier, sources };
}

const livrerMessages = () => {
  while (enAttente.length) enAttente.shift()();
};
const evenementStockage = () => window.dispatchEvent(Object.assign(new Event('storage'), { key: CLE }));
const ids = (panier) => panier.lignes().map((l) => l.livre_id).sort((a, b) => a - b);
const stocke = () => JSON.parse(stockage.getItem(CLE) || '[]').map((l) => l.livre_id).sort((a, b) => a - b);
const livre = (id) => ({
  id,
  slug: `livre-${id}`,
  titre: `Livre ${id}`,
  auteur: { id: 1, nom: 'Pasteure Lilliane Sanogo', slug: 'pasteure-lilliane-sanogo' },
  prix_cents: 1500,
  couverture: null,
});

beforeEach(() => {
  stockage.valeurs.clear();
  stockage.gele = null;
  stockage.refuse = false;
  canaux.length = 0;
  enAttente.length = 0;
});

test('message reçu avant que le stockage soit à jour : l\'événement « storage » rattrape le compteur', async () => {
  const a = await onglet();
  const b = await onglet();
  stockage.gele = new Map(stockage.valeurs);
  a.panier.ajouter(livre(14));
  livrerMessages();
  assert.equal(b.panier.nombre(), 0, 'le stockage de B n\'est pas encore à jour');
  stockage.gele = null;
  evenementStockage();
  assert.deepEqual(ids(b.panier), [14]);
  assert.deepEqual(b.sources, ['onglet']);
});

test('ajout dans B avant toute nouvelle de A : B relit le stockage et garde le livre de A', async () => {
  const a = await onglet();
  const b = await onglet();
  a.panier.ajouter(livre(14));
  b.panier.ajouter(livre(10));
  assert.deepEqual(stocke(), [10, 14]);
  assert.deepEqual(ids(b.panier), [10, 14]);
  // Le message de A, arrivé en retard, ne fait pas reculer B.
  livrerMessages();
  evenementStockage();
  assert.deepEqual(ids(a.panier), [10, 14]);
  assert.deepEqual(ids(b.panier), [10, 14]);
});

test('message déjà reçu, événement « storage » pas encore arrivé : B relit le stockage avant d\'écrire', async () => {
  const a = await onglet();
  const b = await onglet();
  stockage.gele = new Map(stockage.valeurs);
  a.panier.ajouter(livre(14));
  livrerMessages();
  stockage.gele = null;
  // Le stockage de B est à jour, mais l'événement « storage » n'est pas encore passé.
  b.panier.ajouter(livre(10));
  evenementStockage();
  livrerMessages();
  assert.deepEqual(stocke(), [10, 14]);
  assert.deepEqual(ids(a.panier), [10, 14]);
  assert.deepEqual(ids(b.panier), [10, 14]);
});

test('retrait et changement de quantité partent eux aussi du stockage à jour', async () => {
  const a = await onglet();
  const b = await onglet();
  a.panier.ajouter(livre(14));
  a.panier.ajouter(livre(10));
  b.panier.fixerQuantite(14, 3);
  assert.deepEqual(JSON.parse(stockage.getItem(CLE)).map((l) => [l.livre_id, l.quantite]), [[14, 3], [10, 1]]);
  a.panier.retirer(10);
  b.panier.ajouter(livre(7));
  assert.deepEqual(JSON.parse(stockage.getItem(CLE)).map((l) => [l.livre_id, l.quantite]), [[14, 3], [7, 1]]);
});

test('stockage refusé : le panier vit en mémoire sans être effacé à l\'ajout suivant', async () => {
  const a = await onglet();
  stockage.refuse = true;
  a.panier.ajouter(livre(14));
  a.panier.ajouter(livre(10));
  assert.deepEqual(ids(a.panier), [10, 14]);
});
