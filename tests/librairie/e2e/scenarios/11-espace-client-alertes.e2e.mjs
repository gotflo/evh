// Mes commandes dans le navigateur (code reçu par courriel, liste, détail,
// message, annulation, alertes, profil, onglets synchronisés, déconnexion),
// « Prévenez-moi » d'un visiteur jusqu'au courriel envoyé par les tâches et la
// désinscription par le lien du courriel, section de l'accueil, page
// Confidentialité et page introuvable.

import { ouvrirFiche, capture } from '../outils/parcours.mjs';
import { interditsDans } from '../outils/controles.mjs';
import { pause } from '../outils/cdp.mjs';

export const titre = 'Espace client, alertes, accueil, confidentialité, 404';

const PAGE_CMD = '/librairie-commandes.html';

export default async function ({ navigateur, rapport: v, env }) {
  const { BASE, valeurSql, sql } = env;
  const { parSlug } = await env.catalogue();
  const courriel = `mc.${Date.now()}@exemple.test`;
  const client = { prenom: 'Lucie', nom: 'Gagnon', courriel };
  const c1 = await env.creerCommande({ lignes: [{ livre_id: parSlug['insatisfait'].id, quantite: 1 }], client });
  const c2 = await env.creerCommande({ lignes: [{ livre_id: parSlug['boost-5-oint-et-consacre'].id, quantite: 2 }], client });
  const autre = await env.creerCommande({ lignes: [{ livre_id: parSlug['insatisfait'].id, quantite: 1 }] });

  const ctx = await navigateur.contexte();
  const page = await ctx.page({ largeur: 1280, hauteur: 800 });

  /* ---------- Connexion par code ---------- */
  await page.aller(BASE + PAGE_CMD);
  await page.attendre("!document.querySelector('[data-lib=connexion]').hidden", { message: 'écran de connexion' });
  v.ok(true, 'Mes commandes sans session : écran de connexion');
  await page.cliquer('[data-lib=bouton-courriel]');
  await pause(200);
  v.ok(await page.eval("document.getElementById('lib-co-courriel').getAttribute('aria-invalid') === 'true'"), 'adresse vide : champ signalé');
  await page.saisir('#lib-co-courriel', 'pas-une-adresse');
  await page.cliquer('[data-lib=bouton-courriel]');
  await pause(200);
  v.ok(await page.eval("document.getElementById('lib-co-courriel').getAttribute('aria-invalid') === 'true'"), 'adresse mal formée : champ signalé');
  const debut = Date.now();
  await page.saisir('#lib-co-courriel', courriel);
  await page.cliquer('[data-lib=bouton-courriel]');
  await page.attendre("!document.querySelector('[data-lib=form-code]').hidden", { message: 'étape du code' });
  const texteEnvoye = await page.eval("document.querySelector('[data-lib=code-envoye]').textContent");
  v.ok(/Si cette adresse est connue/.test(texteEnvoye) && !texteEnvoye.includes(courriel), 'étape du code : adresse masquée, même texte pour une adresse inconnue', texteEnvoye);
  v.ok(await page.eval("document.activeElement.id === 'lib-co-code'"), 'focus placé dans le champ du code');
  v.ok(await page.eval("document.querySelector('[data-lib=renvoyer]').disabled"), 'renvoi du code désactivé pendant 60 s');
  const mailCode = await env.attendreCourriel(courriel, { apres: debut, sujet: /code|connexion/i });
  const code = env.codeDans(mailCode);
  v.ok(/^\d{6}$/.test(code ?? ''), 'courriel du code reçu avec un code à 6 chiffres');
  v.note(`sujet du courriel de code : ${/\d{6}/.test(mailCode.Subject) ? 'contient le code (décision du 5 décembre pas encore livrée)' : 'sans le code'}`);
  v.ok(interditsDans(mailCode.Subject + mailCode.Text).length === 0, 'courriel du code : aucun caractère interdit', interditsDans(mailCode.Subject + mailCode.Text));

  // Rechargement pendant la saisie du code : on revient à la saisie.
  await page.recharger();
  await page.attendre("!document.querySelector('[data-lib=connexion]').hidden");
  v.ok(await page.eval("!document.querySelector('[data-lib=form-code]').hidden"), 'rechargement : retour direct à la saisie du code');

  const faux = code === '000000' ? '111111' : '000000';
  await page.saisir('#lib-co-code', faux);
  await page.attendre("document.getElementById('lib-co-code').getAttribute('aria-invalid') === 'true' || !document.querySelector('[data-lib=erreur-code]').hidden", { message: 'erreur du code faux' });
  const erreurCode = await page.eval("document.getElementById('lib-co-code-erreur')?.textContent || document.querySelector('[data-lib=erreur-code]').textContent");
  v.ok(erreurCode.trim().length > 0, `code faux : message affiché (« ${erreurCode.trim()} »)`);
  await page.saisir('#lib-co-code', code);
  await page.attendre("!document.querySelector('[data-lib=espace]').hidden", { message: 'espace connecté' });
  v.ok(true, 'code juste : espace ouvert sans bouton à cliquer (6 chiffres)');
  await page.attendre("document.querySelectorAll('.lib-cmd-liste > li').length > 0", { message: 'liste des commandes' });
  v.egal(await page.eval("document.querySelector('[data-lib=bonjour]').textContent"), 'Bonjour Lucie', 'salutation avec le prénom');
  const refs = await page.eval("[...document.querySelectorAll('.lib-cmd-resume-ref strong')].map((e) => e.textContent)");
  v.ok(refs.includes(c1.reference) && refs.includes(c2.reference) && !refs.includes(autre.reference), 'liste : les deux commandes de l\'adresse, pas celle d\'une autre', refs);
  v.egal(await page.eval("document.querySelector('[data-lib=nb-commandes]').textContent"), '2', 'compteur de l\'onglet Commandes');
  await capture(page, 'p1-mes-commandes-liste-1280', { pleinePage: true });

  // Détail, message, annulation.
  await page.cliquer(`.lib-cmd-resume[href="#commande=${c2.reference}"]`);
  await page.attendre(`!document.querySelector('[data-lib=detail-commande]').hidden && document.querySelector('.lib-cmd-reference')?.textContent === '${c2.reference}'`, { message: 'détail ouvert' });
  v.ok(await page.eval("document.activeElement.classList.contains('lib-lien-retour')"), 'détail : focus sur « Toutes mes commandes »');
  v.ok(await page.eval("!/tax/i.test(document.querySelector('[data-lib=detail-commande]').innerText)"), 'détail : aucune mention de taxe');
  await page.saisir('.lib-fil-form textarea', 'Puis-je passer jeudi ?');
  await page.cliquer('.lib-fil-form button[type=submit]');
  await page.attendre("[...document.querySelectorAll('.lib-message-texte')].some((e) => e.textContent.includes('jeudi'))", { message: 'message affiché' });
  v.egal(Number(valeurSql(`SELECT COUNT(*) FROM lib_messages m JOIN lib_commandes c ON c.id = m.commande_id WHERE c.reference = '${c2.reference}' AND m.auteur = 'client'`)), 1, 'message du client enregistré une fois');
  await page.cliquer('.lib-lien-bouton--danger');
  await page.attendre("!!document.querySelector('dialog.lib-dialogue[open]')");
  await page.cliquer('dialog.lib-dialogue .lib-btn-danger');
  await page.attendre("document.querySelector('.lib-statut')?.textContent.includes('Annulée')", { message: 'commande annulée' });
  v.egal(valeurSql(`SELECT statut FROM lib_commandes WHERE reference = '${c2.reference}'`), 'annulee', 'annulation depuis Mes commandes enregistrée');
  await page.cliquer('.lib-lien-retour');
  await page.attendre("!document.querySelector('[data-lib=liste-commandes]').hidden");
  v.ok(true, 'retour à la liste');

  // Mise à jour en direct de la liste (statut changé par l'équipe).
  sql(`UPDATE lib_commandes SET statut = 'prete', marquee_prete = 1, prete_le = NOW(), version = version + 1 WHERE reference = '${c1.reference}'`);
  const t0 = Date.now();
  const direct = await page.attendreSans(`[...document.querySelectorAll('.lib-cmd-resume')].some((a) => a.getAttribute('href').includes('${c1.reference}') && a.textContent.includes('Prête'))`, { delai: 40000, intervalle: 500 });
  v.ok(direct, `liste mise à jour sans recharger (${Math.round((Date.now() - t0) / 1000)} s)`);

  /* ---------- Profil ---------- */
  await page.cliquer('[data-onglet=profil]');
  await page.attendre("!document.getElementById('lib-panneau-profil').hidden");
  v.ok(await page.eval("document.getElementById('lib-pr-courriel').readOnly || document.getElementById('lib-pr-courriel').disabled"), 'profil : adresse non modifiable');
  await page.saisir('#lib-pr-telephone', '12');
  await page.cliquer('[data-lib=bouton-profil]');
  await pause(300);
  v.ok(await page.eval("document.getElementById('lib-pr-telephone').getAttribute('aria-invalid') === 'true'"), 'profil : téléphone trop court signalé');
  await page.saisir('#lib-pr-telephone', '418 555-0144');
  await page.saisir('#lib-pr-prenom', 'Lucienne');
  await page.cliquer('[data-lib=bouton-profil]');
  await page.attendre("document.querySelector('[data-lib=message-profil]').textContent.includes('enregistré')", { message: 'profil enregistré' });
  v.egal(await page.eval("document.querySelector('[data-lib=bonjour]').textContent"), 'Bonjour Lucienne', 'profil : salutation mise à jour');
  v.egal(valeurSql(`SELECT prenom FROM lib_clients WHERE courriel = '${courriel}'`), 'Lucienne', 'profil : prénom enregistré');

  /* ---------- Alerte d'une personne connectée ---------- */
  const fiche = await ctx.page({ largeur: 1280, hauteur: 800 });
  await ouvrirFiche(fiche, 'manifeste-la-bonte-comme-dieu');
  await fiche.saisir('#lib-alerte-courriel', courriel);
  await fiche.cliquer('#alerte form button[type=submit]');
  await fiche.attendre("/noté|confirm/i.test(document.querySelector('#alerte').textContent)", { message: 'alerte enregistrée' });
  const texteAlerte = await fiche.eval("document.querySelector('#alerte').innerText");
  v.note(`alerte d'une personne connectée : « ${texteAlerte.replace(/\s+/g, ' ').trim().slice(0, 160)} »`);
  await page.cliquer('[data-onglet=alertes]');
  await page.recharger();
  await page.attendre("!document.querySelector('[data-lib=espace]').hidden");
  await page.cliquer('[data-onglet=alertes]');
  const alerteVue = await page.attendreSans("document.querySelectorAll('.lib-alerte-ligne').length === 1", { delai: 5000 });
  v.ok(alerteVue, 'onglet Alertes : l\'alerte de la fiche apparaît');
  if (alerteVue) {
    await page.cliquer('.lib-alerte-ligne .lib-lien-bouton');
    await page.attendre("document.querySelectorAll('.lib-alerte-ligne').length === 0", { message: 'alerte retirée' });
    v.ok(valeurSql(`SELECT retiree_le IS NOT NULL FROM lib_alertes WHERE courriel = '${courriel}' ORDER BY id DESC LIMIT 1`) === '1', 'alerte retirée depuis Mes commandes');
  }
  await fiche.fermer();

  /* ---------- Onglets : déconnexion suivie ---------- */
  const second = await ctx.page({ largeur: 1280, hauteur: 800 });
  await second.aller(BASE + PAGE_CMD);
  await second.attendre("!document.querySelector('[data-lib=espace]').hidden", { message: 'second onglet connecté' });
  v.ok(true, 'second onglet : déjà connecté');
  await page.cliquer('[data-lib=deconnexion]');
  await page.attendre("!document.querySelector('[data-lib=connexion]').hidden", { message: 'déconnecté' });
  const suivi = await second.attendreSans("!document.querySelector('[data-lib=connexion]').hidden", { delai: 5000 });
  v.ok(suivi, 'déconnexion dans un onglet : l\'autre onglet revient à l\'écran de connexion');
  const nonVisible = await second.eval("document.querySelector('[data-lib=liste-commandes]').closest('[hidden]') !== null");
  v.ok(nonVisible, 'après déconnexion : les commandes ne restent pas visibles dans l\'autre onglet');
  await second.fermer();
  const r = await new env.Client().get('client', 'moi');
  v.egal(r.statut, 401, 'API : sans cookie, moi répond 401');
  await page.recharger();
  await page.attendre("!document.querySelector('[data-lib=connexion]').hidden");
  v.ok(true, 'rechargement après déconnexion : écran de connexion');
  await ctx.fermer();

  /* ---------- Prévenez-moi d'un visiteur, envoi par les tâches, désinscription ---------- */
  const ctx2 = await navigateur.contexte();
  const visiteur = await ctx2.page({ largeur: 390, hauteur: 844, mobile: true, echelle: 3 });
  const adresseAlerte = `alerte.${Date.now()}@exemple.test`;
  const livre = parSlug['manifeste-la-bonte-comme-dieu'];
  await ouvrirFiche(visiteur, livre.slug);
  if (await visiteur.eval("Boolean(document.getElementById('lib-alerte-prenom'))")) await visiteur.saisir('#lib-alerte-prenom', 'Rose');
  else v.ok(true, 'formulaire « Prévenez-moi » : courriel seulement (aucun prénom demandé)');
  await visiteur.saisir('#lib-alerte-courriel', adresseAlerte);
  await visiteur.cliquer('#alerte form button[type=submit]');
  await visiteur.attendre("/noté|confirm/i.test(document.querySelector('#alerte').textContent)", { message: 'alerte du visiteur' });
  await capture(visiteur, 'p1-alerte-notee-390');
  v.ok(await visiteur.eval("document.activeElement.id === 'alerte' || document.activeElement.closest('#alerte') !== null"), 'alerte notée : focus sur le message de réussite');
  const confirmation = await env.attendreCourriel(adresseAlerte, { sujet: /confirm/i, delai: 4000 }).catch(() => null);
  if (confirmation) {
    v.note('double confirmation livrée : courriel de confirmation reçu');
    const lien = /https?:\/\/[^\s"<>]+#alerte-confirmer=[^\s"<>&]+/.exec(confirmation.Text || confirmation.HTML)?.[0];
    v.ok(Boolean(lien), 'courriel de confirmation : lien #alerte-confirmer= absolu');
    v.ok(!/Rose/.test(confirmation.Text + confirmation.HTML), 'courriel de confirmation : aucun texte saisi par le public (prénom absent)');
    if (lien) {
      v.ok(lien.startsWith(BASE), 'courriel de confirmation : lien vers ce site', lien.slice(0, 60));
      await visiteur.aller(BASE + '/index.html');
      await visiteur.aller(lien.replace(/^https?:\/\/[^/]+/, BASE));
      await visiteur.attendre("!document.querySelector('[data-lib=avis-alerte]').hidden", { message: 'bandeau après le lien de confirmation' });
      const bandeauC = await visiteur.eval("document.querySelector('[data-lib=avis-alerte]').innerText");
      v.ok(/confirmée/.test(bandeauC) && bandeauC.includes(livre.titre.slice(0, 20)), 'lien de confirmation : bandeau « Alerte confirmée » avec le titre', bandeauC.replace(/\s+/g, ' ').slice(0, 160));
      v.ok(await visiteur.eval("!location.hash.includes('alerte-confirmer')"), 'jeton de confirmation retiré de l\'adresse après usage');
      await capture(visiteur, 'p2-alerte-confirmee-390');
      await visiteur.aller(BASE + '/index.html');
      await visiteur.aller(lien.replace(/^https?:\/\/[^/]+/, BASE));
      await visiteur.attendre("!document.querySelector('[data-lib=avis-alerte]').hidden");
      const bandeauC2 = await visiteur.eval("document.querySelector('[data-lib=avis-alerte]').innerText");
      v.ok(/ne fonctionne plus/.test(bandeauC2) && /déjà cliqué|bien en place/.test(bandeauC2), 'lien de confirmation réutilisé : message clair qui rassure', bandeauC2.replace(/\s+/g, ' ').slice(0, 160));
    }
  } else {
    v.note('double confirmation pas encore livrée : alerte active dès l\'inscription');
  }
  v.egal(Number(valeurSql(`SELECT COUNT(*) FROM lib_alertes WHERE courriel = '${adresseAlerte}' AND notifiee_le IS NULL AND retiree_le IS NULL`)), 1, 'une alerte en attente pour l\'adresse');

  // Le livre revient : les tâches envoient l'avis.
  sql(`UPDATE lib_livres SET stock_physique = 4, version = version + 1 WHERE id = ${livre.id}`);
  env.signalerPouls('catalogue');
  env.taches();
  env.taches();
  const avis = await env.attendreCourriel(adresseAlerte, { sujet: /est disponible|de retour/i, delai: 15000 }).catch(() => null);
  v.ok(Boolean(avis), 'tâches : courriel « disponible » envoyé à l\'adresse inscrite');
  if (avis) {
    const entetes = await env.entetesCourriel(avis.ID);
    v.ok(Boolean(entetes['List-Unsubscribe']), 'courriel d\'alerte : en-tête List-Unsubscribe', Object.keys(entetes));
    v.ok(interditsDans(avis.Subject + avis.Text).length === 0, 'courriel d\'alerte : aucun caractère interdit', interditsDans(avis.Subject + avis.Text));
    v.ok(!/tax/i.test(avis.Text), 'courriel d\'alerte : aucune mention de taxe');
    v.note(`courriel d'alerte : ${/Rose/.test(avis.Text) ? 'prénom saisi repris' : 'sans prénom saisi'} ; sujet « ${avis.Subject} »`);
    const lien = /https?:\/\/[^\s"<>]+#alerte-retirer=[^\s"<>&]+/.exec(avis.Text || avis.HTML)?.[0];
    v.ok(Boolean(lien) && lien.startsWith(BASE), 'courriel d\'alerte : lien de désinscription absolu', lien);
    v.ok(avis.HTML.includes(`/librairie/${livre.slug}`), 'courriel d\'alerte : lien vers la fiche du livre');
    const second2 = await env.courriels({ a: adresseAlerte });
    v.egal(second2.filter((m) => /est disponible|de retour/i.test(m.Subject) && !/confirm/i.test(m.Subject)).length, 1, 'deux passages des tâches : un seul courriel d\'alerte');
    if (lien) {
      await visiteur.aller(BASE + '/index.html');
      await visiteur.aller(lien);
      await visiteur.attendre("!document.querySelector('[data-lib=avis-alerte]').hidden", { message: 'bandeau de désinscription' });
      const bandeau = await visiteur.eval("document.querySelector('[data-lib=avis-alerte]').innerText");
      v.ok(/retirée/.test(bandeau) && bandeau.includes(livre.titre.slice(0, 20)), 'lien de désinscription : bandeau « Alerte retirée » avec le titre', bandeau);
      v.ok(await visiteur.eval("!location.hash.includes('alerte-retirer')"), 'jeton retiré de l\'adresse après usage');
      await capture(visiteur, 'p1-alerte-retiree-390');
      await visiteur.aller(BASE + "/index.html");
      await visiteur.aller(lien);
      await visiteur.attendre("!document.querySelector('[data-lib=avis-alerte]').hidden");
      const bandeau2 = await visiteur.eval("document.querySelector('[data-lib=avis-alerte]').innerText");
      v.ok(/retirée|ne fonctionne plus/.test(bandeau2), 'lien réutilisé : message clair (retrait idempotent)', bandeau2);
      v.ok(await visiteur.eval("document.querySelector('[data-lib=avis-alerte]').closest('[hidden]') === null"), 'lien réutilisé : bandeau visible');
      // Jeton faux : même bandeau d'échec, sans détail.
      await visiteur.aller(BASE + "/index.html");
      await visiteur.aller(`${BASE}/librairie.html#alerte-retirer=${'x'.repeat(43)}`);
      await visiteur.attendre("!document.querySelector('[data-lib=avis-alerte]').hidden");
      v.ok(/ne fonctionne plus/.test(await visiteur.eval("document.querySelector('[data-lib=avis-alerte]').innerText")), 'jeton de désinscription faux : « Ce lien ne fonctionne plus »');
    }
  }
  sql(`UPDATE lib_livres SET stock_physique = 0, version = version + 1 WHERE id = ${livre.id}`);

  /* ---------- Section de l'accueil ---------- */
  await visiteur.taille(1280, 800);
  await visiteur.aller(BASE + '/');
  const accueilVue = await visiteur.attendreSans("!document.querySelector('[data-lib-accueil]').hidden && document.querySelectorAll('[data-lib-accueil-livres] li').length > 0", { delai: 8000 });
  v.ok(accueilVue, 'accueil : section librairie affichée');
  v.egal(await visiteur.eval("document.querySelectorAll('[data-lib-accueil-livres] li').length"), 4, 'accueil : quatre couvertures');
  const liens = await visiteur.eval("[...document.querySelectorAll('[data-lib-accueil-livres] a')].map((a) => a.getAttribute('href'))");
  v.ok(liens.every((l) => /^\/librairie\/[a-z0-9-]+$/.test(l)), 'accueil : liens vers les fiches', liens);
  await visiteur.intercepterRequetes('public.php?r=catalogue', () => ({ statut: 500, corps: '{"ok":false}' }));
  await visiteur.recharger();
  await pause(1500);
  v.ok(await visiteur.eval("document.querySelector('[data-lib-accueil]').hidden"), 'accueil : section masquée si l\'API répond 500');
  await visiteur.arreterInterceptions();

  /* ---------- Confidentialité et 404 ---------- */
  await visiteur.aller(BASE + '/confidentialite.html');
  const texteConf = await visiteur.eval('document.body.innerText');
  v.ok(/librairie/i.test(texteConf) && /commande/i.test(texteConf), 'confidentialité : la librairie est décrite');
  v.ok(interditsDans(texteConf).length === 0, 'confidentialité : aucun caractère interdit', interditsDans(texteConf));
  v.note(`confidentialité : durées de conservation ${/90 jours|12 mois|30 jours/.test(texteConf) ? 'décrites' : 'pas encore décrites (décision du 5 décembre)'}`);
  const r404 = await fetch(BASE + '/une-page-qui-n-existe-pas');
  v.egal(r404.status, 404, 'adresse inconnue : statut 404');
  await visiteur.aller(BASE + '/une-page-qui-n-existe-pas');
  const texte404 = await visiteur.eval('document.body.innerText');
  v.ok(await visiteur.eval("!!document.querySelector('a[href=\"/\"], a[href=\"/index.html\"]')"), 'page 404 : lien vers l\'accueil');
  v.ok(interditsDans(texte404).length === 0, 'page 404 : aucun caractère interdit', interditsDans(texte404));

  const erreurs = visiteur.erreurs({ ignorer: [/status of 404/, /status of 500/, /favicon/] });
  v.ok(erreurs.length === 0, 'console propre (alerte, accueil, confidentialité, 404)', erreurs.slice(0, 5));
  await ctx2.fermer();
}
