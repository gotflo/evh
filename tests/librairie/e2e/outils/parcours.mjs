// Gestes répétés d'un scénario à l'autre : ouvrir la vitrine, ajouter un
// livre, réserver par les étapes du panier, se connecter à la gestion.

import { pause } from './cdp.mjs';
import { CAPTURES, BASE } from './environnement.mjs';
import { join } from 'node:path';

export const capture = (page, nom, options) => page.capture(join(CAPTURES, `${nom}.png`), options);

/** Vitrine chargée (cartes réelles affichées). */
export async function ouvrirVitrine(page, suffixe = '') {
  await page.aller(`${BASE}/librairie.html${suffixe}`);
  await page.attendre("document.querySelectorAll('[data-lib=grille] .lib-carte:not(.lib-carte--squelette)').length > 0", { message: 'cartes de la vitrine' });
}

/** Fiche d'un livre chargée. */
export async function ouvrirFiche(page, slug) {
  await page.aller(`${BASE}/librairie/${slug}`);
  await page.attendre("document.querySelector('[data-lib=fiche]') && !document.querySelector('[data-lib=fiche]').hasAttribute('aria-busy') || !document.querySelector('[data-lib=etat]').hidden", { message: 'fiche chargée' });
}

export const nombrePanier = (page) => page.eval("Number(document.querySelector('.lib-nav [data-lib-compte]')?.textContent || 0)");

/** Panier posé directement dans le stockage (avant chargement d'une page). */
export async function poserPanier(page, lignes) {
  await page.eval(`localStorage.setItem('evh-lib-panier', ${JSON.stringify(JSON.stringify(lignes))})`);
}

/**
 * Réserve par la page panier (déjà remplie) : coordonnées, retrait, vérification, confirmation.
 * Renvoie la référence affichée.
 */
export async function reserver(page, { prenom = 'Marie', nom = 'Tremblay', courriel, telephone = '418 555-0123', note = '', doubleClic = false } = {}) {
  await page.aller(`${BASE}/librairie-panier.html`);
  await page.attendre("!!document.querySelector('[data-lib=resume-contenu] .btn-primary:not([disabled])')", { message: 'bouton Réserver ces livres actif' });
  await page.cliquer('[data-lib=resume-contenu] .btn-primary');
  await page.attendre("!document.querySelector('[data-lib=form-coordonnees]').hidden");
  await page.saisir('#lib-prenom', prenom);
  await page.saisir('#lib-nom', nom);
  await page.saisir('#lib-courriel', courriel);
  await page.saisir('#lib-telephone', telephone);
  await page.cliquer('[data-lib=form-coordonnees] button[type=submit]');
  await page.attendre("!document.querySelector('[data-lib=form-retrait]').hidden", { message: 'étape retrait' });
  await page.eval("(() => { for (const n of ['retrait', 'paiement']) { const r = document.querySelector('input[name=' + n + ']:checked') || document.querySelector('input[name=' + n + ']'); r && r.click(); } })()");
  if (note) await page.saisir('#lib-note', note);
  await page.cliquer('[data-lib=form-retrait] button[type=submit]');
  await page.attendre("!document.querySelector('[data-lib=form-verification]').hidden", { message: 'étape vérification' });
  if (doubleClic) await page.doubleClic('[data-lib=confirmer]');
  else await page.cliquer('[data-lib=confirmer]');
  await page.attendre("!document.querySelector('[data-lib=confirmation]').hidden", { delai: 20000, message: 'confirmation affichée' });
  return page.eval("document.querySelector('.lib-confirmation-ref strong')?.textContent || ''");
}

/** Connexion à « Mes commandes » dans le navigateur (code lu dans Mailpit). */
export async function connecterMesCommandes(page, env, courriel) {
  await page.aller(`${BASE}/librairie-commandes.html`);
  await page.attendre("!document.querySelector('[data-lib=connexion]').hidden || !document.querySelector('[data-lib=espace]').hidden", { message: 'Mes commandes chargé' });
  if (await page.eval("!document.querySelector('[data-lib=espace]').hidden")) return;
  const debut = Date.now();
  const deja = await env.idsCourriels(courriel);
  await page.saisir('#lib-co-courriel', courriel);
  await page.cliquer('[data-lib=bouton-courriel]');
  await page.attendre("!document.querySelector('[data-lib=form-code]').hidden", { message: 'étape du code' });
  const message = await env.attendreCourriel(courriel, { apres: debut, sujet: /code|connexion/i, exclure: deja });
  await page.saisir('#lib-co-code', env.codeDans(message));
  await page.attendre("!document.querySelector('[data-lib=espace]').hidden", { message: 'espace connecté' });
}

/**
 * Connexion à la gestion dans le navigateur (code lu dans Mailpit).
 * Si l'étape du code échoue (constat C-005) et que « contourner » est vrai,
 * la session est ouverte par l'API et ses cookies posés dans le navigateur,
 * pour pouvoir tester le reste de la gestion ; page.contournement le signale.
 */
export async function connecterGestion(page, env, compte, { seSouvenir = false, contourner = true } = {}) {
  await page.aller(`${BASE}/librairie-gestion.html`);
  await page.attendre("!!document.querySelector('input[name=courriel]') || !!document.querySelector('.g-coquille, .g-barre, nav')", { message: 'écran de connexion' });
  if (!(await page.eval("!!document.querySelector('input[name=courriel]')"))) return;
  const debut = Date.now();
  const deja = await env.idsCourriels(compte.courriel);
  await page.saisir('input[name=courriel]', compte.courriel);
  await page.saisir('input[name=mot_de_passe]', compte.motDePasse);
  await page.cliquer('form button[type=submit]');
  await page.attendre("!!document.querySelector('input[name=code]') || !document.querySelector('input[name=mot_de_passe]')", { message: 'étape du code' });
  if (await page.eval("!!document.querySelector('input[name=code]')")) {
    const message = await env.attendreCourriel(compte.courriel, { apres: debut, exclure: deja });
    const code = env.codeDans(message);
    if (seSouvenir) await page.eval("document.querySelector('input[name=se_souvenir]').checked = true");
    await page.saisir('input[name=code]', code);
    const ok = await page.attendreSans("!document.querySelector('input[name=code]')", { delai: 10000 });
    if (!ok) {
      const texte = await page.eval("document.querySelector('#g-app')?.innerText || ''");
      const lignes = texte.split(/\r?\n/);
      const motif = lignes.find((l) => /a changé|incorrect|expiré|n'est pas bon/i.test(l)) || lignes.find((l) => /code/i.test(l) && l.length < 160) || '';
      if (!contourner) throw new Error(`Connexion refusée à l'étape du code : ${motif}`);
      const { connecterApi } = await import('./gestion.mjs');
      const api = await connecterApi(compte);
      for (const [name, value] of api.cookies) {
        await page.envoyer('Network.setCookie', { name, value, url: `${BASE}/`, httpOnly: true, sameSite: 'Strict' });
      }
      await page.recharger();
      await page.attendre("!!document.querySelector('.g-coquille')", { message: 'gestion ouverte par contournement' });
      page.contournement = motif || 'étape du code refusée';
    }
  }
  await pause(300);
}
