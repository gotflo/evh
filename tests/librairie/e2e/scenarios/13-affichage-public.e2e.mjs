// Affichage des pages publiques et de l'écran de connexion de la gestion aux
// onze tailles d'écran : pas de défilement horizontal, pas de texte coupé ni
// de bouton recouvert, cibles tactiles de 44 px sur mobile, images non
// déformées, aucun caractère interdit. Puis zoom à 200 % et mouvement réduit.

import { capture, poserPanier, connecterMesCommandes } from '../outils/parcours.mjs';
import { controlerAffichage, ponctuation, coqueDuSite, TAILLES, estMobile, COQUE_DU_SITE } from '../outils/controles.mjs';
import { pause, violationsCsp } from '../outils/cdp.mjs';

export const titre = 'Affichage public aux onze tailles, zoom 200 %, mouvement réduit';


export default async function ({ navigateur, rapport: v, env }) {
  const { BASE } = env;
  const { parSlug } = await env.catalogue();
  const cmd = await env.creerCommande({ lignes: [{ livre_id: parSlug['devenir-un-porteur-de-gloire'].id, quantite: 1 }, { livre_id: parSlug['developper-la-mentalite-de-conquete'].id, quantite: 1 }], note: 'Merci beaucoup.' });
  const ctx = await navigateur.contexte();
  const page = await ctx.page({ largeur: 1280, hauteur: 800 });
  await page.aller(`${BASE}/librairie.html`);

  // Témoin du relevé des violations CSP (vérifié après chaque scénario par le lanceur) : un bloc
  // <style> ajouté par script doit être refusé par la CSP de la page et apparaître dans le relevé.
  await page.attendre("document.readyState === 'complete'");
  const avantTemoin = violationsCsp.length;
  const temoin = await page.eval("(() => { const s = document.createElement('style'); s.textContent = 'body { outline: 3px solid red; }'; document.head.append(s); const applique = getComputedStyle(document.body).outlineStyle === 'solid'; s.remove(); return applique; })()");
  await pause(300);
  const vus = violationsCsp.splice(avantTemoin);
  v.ok(!temoin, 'CSP stricte dans le navigateur : un bloc <style> ajouté par script ne s\'applique pas');
  v.ok(vus.length > 0, 'témoin : la violation CSP provoquée apparaît dans le relevé de la console', vus.slice(0, 1));
  await poserPanier(page, [
    { livre_id: parSlug['devenir-un-porteur-de-gloire'].id, quantite: 2 },
    { livre_id: parSlug['12-portes-d-influence-pour-transformer-une-nation'].id, quantite: 1 },
    { livre_id: parSlug['7-secrets-pour-sauver-votre-couple-et-construire-un-mariage-solide-et-heureux-homme'].id, quantite: 1 },
  ]);

  const pages = [
    { nom: 'vitrine', url: '/librairie.html', pret: "document.querySelectorAll('[data-lib=grille] .lib-carte:not(.lib-carte--squelette)').length > 0" },
    { nom: 'fiche', url: '/librairie/7-secrets-pour-sauver-votre-couple-et-construire-un-mariage-solide-et-heureux-homme', pret: "!!document.querySelector('[data-lib=fiche]') && !document.querySelector('[data-lib=fiche]').hasAttribute('aria-busy')" },
    { nom: 'panier', url: '/librairie-panier.html', pret: "document.querySelectorAll('[data-lib=lignes] .lib-ligne').length === 3" },
    { nom: 'suivi', url: cmd.suivi, pret: "!!document.querySelector('.lib-cmd-reference')" },
    { nom: 'mes-commandes-connexion', url: '/librairie-commandes.html', pret: "!document.querySelector('[data-lib=connexion]').hidden" },
    { nom: 'confidentialite', url: '/confidentialite.html', pret: 'document.readyState === "complete"' },
    // Accueil : seule la section de la librairie est contrôlée (le reste de la page est antérieur).
    { nom: 'accueil', url: '/', pret: "!document.querySelector('[data-lib-accueil]').hidden", racine: '[data-lib-accueil]' },
    { nom: 'gestion-connexion', url: '/librairie-gestion.html', pret: "!!document.querySelector('input[name=courriel]')" },
    // Page 404 du site (antérieure à la librairie, aussi servie pour une fiche inconnue) : son fil
    // d'Ariane est celui de toutes les pages du site ; il est mesuré à part et signalé en note.
    { nom: 'introuvable', url: '/page-inexistante', pret: 'document.readyState === "complete"', exclure: `${COQUE_DU_SITE}, .breadcrumb` },
    // Fiche inconnue : page de la librairie (librairie-introuvable.html, revue du 6 décembre), contrôlée en entier.
    { nom: 'fiche-inconnue', url: '/librairie/livre-qui-n-existe-pas', pret: 'document.readyState === "complete"' },
  ];
  const ariane = new Set();
  const vedette = new Set();

  const coque = new Set();
  const resultats = Object.fromEntries(pages.map((p) => [p.nom, { debordement: [], cibles: [], coupes: [], masques: [], images: [], interdits: [] }]));
  for (const [l, h] of TAILLES) {
    const mobile = estMobile(l, h);
    await page.taille(l, h, { mobile, echelle: mobile ? 2 : 1 });
    for (const p of pages) {
      await page.aller(BASE + p.url);
      const pret = await page.attendreSans(p.pret, { delai: 8000 });
      if (!pret) {
        resultats[p.nom].debordement.push(`${l}x${h} : page pas prête`);
        continue;
      }
      await pause(250);
      const r = await controlerAffichage(page, { mobile, racine: p.racine, exclure: p.exclure });
      const res = resultats[p.nom];
      if (p.nom === 'vitrine') coque.add(`${l}x${h} : ${(await coqueDuSite(page)).length} lien(s)`);
      // Titre du livre du moment : lien sous 44 px admis seulement si une cible équivalente
      // (même adresse, 44 px au moins, non masquée) existe dans la même carte (WCAG 2.5.5, « équivalent »).
      if (p.nom === 'vitrine' && r.cibles.length) {
        const equivalent = await page.eval("(() => { const a = document.querySelector('.lib-vedette-nom a'); if (!a) return null; const ok = [...document.querySelectorAll('.lib-vedette-carte a')].some((x) => { if (x === a || x.getAttribute('href') !== a.getAttribute('href') || x.closest('[aria-hidden=true]')) return false; const b = x.getBoundingClientRect(); return b.width >= 44 && b.height >= 44; }); return ok ? a.textContent.trim().replace(/\\s+/g, ' ').slice(0, 40) : null; })()");
        if (equivalent) {
          const avant = r.cibles.length;
          r.cibles = r.cibles.filter((x) => !x.startsWith(`a « ${equivalent} »`));
          if (r.cibles.length < avant) vedette.add(`${l}x${h}`);
        }
      }
      if (p.nom === 'introuvable' && mobile) ariane.add(await page.eval("[...document.querySelectorAll('.breadcrumb a')].map((a) => { const b = a.getBoundingClientRect(); return a.textContent.trim() + ' ' + Math.round(b.width) + 'x' + Math.round(b.height); }).join(', ')"));
      if (r.debordement.deborde) res.debordement.push(`${l}x${h} : ${r.debordement.scrollWidth}px ${r.debordement.coupables.slice(0, 3).join(' ; ')}`);
      if (r.cibles.length) res.cibles.push(`${l}x${h} : ${r.cibles.slice(0, 6).join(' ; ')}`);
      if (r.coupes.length) res.coupes.push(`${l}x${h} : ${r.coupes.slice(0, 4).join(' ; ')}`);
      if (r.masques.length) res.masques.push(`${l}x${h} : ${r.masques.slice(0, 4).join(' ; ')}`);
      if (r.images.length) res.images.push(`${l}x${h} : ${r.images.slice(0, 3).join(' ; ')}`);
      if (r.interdits.length) res.interdits.push(`${l}x${h} : ${r.interdits.slice(0, 3).join(' ; ')}`);
      if ([320, 375, 768, 1280, 2560, 812].includes(l)) await capture(page, `p1-taille-${p.nom}-${l}x${h}`, { pleinePage: l <= 414 || l === 812 ? false : true });
    }
  }
  for (const p of pages) {
    const res = resultats[p.nom];
    v.ok(res.debordement.length === 0, `${p.nom} : aucun défilement horizontal aux onze tailles`, res.debordement);
    v.ok(res.cibles.length === 0, `${p.nom} : cibles tactiles de 44 px au moins sur mobile et tablette`, res.cibles);
    v.ok(res.coupes.length === 0, `${p.nom} : aucun texte coupé`, res.coupes);
    v.ok(res.masques.length === 0, `${p.nom} : aucun élément cliquable recouvert`, res.masques);
    v.ok(res.images.length === 0, `${p.nom} : images non déformées`, res.images);
    v.ok(res.interdits.length === 0, `${p.nom} : aucun caractère interdit à l'écran`, res.interdits);
  }

  const visibles = [...coque].filter((x) => !/^\S+ : 0 lien/.test(x));
  if (visibles.length) v.note(`coque du site (hors librairie) : liens du menu mobile fermé (aria-hidden) encore atteignables au clavier : ${visibles.join(' ; ')}`);
  const petitsAriane = [...ariane].filter((x) => /x(\d+)/.test(x) && Number(/x(\d+)/.exec(x)[1]) < 44);
  if (vedette.size) v.note(`vitrine : titre du livre du moment sous 44 px de haut (${[...vedette].join(', ')}), admis : « Voir le livre » mène au même endroit avec 44 px (préférence, pas un défaut)`);
  if (petitsAriane.length) v.note(`page 404 du site (hors librairie) : fil d'Ariane sous 44 px sur mobile : ${petitsAriane.join(' ; ')}`);

  // Ponctuation et textes à 1280.
  const donnees = JSON.stringify(Object.values(parSlug)).replace(/\s+/g, ' ');
  await page.taille(1280, 800);
  for (const p of pages) {
    await page.aller(BASE + p.url);
    await page.attendreSans(p.pret, { delai: 8000 });
    const ponct = await ponctuation(page, { racine: p.racine });
    // Les titres et résumés des livres sont des données saisies par l'équipe, pas des textes du site.
    const deDonnees = (x) => { const c = /« (.*) »$/.exec(x)?.[1] ?? ''; const i = c.indexOf('...'); return i >= 0 && donnees.includes(c.slice(Math.max(0, i - 10), i + 3)); };
    for (const x of ponct.filter(deDonnees)) v.note(`${p.nom} : ${x} (donnée du catalogue, pas un texte du site)`);
    const utiles = ponct.filter((x) => !deDonnees(x) && !/mention de taxe : « .*(taxe|TPS|TVQ).*(aucune|sans|pas de)/i.test(x));
    v.ok(utiles.length === 0, `${p.nom} : ponctuation française et aucune mention de taxe`, utiles);
  }

  // Tiroir du panier et étapes de la réservation sur petit écran.
  await page.taille(360, 740, { mobile: true, echelle: 2 });
  await page.aller(`${BASE}/librairie.html`);
  await page.attendre(pages[0].pret);
  await page.cliquer('.lib-nav [data-lib-compte]');
  const tiroirOuvert = await page.attendreSans("!!document.querySelector('[data-lib=tiroir][open]')", { delai: 4000 });
  if (!tiroirOuvert) await page.eval("document.querySelector('[data-lib=ouvrir-panier], .lib-panier-bouton, [aria-controls*=tiroir]')?.click()");
  await page.attendreSans("!!document.querySelector('[data-lib=tiroir][open]')", { delai: 4000 });
  await pause(500);
  const tiroir = await controlerAffichage(page, { mobile: true, racine: '[data-lib=tiroir]' });
  v.ok(!tiroir.debordement.deborde && tiroir.coupes.length === 0 && tiroir.cibles.length === 0, 'tiroir du panier à 360 px : sans débordement, texte coupé ni petite cible', tiroir, tiroir.cibles.some((x) => x.startsWith('input.lib-qte-champ')) ? 'C-010' : null);
  await capture(page, 'p1-taille-tiroir-360x740');
  await page.touche('Escape');
  await page.aller(`${BASE}/librairie-panier.html`);
  await page.attendre(pages[2].pret);
  await page.cliquer('[data-lib=resume-contenu] .btn-primary');
  await page.attendre("!document.querySelector('[data-lib=form-coordonnees]').hidden");
  const etape = await controlerAffichage(page, { mobile: true });
  v.ok(!etape.debordement.deborde && etape.cibles.length === 0, 'étape « coordonnées » à 360 px : sans débordement ni petite cible', etape);
  await capture(page, 'p1-taille-coordonnees-360x740', { pleinePage: true });

  // Mes commandes connecté, à 320 px.
  await page.taille(320, 640, { mobile: true, echelle: 2 });
  await connecterMesCommandes(page, env, cmd.corps.client.courriel);
  await page.attendre("document.querySelectorAll('.lib-cmd-liste > li').length > 0");
  const espace = await controlerAffichage(page, { mobile: true });
  v.ok(!espace.debordement.deborde && espace.cibles.length === 0 && espace.coupes.length === 0, 'Mes commandes connecté à 320 px : sans débordement, petite cible ni texte coupé', espace);
  await capture(page, 'p1-taille-mes-commandes-320x640', { pleinePage: true });

  // Zoom à 200 % (fenêtre de 1280 x 800 : 640 x 400 en pixels CSS).
  const zoom = [];
  await page.taille(640, 400, { echelle: 2 });
  for (const p of pages) {
    await page.aller(BASE + p.url);
    if (!(await page.attendreSans(p.pret, { delai: 8000 }))) continue;
    // Même portée qu'aux onze tailles (sur l'accueil, la section de la librairie seulement).
    const r = await controlerAffichage(page, { racine: p.racine, exclure: p.exclure });
    if (r.debordement.deborde || r.coupes.length || r.masques.length) zoom.push(`${p.nom} : ${JSON.stringify({ d: r.debordement.coupables.slice(0, 2), c: r.coupes.slice(0, 2), m: r.masques.slice(0, 2) })}`);
  }
  v.ok(zoom.length === 0, 'zoom à 200 % : aucune page ne déborde ni ne coupe de texte', zoom);
  await capture(page, 'p1-zoom-200-gestion-connexion');

  // Mouvement réduit : aucune animation longue, pas de défilement doux.
  await page.taille(1280, 800);
  await page.media([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await page.aller(`${BASE}/librairie.html`);
  await page.attendre(pages[0].pret);
  await page.cliquer('[data-lib=grille] .lib-carte .lib-ajout');
  await pause(150);
  const animations = await page.eval("document.getAnimations().filter((a) => { const t = a.effect?.getTiming?.(); return t && Number(t.duration) > 50 && a.playState === 'running'; }).map((a) => (a.animationName || a.transitionProperty || 'animation') + ' ' + a.effect.getTiming().duration + ' ms sur ' + (a.effect.target?.className || a.effect.target?.tagName))");
  v.ok(animations.length === 0, 'mouvement réduit : aucune animation de plus de 50 ms', animations.slice(0, 6));
  // page-panier.js demande behavior 'auto' quand le mouvement est réduit ; 'auto' reprend la valeur CSS
  // de html : si elle vaut smooth, le saut est quand même animé (scrollY pas encore arrivé juste après l'appel).
  const defilement = await page.eval("(() => { const avant = scrollY; window.scrollTo({ top: 600, behavior: 'auto' }); const juste = scrollY; window.scrollTo({ top: avant, behavior: 'instant' }); return { css: getComputedStyle(document.documentElement).scrollBehavior, demande: 600, aussitot: Math.round(juste) }; })()");
  v.ok(defilement.css !== 'smooth' && defilement.aussitot === defilement.demande, 'mouvement réduit : pas de défilement doux (saut immédiat demandé par le code)', defilement, 'C-009');
  await page.media([]);
  await ctx.fermer();
}
