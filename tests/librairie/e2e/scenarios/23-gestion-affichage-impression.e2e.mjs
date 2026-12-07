// Phase 2. Affichage de la gestion aux onze tailles (écrans principaux, menu
// mobile, tiroir de commande) et impressions en PDF : bon de préparation,
// reçu de caisse, liste des commandes prêtes.

import { connecterGestion, capture } from '../outils/parcours.mjs';
import { connecterApi } from '../outils/gestion.mjs';
import { controlerAffichage, TAILLES, estMobile } from '../outils/controles.mjs';
import { pause } from '../outils/cdp.mjs';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const titre = 'Gestion : affichage aux onze tailles et impressions PDF';

const ECRANS = ['/', '/commandes', '/caisse', '/catalogue', '/catalogue/1', '/stock', '/stock/reception', '/clients', '/messages', '/compta', '/reglages', '/equipe', '/journal', '/compte'];

export default async function ({ navigateur, rapport: v, env }) {
  const { BASE, valeurSql, CAPTURES } = env;
  const { parSlug } = await env.catalogue();
  const comptes = env.identifiants();
  const adm = await connecterApi(comptes.administrateur);
  const cmd = await env.creerCommande({ lignes: [{ livre_id: parSlug['devenir-un-porteur-de-gloire'].id, quantite: 2 }, { livre_id: parSlug['developper-la-mentalite-de-conquete'].id, quantite: 1 }], note: 'Je passe dimanche.' });
  const idCmd = Number(valeurSql(`SELECT id FROM lib_commandes WHERE reference = '${cmd.reference}'`));
  const prete = await env.creerCommande({ lignes: [{ livre_id: parSlug['boost-5-oint-et-consacre'].id, quantite: 1 }] });
  const idPrete = Number(valeurSql(`SELECT id FROM lib_commandes WHERE reference = '${prete.reference}'`));
  const vp = (await adm.get('gestion', 'commandes/detail', { id: idPrete })).json.commande.version;
  await adm.post('gestion', 'commandes/preparer', { id: idPrete, version: vp, partielle: false, notifier: false });
  await adm.post('gestion', 'caisse/ouvrir', { fond_initial_cents: 10000 });

  const ctx = await navigateur.contexte();
  const page = await ctx.page({ largeur: 1440, hauteur: 900 });
  await connecterGestion(page, env, comptes.administrateur);

  const problemes = { debordement: [], cibles: [], coupes: [], masques: [], images: [], interdits: [], sansNom: [] };
  // Lien ou bouton visible sans nom accessible : ni aria-label, ni aria-labelledby, ni title, ni texte rendu, ni image
  // avec alt (un texte en display: none ne compte pas, une icône aria-hidden non plus).
  const SANS_NOM = "[...document.querySelectorAll('a[href], button')].filter((el) => { const r = el.getBoundingClientRect(); if (!r.width || !r.height || !el.checkVisibility() || el.closest('[inert], [aria-hidden=true]')) return false; if ((el.getAttribute('aria-label') || '').trim() || el.getAttribute('aria-labelledby') || (el.getAttribute('title') || '').trim()) return false; if (el.innerText.trim()) return false; return !el.querySelector('img[alt]:not([alt=\"\"]), svg[role=img] title'); }).map((el) => el.tagName.toLowerCase() + '.' + String(el.className).trim().split(/\\s+/).join('.') + (el.getAttribute('href') ? ' ' + el.getAttribute('href') : ''))";
  for (const [l, h] of TAILLES) {
    const mobile = estMobile(l, h);
    await page.taille(l, h, { mobile, echelle: mobile ? 2 : 1 });
    for (const chemin of ECRANS) {
      await page.aller(`${BASE}/librairie-gestion.html#${chemin}`);
      await page.attendreSans("!!document.querySelector('.g-contenu .g-page') && !document.querySelector('.g-contenu [aria-busy=true]')", { delai: 6000 });
      await pause(300);
      const r = await controlerAffichage(page, { mobile });
      const cle = `${chemin} ${l}x${h}`;
      if (r.debordement.deborde) problemes.debordement.push(`${cle} : ${r.debordement.scrollWidth}px ${r.debordement.coupables.slice(0, 2).join(' ; ')}`);
      if (r.cibles.length) problemes.cibles.push(`${cle} : ${r.cibles.slice(0, 10).join(' ; ')}`);
      if (r.coupes.length) problemes.coupes.push(`${cle} : ${r.coupes.slice(0, 3).join(' ; ')}`);
      if (r.masques.length) problemes.masques.push(`${cle} : ${r.masques.slice(0, 3).join(' ; ')}`);
      if (r.images.length) problemes.images.push(`${cle} : ${r.images.slice(0, 2).join(' ; ')}`);
      if (r.interdits.length) problemes.interdits.push(`${cle} : ${r.interdits.slice(0, 2).join(' ; ')}`);
      const sansNom = await page.eval(SANS_NOM);
      if (sansNom.length) problemes.sansNom.push(`${cle} : ${[...new Set(sansNom)].slice(0, 3).join(' ; ')}`);
      if ([320, 768, 1024, 812].includes(l) && ['/', '/commandes', '/caisse', '/catalogue/1'].includes(chemin)) await capture(page, `p2-taille${chemin.replace(/\//g, '-')}-${l}x${h}`);
    }
  }
  v.ok(problemes.debordement.length === 0, 'gestion : aucun défilement horizontal aux onze tailles', problemes.debordement.slice(0, 15));
  v.ok(problemes.cibles.length === 0, 'gestion : cibles tactiles de 44 px sur téléphone et tablette', problemes.cibles.slice(0, 60));
  v.ok(problemes.coupes.length === 0, 'gestion : aucun texte coupé', problemes.coupes.slice(0, 15));
  v.ok(problemes.masques.length === 0, 'gestion : aucun bouton recouvert', problemes.masques.slice(0, 15));
  v.ok(problemes.images.length === 0, 'gestion : images non déformées', problemes.images.slice(0, 10));
  v.ok(problemes.interdits.length === 0, 'gestion : aucun caractère interdit à l\'écran', problemes.interdits.slice(0, 10));
  v.ok(problemes.sansNom.length === 0, 'gestion : chaque lien et bouton visible a un nom accessible', problemes.sansNom.slice(0, 15), 'C-012');

  // Menu mobile et tiroir de commande sur téléphone.
  await page.taille(375, 812, { mobile: true, echelle: 2 });
  await page.aller(`${BASE}/librairie-gestion.html#/commandes`);
  await page.attendre("!!document.querySelector('.g-burger')");
  await page.cliquer('.g-burger');
  await page.attendre("document.querySelector('.g-burger').getAttribute('aria-expanded') === 'true'", { message: 'menu mobile ouvert' });
  await pause(400);
  const menu = await controlerAffichage(page, { mobile: true });
  v.ok(!menu.debordement.deborde && menu.cibles.length === 0, 'menu mobile : sans débordement ni petite cible', menu);
  await capture(page, 'p2-menu-mobile-375');
  const etatMenu = await page.eval("({ focusDansMenu: !!document.activeElement?.closest('.g-lateral'), contenuInerte: !!document.querySelector('.g-contenu')?.closest('[inert]'), focus: (document.activeElement?.textContent || '').trim().slice(0, 30) })");
  v.ok(etatMenu.focusDansMenu, 'menu mobile ouvert : le focus entre dans le menu', etatMenu);
  v.ok(etatMenu.contenuInerte, 'menu mobile ouvert : le contenu derrière est inerte (inert)', etatMenu);
  await page.touche('Escape');
  await pause(300);
  v.ok(await page.eval("document.querySelector('.g-burger').getAttribute('aria-expanded') === 'false'"), 'menu mobile : Échap le referme');
  v.ok(await page.eval("document.activeElement === document.querySelector('.g-burger')"), 'menu mobile : après Échap, le focus revient au bouton du menu');
  v.ok(await page.eval("!document.querySelector('.g-contenu')?.closest('[inert]') && !!document.querySelector('.g-lateral')?.closest('[inert]')"), 'menu mobile fermé : contenu utilisable, menu caché inerte');

  // Filtres repliés au téléphone, liste en cartes à 768 px, graphique à sa largeur.
  const filtres = await page.eval("({ bouton: !!document.querySelector('.g-filtres-bascule') && getComputedStyle(document.querySelector('.g-filtres-bascule')).display !== 'none', texte: document.querySelector('.g-filtres-bascule')?.textContent.trim(), replie: document.querySelector('.g-filtres-bascule')?.getAttribute('aria-expanded') === 'false' })");
  v.ok(filtres.bouton && filtres.replie && /^Filtres/.test(filtres.texte), 'commandes au téléphone : filtres repliés derrière « Filtres »', filtres);
  await page.taille(768, 1024, { mobile: true, echelle: 2 });
  await page.aller(`${BASE}/librairie-gestion.html#/commandes`);
  await page.attendre("document.querySelectorAll('.g-tableau tbody tr').length > 0", { message: 'liste des commandes à 768 px' });
  await pause(300);
  const cartes = await page.eval("({ entete: getComputedStyle(document.querySelector('.g-tableau thead') || document.body).display, ligne: getComputedStyle(document.querySelector('.g-tableau tbody tr')).display, defile: (() => { const c = document.querySelector('.g-tableau-conteneur'); return c.scrollWidth > c.clientWidth + 1; })() })");
  v.ok(cartes.entete === 'none' && cartes.ligne === 'grid' && !cartes.defile, 'commandes à 768 px : liste en cartes, sans défilement de côté', cartes);
  await capture(page, 'p2-commandes-cartes-768');
  for (const [l, h] of [[768, 1024], [1440, 900], [390, 844]]) {
    await page.taille(l, h, { mobile: l < 1000, echelle: l < 1000 ? 2 : 1 });
    await page.aller(`${BASE}/librairie-gestion.html#/`);
    await page.attendreSans("!!document.querySelector('.g-graph svg')", { delai: 6000 });
    await pause(400);
    const g = await page.eval("(() => { const d = document.querySelector('.g-graph-dessin') || document.querySelector('.g-graph'); const s = document.querySelector('.g-graph svg'); if (!d || !s) return null; const rd = d.getBoundingClientRect(), rs = s.getBoundingClientRect(); const vb = (s.getAttribute('viewBox') || '').split(/\\s+/).map(Number); return { conteneur: Math.round(rd.width), dessin: Math.round(rs.width), viewBox: vb[2] || null }; })()");
    v.ok(g && Math.abs(g.dessin - g.conteneur) <= 2 && (!g.viewBox || Math.abs(g.viewBox - g.dessin) <= 2), `tableau de bord à ${l} px : graphique dessiné à sa vraie largeur (pas étiré)`, g);
  }

  // Export refusé (plus de 50 000 lignes) : message sous les dates, pas de fichier d'erreur.
  await page.taille(1280, 800);
  await page.aller(`${BASE}/librairie-gestion.html#/compta`);
  await page.attendre("!!document.querySelector('.g-contenu .g-page')");
  await page.intercepterRequetes('r=export', () => ({ statut: 422, corps: JSON.stringify({ ok: false, message: 'Cet export dépasse 50 000 lignes. Choisissez une période plus courte.', erreurs: { au: 'Choisissez une période plus courte.' } }), entetes: { 'Content-Type': 'application/json' } }));
  // Depuis la revue du front de la gestion, les fichiers sont dans la section « Exports » de la
  // comptabilité (liens « Télécharger » qui demandent d'abord le fichier) : on ouvre la section, puis un lien.
  await page.eval("[...document.querySelectorAll('.g-contenu button, .g-contenu a')].find((x) => x.textContent.trim() === 'Exports')?.click()");
  await pause(400);
  const lanceExport = await page.eval("(() => { const b = [...document.querySelectorAll('.g-contenu a[download], .g-contenu button')].find((x) => /Télécharger|Exporter/i.test(x.textContent)); if (!b) return false; b.click(); return b.textContent.trim().slice(0, 40); })()");
  if (!lanceExport) v.note('compta : aucun bouton d\'export trouvé pour l\'essai du 422');
  else {
    await pause(400);
    await page.eval("document.querySelector('dialog.g-modale[open] button[type=submit]')?.click()");
    const affiche = await page.attendreSans("/50 000|période plus courte/.test(document.querySelector('dialog.g-modale[open]')?.innerText || document.querySelector('.g-contenu').innerText)", { delai: 5000 });
    v.ok(affiche, `export refusé en 422 : message affiché à l'écran (bouton « ${lanceExport} »)`);
    await capture(page, 'p2-export-422-1280');
  }
  await page.arreterInterceptions();
  await page.taille(375, 812, { mobile: true, echelle: 2 });
  await page.aller(`${BASE}/librairie-gestion.html#/commandes?commande=${idCmd}`);
  await page.attendre("!!document.querySelector('dialog.g-tiroir[open] .g-tiroir-actions')", { message: 'tiroir sur téléphone' });
  await pause(500);
  const tiroir = await controlerAffichage(page, { mobile: true });
  v.ok(!tiroir.debordement.deborde && tiroir.cibles.length === 0 && tiroir.coupes.length === 0, 'tiroir de commande à 375 px : sans débordement, petite cible ni texte coupé', tiroir);
  await capture(page, 'p2-tiroir-commande-375', { pleinePage: true });

  // Impressions en PDF.
  await page.taille(1280, 800);
  async function imprimerPdf(nom, declencher, controle) {
    // Contenu relevé au moment de print() : la zone est vidée 1,5 s après (navigateurs sans afterprint).
    await page.eval("window.print = () => { window.__impressions = (window.__impressions || 0) + 1; window.__contenuImpression = document.getElementById('g-impression')?.innerText || ''; }; window.__impressions = 0; window.__contenuImpression = '';");
    await declencher();
    const lance = await page.attendreSans('window.__impressions > 0', { delai: 8000 });
    v.ok(lance, `${nom} : impression lancée`);
    if (!lance) return;
    const contenu = await page.eval("window.__contenuImpression || document.getElementById('g-impression')?.innerText || ''");
    v.ok(controle(contenu), `${nom} : contenu attendu dans la zone d'impression`, contenu.slice(0, 300));
    v.ok(!/tax/i.test(contenu), `${nom} : aucune mention de taxe`);
    const { data } = await page.envoyer('Page.printToPDF', { printBackground: true, preferCSSPageSize: true });
    const pdf = Buffer.from(data, 'base64');
    writeFileSync(join(CAPTURES, `p2-impression-${nom.replace(/\W+/g, '-')}.pdf`), pdf);
    const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
    v.ok(pdf.length > 1000 && pages >= 1, `${nom} : PDF produit (${pages} page(s), ${Math.round(pdf.length / 1024)} ko)`);
    await page.envoyer('Emulation.setEmulatedMedia', { media: 'print' });
    await capture(page, `p2-impression-${nom.replace(/\W+/g, '-')}`, { pleinePage: true });
    await page.envoyer('Emulation.setEmulatedMedia', { media: '' });
  }

  await page.aller(`${BASE}/librairie-gestion.html#/commandes?commande=${idCmd}`);
  await page.attendre("!!document.querySelector('dialog.g-tiroir[open] .g-tiroir-actions')");
  await imprimerPdf('bon de préparation', async () => {
    await page.eval("[...document.querySelectorAll('dialog.g-tiroir[open] button')].find((b) => /imprimer|bon de préparation/i.test(b.textContent + (b.getAttribute('aria-label') || '') + (b.title || '')))?.click()");
  }, (t) => t.includes(cmd.reference) && /Bon de préparation/.test(t) && /porteur de Gloire/i.test(t));

  await page.aller(`${BASE}/librairie-gestion.html#/commandes`);
  await page.attendre("!!document.querySelector('.g-contenu .g-page')");
  await imprimerPdf('liste des commandes prêtes', async () => {
    await page.eval("[...document.querySelectorAll('.g-contenu button, .g-contenu a')].find((b) => /prêtes|liste papier/i.test(b.textContent + (b.title || '')) && /imprim|liste/i.test(b.textContent + (b.title || '')))?.click()");
    await pause(500);
    await page.eval("document.querySelector('[role=menu]:not([hidden]) [role=menuitem]') && [...document.querySelectorAll('[role=menu]:not([hidden]) [role=menuitem]')].find((b) => /prêtes/i.test(b.textContent))?.click()");
  }, (t) => t.includes(prete.reference));

  await page.aller(`${BASE}/librairie-gestion.html#/caisse`);
  await page.attendre("!!document.querySelector('.g-tuile')", { message: 'caisse ouverte' });
  // Livre vendu : « Devenir un porteur de Gloire » (16 en stock au départ ; Boost 5 est épuisé à ce stade, tuile inactive).
  const tuile = await page.eval("(() => { const t = [...document.querySelectorAll('.g-tuile')].find((x) => /porteur de Gloire/i.test(x.textContent) && !x.disabled && x.getAttribute('aria-disabled') !== 'true'); if (t) t.click(); return !!t; })()");
  v.ok(tuile, 'caisse : tuile « Devenir un porteur de Gloire » disponible');
  await pause(300);
  await page.eval("document.querySelector('[data-cle=mode-carte]')?.click()");
  await pause(200);
  await page.eval("[...document.querySelectorAll('.g-caisse-ticket button')].find((b) => /^Encaisser/.test(b.textContent.trim()))?.click()");
  await page.attendre("[...document.querySelectorAll('dialog.g-modale[open] button')].some((b) => /Imprimer le reçu/.test(b.textContent))", { message: 'vente terminée' });
  await imprimerPdf('reçu de caisse', async () => {
    await page.eval("[...document.querySelectorAll('dialog.g-modale[open] button')].find((b) => /Imprimer le reçu/.test(b.textContent)).click()");
  }, (t) => /Reçu/.test(t) && /porteur de Gloire/i.test(t) && /pas un reçu pour fins d'impôt/.test(t));
  await ctx.fermer();
}
