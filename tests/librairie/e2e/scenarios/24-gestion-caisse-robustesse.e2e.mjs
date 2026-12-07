// Phase 2. Caisse complète sur tablette et téléphone, coupure réseau pendant
// une vente puis « Réessayer » (jamais de doublon), réponse perdue, double clic
// sur les boutons d'action du tiroir de commande et de la caisse.

import { connecterGestion, capture } from '../outils/parcours.mjs';
import { connecterApi } from '../outils/gestion.mjs';
import { controlerAffichage } from '../outils/controles.mjs';
import { pause } from '../outils/cdp.mjs';

export const titre = 'Gestion : caisse sur tablette et téléphone, coupure réseau, double clic';

export default async function ({ navigateur, rapport: v, env }) {
  const { BASE, valeurSql } = env;
  const { parSlug } = await env.catalogue();
  const comptes = env.identifiants();
  const ventes = () => Number(valeurSql("SELECT COUNT(*) FROM lib_commandes WHERE canal = 'comptoir'"));
  const ctx = await navigateur.contexte();
  const page = await ctx.page({ largeur: 768, hauteur: 1024, mobile: true, echelle: 2 });
  await connecterGestion(page, env, comptes.vendeur);

  /* ---------- Ouverture de la caisse (tablette) ---------- */
  await page.aller(`${BASE}/librairie-gestion.html#/caisse`);
  await page.attendre("!!document.querySelector('input[name=fond]') || !!document.querySelector('.g-tuile')", { message: 'écran de caisse' });
  if (await page.eval("!!document.querySelector('input[name=fond]')")) {
    await page.saisir('input[name=fond]', '100');
    await capture(page, 'p2-caisse-ouverture-768');
    await page.cliquer('form button[type=submit]');
  }
  await page.attendre("document.querySelectorAll('.g-tuile').length > 0", { message: 'tuiles des livres' });
  v.ok(true, 'caisse ouverte par un vendeur sur tablette');
  const r = await controlerAffichage(page, { mobile: true });
  v.ok(!r.debordement.deborde && r.cibles.length === 0 && r.coupes.length === 0, 'caisse sur tablette : sans débordement, petite cible ni texte coupé', r);
  await capture(page, 'p2-caisse-768', { pleinePage: true });

  async function ajouter(titre) {
    await page.eval(`[...document.querySelectorAll('.g-tuile')].find((t) => ${JSON.stringify(titre)}.split('|').some((x) => t.textContent.toLowerCase().includes(x.toLowerCase())))?.click()`);
    await pause(250);
  }
  const boutonEncaisser = "[...document.querySelectorAll('.g-caisse-ticket button')].find((b) => /^(Encaisser|Réessayer)/.test(b.textContent.trim()))";

  // Vente simple en comptant avec monnaie.
  let avant = ventes();
  await ajouter('Oint et consacr');
  await ajouter('Fruit');
  await page.eval("document.querySelector('[data-cle=mode-comptant]')?.click()");
  await pause(200);
  await page.saisir("input[id$='-recu']", '40');
  await pause(200);
  const texteTicket = await page.eval("document.querySelector('.g-caisse-ticket').innerText");
  v.ok(/Monnaie|rendre/i.test(texteTicket), 'caisse : monnaie à rendre affichée', texteTicket.slice(0, 300));
  await page.doubleClic('.g-caisse-ticket button.g-btn-or');
  await page.attendre("[...document.querySelectorAll('dialog.g-modale[open] button')].some((b) => /Nouvelle vente/.test(b.textContent))", { message: 'vente terminée' });
  v.egal(ventes(), avant + 1, 'caisse : double clic sur « Encaisser » = une seule vente');
  const monnaie = await page.eval("document.querySelector('dialog.g-modale[open]').innerText");
  v.ok(/10,00/.test(monnaie), 'caisse : monnaie de 10,00 $ annoncée (40 $ pour 30 $)', monnaie.slice(0, 200));
  await capture(page, 'p2-caisse-vente-terminee-768');
  await page.eval("[...document.querySelectorAll('dialog.g-modale[open] button')].find((b) => /Nouvelle vente/.test(b.textContent)).click()");
  await pause(400);

  /* ---------- Coupure réseau pendant l'encaissement ---------- */
  avant = ventes();
  await ajouter('Oint et consacr');
  await page.eval("document.querySelector('[data-cle=mode-carte]')?.click()");
  await page.reseau({ horsLigne: true });
  await page.eval(`${boutonEncaisser}.click()`);
  await page.attendre("/connexion a coupé/i.test(document.querySelector('.g-caisse-ticket').innerText)", { delai: 15000, message: 'bandeau de vente en suspens' });
  v.ok(true, 'hors ligne : bandeau « La connexion a coupé » et vente figée');
  v.ok(await page.eval(`/Réessayer l'encaissement/.test(${boutonEncaisser}.textContent)`), 'hors ligne : bouton « Réessayer l\'encaissement »');
  await capture(page, 'p2-caisse-hors-ligne-768');
  v.egal(ventes(), avant, 'hors ligne : aucune vente enregistrée');
  await page.reseau({});
  await pause(500);
  await page.eval(`${boutonEncaisser}.click()`);
  await page.attendre("[...document.querySelectorAll('dialog.g-modale[open] button')].some((b) => /Nouvelle vente/.test(b.textContent))", { delai: 15000, message: 'vente après Réessayer' });
  v.egal(ventes(), avant + 1, 'retour du réseau et « Réessayer » : une seule vente');
  await page.eval("[...document.querySelectorAll('dialog.g-modale[open] button')].find((b) => /Nouvelle vente/.test(b.textContent)).click()");
  await pause(400);

  /* ---------- Réponse perdue puis Réessayer, même après rechargement ---------- */
  avant = ventes();
  await ajouter('Fruit');
  await page.eval("document.querySelector('[data-cle=mode-carte]')?.click()");
  let coupe = true;
  // La route part encodée (r=caisse%2Fvente). La vente arrive au serveur ; seule sa réponse est perdue (502).
  await page.intercepterRequetes('r=caisse%2Fvente', async () => {
    if (!coupe) return null;
    coupe = false;
    return { statut: 502, corps: '' };
  }, { etape: 'Response' });
  await page.eval(`${boutonEncaisser}.click()`);
  await pause(2000);
  const enregistree = ventes() === avant + 1;
  v.ok(enregistree, 'réponse perdue : la vente est arrivée au serveur');
  const suspens = await page.eval("/connexion a coupé|Réessayer/i.test(document.querySelector('.g-caisse-ticket').innerText)");
  v.ok(suspens, 'réponse perdue : la caisse propose de réessayer');
  await page.arreterInterceptions();
  await page.recharger();
  await page.attendre("document.querySelectorAll('.g-tuile').length > 0");
  const toujours = await page.eval("/Réessayer/i.test(document.querySelector('.g-caisse-ticket')?.innerText || '')");
  v.ok(toujours, 'rechargement : la vente en suspens est gardée');
  if (toujours) {
    await page.eval(`${boutonEncaisser}.click()`);
    await page.attendreSans("[...document.querySelectorAll('dialog.g-modale[open] button')].some((b) => /Nouvelle vente/.test(b.textContent))", { delai: 15000 });
    v.egal(ventes(), avant + 1, 'réponse perdue, rechargement puis « Réessayer » : toujours une seule vente');
    await page.eval("[...document.querySelectorAll('dialog.g-modale[open] button')].find((b) => /Nouvelle vente|Fermer|Terminer/.test(b.textContent))?.click()");
  }

  /* ---------- Vente en suspens gardée après rechargement, puis Abandonner ---------- */
  avant = ventes();
  await ajouter('Oint et consacr');
  await page.eval("document.querySelector('[data-cle=mode-carte]')?.click()");
  await page.reseau({ horsLigne: true });
  await page.eval(`${boutonEncaisser}.click()`);
  await page.attendre("/connexion a coupé/i.test(document.querySelector('.g-caisse-ticket').innerText)", { delai: 15000, message: 'vente en suspens avant Abandonner' });
  await page.reseau({});
  await page.recharger();
  await page.attendre("document.querySelectorAll('.g-tuile').length > 0");
  const gardee = await page.attendreSans("/connexion a coupé/i.test(document.querySelector('.g-caisse-ticket')?.innerText || '')", { delai: 5000 });
  v.ok(gardee, 'vente en suspens (hors ligne) : gardée après rechargement avec son bandeau');
  // click() rend undefined : le résultat dit seulement si le bouton a été trouvé.
  const abandon = await page.eval("(() => { const b = [...document.querySelectorAll('.g-caisse-ticket button')].find((x) => x.textContent.trim() === 'Abandonner'); if (!b) return false; b.click(); return true; })()");
  if (!abandon) v.ok(false, 'vente en suspens : bouton « Abandonner »');
  else {
    await page.attendre("!!document.querySelector('dialog.g-modale[open]')", { message: 'confirmation Abandonner' });
    const texteAbandon = await page.eval("document.querySelector('dialog.g-modale[open]').innerText");
    v.ok(/déjà enregistrée|Vérifiez/.test(texteAbandon), 'Abandonner : la confirmation prévient que la vente est peut-être déjà enregistrée', texteAbandon.replace(/\s+/g, ' ').slice(0, 200));
    await page.eval("[...document.querySelectorAll('dialog.g-modale[open] button')].find((b) => b.textContent.trim() === 'Abandonner').click()");
    await pause(600);
    v.ok(await page.eval("!/connexion a coupé/i.test(document.querySelector('.g-caisse-ticket').innerText)"), 'Abandonner : bandeau retiré, caisse prête pour une nouvelle vente');
    await page.recharger();
    await page.attendre("document.querySelectorAll('.g-tuile').length > 0");
    await pause(800);
    v.ok(await page.eval("!/connexion a coupé|Réessayer/i.test(document.querySelector('.g-caisse-ticket').innerText)"), 'Abandonner puis rechargement : la vente abandonnée ne revient pas');
    v.egal(ventes(), avant, 'Abandonner (jamais arrivée au serveur) : aucune vente enregistrée');
  }

  /* ---------- « Reçu du client » gardé pendant une mise à jour du stock ---------- */
  await ajouter('Oint et consacr');
  await page.eval("document.querySelector('[data-cle=mode-comptant]')?.click()");
  await pause(200);
  await page.saisir("input[id$='-recu']", '50');
  await page.eval("document.querySelector(\"input[id$='-recu']\").focus()");
  env.sql(`UPDATE lib_livres SET stock_physique = stock_physique + 3, version = version + 1 WHERE id = ${parSlug['le-fruit-d-une-vie-ordonnee'].id}`);
  env.signalerPouls('catalogue');
  env.signalerPouls('stock');
  await pause(6000);
  const recu = await page.eval("({ valeur: document.querySelector(\"input[id$='-recu']\")?.value, focus: document.activeElement?.id || '', ticket: document.querySelector('.g-caisse-ticket').innerText.replace(/\\s+/g, ' ').slice(0, 160) })");
  v.ok(recu.valeur === '50' || recu.valeur === '50,00', 'mise à jour du stock pendant la saisie : montant « Reçu du client » gardé', recu);
  v.ok(/-recu$/.test(recu.focus), 'mise à jour du stock pendant la saisie : focus gardé dans le champ', recu.focus);
  // Ticket vidé avant la suite (corbeille de chaque ligne).
  for (let i = 0; i < 4; i += 1) {
    await page.eval("document.querySelector('.g-caisse-ticket button[title=Retirer], .g-caisse-ticket button[aria-label=Retirer]')?.click()");
    await pause(200);
  }

  /* ---------- Caisse sur téléphone ---------- */
  await page.taille(390, 844, { mobile: true, echelle: 3 });
  await page.aller(`${BASE}/librairie-gestion.html#/caisse`);
  await page.attendre("document.querySelectorAll('.g-tuile').length > 0");
  avant = ventes();
  await ajouter('Oint et consacr');
  await pause(300);
  v.ok(await page.eval("!document.querySelector('.g-caisse-barre')?.hidden"), 'téléphone : barre « Payer » collante visible');
  const tel = await controlerAffichage(page, { mobile: true });
  v.ok(!tel.debordement.deborde && tel.cibles.length === 0 && tel.coupes.length === 0, 'caisse sur téléphone : sans débordement, petite cible ni texte coupé', tel);
  await capture(page, 'p2-caisse-390', { pleinePage: true });
  await page.eval("document.querySelector('.g-caisse-barre button')?.click()");
  await pause(500);
  await page.eval("document.querySelector('[data-cle=mode-interac]')?.click()");
  await page.eval(`${boutonEncaisser}.click()`);
  await page.attendre("[...document.querySelectorAll('dialog.g-modale[open] button')].some((b) => /Nouvelle vente/.test(b.textContent))", { message: 'vente sur téléphone' });
  v.egal(ventes(), avant + 1, 'téléphone : vente en Interac enregistrée');
  await page.eval("[...document.querySelectorAll('dialog.g-modale[open] button')].find((b) => /Nouvelle vente/.test(b.textContent)).click()");

  /* ---------- Double clic dans le tiroir de commande ---------- */
  await page.taille(1280, 800);
  const cmd = await env.creerCommande({ lignes: [{ livre_id: parSlug['boost-5-oint-et-consacre'].id, quantite: 1 }] });
  const id = Number(valeurSql(`SELECT id FROM lib_commandes WHERE reference = '${cmd.reference}'`));
  const ouvrir = async () => {
    await page.aller(`${BASE}/librairie-gestion.html#/commandes?commande=${id}`);
    await page.attendre("!!document.querySelector('dialog.g-tiroir[open] .g-tiroir-actions')");
    await pause(300);
  };
  await ouvrir();
  // Le fil des messages se charge après les actions du tiroir (plus lent quand la suite entière tourne).
  await page.attendre("!!document.querySelector('dialog.g-tiroir[open] textarea[name=texte]')", { message: 'formulaire de message du tiroir' });
  await page.saisir('dialog.g-tiroir[open] textarea[name=texte]', 'Votre livre est prêt.');
  await page.doubleClic('dialog.g-tiroir[open] .g-form-message-client button[type=submit]');
  await pause(1500);
  v.egal(Number(valeurSql(`SELECT COUNT(*) FROM lib_messages WHERE commande_id = ${id} AND auteur = 'equipe'`)), 1, 'double clic sur « Envoyer » : un seul message');
  await page.eval("[...document.querySelectorAll('dialog.g-tiroir[open] .g-tiroir-actions button')].find((b) => /Marquer prête/.test(b.textContent)).click()");
  await page.attendre("!!document.querySelector('dialog.g-modale[open] button[type=submit]')");
  await page.doubleClic('dialog.g-modale[open] button[type=submit]');
  await pause(1500);
  v.egal(valeurSql(`SELECT statut FROM lib_commandes WHERE id = ${id}`), 'prete', 'double clic sur la confirmation « prête » : commande prête');
  const courrielsPrete = (await env.courriels({ a: cmd.corps.client.courriel })).filter((m) => /prête/i.test(m.Subject)).length;
  v.ok(courrielsPrete <= 1, `double clic sur « prête » : un seul courriel (${courrielsPrete})`);
  await ouvrir();
  await page.eval("[...document.querySelectorAll('dialog.g-tiroir[open] .g-tiroir-actions button')].find((b) => /^Encaisser/.test(b.textContent.trim()))?.click()");
  await page.attendre("!!document.querySelector('dialog.g-modale[open] button[type=submit]')", { message: 'modale Encaisser' });
  await page.eval("document.querySelector('dialog.g-modale[open] [data-cle=mode-carte]')?.click()");
  await pause(200);
  await page.doubleClic('dialog.g-modale[open] button[type=submit]');
  await pause(1500);
  v.egal(Number(valeurSql(`SELECT COUNT(*) FROM lib_paiements WHERE commande_id = ${id}`)), 1, 'double clic sur l\'encaissement du tiroir : un seul paiement');
  const erreurs = page.erreurs({ ignorer: [/status of 40\d/, /status of 502/, /ERR_INTERNET_DISCONNECTED/, /favicon/] });
  v.ok(erreurs.length === 0, 'console sans erreur imprévue', erreurs.slice(0, 5));

  // Fermeture de la caisse : onglet « Clôture », bilan et formulaire dans la page (depuis le 6 décembre).
  await page.aller(`${BASE}/librairie-gestion.html#/caisse`);
  await page.attendre("document.querySelectorAll('.g-tuile').length > 0");
  // On arrive du tiroir d'une commande : il reste modal le temps de son animation de sortie (250 ms environ).
  await page.attendre("!document.querySelector('dialog.g-tiroir[open]')", { message: 'tiroir refermé' });
  await page.eval("[...document.querySelectorAll('.g-contenu .g-onglet')].find((b) => /^Clôture/.test(b.textContent.trim()))?.click()");
  const formFermer = await page.attendreSans("!!document.querySelector('.g-contenu form input[name=compte]')", { delai: 5000 });
  v.ok(formFermer, 'fermeture de caisse : onglet « Clôture » avec le formulaire du comptant compté');
  if (formFermer) {
    const bilan = await page.eval("document.querySelector('.g-contenu').innerText");
    v.note(`clôture : « ${bilan.replace(/\s+/g, ' ').slice(0, 260)} »`);
    await page.saisir('.g-contenu form input[name=compte]', '130');
    await page.saisir('.g-contenu form textarea[name=note]', 'Compte fait pendant l\'essai.');
    v.egal(await page.eval("document.querySelector('.g-contenu form input[name=compte]').value"), '130', 'clôture : comptant compté saisi');
    // Les avis « Nouvelle commande » du coin peuvent couvrir le bas du bouton : on les ferme d'abord.
    await page.eval("document.querySelectorAll('.g-toast-fermer').forEach((b) => b.click())");
    await pause(300);
    await page.cliquer('.g-contenu form button[type=submit]');
    await page.attendre("!!document.querySelector('dialog.g-modale[open]')", { message: 'confirmation de la clôture' });
    await page.eval("[...document.querySelectorAll('dialog.g-modale[open] button')].find((b) => /Fermer la caisse/.test(b.textContent))?.click()");
    const fermee = await page.attendreSans("/Caisse fermée/.test(document.querySelector('dialog.g-modale[open]')?.innerText || '')", { delai: 6000 });
    v.ok(fermee, 'clôture : fenêtre « Caisse fermée » avec l\'écart');
    await capture(page, 'p2-caisse-fermeture-1280');
    v.ok(valeurSql('SELECT COUNT(*) FROM lib_caisse_sessions WHERE fermee_le IS NULL') === '0', 'caisse fermée');
  }
  await ctx.fermer();
}
