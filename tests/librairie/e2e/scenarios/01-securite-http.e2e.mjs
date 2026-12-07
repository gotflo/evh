// Sécurité vue de l'extérieur, sans navigateur : en-têtes de chaque page,
// accès direct au code interne et aux fichiers sensibles, origine, type de
// contenu, taille, méthodes, corps malformés, réponses sans fuite technique.

export const titre = 'Sécurité HTTP : en-têtes, chemins, origine, formats';

// Depuis le 6 décembre (revue du socle) : plus de 'unsafe-inline' dans style-src.
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

export default async function ({ rapport: v, env }) {
  const { BASE, Client } = env;
  const brut = async (chemin, options = {}) => {
    const r = await fetch(BASE + chemin, { redirect: 'manual', ...options });
    return { statut: r.status, entetes: r.headers, texte: await r.text() };
  };

  /* ---------- En-têtes des pages ---------- */
  const { parSlug } = await env.catalogue();
  const slug = 'devenir-un-porteur-de-gloire';
  const pages = [
    ['/librairie.html', 'camera=()'],
    ['/librairie', 'camera=()'],
    ['/librairie-panier.html', 'camera=()'],
    ['/librairie-suivi.html', 'camera=()'],
    ['/librairie-commandes.html', 'camera=()'],
    ['/librairie-livre.html', 'camera=()'],
    [`/librairie/${slug}`, 'camera=()'],
    ['/librairie-gestion.html', 'camera=(self)'],
  ];
  for (const [chemin, camera] of pages) {
    const r = await brut(chemin);
    v.egal(r.statut, 200, `${chemin} répond 200`);
    v.egal(r.entetes.get('content-security-policy'), CSP, `${chemin} : CSP exacte du plan`);
    v.egal(r.entetes.get('x-content-type-options'), 'nosniff', `${chemin} : nosniff`);
    v.egal(r.entetes.get('referrer-policy'), 'same-origin', `${chemin} : Referrer-Policy`);
    v.egal(r.entetes.get('permissions-policy'), camera, `${chemin} : Permissions-Policy`);
    v.ok(!/<script(?![^>]*\bsrc=)(?![^>]*application\/(ld\+)?json)[^>]*>/i.test(r.texte), `${chemin} : aucun script en ligne exécutable`);
    // Sans 'unsafe-inline', un bloc <style> ou un attribut style="" du HTML serait ignoré par le navigateur.
    const styles = [...r.texte.matchAll(/<style\b|\sstyle\s*=\s*["']/gi)].map((m) => r.texte.slice(Math.max(0, m.index - 40), m.index + 60).replace(/\s+/g, ' '));
    v.ok(styles.length === 0, `${chemin} : aucun style en ligne dans le HTML (bloqué par la CSP)`, styles.slice(0, 3));
  }
  for (const chemin of ['/confidentialite.html', '/', '/page-qui-n-existe-pas']) {
    const r = await brut(chemin);
    v.note(`${chemin} : ${r.statut}, CSP ${r.entetes.get('content-security-policy') ? 'présente' : 'absente'}, nosniff ${r.entetes.get('x-content-type-options') ?? 'absent'}`);
  }
  const quatre = await brut('/librairie/livre-qui-n-existe-pas');
  v.egal(quatre.statut, 404, 'fiche inconnue : 404');
  v.ok(/<html/i.test(quatre.texte), 'fiche inconnue : page 404 du site');
  // P15 : la 404 d'une fiche a les mêmes en-têtes que la fiche, plus X-Robots-Tag: noindex.
  v.egal(quatre.entetes.get('content-security-policy'), CSP, 'fiche inconnue : CSP de la fiche');
  v.egal(quatre.entetes.get('x-content-type-options'), 'nosniff', 'fiche inconnue : nosniff');
  v.egal(quatre.entetes.get('referrer-policy'), 'same-origin', 'fiche inconnue : Referrer-Policy');
  v.egal(quatre.entetes.get('permissions-policy'), 'camera=()', 'fiche inconnue : Permissions-Policy');
  v.ok(/noindex/i.test(quatre.entetes.get('x-robots-tag') || ''), `fiche inconnue : X-Robots-Tag noindex (${quatre.entetes.get('x-robots-tag')})`);
  // Revue du 6 décembre : la page servie est librairie-introuvable.html, avec un lien vers le catalogue.
  v.ok(/<a\b[^>]*href="\/librairie(\.html)?\/?"/.test(quatre.texte), 'fiche inconnue : lien vers le catalogue dans la page 404');

  /* ---------- Méta de la fiche servie par PHP ---------- */
  const fiche = await brut(`/librairie/${slug}`);
  const livre = parSlug[slug];
  v.ok(fiche.texte.includes(`data-slug="${slug}"`), 'fiche : data-slug posé sur body');
  v.ok(fiche.texte.includes(`<link rel="canonical" href="${BASE}/librairie/${slug}"`), 'fiche : canonical absolu (LIBRAIRIE_URL)');
  v.ok(/<meta property="og:type" content="book"/.test(fiche.texte), 'fiche : og:type book');
  v.ok(new RegExp(`<meta property="og:image" content="${BASE}/medias/librairie/[0-9]+-[a-f0-9]{8}-partage\\.jpg"`).test(fiche.texte), 'fiche : og:image absolue vers -partage.jpg');
  v.ok(/<script type="application\/ld\+json">[^<]*"@type":"Book"/.test(fiche.texte), 'fiche : JSON-LD Book');
  v.ok(/name="robots" content="index,\s?follow/.test(fiche.texte), 'fiche : robots index,follow');
  v.ok(fiche.texte.includes(livre.titre.replace(/'/g, '&#039;')) || fiche.texte.includes(livre.titre), 'fiche : titre du livre dans les méta');
  const ogImage = /<meta property="og:image" content="([^"]+)"/.exec(fiche.texte)?.[1];
  if (ogImage) {
    const image = await fetch(ogImage);
    v.egal(image.status, 200, 'image de partage servie');
    v.ok(/image\/jpeg/.test(image.headers.get('content-type') ?? ''), 'image de partage en JPEG');
  }
  const statique = await brut(`/librairie-livre.html?livre=${slug}`);
  v.ok(/name="robots" content="noindex/.test(statique.texte), 'page de repli librairie-livre.html en noindex');

  /* ---------- Accès direct au code interne et aux fichiers sensibles ---------- */
  const interdits = [
    '/api/_lib/bootstrap.php', '/api/_lib/', '/api/_lib/Librairie/Socle/Base.php', '/api/librairie/.htaccess',
    '/api/librairie/../_lib/bootstrap.php', '/api/librairie/%2e%2e/_lib/bootstrap.php', '/api/librairie/public.php/extra',
    '/api/_lib/cli/librairie-taches.php', '/api/_lib%2fbootstrap.php', '/api/./_lib/bootstrap.php',
  ];
  for (const chemin of interdits) {
    const r = await brut(chemin);
    v.ok([400, 403, 404].includes(r.statut), `${chemin} refusé (${r.statut})`);
  }
  for (const chemin of ['/api//_lib/bootstrap.php', '/API/_LIB/bootstrap.php', '/Api/_lib/Librairie/Socle/Base.php', '/api/Librairie/public.php?r=pouls']) {
    const r = await brut(chemin);
    v.ok([400, 403, 404].includes(r.statut), `${chemin} refusé par le routeur de développement (${r.statut})`, null, 'C-001');
  }
  for (const chemin of ['/server/librairie-schema.sql', '/librairie-schema.sql', '/.env', '/api/.env', '/evh_private/.env', '/.git/config', '/server/librairie/PLAN.md', '/tests/librairie/donnees-dev.php']) {
    const r = await brut(chemin);
    v.ok(r.statut === 404 || r.statut === 403, `${chemin} introuvable (${r.statut})`);
    v.ok(!/DB_PASSWORD|LIBRAIRIE_SECRET|CREATE TABLE/.test(r.texte), `${chemin} : aucun secret ni schéma dans la réponse`);
  }

  /* ---------- couverture.php : noms piégés ---------- */
  const pieges = ['../../.env', '..%2F..%2F.env', '....//....//.env', '1-zzzzzzzz-360.webp', '1-00000000-360.webp.php',
    '%00', '1-00000000-360.webp%00.php', 'C:/Windows/win.ini', '..\\..\\.env', '1-00000000-360.WEBP'];
  for (const f of pieges) {
    const r = await brut(`/api/librairie/couverture.php?f=${f}`);
    v.ok(r.statut === 404 || r.statut === 400, `couverture.php?f=${f} refusé (${r.statut})`);
    v.ok(r.texte.length < 200 && !/\[extensions\]|DB_|<\?php/.test(r.texte), `couverture.php?f=${f} : rien de lu`);
  }
  const vraie = livre.couverture?.petite?.split('/').pop();
  if (vraie) {
    const r = await fetch(`${BASE}/api/librairie/couverture.php?f=${vraie}`);
    v.egal(r.status, 200, 'couverture.php sert une couverture existante');
    v.ok(/immutable/.test(r.headers.get('cache-control') ?? ''), 'couverture : cache immuable');
    v.egal(r.headers.get('x-content-type-options'), 'nosniff', 'couverture : nosniff');
  }
  for (const nom of ['x.php', 'x.html', '..%2f..%2findex.html']) {
    const r = await brut(`/medias/librairie/${nom}`);
    v.ok(r.statut >= 400, `/medias/librairie/${nom} refusé (${r.statut})`);
  }

  /* ---------- page-livre.php : slugs piégés ---------- */
  for (const s of ['%3Cscript%3E', '..%2F..%2F.env', 'a'.repeat(191), 'ABC', 'x%22onload%3D1']) {
    const r = await brut(`/api/librairie/page-livre.php?slug=${s}`);
    v.ok(r.statut === 404 || r.statut === 400, `page-livre.php?slug=${s.slice(0, 20)} refusé (${r.statut})`);
    v.ok(!/<script>|onload=1/.test(r.texte), `page-livre.php?slug=${s.slice(0, 20)} : slug non recopié tel quel`);
  }

  /* ---------- Origine, type de contenu, taille, méthodes ---------- */
  const c = new Client();
  const corpsPanier = { lignes: [{ livre_id: livre.id, quantite: 1 }] };
  const cas = [
    ['sans Origin', { Origin: null }, 403],
    ['Origin étrangère', { Origin: 'http://evil.test' }, 403],
    ['Origin null', { Origin: 'null' }, 403],
    ['Origin voisine (autre port)', { Origin: 'http://127.0.0.1:8099' }, 403],
    ['Origin avec chemin', { Origin: 'http://127.0.0.1:8093.evil.test' }, 403],
    ['sans Origin, Sec-Fetch-Site cross-site', { Origin: null, 'Sec-Fetch-Site': 'cross-site' }, 403],
    ['sans Origin, Sec-Fetch-Site same-site', { Origin: null, 'Sec-Fetch-Site': 'same-site' }, 403],
    ['sans Origin, Sec-Fetch-Site same-origin', { Origin: null, 'Sec-Fetch-Site': 'same-origin' }, 200],
    ['text/plain', { 'Content-Type': 'text/plain' }, 415],
    ['formulaire', { 'Content-Type': 'application/x-www-form-urlencoded' }, 415],
    ['multipart', { 'Content-Type': 'multipart/form-data; boundary=x' }, 415],
    ['sans Content-Type', { 'Content-Type': null }, 415],
    ['application/json; charset=utf-8', { 'Content-Type': 'application/json; charset=utf-8' }, 200],
  ];
  for (const [nom, entetes, attendu] of cas) {
    const r = await c.post('public', 'panier', corpsPanier, { entetes });
    v.egal(r.statut, attendu, `panier ${nom} : ${attendu}`);
  }
  for (const point of ['client', 'gestion']) {
    const route = point === 'client' ? 'code' : 'auth/connexion';
    const r = await c.post(point, route, { courriel: 'x@exemple.test' }, { entetes: { Origin: 'http://evil.test' } });
    v.egal(r.statut, 403, `${point}.php ${route} avec Origin étrangère : 403`);
    const t = await c.post(point, route, { courriel: 'x@exemple.test' }, { entetes: { 'Content-Type': 'text/plain' } });
    v.egal(t.statut, 415, `${point}.php ${route} en text/plain : 415`);
  }

  const gros = { lignes: [{ livre_id: livre.id, quantite: 1 }], bourrage: 'x'.repeat(2 * 1024 * 1024) };
  const r413 = await c.post('public', 'panier', gros);
  v.egal(r413.statut, 413, 'corps de 2 Mo : 413');
  const r413b = await c.post('public', 'commande', { ...gros, cle_idempotence: env.uuid() });
  v.egal(r413b.statut, 413, 'commande de 2 Mo : 413');

  const malformes = [
    ['JSON coupé', '{"lignes":'],
    ['tableau JSON', '[1,2,3]'],
    ['nombre JSON', '42'],
    ['chaîne JSON', '"bonjour"'],
    ['null JSON', 'null'],
    ['imbrication profonde', `${'{"a":'.repeat(200)}1${'}'.repeat(200)}`],
    ['UTF-8 invalide', Buffer.from([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xff, 0xfe, 0x22, 0x7d])],
    ['BOM puis JSON', '\ufeff{"lignes":[]}'],
  ];
  for (const [nom, corps] of malformes) {
    const r = await c.appeler('public', 'panier', { methode: 'POST', brut: corps });
    v.ok(r.statut >= 400 && r.statut < 500, `${nom} : erreur 4xx (${r.statut})`);
    v.ok(r.json && r.json.ok === false && typeof r.json.message === 'string', `${nom} : réponse JSON avec message`);
  }

  for (const [methode, route, attendu] of [['GET', 'panier', 405], ['POST', 'catalogue', 405], ['PUT', 'catalogue', 405], ['DELETE', 'suivi', 405], ['GET', 'inconnue', 404], ['GET', '', 404]]) {
    const r = await c.appeler('public', route, { methode, corps: methode === 'GET' ? undefined : {} });
    v.egal(r.statut, attendu, `${methode} ${route || '(aucune route)'} : ${attendu}`);
  }

  /* ---------- Types inattendus : jamais de 500 ni de détail technique ---------- */
  const valeurs = [null, true, -1, 0, 1.5, 9007199254740993, 'abc', '1', [], {}, [1], 'x'.repeat(5000)];
  const corpsTypes = [];
  for (const x of valeurs) {
    corpsTypes.push(['panier', { lignes: x }]);
    corpsTypes.push(['panier', { lignes: [x] }]);
    corpsTypes.push(['panier', { lignes: [{ livre_id: x, quantite: 1 }] }]);
    corpsTypes.push(['panier', { lignes: [{ livre_id: livre.id, quantite: x }] }]);
    corpsTypes.push(['suivi', { reference: x, jeton: x, version: x }]);
    corpsTypes.push(['alerte', { livre_id: x, courriel: x, prenom: x, site_web: x }]);
    corpsTypes.push(['alerte/retirer', { jeton: x }]);
    corpsTypes.push(['commande', { cle_idempotence: env.uuid(), client: x, lignes: [{ livre_id: livre.id, quantite: 1 }], retrait: x, paiement_prevu: x, note: x, site_web: '' }]);
  }
  let erreurs500 = [];
  let fuites = [];
  for (const [route, corps] of corpsTypes) {
    const r = await c.post('public', route, corps);
    if (r.statut >= 500) erreurs500.push(`${route} ${JSON.stringify(corps).slice(0, 90)} -> ${r.statut}`);
    if (/Fatal error|Warning:|Notice:|Stack trace|TypeError|\.php on line|PDOException|SQLSTATE/i.test(r.texte)) fuites.push(`${route} ${JSON.stringify(corps).slice(0, 90)}`);
  }
  v.ok(erreurs500.length === 0, `types inattendus sur les routes publiques : aucune erreur 500 (${corpsTypes.length} essais)`, erreurs500.slice(0, 6));
  v.ok(fuites.length === 0, 'types inattendus : aucun détail technique dans les réponses', fuites.slice(0, 6));

  erreurs500 = [];
  fuites = [];
  const client = new Client();
  for (const x of valeurs) {
    for (const [route, corps] of [['code', { courriel: x }], ['connexion', { courriel: x, code: x }]]) {
      const r = await client.post('client', route, corps);
      if (r.statut >= 500) erreurs500.push(`${route} ${JSON.stringify(corps).slice(0, 60)} -> ${r.statut}`);
      if (/Fatal error|Warning:|Stack trace|TypeError|SQLSTATE/i.test(r.texte)) fuites.push(route);
    }
    for (const [route, corps] of [['auth/connexion', { courriel: x, mot_de_passe: x }], ['auth/oubli', { courriel: x }], ['auth/jeton', { jeton: x }], ['auth/nouveau-mot-de-passe', { jeton: x, mot_de_passe: x }]]) {
      const r = await client.post('gestion', route, corps);
      if (r.statut >= 500) erreurs500.push(`${route} ${JSON.stringify(corps).slice(0, 60)} -> ${r.statut}`);
      if (/Fatal error|Warning:|Stack trace|TypeError|SQLSTATE/i.test(r.texte)) fuites.push(route);
    }
  }
  v.ok(erreurs500.length === 0, 'types inattendus sur client.php et l\'authentification de la gestion : aucune erreur 500', erreurs500.slice(0, 6));
  v.ok(fuites.length === 0, 'client et gestion : aucun détail technique', fuites.slice(0, 6));

  /* ---------- Réponses de l'API : en-têtes ---------- */
  const api = await c.get('public', 'catalogue');
  v.ok(/no-cache/.test(api.entetes.get('cache-control') ?? ''), 'catalogue : Cache-Control no-cache');
  v.ok(Boolean(api.entetes.get('etag')), 'catalogue : ETag');
  const etag = api.entetes.get('etag');
  const r304 = await c.get('public', 'catalogue', {}, { entetes: { 'If-None-Match': etag } });
  v.egal(r304.statut, 304, 'catalogue : 304 avec le même ETag');
  const panierR = await c.post('public', 'panier', corpsPanier);
  v.ok(/no-store/.test(panierR.entetes.get('cache-control') ?? ''), 'panier : Cache-Control no-store');
  v.ok(/application\/json/.test(panierR.entetes.get('content-type') ?? ''), 'panier : réponse JSON');
  v.egal(panierR.entetes.get('x-content-type-options'), 'nosniff', 'API : nosniff');
  v.ok(!panierR.entetes.get('access-control-allow-origin'), 'API : aucun en-tête CORS ouvert');
  v.ok(!/PHP\//i.test(panierR.entetes.get('x-powered-by') ?? ''), 'API : version de PHP non annoncée (X-Powered-By)');

  /* ---------- Plan du site et robots.txt ---------- */
  const plan = await brut('/api/librairie/public.php?r=sitemap');
  v.egal(plan.statut, 200, 'plan du site des fiches : 200');
  v.ok(/application\/xml|text\/xml/.test(plan.entetes.get('content-type') ?? ''), 'plan du site : type XML');
  const adresses = [...plan.texte.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  v.egal(adresses.length, Object.keys(parSlug).length, 'plan du site : une adresse par livre publié');
  v.ok(adresses.every((a) => a.startsWith(`${BASE}/librairie/`)), 'plan du site : adresses absolues /librairie/<slug>');
  const robots = await brut('/robots.txt');
  for (const ligne of ['Allow: /api/librairie/public.php', 'Allow: /api/librairie/couverture.php', 'Disallow: /librairie-gestion.html', 'Disallow: /api/']) {
    v.ok(robots.texte.includes(ligne), `robots.txt : « ${ligne} »`);
  }
  v.ok(/Sitemap: .*public\.php\?r=sitemap/.test(robots.texte), 'robots.txt : plan des fiches déclaré');
  const planSite = await brut('/sitemap.xml');
  for (const exclue of ['librairie-livre', 'librairie-panier', 'librairie-suivi', 'librairie-commandes', 'librairie-gestion']) {
    v.ok(!planSite.texte.includes(exclue), `sitemap.xml du site sans ${exclue}`);
  }
  v.ok(planSite.texte.includes('/librairie'), 'sitemap.xml du site avec la vitrine');
}
