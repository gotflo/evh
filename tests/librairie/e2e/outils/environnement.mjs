// Environnement isolé des essais de bout en bout : site construit à part,
// dossier privé et base « e2e », serveur PHP sur 8093, Mailpit dédié (1027/8027).
// Chaque valeur peut être changée par une variable d'environnement EVH_E2E_*.

import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { pause } from './cdp.mjs';

const env = (cle, defaut) => process.env[`EVH_E2E_${cle}`] || defaut;

export const RACINE = fileURLToPath(new URL('../../../../', import.meta.url));
export const PHP = env('PHP', 'C:/laragon/bin/php/php-8.3.30-Win32-vs16-x64/php.exe');
export const MYSQL = env('MYSQL', 'C:/laragon/bin/mysql/mysql-8.4.3-winx64/bin/mysql.exe');
export const PRIVE = env('PRIVE', 'D:/projets/evh_private_e2e');
export const SITE = env('SITE', 'D:/projets/evh_e2e_site');
export const CAPTURES = env('CAPTURES', 'D:/projets/evh_e2e_captures');
export const BASE = env('BASE', 'http://127.0.0.1:8093');
export const MAILPIT = env('MAILPIT', 'http://127.0.0.1:8027');
export const BASE_SQL = env('BASE_SQL', 'evh_librairie_e2e');

if (!/^evh_librairie_e2e/.test(BASE_SQL)) {
  throw new Error('Par prudence, les essais de bout en bout ne touchent que la base evh_librairie_e2e.');
}

mkdirSync(CAPTURES, { recursive: true });

const envPhp = () => ({ ...process.env, EVH_PRIVATE_DIR: PRIVE });

/** Construit le site dans le dossier des essais (jamais dans dist/). */
export function construire() {
  const r = spawnSync('npx', ['astro', 'build', '--outDir', SITE], { cwd: RACINE, shell: true, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`Build en échec :\n${(r.stdout || '').slice(-2000)}\n${(r.stderr || '').slice(-2000)}`);
}

/** Recrée les tables, le catalogue, les comptes, le stock et deux commandes. */
export function reinitialiser() {
  const r = spawnSync(PHP, ['tests/librairie/donnees-dev.php'], { cwd: RACINE, env: envPhp(), encoding: 'utf8' });
  if (r.status !== 0 || !/Identifiants écrits/.test(r.stdout)) {
    throw new Error(`Remise à zéro en échec :\n${r.stdout}\n${r.stderr}`);
  }
}

/** Tâches planifiées (Cron) : rappels, alertes, file de courriels, purges. */
export function taches() {
  const r = spawnSync(PHP, ['public/api/_lib/cli/librairie-taches.php'], { cwd: RACINE, env: envPhp(), encoding: 'utf8' });
  return `${r.stdout}${r.stderr}`.trim();
}

/** Lance le serveur PHP du site des essais ; renvoie une fonction d'arrêt. */
export async function demarrerServeur() {
  const port = new URL(BASE).port;
  // Un serveur déjà lancé sur ce port (par une reprise) est réutilisé tel quel.
  try {
    const deja = await fetch(`${BASE}/api/librairie/public.php?r=pouls`);
    if (deja.ok) return () => {};
  } catch {
    // Aucun serveur : on le lance.
  }
  const processus = spawn(PHP, ['-S', `127.0.0.1:${port}`, '-t', SITE, 'server/librairie/routeur-dev.php'], {
    cwd: RACINE, env: envPhp(), stdio: 'ignore',
  });
  for (let i = 0; i < 100; i += 1) {
    try {
      const r = await fetch(`${BASE}/api/librairie/public.php?r=pouls`);
      if (r.ok) return () => processus.kill();
    } catch {
      await pause(100);
    }
  }
  processus.kill();
  throw new Error('Le serveur PHP des essais ne répond pas.');
}

/** Requête SQL sur la base des essais ; renvoie des lignes de colonnes (texte). */
export function sql(requete) {
  const r = spawnSync(MYSQL, ['-uroot', '-N', '-B', '--default-character-set=utf8mb4', BASE_SQL, '-e', requete], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`SQL en échec : ${r.stderr}\n${requete}`);
  return r.stdout.replace(/\r/g, '').split('\n').filter(Boolean).map((l) => l.split('\t'));
}

export const valeurSql = (requete) => sql(requete)[0]?.[0] ?? null;

/** Comptes de la gestion, relus dans IDENTIFIANTS-DEV.txt (jamais affichés). */
export function identifiants() {
  const texte = readFileSync(join(PRIVE, 'IDENTIFIANTS-DEV.txt'), 'utf8');
  const comptes = {};
  for (const ligne of texte.split('\n')) {
    const m = /^(administrateur|gestionnaire|vendeur|comptable)\s+(\S+@\S+)\s+(\S+)\s*$/.exec(ligne.trim());
    if (m) comptes[m[1]] = { courriel: m[2], motDePasse: m[3] };
  }
  return comptes;
}

/**
 * Exécute du PHP avec le contexte de la librairie ($ctx) sur la base des essais,
 * pour poser un état (réglages, statut) comme le ferait la gestion.
 */
export function php(code) {
  const complet = `$c = require 'public/api/_lib/bootstrap.php'; $ctx = new Evh\\Librairie\\Socle\\Contexte($c); ${code}`;
  const r = spawnSync(PHP, ['-r', complet], { cwd: RACINE, env: envPhp(), encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`PHP en échec : ${r.stdout}${r.stderr}`);
  return r.stdout;
}

/** Incrémente le pouls public comme le ferait une écriture du serveur. */
export function signalerPouls(...cles) {
  php(`$ctx->pouls()->incrementer(${cles.map((c) => `'${c}'`).join(', ')});`);
}

/** Change des réglages par le service (pouls compris), comme la gestion. */
export function reglages(partiel) {
  php(`$ctx->reglages()->enregistrer(json_decode(base64_decode('${Buffer.from(JSON.stringify(partiel)).toString('base64')}'), true), 1);`);
}

/* ---------- Courriels (Mailpit dédié) ---------- */

export async function viderCourriels() {
  await fetch(`${MAILPIT}/api/v1/messages`, { method: 'DELETE' });
}

export async function courriels({ a = null } = {}) {
  const url = a
    ? `${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${a}"`)}&limit=200`
    : `${MAILPIT}/api/v1/messages?limit=200`;
  const r = await fetch(url);
  const donnees = await r.json();
  return donnees.messages ?? [];
}

export async function courriel(id) {
  const r = await fetch(`${MAILPIT}/api/v1/message/${id}`);
  return r.json();
}

export async function entetesCourriel(id) {
  const r = await fetch(`${MAILPIT}/api/v1/message/${id}/headers`);
  return r.json();
}

/** Attend un courriel pour une adresse dont le sujet correspond ; renvoie le message complet. */
export async function attendreCourriel(a, { sujet = /./, apres = 0, delai = 15000, exclure = null } = {}) {
  const fin = Date.now() + delai;
  while (Date.now() < fin) {
    const liste = await courriels({ a });
    const trouve = liste
      .filter((m) => sujet.test(m.Subject) && new Date(m.Created).getTime() >= apres - 2000 && !(exclure && exclure.has(m.ID)))
      .sort((x, y) => new Date(y.Created) - new Date(x.Created))[0];
    if (trouve) return courriel(trouve.ID);
    await pause(250);
  }
  throw new Error(`Aucun courriel pour ${a} (sujet ${sujet}) dans les ${delai} ms`);
}

/** Identifiants des courriels déjà reçus par une adresse (pour attendre le suivant). */
export async function idsCourriels(a) {
  return new Set((await courriels({ a })).map((m) => m.ID));
}

/** Code à 6 chiffres lu dans le corps du courriel. */
export function codeDans(message) {
  const m = /\b(\d{6})\b/.exec(message.Text || '') || /\b(\d{6})\b/.exec(message.HTML || '');
  return m ? m[1] : null;
}

/* ---------- API en direct (sans navigateur) ---------- */

export class Client {
  constructor({ origine = BASE } = {}) {
    this.origine = origine;
    this.cookies = new Map();
    this.csrf = '';
  }

  entetesCookies() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  garderCookies(reponse) {
    for (const ligne of reponse.headers.getSetCookie?.() ?? []) {
      const [paire, ...attributs] = ligne.split(';');
      const [nom, ...reste] = paire.split('=');
      const valeur = reste.join('=');
      const expire = attributs.some((a) => /max-age=0|expires=thu, 01 jan 1970/i.test(a.trim()));
      if (!valeur || expire) this.cookies.delete(nom.trim());
      else this.cookies.set(nom.trim(), valeur);
    }
  }

  /** Appel brut : renvoie { statut, entetes, json, texte, duree }. */
  async appeler(point, route, { methode = 'GET', corps, params = {}, entetes = {}, brut = null } = {}) {
    const url = new URL(`/api/librairie/${point}.php`, BASE);
    if (route) url.searchParams.set('r', route);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
    const h = { Accept: 'application/json', ...entetes };
    if (methode !== 'GET') {
      if (this.origine && h.Origin === undefined) h.Origin = this.origine;
      if (h['Content-Type'] === undefined) h['Content-Type'] = 'application/json';
      if (this.csrf && h['X-CSRF-Token'] === undefined) h['X-CSRF-Token'] = this.csrf;
    }
    for (const [k, v] of Object.entries(h)) if (v === null) delete h[k];
    if (this.cookies.size) h.Cookie = this.entetesCookies();
    const debut = performance.now();
    const reponse = await fetch(url, {
      method: methode,
      headers: h,
      body: methode === 'GET' ? undefined : (brut ?? JSON.stringify(corps ?? {})),
      redirect: 'manual',
    });
    const duree = performance.now() - debut;
    this.garderCookies(reponse);
    const texte = await reponse.text();
    let json = null;
    try {
      json = JSON.parse(texte);
    } catch {
      json = null;
    }
    if (json?.csrf) this.csrf = json.csrf;
    return { statut: reponse.status, entetes: reponse.headers, json, texte, duree };
  }

  get(point, route, params = {}, options = {}) {
    return this.appeler(point, route, { ...options, params });
  }

  post(point, route, corps, options = {}) {
    return this.appeler(point, route, { ...options, methode: 'POST', corps });
  }
}

/** Identifiants des livres par slug, lus dans le catalogue public. */
export async function catalogue() {
  const r = await new Client().get('public', 'catalogue');
  const parSlug = {};
  for (const livre of r.json.livres) parSlug[livre.slug] = livre;
  return { ...r.json, parSlug };
}

export function uuid() {
  return crypto.randomUUID();
}

/** Crée une commande en ligne par l'API ; renvoie { reference, jeton, suivi, json }. */
export async function creerCommande({ lignes, client = {}, paiement = 'sur_place', retrait = 'eglise', note } = {}) {
  const corps = {
    cle_idempotence: uuid(),
    client: { prenom: 'Essai', nom: 'Bout En Bout', courriel: `e2e.${Date.now()}.${Math.floor(Math.random() * 1e6)}@exemple.test`, telephone: '418 555-0199', ...client },
    lignes,
    retrait,
    paiement_prevu: paiement,
    note,
    site_web: '',
  };
  const r = await new Client().post('public', 'commande', corps);
  if (r.statut !== 201) throw new Error(`Commande refusée (${r.statut}) : ${r.texte.slice(0, 300)}`);
  const params = new URLSearchParams(r.json.suivi.split('#')[1]);
  return { reference: r.json.reference, jeton: params.get('t'), suivi: r.json.suivi, json: r.json, corps };
}

export const existe = existsSync;

/** Date du jour à l'heure locale (AAAA-MM-JJ), comme le serveur la compte. */
export function aujourdhui(decalageJours = 0) {
  const d = new Date(Date.now() + decalageJours * 86400000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
