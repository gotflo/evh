// Injection : charges XSS dans tous les champs texte (public et équipe),
// vérifiées comme du texte sur toutes les pages des deux côtés, dans le HTML
// des courriels (Mailpit) ; injection de formules dans les exports CSV ;
// paramètres d'adresse et fragments piégés.

import { connecterGestion, ouvrirVitrine, ouvrirFiche } from '../outils/parcours.mjs';
import { connecterApi } from '../outils/gestion.mjs';
import { pause } from '../outils/cdp.mjs';

export const titre = 'Injection XSS et formules CSV, des deux côtés et dans les courriels';

const P = {
  img: '<img src=x onerror="window.__xss=(window.__xss||0)+1">',
  svg: '"><svg/onload=window.__xss=1>',
  script: '<script>window.__xss=1</script>',
  lien: 'javascript:window.__xss=1',
  formule: '=HYPERLINK("http://exemple.test/x","clic")',
};
const FORMULES = ['=1+1', '+1+1', '-1+1', '@SUM(1)'];

export default async function ({ navigateur, rapport: v, env }) {
  const { BASE, valeurSql } = env;
  const { parSlug } = await env.catalogue();
  const comptes = env.identifiants();
  const adm = await connecterApi(comptes.administrateur);
  const refus = [];

  /* ---------- Champs du public ---------- */
  const courrielX = `xss.${Date.now()}@exemple.test`;
  let cmd;
  try {
    cmd = await env.creerCommande({ lignes: [{ livre_id: parSlug['boost-5-oint-et-consacre'].id, quantite: 1 }], client: { prenom: P.img, nom: P.svg, courriel: courrielX }, note: `${P.script} ${P.formule}` });
    v.note('commande avec balises dans le prénom et le nom : acceptée (les noms ne sont pas encore limités aux lettres)');
  } catch (e) {
    refus.push(`noms : ${e.message.slice(0, 120)}`);
    v.note('noms avec balises refusés (décision du 5 décembre livrée) : charge reportée dans la note');
    cmd = await env.creerCommande({ lignes: [{ livre_id: parSlug['boost-5-oint-et-consacre'].id, quantite: 1 }], client: { prenom: 'Marie', nom: 'Tremblay', courriel: courrielX }, note: `${P.img} ${P.script} ${P.formule}` });
  }
  const idCmd = Number(valeurSql(`SELECT id FROM lib_commandes WHERE reference = '${cmd.reference}'`));
  const msgClient = await new env.Client().post('public', 'suivi/message', { reference: cmd.reference, jeton: cmd.jeton, texte: `${P.img} ${P.formule}` });
  v.egal(msgClient.statut, 201, 'message du client avec balises accepté comme texte');
  const alerte = await new env.Client().post('public', 'alerte', { livre_id: parSlug['manifeste-la-bonte-comme-dieu'].id, courriel: `xss.alerte.${Date.now()}@exemple.test`, prenom: P.img, site_web: '' });
  v.note(`alerte avec un prénom à balises : ${alerte.statut}`);

  // Profil de Mes commandes.
  const cli = new env.Client();
  const debut = Date.now();
  await cli.post('client', 'code', { courriel: courrielX });
  const code = env.codeDans(await env.attendreCourriel(courrielX, { apres: debut, sujet: /code|connexion/i }));
  await cli.post('client', 'connexion', { courriel: courrielX, code });
  const profil = await cli.post('client', 'profil', { prenom: P.svg, nom: P.img, telephone: '418 555-0100' });
  v.note(`profil avec balises : ${profil.statut}`);

  /* ---------- Champs de l'équipe ---------- */
  const auteur = await adm.post('gestion', 'auteurs/enregistrer', { nom: `Auteur ${P.img}`, bio: P.script });
  const categorie = await adm.post('gestion', 'categories/enregistrer', { nom: `Cat ${P.svg}`, description: P.img });
  const fournisseur = await adm.post('gestion', 'fournisseurs/enregistrer', { nom: `Fourn ${P.img}`, contact: P.svg, courriel: 'f@exemple.test', telephone: '418 555-0101', note: `${P.script} ${P.formule}` });
  v.ok(auteur.statut === 200 && categorie.statut === 200 && fournisseur.statut === 200, 'auteur, catégorie et fournisseur avec balises enregistrés comme texte', [auteur.statut, categorie.statut, fournisseur.statut, auteur.json?.erreurs, categorie.json?.erreurs, fournisseur.json?.erreurs]);
  const modele = (await adm.get('gestion', 'livres/detail', { id: parSlug['le-fruit-d-une-vie-ordonnee'].id })).json.livre;
  const livre = await adm.post('gestion', 'livres/enregistrer', {
    titre: `Livre ${P.img}`, sous_titre: P.svg, auteur_id: auteur.json?.auteur?.id ?? modele.auteur_id, categorie_id: categorie.json?.categorie?.id ?? modele.categorie_id,
    collection: P.svg, tome: null, editeur: P.img, isbn: null, pages: 100, langue: 'fr', format: 'Broché', date_sortie: null,
    description: `${P.script}\n${P.img}\n[lien](${P.lien})`, prix_cents: 1000, prix_barre_cents: null, cout_moyen_cents: 400,
    seuil_alerte: 1, suivi_stock: true, precommande_ouverte: true, limite_par_commande: null, statut: 'publie', vedette: false,
  });
  v.ok([200, 201].includes(livre.statut), 'livre créé avec balises dans le titre, la description et l\'éditeur', livre.json?.erreurs ?? livre.json?.message);
  const idLivre = livre.json?.livre?.id;
  const slug = livre.json?.livre?.slug;
  v.ok(!slug || /^[a-z0-9-]+$/.test(slug), `slug du livre nettoyé (${slug})`);
  await adm.post('gestion', 'commandes/note', { id: idCmd, note_interne: `${P.img} ${P.formule}` });
  const msgEquipe = await adm.post('gestion', 'commandes/message', { id: idCmd, texte: `Équipe ${P.img} ${P.lien}`, notifier: true });
  v.egal(msgEquipe.statut, 201, 'message de l\'équipe avec balises envoyé');
  const idClient = Number(valeurSql(`SELECT client_id FROM lib_commandes WHERE id = ${idCmd}`));
  await adm.post('gestion', 'clients/note', { id: idClient, note_interne: P.img });
  const invite = await adm.post('gestion', 'equipe/inviter', { nom: `Nom ${P.img}`.slice(0, 60), courriel: `xss.equipe.${Date.now()}@librairie.test`, role: 'vendeur' });
  v.note(`invitation d'un membre au nom à balises : ${invite.statut}`);
  const fd = new FormData();
  for (const [k, val] of Object.entries({ cle_idempotence: env.uuid(), date: env.aujourdhui(), categorie: 'autre', libelle: P.formule, montant_cents: '1234', mode: 'interac', reference: '+1+1' })) fd.append(k, val);
  const dep = await adm.appeler('gestion', 'compta/depenses/enregistrer', { methode: 'POST', brut: fd, entetes: { 'Content-Type': null } });
  v.egal(dep.statut, 201, 'dépense avec une formule dans le libellé enregistrée', dep.json?.erreurs ?? dep.json?.message);
  await adm.post('gestion', 'caisse/ouvrir', { fond_initial_cents: 0 });
  const vente = await adm.post('gestion', 'caisse/vente', { cle_idempotence: env.uuid(), lignes: [{ livre_id: parSlug['boost-5-oint-et-consacre'].id, quantite: 1 }], rabais_cents: 0, paiements: [{ mode: 'carte', montant_cents: 1500 }], client: { prenom: 'Luc', nom: '@SUM(1)', courriel: `xss.caisse.${Date.now()}@exemple.test`, telephone: '418 555-0102' }, envoyer_recu: true });
  v.note(`vente à la caisse avec un nom « @SUM(1) » : ${vente.statut}`);
  await adm.post('gestion', 'reglages/enregistrer', { message: `Pause ${P.img}` });

  /* ---------- Pages publiques ---------- */
  const ctx = await navigateur.contexte();
  const page = await ctx.page({ largeur: 1280, hauteur: 800 });
  const verifier = async (nom, attendu) => {
    await pause(800);
    const xss = await page.eval('window.__xss || 0');
    const balises = await page.eval("document.querySelectorAll('img[src=x], svg[onload], script:not([src]):not([type]), a[href^=javascript], [onerror], [onload]').length");
    v.ok(xss === 0 && balises === 0, `${nom} : aucune balise injectée exécutée ni insérée`, { xss, balises });
    if (attendu) v.ok(await page.eval(`document.body.innerText.includes(${JSON.stringify(attendu)})`), `${nom} : la charge apparaît comme du texte`);
  };
  await ouvrirVitrine(page);
  await verifier('vitrine', 'Livre <img');
  if (slug) {
    await ouvrirFiche(page, slug);
    await verifier('fiche du livre piégé', '<script>');
    const head = await (await fetch(`${BASE}/librairie/${slug}`)).text();
    v.ok(!/<img src=x onerror/.test(head), 'page livre servie par PHP : titre échappé dans le HTML (title, og:title, JSON-LD)');
    v.ok(!/<\/script><script>/i.test(head), 'page livre : JSON-LD sans fermeture de script injectée');
  }
  await page.aller(BASE + cmd.suivi);
  await page.attendre("!!document.querySelector('.lib-cmd-reference')");
  await verifier('suivi', '<img src=x');
  await page.aller(`${BASE}/librairie-commandes.html`);
  await page.attendre("!document.querySelector('[data-lib=connexion]').hidden || !document.querySelector('[data-lib=espace]').hidden");
  for (const [nom, url] of [
    ['recherche piégée', `/librairie.html?q=${encodeURIComponent(P.img)}`],
    ['filtres piégés', `/librairie.html?categorie=${encodeURIComponent(P.svg)}&tri=${encodeURIComponent(P.script)}`],
    ['suivi au fragment piégé', `/librairie-suivi.html#ref=${encodeURIComponent(P.img)}&t=${encodeURIComponent(P.svg)}`],
    ['désinscription au jeton piégé', `/librairie.html#alerte-retirer=${encodeURIComponent(P.img)}`],
    ['fiche au slug piégé', `/librairie/${encodeURIComponent('<img src=x>')}`],
  ]) {
    await page.aller(BASE + '/index.html');
    await page.aller(BASE + url);
    await verifier(nom);
  }
  await page.aller(`${BASE}/librairie.html`);
  await page.attendre("!document.querySelector('[data-lib=fermee]')?.hidden || true");
  await verifier('vitrine avec le message de boutique piégé');

  /* ---------- Gestion ---------- */
  await connecterGestion(page, env, comptes.administrateur);
  for (const [nom, chemin, attendu] of [
    ['gestion : commandes', '#/commandes', null],
    ['gestion : tiroir de la commande', `#/commandes?commande=${idCmd}`, '<img src=x'],
    ['gestion : messages', '#/messages', null],
    ['gestion : clients', '#/clients', null],
    ['gestion : fiche client', `#/clients?client=${idClient}`, null],
    ['gestion : catalogue', '#/catalogue', 'Livre <img'],
    ['gestion : fiche du livre', `#/catalogue/${idLivre}`, null],
    ['gestion : auteurs et catégories', '#/referentiels', 'Auteur <img'],
    ['gestion : stock', '#/stock', null],
    ['gestion : réception', '#/stock/reception', null],
    ['gestion : comptabilité', '#/compta', null],
    ['gestion : équipe', '#/equipe', null],
    ['gestion : journal', '#/journal', null],
    ['gestion : tableau de bord', '#/', null],
    ['gestion : caisse', '#/caisse', null],
    ['gestion : listes d\'attente', '#/attente', null],
    ['gestion : réglages', '#/reglages', null],
  ]) {
    await page.aller(`${BASE}/librairie-gestion.html${chemin}`);
    await page.attendreSans("!!document.querySelector('.g-contenu') && !document.querySelector('.g-contenu [aria-busy=true]')", { delai: 6000 });
    await pause(700);
    await verifier(nom, attendu);
  }
  const erreursG = page.erreurs({ ignorer: [/status of 40\d/, /favicon/] });
  v.ok(erreursG.length === 0, 'gestion avec données piégées : console sans erreur', erreursG.slice(0, 5));
  await ctx.fermer();
  await adm.post('gestion', 'reglages/enregistrer', { message: null });

  /* ---------- Courriels ---------- */
  const tous = await env.courriels();
  const bruts = [];
  for (const m of tous) {
    const complet = await env.courriel(m.ID);
    if (/<img src=x|<svg\/onload|<script>window/i.test(complet.HTML || '')) bruts.push(`${complet.Subject} (${m.To?.[0]?.Address})`);
    if (/<img src=x|<script>/i.test(complet.Subject)) bruts.push(`sujet : ${complet.Subject}`);
  }
  v.ok(tous.length >= 4, `${tous.length} courriels examinés`);
  v.ok(bruts.length === 0, 'courriels : aucune balise injectée dans le HTML ni le sujet', bruts);

  /* ---------- Exports CSV ---------- */
  const du = '2026-01-01';
  const au = env.aujourdhui(1);
  for (const type of ['ventes', 'lignes', 'paiements', 'depenses', 'stock', 'commandes', 'clients']) {
    const r = await adm.get('gestion', 'export', { type, du, au });
    v.ok(r.statut === 200 && /text\/csv/.test(r.entetes.get('content-type') || ''), `export ${type} : CSV servi`, r.statut);
    if (r.statut !== 200) continue;
    v.ok(/attachment; filename="librairie-[a-z]+-\d{4}-\d{2}-\d{2}[^"]*\.csv"/.test(r.entetes.get('content-disposition') || ''), `export ${type} : téléchargement nommé`, r.entetes.get('content-disposition'));
    const texte = r.texte.replace(/^﻿/, '');
    const sep = (texte.split('\n')[0].match(/;/g) || []).length >= (texte.split('\n')[0].match(/,/g) || []).length ? ';' : ',';
    const cellules = cellulesCsv(texte, sep);
    const dangereuses = cellules.filter((c) => /^[=+\-@\t\r]/.test(c) && !/^-?\d+([.,]\d+)?$/.test(c.trim()));
    v.ok(dangereuses.length === 0, `export ${type} : aucune cellule qui commence par = + - @ (formule)`, dangereuses.slice(0, 5));
    v.ok(!/tax/i.test(texte.split('\n')[0]), `export ${type} : aucune colonne de taxes`);
  }
  if (refus.length) v.note(`refus : ${refus.join(' ; ')}`);
}

/** Découpe un CSV (guillemets doublés) en cellules. */
function cellulesCsv(texte, sep) {
  const cellules = [];
  let cellule = '';
  let guillemets = false;
  for (let i = 0; i < texte.length; i += 1) {
    const ch = texte[i];
    if (guillemets) {
      if (ch === '"' && texte[i + 1] === '"') { cellule += '"'; i += 1; } else if (ch === '"') guillemets = false; else cellule += ch;
    } else if (ch === '"') guillemets = true;
    else if (ch === sep || ch === '\n') { cellules.push(cellule.replace(/\r$/, '')); cellule = ''; } else cellule += ch;
  }
  if (cellule) cellules.push(cellule);
  return cellules;
}
