// Synchronisation du panier entre deux onglets ouverts (BroadcastChannel et
// stockage local), mesurée sur plusieurs ajouts de suite. Un échec isolé au
// scénario 10 a fait écrire cette mesure : quand l'autre onglet ne suit pas,
// on regarde si son stockage local a pourtant la bonne valeur (lecture faite
// trop tôt, avant que le stockage partagé soit à jour), puis si un ajout fait
// dans l'onglet en retard efface le livre ajouté dans le premier (C-008).

import { ouvrirVitrine, poserPanier, nombrePanier } from '../outils/parcours.mjs';
import { pause } from '../outils/cdp.mjs';

export const titre = 'Panier synchronisé entre deux onglets (mesure répétée, perte de livre)';

const ESSAIS = 16;
const AJOUTABLES = "[...document.querySelectorAll('[data-lib=grille] .lib-carte button.lib-ajout:not([disabled])')].filter((x) => /Ajouter/.test(x.textContent)).map((x) => x.closest('.lib-carte').dataset.id)";

export default async function ({ navigateur, rapport: v, env }) {
  const ctx = await navigateur.contexte();
  const a = await ctx.page({ largeur: 1280, hauteur: 800 });
  await a.aller(`${env.BASE}/librairie.html`);
  await poserPanier(a, []);
  await ouvrirVitrine(a);
  const b = await ctx.page({ largeur: 1280, hauteur: 800 });
  await ouvrirVitrine(b);

  /* ---------- Mesure : l'autre onglet suit-il chaque ajout ? ---------- */
  const sommeStockage = (p) => p.eval("JSON.parse(localStorage.getItem('evh-lib-panier') || '[]').reduce((s, l) => s + Number(l.quantite || 0), 0)");
  const rates = [];
  const delais = [];
  for (let i = 0; i < ESSAIS; i += 1) {
    // Alterner les onglets : l'ajout part tantôt de l'un, tantôt de l'autre.
    const [ici, la] = i % 2 === 0 ? [a, b] : [b, a];
    const avant = await nombrePanier(ici);
    const cartes = await ici.eval(AJOUTABLES);
    const id = cartes[i % cartes.length];
    if (!id) break;
    const debut = Date.now();
    await ici.cliquer(`[data-lib=grille] .lib-carte[data-id="${id}"] .lib-ajout`);
    await ici.attendreSans(`Number(document.querySelector('.lib-nav [data-lib-compte]').textContent) === ${avant + 1}`, { delai: 2000 });
    const cible = await nombrePanier(ici);
    const suivi = await la.attendreSans(`Number(document.querySelector('.lib-nav [data-lib-compte]').textContent) === ${cible}`, { delai: 3000, intervalle: 25 });
    if (suivi) delais.push(Date.now() - debut);
    else {
      rates.push({ essai: i + 1, ici: cible, la: await nombrePanier(la), stockageLa: await sommeStockage(la) });
      // Remettre les deux onglets d'accord avant l'essai suivant.
      await la.recharger();
      await ouvrirVitrine(la);
    }
    await pause(150);
  }
  delais.sort((x, y) => x - y);
  v.note(`ajouts suivis par l'autre onglet : ${delais.length} sur ${delais.length + rates.length} ; délai médian ${delais[Math.floor(delais.length / 2)] ?? '?'} ms, maximum ${delais.at(-1) ?? '?'} ms`);
  v.ok(rates.length === 0, `chaque ajout apparaît dans l'autre onglet sans recharger (${rates.length} raté(s) sur ${delais.length + rates.length})`, rates, 'C-008');
  if (rates.length) {
    const stockageAJour = rates.filter((r) => r.stockageLa === r.ici && r.la !== r.ici);
    v.note(`ratés où le stockage local de l'autre onglet était pourtant à jour : ${stockageAJour.length} sur ${rates.length}`);
  }

  /* ---------- Perte : ajout dans l'onglet resté en retard ---------- */
  const panierDe = (p) => p.eval("JSON.parse(localStorage.getItem('evh-lib-panier') || '[]').map((l) => String(l.livre_id))");
  let retards = 0;
  const pertes = [];
  for (let essai = 1; essai <= 20 && retards < 3; essai += 1) {
    await poserPanier(a, []);
    await ouvrirVitrine(a);
    await ouvrirVitrine(b);
    const [x, y] = await a.eval(AJOUTABLES);
    await a.cliquer(`[data-lib=grille] .lib-carte[data-id="${x}"] .lib-ajout`);
    await pause(1000);
    if ((await nombrePanier(b)) === 1) continue;
    retards += 1;
    await b.cliquer(`[data-lib=grille] .lib-carte[data-id="${y}"] .lib-ajout`);
    await pause(1000);
    const final = await panierDe(a);
    if (!final.includes(String(x))) pertes.push({ essai, ajouteDansA: x, ajouteDansB: y, panierFinal: final });
  }
  if (!retards) v.note('perte de livre : aucun retard de l\'autre onglet sur 20 essais, rien à vérifier');
  v.ok(pertes.length === 0, `un ajout dans un onglet en retard ne retire pas le livre ajouté dans l'autre (${pertes.length} perte(s) sur ${retards} retard(s))`, pertes, 'C-008');
  await ctx.fermer();
}
