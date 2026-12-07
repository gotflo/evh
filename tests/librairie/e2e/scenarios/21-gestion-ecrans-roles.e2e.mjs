// Phase 2. La gestion rôle par rôle dans le navigateur : menu limité aux
// permissions, chaque écran ouvert (permis : il s'affiche sans erreur ;
// interdit : « Cet écran est réservé »), boutons sensibles masqués selon le
// rôle, affichage contrôlé à 1440 x 900, captures de chaque écran.

import { connecterGestion, capture } from '../outils/parcours.mjs';
import { tableDesRoutes, roleAutorise } from '../outils/gestion.mjs';
import { controlerAffichage } from '../outils/controles.mjs';
import { pause } from '../outils/cdp.mjs';

export const titre = 'Gestion : écrans et boutons selon le rôle (navigateur)';

const ECRANS = [
  ['/', 'Tableau de bord', ['tableau.voir']],
  ['/commandes', 'Commandes', ['commandes.voir']],
  ['/commandes/nouvelle', 'Nouvelle commande', ['commandes.gerer']],
  ['/caisse', 'Caisse', ['caisse.utiliser']],
  ['/catalogue', 'Catalogue', ['catalogue.voir']],
  ['/catalogue/nouveau', 'Fiche du livre', ['catalogue.voir']],
  ['/referentiels', 'Auteurs et catégories', ['catalogue.voir']],
  ['/stock', 'Stock', ['catalogue.voir']],
  ['/stock/reception', 'Recevoir des livres', ['stock.gerer']],
  ['/stock/inventaire', 'Compter le stock', ['stock.gerer']],
  ['/clients', 'Clients', ['clients.voir']],
  ['/messages', 'Messages', ['commandes.voir']],
  ['/attente', "Listes d'attente", ['alertes.gerer']],
  ['/compta', 'Comptabilité', ['compta.voir']],
  ['/reglages', 'Réglages', ['reglages.gerer']],
  ['/equipe', 'Équipe', ['equipe.gerer']],
  ['/journal', "Journal d'activité", ['journal.voir']],
  ['/compte', 'Mon compte', null],
];

const MENU = [
  ['/', ['tableau.voir']], ['/commandes', ['commandes.voir']], ['/caisse', ['caisse.utiliser']], ['/messages', ['commandes.voir']],
  ['/catalogue', ['catalogue.voir']], ['/stock', ['catalogue.voir']], ['/attente', ['alertes.gerer']], ['/referentiels', ['catalogue.voir']],
  ['/clients', ['clients.voir']], ['/compta', ['compta.voir']], ['/reglages', ['reglages.gerer']], ['/equipe', ['equipe.gerer']], ['/journal', ['journal.voir']],
];

export default async function ({ navigateur, rapport: v, env }) {
  const { BASE, valeurSql } = env;
  const { matrice } = tableDesRoutes();
  const comptes = env.identifiants();
  const { parSlug } = await env.catalogue();
  // Une commande payée (pour Rembourser) et une commande reçue (pour Marquer prête).
  const payee = await env.creerCommande({ lignes: [{ livre_id: parSlug['boost-5-oint-et-consacre'].id, quantite: 1 }] });
  const idPayee = Number(valeurSql(`SELECT id FROM lib_commandes WHERE reference = '${payee.reference}'`));
  const { connecterApi } = await import('../outils/gestion.mjs');
  const adm = await connecterApi(comptes.administrateur);
  const p = await adm.post('gestion', 'commandes/paiement', { cle_idempotence: env.uuid(), commande_id: idPayee, type: 'encaissement', mode: 'carte', montant_cents: 1500, recu_courriel: false });
  v.egal(p.statut, 200, 'préparation : commande payée par carte', p.json?.message);

  // Connexion réelle en deux étapes dans le navigateur, sans contournement.
  const essai = await navigateur.contexte();
  const pageEssai = await essai.page({ largeur: 1280, hauteur: 800 });
  await v.essai('connexion à la gestion dans le navigateur : mot de passe puis code reçu par courriel', () => connecterGestion(pageEssai, env, comptes.comptable, { contourner: false }), 'C-005');
  await essai.fermer();

  for (const role of ['administrateur', 'gestionnaire', 'vendeur', 'comptable']) {
    const ctx = await navigateur.contexte();
    const page = await ctx.page({ largeur: 1440, hauteur: 900 });
    await connecterGestion(page, env, comptes[role]);
    await page.attendre("!!document.querySelector('.g-coquille')", { message: `coquille (${role})` });

    // Menu.
    const liens = await page.eval("[...document.querySelectorAll('.g-nav a.g-nav-lien[data-chemin]')].map((a) => a.dataset.chemin).filter((c) => c !== '/compte')");
    const attendus = MENU.filter(([, perm]) => roleAutorise(matrice, role, perm)).map(([c]) => c);
    v.egal(JSON.stringify([...liens].sort()), JSON.stringify([...attendus].sort()), `${role} : menu limité à ses permissions`);
    v.ok(await page.eval(`document.querySelector('.g-nav-role')?.textContent.trim().toLowerCase() === '${role}'`), `${role} : rôle affiché dans le menu`);

    // Chaque écran.
    const pannes = [];
    const affichage = [];
    for (const [chemin, titreEcran, perm] of ECRANS) {
      page.oublier();
      await page.aller(`${BASE}/librairie-gestion.html#${chemin}`);
      await page.attendreSans("!!document.querySelector('.g-contenu .g-page, .g-contenu .g-vide, .g-contenu > *')", { delai: 6000 });
      await page.attendreSans("!document.querySelector('.g-contenu [aria-busy=true], .g-contenu .g-squelette')", { delai: 6000 });
      await pause(400);
      const texte = await page.eval("document.querySelector('.g-contenu')?.innerText || ''");
      const permis = perm === null || roleAutorise(matrice, role, perm);
      const reserve = /Cet écran est réservé/.test(texte);
      if (permis && reserve) pannes.push(`${chemin} : réservé alors que permis`);
      if (!permis && !reserve) pannes.push(`${chemin} : affiché alors qu'interdit`);
      if (/n'a pas pu s'afficher|problème technique/i.test(texte)) pannes.push(`${chemin} : erreur affichée (${texte.slice(0, 80)})`);
      const erreurs = page.erreurs({ ignorer: [/favicon/] });
      if (erreurs.length) pannes.push(`${chemin} : console ${erreurs.slice(0, 2).join(' | ')}`);
      if (permis) {
        const titreDoc = await page.eval('document.title');
        if (!titreDoc.includes(titreEcran)) pannes.push(`${chemin} : titre d'onglet « ${titreDoc} »`);
        const r = await controlerAffichage(page);
        if (r.debordement.deborde || r.coupes.length || r.masques.length || r.images.length || r.interdits.length) {
          affichage.push(`${chemin} : ${JSON.stringify({ d: r.debordement.coupables.slice(0, 2), c: r.coupes.slice(0, 2), m: r.masques.slice(0, 2), i: r.images.slice(0, 1), x: r.interdits.slice(0, 2) })}`);
        }
        if (role === 'administrateur' || ['/', '/commandes', '/caisse'].includes(chemin)) await capture(page, `p2-ecran-${role}${chemin.replace(/\//g, '-') || '-tableau'}-1440`, { pleinePage: true });
      }
    }
    v.ok(pannes.length === 0, `${role} : chaque écran s'ouvre ou se refuse comme prévu, sans erreur`, pannes);
    v.ok(affichage.length === 0, `${role} : écrans sans débordement, texte coupé, recouvrement ni caractère interdit à 1440 px`, affichage);

    // Boutons sensibles selon le rôle.
    await page.aller(`${BASE}/librairie-gestion.html#/`);
    await page.attendreSans("!!document.querySelector('.g-contenu .g-page')", { delai: 6000 });
    await pause(500);
    const raccourcis = await page.eval("document.querySelector('.g-contenu').innerText");
    // Depuis la revue du front de la gestion (6 décembre), le raccourci s'appelle « Caisse »
    // (en tête de page et dans la barre du haut) ; le menu latéral n'est pas compté.
    const raccourciCaisse = await page.eval("[...document.querySelectorAll('a, button')].filter((x) => !x.closest('.g-nav, .g-lateral') && x.checkVisibility()).some((x) => /^(Ouvrir la caisse|Caisse)$/.test(x.textContent.trim()))");
    v.egal(raccourciCaisse, roleAutorise(matrice, role, ['caisse.utiliser']), `${role} : raccourci « Caisse » selon la permission`);
    v.egal(/Recevoir des livres/.test(raccourcis), roleAutorise(matrice, role, ['stock.gerer']), `${role} : raccourci « Recevoir des livres » selon la permission`);
    if (!roleAutorise(matrice, role, ['compta.voir'])) {
      v.ok(!/Valeur du stock\s*\n?\s*\d/.test(raccourcis), `${role} : montants financiers du tableau masqués`);
    }

    await page.aller(`${BASE}/librairie-gestion.html#/commandes?commande=${idPayee}`);
    await page.attendreSans("!!document.querySelector('dialog.g-tiroir[open] .g-tiroir-actions')", { delai: 6000 });
    await pause(600);
    const actions = await page.eval("document.querySelector('dialog.g-tiroir[open]')?.innerText || ''");
    // Menu « Plus d'actions » : un <details class="g-plus"> dont on clique le résumé, comme un utilisateur.
    const menuPlus = await page.eval("(() => { const s = document.querySelector('dialog.g-tiroir[open] .g-tiroir-actions details.g-plus > summary'); if (s) { s.click(); return true; } const b = [...document.querySelectorAll('dialog.g-tiroir[open] .g-tiroir-actions button')].find((x) => /Plus|Autres/i.test(x.textContent + (x.getAttribute('aria-label') || ''))); if (b) b.click(); return !!b; })()");
    await pause(300);
    const toutesActions = actions + (menuPlus ? await page.eval("[...document.querySelectorAll('dialog.g-tiroir[open] details.g-plus[open] .g-plus-menu, [role=menu]:not([hidden]), .g-menu-plus:not([hidden])')].map((m) => m.innerText).join(' ')") : '');
    v.egal(/Marquer prête/.test(toutesActions), roleAutorise(matrice, role, ['commandes.gerer']), `${role} : « Marquer prête » selon commandes.gerer`);
    v.egal(/Rembourser/.test(toutesActions), roleAutorise(matrice, role, ['paiements.rembourser']), `${role} : « Rembourser » selon paiements.rembourser`);
    v.egal(/Annuler la commande/.test(toutesActions), roleAutorise(matrice, role, ['commandes.gerer']), `${role} : « Annuler la commande » selon commandes.gerer`);
    v.egal(/Écrire au client/.test(actions), roleAutorise(matrice, role, ['commandes.gerer']), `${role} : formulaire de message selon commandes.gerer`);
    v.egal(/Note interne/.test(actions) && /Enregistrer la note/.test(actions), roleAutorise(matrice, role, ['commandes.gerer']), `${role} : note interne modifiable selon commandes.gerer`);
    await page.touche('Escape');

    if (roleAutorise(matrice, role, ['catalogue.voir'])) {
      await page.aller(`${BASE}/librairie-gestion.html#/catalogue`);
      await page.attendreSans("!!document.querySelector('.g-contenu .g-page')", { delai: 6000 });
      await pause(500);
      const cat = await page.eval("document.querySelector('.g-contenu').innerText");
      v.egal(/Nouveau livre|Ajouter un livre/.test(cat), roleAutorise(matrice, role, ['catalogue.gerer']), `${role} : bouton de création de livre selon catalogue.gerer`);
      v.egal(/Importer/.test(cat), roleAutorise(matrice, role, ['catalogue.gerer']), `${role} : import CSV selon catalogue.gerer`);
    }
    if (roleAutorise(matrice, role, ['compta.voir'])) {
      await page.aller(`${BASE}/librairie-gestion.html#/compta?onglet=depenses`);
      await page.attendreSans("!!document.querySelector('.g-contenu .g-page')", { delai: 6000 });
      await page.eval("[...document.querySelectorAll('.g-contenu [role=tab], .g-contenu .g-onglet')].find((o) => /Dépenses/.test(o.textContent))?.click()");
      await pause(800);
      const compta = await page.eval("document.querySelector('.g-contenu').innerText");
      v.egal(/Nouvelle dépense/.test(compta), roleAutorise(matrice, role, ['compta.gerer']), `${role} : « Nouvelle dépense » selon compta.gerer`);
      v.egal(/Exporter \(CSV\)/.test(compta), roleAutorise(matrice, role, ['exports']), `${role} : export CSV selon la permission exports`);
    }
    await ctx.fermer();
  }
}
