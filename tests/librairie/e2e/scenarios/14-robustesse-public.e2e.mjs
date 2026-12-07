// Robustesse du côté public : hors ligne puis en ligne pendant une
// réservation, réseau lent, erreurs 500 simulées, rechargement et retour en
// arrière au milieu d'un parcours, stockage local corrompu, saisies très
// longues, Unicode, emoji et texte de droite à gauche, nombre de requêtes.

import { ouvrirVitrine, poserPanier, capture } from '../outils/parcours.mjs';
import { pause } from '../outils/cdp.mjs';

export const titre = 'Robustesse publique (réseau, erreurs, stockage, saisies)';

export default async function ({ navigateur, rapport: v, env }) {
  const { BASE, valeurSql } = env;
  const { parSlug } = await env.catalogue();
  const nbCommandes = () => Number(valeurSql('SELECT COUNT(*) FROM lib_commandes'));
  const ctx = await navigateur.contexte();
  const page = await ctx.page({ largeur: 390, hauteur: 844, mobile: true, echelle: 2 });
  const gloire = parSlug['devenir-un-porteur-de-gloire'].id;

  async function jusquaVerification({ prenom = 'Paul', nom = 'Girard', courriel, note = '', delai = 10000 }) {
    await page.aller(`${BASE}/librairie-panier.html`);
    await page.attendre("!!document.querySelector('[data-lib=resume-contenu] .btn-primary:not([disabled])')", { delai, message: 'panier prêt' });
    await page.cliquer('[data-lib=resume-contenu] .btn-primary');
    await page.attendre("!document.querySelector('[data-lib=form-coordonnees]').hidden", { delai });
    await page.saisir('#lib-prenom', prenom);
    await page.saisir('#lib-nom', nom);
    await page.saisir('#lib-courriel', courriel);
    await page.saisir('#lib-telephone', '418 555-0177');
    await page.cliquer('[data-lib=form-coordonnees] button[type=submit]');
    await page.attendre("!document.querySelector('[data-lib=form-retrait]').hidden", { delai, message: 'étape retrait' });
    // L'étape défile en douceur jusqu'à son titre : on attend la fin du défilement avant de viser le bouton.
    await pause(600);
    if (note) await page.saisir('#lib-note', note);
    await page.cliquer('[data-lib=form-retrait] button[type=submit]');
    await page.attendre("!document.querySelector('[data-lib=form-verification]').hidden", { delai, message: 'étape vérification' });
    await pause(600);
  }

  /* ---------- Hors ligne pendant la réservation, puis Réessayer ---------- */
  await ouvrirVitrine(page);
  await poserPanier(page, [{ livre_id: gloire, quantite: 1 }]);
  await jusquaVerification({ courriel: `horsligne.${Date.now()}@exemple.test` });
  const avant = nbCommandes();
  await page.reseau({ horsLigne: true });
  await pause(300);
  v.ok(await page.eval("!document.querySelector('[data-lib=hors-ligne]')?.hidden"), 'hors ligne : bandeau affiché');
  await capture(page, 'p1-robustesse-hors-ligne-390');
  await page.cliquer('[data-lib=confirmer]');
  await pause(1500);
  const messageHorsLigne = await page.eval("document.querySelector('[data-lib=form-verification]')?.innerText || ''");
  v.ok(/connexion|Internet/i.test(messageHorsLigne), 'hors ligne : message clair à la confirmation', messageHorsLigne.slice(0, 200));
  v.ok(await page.eval("document.querySelector('[data-lib=confirmation]').hidden"), 'hors ligne : pas de fausse confirmation');
  v.egal(nbCommandes(), avant, 'hors ligne : aucune commande créée');
  await page.reseau({ horsLigne: false });
  await pause(500);
  v.ok(await page.eval("document.querySelector('[data-lib=hors-ligne]')?.hidden"), 'retour en ligne : bandeau retiré');
  await page.cliquer('[data-lib=confirmer]');
  await page.attendre("!document.querySelector('[data-lib=confirmation]').hidden", { delai: 15000, message: 'confirmation après retour en ligne' });
  v.egal(nbCommandes(), avant + 1, 'retour en ligne et nouvel essai : une seule commande');

  // Requête partie mais réponse perdue : le nouvel essai ne crée pas de doublon.
  await poserPanier(page, [{ livre_id: gloire, quantite: 1 }]);
  await jusquaVerification({ courriel: `perdue.${Date.now()}@exemple.test` });
  const avant2 = nbCommandes();
  let premiere = true;
  await page.intercepterRequetes('public.php?r=commande', async (requete) => {
    if (!premiere) return null;
    premiere = false;
    // Le serveur reçoit la commande, mais la réponse n'arrive pas au navigateur.
    const r = await fetch(requete.url, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: BASE }, body: requete.postData });
    await r.text();
    return { statut: 502, corps: '' };
  });
  await page.cliquer('[data-lib=confirmer]');
  await pause(1500);
  v.egal(nbCommandes(), avant2 + 1, 'réponse perdue : la commande est bien arrivée au serveur');
  v.ok(await page.eval("document.querySelector('[data-lib=confirmation]').hidden"), 'réponse perdue : message d\'erreur, pas de confirmation');
  await page.cliquer('[data-lib=confirmer]');
  await page.attendre("!document.querySelector('[data-lib=confirmation]').hidden", { delai: 15000, message: 'confirmation au nouvel essai' });
  v.egal(nbCommandes(), avant2 + 1, 'réponse perdue puis nouvel essai : toujours une seule commande (même clé)');
  await page.arreterInterceptions();

  /* ---------- Réseau lent ---------- */
  await page.reseau({ latence: 1500, descendant: 50 * 1024, montant: 20 * 1024 });
  const t0 = Date.now();
  await page.aller(`${BASE}/librairie.html`, { delai: 60000 });
  const squelette = await page.eval("document.querySelectorAll('.lib-carte--squelette').length > 0 || document.querySelector('[data-lib=grille]')?.getAttribute('aria-busy') === 'true'");
  await page.attendre("document.querySelectorAll('[data-lib=grille] .lib-carte:not(.lib-carte--squelette)').length > 0", { delai: 60000, message: 'vitrine sur réseau lent' });
  v.ok(true, `réseau lent (1,5 s de latence, 50 ko/s) : vitrine chargée en ${Math.round((Date.now() - t0) / 1000)} s`);
  v.note(`réseau lent : squelettes visibles pendant le chargement : ${squelette ? 'oui' : 'non'}`);
  await poserPanier(page, [{ livre_id: gloire, quantite: 1 }]);
  await jusquaVerification({ courriel: `lent.${Date.now()}@exemple.test`, delai: 45000 });
  const avant3 = nbCommandes();
  await page.cliquer('[data-lib=confirmer]');
  await pause(200);
  v.ok(await page.eval("document.querySelector('[data-lib=confirmer]').disabled || document.querySelector('[data-lib=confirmer]').getAttribute('aria-busy') === 'true'"), 'réseau lent : bouton « Confirmer » désactivé pendant l\'envoi');
  await page.cliquer('[data-lib=confirmer]', { exiger: false });
  await page.attendre("!document.querySelector('[data-lib=confirmation]').hidden", { delai: 60000 });
  v.egal(nbCommandes(), avant3 + 1, 'réseau lent et deuxième clic : une seule commande');
  await page.reseau({});

  /* ---------- Erreurs 500 simulées ---------- */
  await page.intercepterRequetes('public.php?r=catalogue', () => ({ statut: 500, corps: '{"ok":false,"message":"Erreur interne"}' }));
  await page.aller(`${BASE}/librairie.html`);
  await page.attendre("!document.querySelector('[data-lib=etat]').hidden", { message: 'état d\'erreur de la vitrine' });
  const etat500 = await page.eval("document.querySelector('[data-lib=etat]').innerText");
  v.ok(/Réessayer/.test(etat500), 'catalogue en 500 : message et bouton « Réessayer »', etat500);
  await capture(page, 'p1-robustesse-500-vitrine-390');
  await page.arreterInterceptions();
  await page.eval("[...document.querySelectorAll('[data-lib=etat] button')].find((b) => /Réessayer/.test(b.textContent)).click()");
  await page.attendre("document.querySelectorAll('[data-lib=grille] .lib-carte:not(.lib-carte--squelette)').length > 0", { message: 'vitrine après Réessayer' });
  v.ok(true, 'après « Réessayer » : vitrine chargée');

  await page.intercepterRequetes('public.php?r=livre', () => ({ statut: 500, corps: 'Fatal error' , entetes: { 'Content-Type': 'text/html' } }));
  await page.aller(`${BASE}/librairie/le-fruit-d-une-vie-ordonnee`);
  await pause(2500);
  const fiche500 = await page.eval('document.body.innerText');
  v.ok(!/Fatal error/.test(fiche500), 'fiche en 500 (réponse HTML) : le texte technique n\'est pas affiché');
  v.ok(/problème|Réessayer|pas disponible|impossible/i.test(fiche500), 'fiche en 500 : message compréhensible', fiche500.slice(0, 200));
  await page.arreterInterceptions();

  await poserPanier(page, [{ livre_id: gloire, quantite: 1 }]);
  await jusquaVerification({ courriel: `e500.${Date.now()}@exemple.test` });
  await page.intercepterRequetes('public.php?r=commande', () => ({ statut: 500, corps: '{"ok":false,"message":"Un problème technique est survenu de notre côté. Réessayez dans un instant."}' }));
  await page.cliquer('[data-lib=confirmer]');
  await pause(1200);
  const etatCommande500 = await page.eval("({ confirmation: !document.querySelector('[data-lib=confirmation]').hidden, verification: !document.querySelector('[data-lib=form-verification]').hidden, texte: (document.querySelector('main') || document.body).innerText.replace(/\\s+/g, ' ') })");
  v.ok(!etatCommande500.confirmation && etatCommande500.verification && /problème technique/i.test(etatCommande500.texte), 'commande en 500 : message affiché, on reste à la vérification', { ...etatCommande500, texte: etatCommande500.texte.slice(-500) });
  v.ok(await page.eval("JSON.parse(localStorage.getItem('evh-lib-panier') || '[]').length === 1"), 'commande en 500 : panier conservé');
  await page.arreterInterceptions();

  /* ---------- Rechargement et retour en arrière au milieu du parcours ---------- */
  await page.recharger();
  await pause(800);
  const etapeApres = await page.eval("['form-coordonnees','form-retrait','form-verification'].find((k) => !document.querySelector('[data-lib=' + k + ']').hidden) || 'panier'");
  v.note(`rechargement à l'étape vérification : retour à l'étape « ${etapeApres} »`);
  v.ok(await page.eval("document.querySelectorAll('[data-lib=lignes] .lib-ligne').length === 1 || !document.querySelector('[data-lib=form-coordonnees]').hidden || !document.querySelector('[data-lib=form-verification]').hidden || !document.querySelector('[data-lib=form-retrait]').hidden"), 'rechargement : panier et parcours repris sans erreur');

  /* ---------- Stockage local corrompu ---------- */
  const corruptions = ['{"pas":"une liste"', '[{"livre_id":"x","quantite":-5},{"livre_id":999999,"quantite":3},null,7]', JSON.stringify(Array.from({ length: 500 }, (_, i) => ({ livre_id: (i % 20) + 1, quantite: 99 })))];
  for (const [i, brut] of corruptions.entries()) {
    page.oublier();
    await page.eval(`localStorage.setItem('evh-lib-panier', ${JSON.stringify(brut)}); localStorage.setItem('evh-lib-coordonnees', '{oups')`);
    await page.aller(`${BASE}/librairie-panier.html`);
    await pause(2000);
    const exceptions = page.erreurs({ ignorer: [/status of 4\d\d/] });
    const compte = await page.eval("Number(document.querySelector('.lib-nav [data-lib-compte]')?.textContent || 0)");
    v.ok(exceptions.length === 0, `stockage corrompu (cas ${i + 1}) : aucune exception`, exceptions.slice(0, 3));
    v.ok(Number.isFinite(compte) && compte >= 0 && compte <= 200, `stockage corrompu (cas ${i + 1}) : compteur sain (${compte})`);
  }
  await page.eval("localStorage.removeItem('evh-lib-panier'); localStorage.removeItem('evh-lib-coordonnees')");

  /* ---------- Saisies très longues, Unicode, emoji, droite à gauche ---------- */
  await poserPanier(page, [{ livre_id: gloire, quantite: 1 }]);
  const long = 'A'.repeat(500);
  await page.aller(`${BASE}/librairie-panier.html`);
  await page.attendre("!!document.querySelector('[data-lib=resume-contenu] .btn-primary:not([disabled])')");
  await page.cliquer('[data-lib=resume-contenu] .btn-primary');
  await page.attendre("!document.querySelector('[data-lib=form-coordonnees]').hidden");
  await page.saisir('#lib-prenom', long);
  v.ok((await page.eval("document.getElementById('lib-prenom').value.length")) <= 80, 'prénom de 500 caractères : coupé par le champ (80 au plus)');
  await page.saisir('#lib-courriel', `${'a'.repeat(300)}@exemple.test`);
  await page.cliquer('[data-lib=form-coordonnees] button[type=submit]');
  await pause(300);
  v.ok(await page.eval("document.getElementById('lib-courriel').getAttribute('aria-invalid') === 'true' || document.getElementById('lib-courriel').value.length <= 254"), 'adresse de 300 caractères : refusée ou bornée');

  const rtl = 'مريم';
  const prenomU = 'Zoé-Élise';
  const nomU = `D'Arcy ${rtl}`;
  const noteU = `Merci \u{1F64F} ${rtl} ${'é'.repeat(10)} 书`;
  await page.saisir('#lib-prenom', prenomU);
  await page.saisir('#lib-nom', nomU);
  const courrielU = `unicode.${Date.now()}@exemple.test`;
  await page.saisir('#lib-courriel', courrielU);
  await page.saisir('#lib-telephone', '418 555-0177');
  await page.cliquer('[data-lib=form-coordonnees] button[type=submit]');
  await pause(500);
  const refuseNom = await page.eval("!document.querySelector('[data-lib=form-coordonnees]').hidden");
  if (refuseNom) {
    v.note(`nom avec écriture arabe : refusé (« ${await page.eval("document.getElementById('lib-nom-erreur')?.textContent || ''")} »)`);
    await page.saisir('#lib-nom', "D'Arcy");
    await page.cliquer('[data-lib=form-coordonnees] button[type=submit]');
  }
  await page.attendre("!document.querySelector('[data-lib=form-retrait]').hidden");
  await pause(600);
  await page.saisir('#lib-note', noteU);
  await page.cliquer('[data-lib=form-retrait] button[type=submit]');
  await page.attendre("!document.querySelector('[data-lib=form-verification]').hidden");
  await pause(600);
  await page.cliquer('[data-lib=confirmer]');
  await page.attendre("!document.querySelector('[data-lib=confirmation]').hidden", { delai: 15000 });
  const ref = await page.eval("document.querySelector('.lib-confirmation-ref strong')?.textContent");
  const enBase = env.sql(`SELECT client_prenom, note_client FROM lib_commandes WHERE reference = '${ref}'`)[0] ?? [];
  v.egal(enBase[0], prenomU, 'Unicode : prénom accentué enregistré tel quel');
  v.ok((enBase[1] ?? '').includes('\u{1F64F}') && (enBase[1] ?? '').includes(rtl), 'Unicode : emoji et arabe de la note enregistrés tels quels', enBase[1]);
  await page.eval("document.querySelector('[data-lib=confirmation] a.btn-primary')?.click()");
  await page.attendre("!!document.querySelector('.lib-cmd-reference')", { message: 'suivi Unicode' });
  v.ok(await page.eval(`document.body.innerText.includes(${JSON.stringify(rtl)})`), 'suivi : texte arabe affiché');
  await capture(page, 'p1-robustesse-unicode-suivi-390', { pleinePage: true });
  const mail = await env.attendreCourriel(courrielU).catch(() => null);
  if (mail) v.ok(mail.Text.includes(prenomU), 'courriel : prénom accentué intact (encodage)');

  // Recherche longue et avec emoji.
  page.oublier();
  await page.aller(`${BASE}/librairie.html?q=${encodeURIComponent('\u{1F525}'.repeat(5) + 'x'.repeat(2000))}`);
  await pause(1500);
  v.ok(page.erreurs({ ignorer: [/status of 4\d\d/] }).length === 0, 'recherche de 2 000 caractères avec emoji : aucune exception');
  const deb = await page.eval('document.documentElement.scrollWidth <= innerWidth + 1');
  v.ok(deb, 'recherche très longue : pas de débordement horizontal');

  /* ---------- Requêtes au repos ---------- */
  page.oublier();
  await page.taille(1280, 800);
  const t1 = Date.now();
  await ouvrirVitrine(page);
  await pause(32000);
  const requetes = page.requetesDepuis(t1).filter((r) => r.url.includes('/api/'));
  const pouls = requetes.filter((r) => r.url.includes('r=pouls'));
  const autres = requetes.filter((r) => !r.url.includes('r=pouls')).map((r) => r.url.replace(BASE, ''));
  v.ok(pouls.length >= 1 && pouls.length <= 4, `vitrine au repos pendant 32 s : ${pouls.length} interrogation(s) du pouls`);
  v.ok(autres.length <= 2, 'vitrine au repos : pas de requête répétée hors du pouls', autres);
  const echecs = page.ordre.filter((r) => r.echec && !/ERR_ABORTED|annulée/.test(r.echec));
  v.ok(echecs.length === 0, 'vitrine au repos : aucune requête en échec', echecs.map((r) => r.url));
  await ctx.fermer();
}
