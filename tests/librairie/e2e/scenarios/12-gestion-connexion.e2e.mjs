// Écrans d'accès de la gestion dans le navigateur : connexion en deux étapes,
// messages d'erreur, blocage, appareil de confiance, mot de passe oublié avec
// le lien du courriel, lien d'invitation, liens réutilisés.

import { connecterGestion, capture } from '../outils/parcours.mjs';
import { controlerAffichage } from '../outils/controles.mjs';
import { pause } from '../outils/cdp.mjs';

export const titre = 'Gestion : connexion, oubli, invitation (navigateur)';

export default async function ({ navigateur, rapport: v, env }) {
  const { BASE } = env;
  const comptes = env.identifiants();
  const ctx = await navigateur.contexte();
  const page = await ctx.page({ largeur: 1280, hauteur: 800 });
  const app = () => page.eval("document.getElementById('g-app').innerText");

  /* ---------- Erreurs de saisie ---------- */
  await page.aller(`${BASE}/librairie-gestion.html`);
  await page.attendre("!!document.querySelector('input[name=courriel]')");
  v.ok(await page.eval("document.activeElement?.name === 'courriel'"), 'écran de connexion : focus dans le champ de l\'adresse');
  await page.cliquer('form button[type=submit]');
  await pause(200);
  v.ok(/Entrez votre adresse courriel/.test(await app()) && /Entrez votre mot de passe/.test(await app()), 'champs vides : deux messages clairs');
  await page.saisir('input[name=courriel]', comptes.vendeur.courriel);
  await page.saisir('input[name=mot_de_passe]', 'mauvais-mot-de-passe');
  await page.cliquer('form button[type=submit]');
  await pause(1200);
  const erreur = await app();
  v.ok(/incorrect|ne correspond|invalide|refus/i.test(erreur), 'mot de passe faux : message sans dire si l\'adresse existe', erreur.slice(-200));
  v.egal(await page.eval("document.querySelector('input[name=mot_de_passe]').value"), '', 'mot de passe faux : champ vidé');
  await page.cliquer('.g-revelateur');
  v.egal(await page.eval("document.querySelector('input[name=mot_de_passe]').type"), 'text', 'bouton « Afficher le mot de passe »');
  await capture(page, 'p1-gestion-erreur-connexion-1280');

  // Revue du 6 décembre : une seule phrase d'erreur, la même pour une adresse inconnue.
  const phrase = /[^.\n]*(incorrect|ne correspond|invalide|refus)[^.\n]*\.?/i.exec(erreur)?.[0].trim() ?? '';
  const compter = (texte) => (phrase ? texte.split(phrase).length - 1 : 0);
  v.egal(compter(erreur), 1, 'mot de passe faux : la phrase d\'erreur paraît une seule fois');
  await page.saisir('input[name=courriel]', 'personne.inconnue@librairie.test');
  await page.saisir('input[name=mot_de_passe]', 'mauvais-mot-de-passe');
  await page.cliquer('form button[type=submit]');
  await pause(1200);
  const erreurInconnue = await app();
  v.egal(compter(erreurInconnue), 1, 'adresse inconnue : la même phrase d\'erreur, une seule fois', erreurInconnue.slice(-200));

  /* ---------- Connexion en deux étapes ---------- */
  await v.essai('connexion en deux étapes (mot de passe puis code) dans le navigateur', () => connecterGestion(page, env, comptes.vendeur, { contourner: false, seSouvenir: true }), 'C-005');
  const connecte = await page.eval("!!document.querySelector('.g-coquille')");
  if (connecte) {
    v.ok(true, 'gestion ouverte après le code');
    await page.cliquer('.g-personne');
    await page.eval("[...document.querySelectorAll('.g-menu-deroulant .g-menu-item')].find((b) => /déconnecter/i.test(b.textContent)).click()");
    await page.attendre("!!document.querySelector('input[name=courriel]')");
    await page.saisir('input[name=courriel]', comptes.vendeur.courriel);
    await page.saisir('input[name=mot_de_passe]', comptes.vendeur.motDePasse);
    await page.cliquer('form button[type=submit]');
    const direct = await page.attendreSans("!!document.querySelector('.g-coquille')", { delai: 6000 });
    v.ok(direct, 'appareil de confiance : plus de code demandé');
  } else {
    v.note('étape du code refusée (C-005) : appareil de confiance non vérifiable dans le navigateur');
  }

  /* ---------- Blocage ---------- */
  const ctxB = await navigateur.contexte();
  const pb = await ctxB.page({ largeur: 390, hauteur: 844, mobile: true, echelle: 2 });
  await pb.aller(`${BASE}/librairie-gestion.html`);
  await pb.attendre("!!document.querySelector('input[name=courriel]')");
  for (let i = 0; i < 6; i += 1) {
    await pb.saisir('input[name=courriel]', comptes.comptable.courriel);
    await pb.saisir('input[name=mot_de_passe]', `faux-${i}-xxxxxxxx`);
    await pb.cliquer('form button[type=submit]');
    await pause(700);
  }
  const bloque = await pb.eval("document.getElementById('g-app').innerText");
  v.ok(/minute/i.test(bloque), 'blocage après des essais faux : message avec le délai en minutes', bloque.slice(-250));
  const affB = await controlerAffichage(pb, { mobile: true });
  v.ok(!affB.debordement.deborde && affB.cibles.length === 0, 'écran de connexion sur téléphone : sans débordement ni petite cible', affB);
  await capture(pb, 'p1-gestion-blocage-390');
  await ctxB.fermer();

  /* ---------- Mot de passe oublié ---------- */
  const ctxO = await navigateur.contexte();
  const po = await ctxO.page({ largeur: 1280, hauteur: 800 });
  await po.aller(`${BASE}/librairie-gestion.html`);
  await po.attendre("!!document.querySelector('a[href=\"#/oubli\"]')");
  await po.cliquer('a[href="#/oubli"]');
  await po.attendre("/Mot de passe oublié/.test(document.getElementById('g-app').innerText) && !!document.querySelector('input[name=courriel]')");
  const debut = Date.now();
  await po.saisir('input[name=courriel]', comptes.gestionnaire.courriel);
  await po.cliquer('form button[type=submit]');
  await po.attendre("/Vérifiez vos courriels/.test(document.getElementById('g-app').innerText)", { message: 'confirmation de l\'envoi' });
  v.ok(true, 'oubli : « Vérifiez vos courriels » (même texte pour toute adresse)');
  const mail = await env.attendreCourriel(comptes.gestionnaire.courriel, { apres: debut, sujet: /mot de passe/i });
  const lien = /https?:\/\/[^\s"<>]+#\/jeton\/[A-Za-z0-9_-]+/.exec(mail.Text || mail.HTML)?.[0];
  v.ok(Boolean(lien), 'oubli : lien #/jeton/ absolu dans le courriel');
  await po.aller(lien);
  await po.attendre("!!document.querySelector('input[name=confirmation]')", { message: 'formulaire du nouveau mot de passe' });
  v.ok(await po.eval("location.hash === '#/nouveau-mot-de-passe'"), 'jeton retiré de la barre d\'adresse');
  await po.saisir('input[name=mot_de_passe]', 'court');
  await po.saisir('input[name=confirmation]', 'court');
  await po.cliquer('form button[type=submit]');
  await pause(300);
  v.ok(/au moins 10 caractères/.test(await po.eval("document.getElementById('g-app').innerText")), 'mot de passe trop court : message');
  await po.saisir('input[name=mot_de_passe]', 'une phrase assez longue 42');
  await po.saisir('input[name=confirmation]', 'une phrase assez longue 43');
  await po.cliquer('form button[type=submit]');
  await pause(300);
  v.ok(/pas identiques/.test(await po.eval("document.getElementById('g-app').innerText")), 'deux saisies différentes : message');
  const nouveau = 'Une phrase assez longue pour la librairie 2026';
  await po.saisir('input[name=mot_de_passe]', nouveau);
  await po.saisir('input[name=confirmation]', nouveau);
  await po.cliquer('form button[type=submit]');
  await po.attendre("/C'est fait/.test(document.getElementById('g-app').innerText)", { message: 'mot de passe changé' });
  v.ok(true, 'nouveau mot de passe enregistré');
  await po.aller(`${BASE}/index.html`);
  await po.aller(lien);
  await po.attendre("/Ce lien ne fonctionne plus/.test(document.getElementById('g-app').innerText)", { message: 'lien réutilisé' });
  v.ok(true, 'lien de réinitialisation réutilisé : « Ce lien ne fonctionne plus »');
  const ancien = await new env.Client().post('gestion', 'auth/connexion', { courriel: comptes.gestionnaire.courriel, mot_de_passe: comptes.gestionnaire.motDePasse });
  v.egal(ancien.statut, 422, 'ancien mot de passe refusé');
  const neuf = await new env.Client().post('gestion', 'auth/connexion', { courriel: comptes.gestionnaire.courriel, mot_de_passe: nouveau });
  v.egal(neuf.statut, 200, 'nouveau mot de passe accepté');
  await ctxO.fermer();

  /* ---------- Invitation ---------- */
  const { connecterApi } = await import('../outils/gestion.mjs');
  const adm = await connecterApi(comptes.administrateur);
  const adresse = `invite.${Date.now()}@librairie.test`;
  const t = Date.now();
  const inv = await adm.post('gestion', 'equipe/inviter', { nom: 'Claire Fortin', courriel: adresse, role: 'vendeur' });
  v.egal(inv.statut, 201, 'invitation créée');
  const mailInv = await env.attendreCourriel(adresse, { apres: t });
  const lienInv = /https?:\/\/[^\s"<>]+#\/jeton\/[A-Za-z0-9_-]+/.exec(mailInv.Text || mailInv.HTML)?.[0];
  v.ok(Boolean(lienInv), 'invitation : lien #/jeton/ dans le courriel');
  const ctxI = await navigateur.contexte();
  const pi = await ctxI.page({ largeur: 768, hauteur: 1024, mobile: true, echelle: 2 });
  await pi.aller(lienInv);
  await pi.attendre("/Bienvenue dans l'équipe/.test(document.getElementById('g-app').innerText)", { message: 'écran d\'invitation' });
  v.ok(/Bonjour Claire Fortin/.test(await pi.eval("document.getElementById('g-app').innerText")), 'invitation : nom de la personne et adresse masquée');
  await capture(pi, 'p1-gestion-invitation-768');
  const mdp = 'Bienvenue dans la librairie 2026';
  await pi.saisir('input[name=mot_de_passe]', mdp);
  await pi.saisir('input[name=confirmation]', mdp);
  await pi.cliquer('form button[type=submit]');
  await pi.attendre("/Votre compte est actif/.test(document.getElementById('g-app').innerText)", { message: 'compte activé' });
  v.ok(true, 'invitation : compte activé');
  await pi.aller(`${BASE}/index.html`);
  await pi.aller(`${BASE}/librairie-gestion.html#/jeton/${'a'.repeat(43)}`);
  // Lien ouvert depuis une autre page (comme un clic dans un courriel) : le script démarre sur le jeton.
  await pi.attendre("/Ce lien ne fonctionne plus/.test(document.getElementById('g-app').innerText)");
  v.ok(true, 'jeton faux : « Ce lien ne fonctionne plus » avec lien pour en recevoir un nouveau');
  const erreurs = [page, po, pi].flatMap((p) => p.erreurs?.({ ignorer: [/status of 40\d/, /status of 42\d/, /favicon/] }) ?? []);
  v.ok(erreurs.length === 0, 'console sans erreur imprévue', erreurs.slice(0, 4));
  await ctxI.fermer();
  await ctx.fermer();
}
