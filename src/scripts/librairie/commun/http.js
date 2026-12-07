// Appels à l'API de la librairie (/api/librairie/<point>.php?r=<route>).
// Les réponses suivent le contrat de server/librairie/API.md.

const BASE = '/api/librairie/';
const DELAI_MS = 20000;

let jetonCsrf = '';
const ecouteursNonConnecte = new Set();

export class ErreurApi extends Error {
  constructor(message, { statut = 0, erreurs = null, code = null, donnees = null, reessayerDans = null } = {}) {
    super(message);
    this.name = 'ErreurApi';
    this.statut = statut;
    this.erreurs = erreurs;
    this.code = code;
    this.donnees = donnees;
    // Secondes à attendre avant de réessayer (en-tête Retry-After, envoyé avec
    // les 429 et les 503 « indisponible »), ou null sans cet en-tête.
    this.reessayerDans = reessayerDans;
  }

  /** Vrai si la requête n'a pas pu joindre le serveur. */
  get horsLigne() {
    return this.statut === 0;
  }
}

/** Jeton CSRF reçu à la connexion (gestion et espace client). */
export function definirJetonCsrf(jeton) {
  jetonCsrf = typeof jeton === 'string' ? jeton : '';
}

/** Appelé à chaque réponse 401 (session expirée), par exemple pour réafficher la connexion. */
export function surNonConnecte(fonction) {
  ecouteursNonConnecte.add(fonction);
  return () => ecouteursNonConnecte.delete(fonction);
}

/** Adresse complète d'une route, utile pour un lien de téléchargement. */
export function adresse(point, route, params = {}) {
  const url = new URL(`${BASE}${point}.php`, window.location.origin);
  url.searchParams.set('r', route);
  for (const [cle, valeur] of Object.entries(params)) {
    if (valeur !== undefined && valeur !== null && valeur !== '') url.searchParams.set(cle, String(valeur));
  }
  return url.pathname + url.search;
}

/**
 * Appelle une route et renvoie l'objet JSON reçu ({ ok: true, ... }).
 * Lance une ErreurApi avec un message déjà rédigé pour le public en cas d'échec.
 *
 * options :
 *  - methode    'GET' (défaut) ou 'POST'
 *  - params     paramètres ajoutés à l'adresse
 *  - corps      objet envoyé en JSON (POST)
 *  - formulaire FormData envoyé tel quel (téléversement)
 *  - signal     AbortSignal pour annuler
 *  - cache      mode de cache de fetch : 'no-store' (défaut) ou 'no-cache'
 *               (revalidation par ETag, pour le catalogue)
 */
export async function appeler(point, route, { methode = 'GET', params = {}, corps, formulaire, signal, cache = 'no-store' } = {}) {
  const entetes = { Accept: 'application/json' };
  let body;
  if (formulaire instanceof FormData) {
    body = formulaire;
  } else if (corps !== undefined || methode !== 'GET') {
    // Un POST part toujours en JSON, même vide : le serveur refuse les autres types (415).
    entetes['Content-Type'] = 'application/json';
    body = JSON.stringify(corps ?? {});
  }
  if (methode !== 'GET' && jetonCsrf) entetes['X-CSRF-Token'] = jetonCsrf;

  const minuterie = new AbortController();
  const delai = setTimeout(() => minuterie.abort(), DELAI_MS);
  if (signal) {
    if (signal.aborted) minuterie.abort();
    else signal.addEventListener('abort', () => minuterie.abort(), { once: true });
  }

  let reponse;
  try {
    reponse = await fetch(adresse(point, route, params), {
      method: methode,
      headers: entetes,
      body,
      credentials: 'same-origin',
      cache,
      signal: minuterie.signal,
    });
  } catch (erreur) {
    clearTimeout(delai);
    if (signal?.aborted) throw erreur;
    throw new ErreurApi('Connexion impossible pour le moment. Vérifiez votre connexion Internet, puis réessayez.', { statut: 0 });
  }
  clearTimeout(delai);

  let donnees = null;
  const type = reponse.headers.get('Content-Type') || '';
  if (type.includes('application/json')) {
    try {
      donnees = await reponse.json();
    } catch {
      donnees = null;
    }
  }

  if (reponse.status === 401) {
    for (const fonction of ecouteursNonConnecte) fonction();
  }

  if (!reponse.ok || !donnees || donnees.ok === false) {
    throw new ErreurApi(donnees?.message || messageParDefaut(reponse.status), {
      statut: reponse.status,
      erreurs: donnees?.erreurs ?? null,
      code: donnees?.code ?? null,
      donnees,
      reessayerDans: secondesAttente(reponse.headers.get('Retry-After')),
    });
  }

  return donnees;
}

/** Phrase affichée quand le serveur (ou un relais) répond sans message lisible. */
function messageParDefaut(statut) {
  if (statut === 429) return 'Trop de demandes en peu de temps. Patientez un moment avant de réessayer.';
  if (statut === 503) return 'Le service est momentanément indisponible. Réessayez dans quelques minutes.';
  return 'Un problème technique est survenu de notre côté. Réessayez dans un instant.';
}

/** Retry-After en secondes (nombre ou date HTTP), ou null. */
function secondesAttente(valeur) {
  if (!valeur) return null;
  const nombre = Number(valeur);
  if (Number.isFinite(nombre) && nombre >= 0) return Math.round(nombre);
  const date = Date.parse(valeur);
  return Number.isNaN(date) ? null : Math.max(0, Math.round((date - Date.now()) / 1000));
}

export const lire = (point, route, params, options = {}) => appeler(point, route, { ...options, params });
export const envoyer = (point, route, corps, options = {}) => appeler(point, route, { ...options, methode: 'POST', corps });

/** Identifiant unique pour les clés d'idempotence (UUID v4). */
export function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const octets = crypto.getRandomValues(new Uint8Array(16));
  octets[6] = (octets[6] & 0x0f) | 0x40;
  octets[8] = (octets[8] & 0x3f) | 0x80;
  const hex = [...octets].map((o) => o.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
