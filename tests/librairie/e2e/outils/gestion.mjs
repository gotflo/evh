// Outils de la gestion : session par l'API (code lu dans Mailpit), table des
// routes et matrice des permissions lues dans le code du serveur.

import { Client, attendreCourriel, codeDans, php, idsCourriels } from './environnement.mjs';

/** Client de l'API connecté à la gestion avec un compte (deux étapes). */
export async function connecterApi(compte, { seSouvenir = false } = {}) {
  const c = new Client();
  const debut = Date.now();
  const deja = await idsCourriels(compte.courriel);
  const r1 = await c.post('gestion', 'auth/connexion', { courriel: compte.courriel, mot_de_passe: compte.motDePasse });
  if (r1.statut !== 200) throw new Error(`Connexion refusée (${r1.statut}) : ${r1.texte.slice(0, 200)}`);
  if (r1.json?.utilisateur) return c;
  // Étape « code » : le jeton CSRF de la pré-session (API.md 6.1) part avec
  // auth/code, comme dans le vrai front. Client le garde déjà ; on l'exige ici.
  if (!r1.json?.csrf) throw new Error('Étape « code » sans jeton CSRF de pré-session');
  c.csrf = r1.json.csrf;
  const message = await attendreCourriel(compte.courriel, { apres: debut, exclure: deja });
  const r2 = await c.post('gestion', 'auth/code', { code: codeDans(message), se_souvenir: seSouvenir });
  if (r2.statut !== 200) throw new Error(`Code refusé (${r2.statut}) : ${r2.texte.slice(0, 200)}`);
  return c;
}

/** { routes: { 'POST x': niveau }, matrice: { permission: [roles] } } lus dans le serveur. */
export function tableDesRoutes() {
  const sortie = php(`$t = []; foreach (Evh\\Librairie\\Gestion\\Routes::table() as $k => $d) { $t[$k] = $d[2] ?? 'session'; } echo json_encode(['routes' => $t, 'matrice' => Evh\\Librairie\\Socle\\Permissions::MATRICE]);`);
  return JSON.parse(sortie);
}

/** Le rôle a-t-il au moins une des permissions demandées ? */
export function roleAutorise(matrice, role, niveau) {
  if (niveau === 'session' || niveau === 'aucune' || niveau === 'pre') return true;
  const liste = Array.isArray(niveau) ? niveau : [niveau];
  return liste.some((p) => (matrice[p] ?? []).includes(role));
}
