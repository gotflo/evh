// Accueil du site (hors librairie) au clavier : le menu mobile fermé ne doit
// jamais recevoir le focus ; ouvert, le focus y entre, le contenu dessous est
// inerte, Échap le referme et rend le focus au bouton du menu.

import { pause } from '../outils/cdp.mjs';
import { coqueDuSite } from '../outils/controles.mjs';

export const titre = 'Accueil du site au clavier : menu mobile fermé hors du parcours, ouvert puis Échap';

// Le défilement vers l'élément peut être doux : on attend qu'il se pose (1,5 s au plus).
const ETAT = `(async () => {
  const el = document.activeElement;
  if (!el || el === document.body) return null;
  const dedans = (b) => b.width > 0 && b.height > 0 && b.bottom > 0 && b.right > 0 && b.top < innerHeight && b.left < innerWidth;
  for (let i = 0; i < 15 && !dedans(el.getBoundingClientRect()); i += 1) await new Promise((f) => setTimeout(f, 100));
  const r = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  return {
    texte: (el.getAttribute('aria-label') || el.textContent || el.getAttribute('title') || '').trim().replace(/\\s+/g, ' ').slice(0, 40),
    balise: el.tagName.toLowerCase() + (typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\\s+/).join('.') : ''),
    position: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)].join(','),
    dansMenu: !!el.closest('.nav-mobile'),
    dansInerte: !!el.closest('[inert]'),
    dansCache: !!el.closest('[aria-hidden=true]'),
    dansDessous: !!el.closest('body > main, body > footer'),
    aLEcran: dedans(r),
    indicateur: (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0) || cs.boxShadow !== 'none',
  };
})()`;

async function parcourir(page, nombre) {
  const vus = [];
  for (let i = 0; i < nombre; i += 1) {
    await page.touche('Tab');
    const e = await page.eval(ETAT);
    if (e) vus.push(e);
  }
  return vus;
}

export default async function ({ navigateur, rapport: v, env }) {
  const ctx = await navigateur.contexte();

  /* ---------- Téléphone : menu fermé ---------- */
  const page = await ctx.page({ largeur: 390, hauteur: 844, mobile: true, echelle: 3 });
  await page.aller(`${env.BASE}/index.html`);
  await page.attendre("!!document.querySelector('.nav-burger')");
  await pause(300);
  const ferme = await page.eval("(() => { const m = document.querySelector('.nav-mobile'); return { inerte: m.inert, cache: m.getAttribute('aria-hidden'), etendu: document.querySelector('.nav-burger').getAttribute('aria-expanded') }; })()");
  v.ok(ferme.inerte === true && ferme.cache === 'true' && ferme.etendu === 'false', 'accueil 390 : menu mobile fermé inerte et caché aux lecteurs d\'écran', ferme);
  v.egal((await coqueDuSite(page)).length, 0, 'accueil 390 : aucun lien d\'une zone cachée atteignable au clavier');

  const parcours = await parcourir(page, 60);
  const dansMenu = parcours.filter((e) => e.dansMenu || e.dansInerte || e.dansCache);
  v.ok(parcours.length > 10, 'accueil 390 : le parcours au clavier avance dans la page', parcours.length);
  v.ok(dansMenu.length === 0, 'accueil 390 : la touche Tab n\'entre jamais dans le menu fermé ni dans une zone inerte', dansMenu.slice(0, 5));
  const horsEcran = parcours.filter((e) => !e.aLEcran);
  v.ok(horsEcran.length === 0, 'accueil 390 : chaque élément qui reçoit le focus est à l\'écran', horsEcran.slice(0, 5));
  // Une carte intégrée (iframe) reçoit le focus pour ses propres commandes, qui dessinent leur indicateur.
  const sansIndicateur = parcours.filter((e) => !e.indicateur && !e.balise.startsWith('iframe'));
  v.ok(sansIndicateur.length === 0, 'accueil 390 : indicateur de focus visible sur chaque arrêt', sansIndicateur.slice(0, 5));

  /* ---------- Téléphone : menu ouvert puis Échap ---------- */
  await page.eval("window.scrollTo({ top: 0, behavior: 'instant' }); document.activeElement?.blur?.()");
  await page.eval("document.querySelector('.nav-burger').focus()");
  await page.touche('Enter');
  await page.attendre("document.querySelector('.nav-burger').getAttribute('aria-expanded') === 'true'", { message: 'menu mobile ouvert au clavier' });
  await pause(400);
  const ouvert = await page.eval("(() => { const m = document.querySelector('.nav-mobile'); return { inerte: m.inert, cache: m.getAttribute('aria-hidden'), mainInerte: !!document.querySelector('body > main')?.inert, piedInerte: !!document.querySelector('body > footer')?.inert }; })()");
  v.ok(ouvert.inerte === false && ouvert.cache === 'false', 'accueil 390 : menu ouvert, ses liens sont actifs', ouvert);
  v.ok(ouvert.mainInerte && ouvert.piedInerte, 'accueil 390 : menu ouvert, le contenu dessous est inerte', ouvert);
  const dansOuvert = await parcourir(page, 14);
  v.ok(dansOuvert.some((e) => e.dansMenu), 'accueil 390 : menu ouvert, la touche Tab entre dans le menu', dansOuvert.slice(0, 4));
  v.ok(dansOuvert.every((e) => !e.dansDessous), 'accueil 390 : menu ouvert, le focus ne va jamais dans le contenu dessous', dansOuvert.filter((e) => e.dansDessous).slice(0, 3));
  // Focus dans le menu, puis Échap.
  await page.eval("document.querySelector('.nav-mobile a')?.focus()");
  await page.touche('Escape');
  await pause(300);
  const apres = await page.eval("({ etendu: document.querySelector('.nav-burger').getAttribute('aria-expanded'), focusBurger: document.activeElement === document.querySelector('.nav-burger'), menuInerte: document.querySelector('.nav-mobile').inert, mainInerte: !!document.querySelector('body > main')?.inert })");
  v.ok(apres.etendu === 'false' && apres.menuInerte && !apres.mainInerte, 'accueil 390 : Échap referme le menu et rend le contenu utilisable', apres);
  v.ok(apres.focusBurger, 'accueil 390 : après Échap, le focus revient au bouton du menu', apres);

  /* ---------- Ordinateur ---------- */
  const large = await ctx.page({ largeur: 1280, hauteur: 800 });
  await large.aller(`${env.BASE}/index.html`);
  await large.attendre("!!document.querySelector('.nav')");
  await pause(300);
  const parcoursLarge = await parcourir(large, 50);
  v.ok(parcoursLarge.filter((e) => e.dansMenu || e.dansInerte || e.dansCache).length === 0, 'accueil 1280 : la touche Tab n\'entre jamais dans le menu mobile caché', parcoursLarge.filter((e) => e.dansMenu).slice(0, 3));
  v.ok(parcoursLarge.filter((e) => !e.aLEcran).length === 0, 'accueil 1280 : chaque élément qui reçoit le focus est à l\'écran', parcoursLarge.filter((e) => !e.aLEcran).slice(0, 5));

  const erreurs = [page, large].flatMap((p) => p.erreurs?.({ ignorer: [/favicon/, /youtube|google|maps|ytimg|gstatic/i] }) ?? []);
  v.ok(erreurs.length === 0, 'accueil : console sans erreur imprévue', erreurs.slice(0, 4));
  await ctx.fermer();
}
