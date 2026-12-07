// Phase 2. Permissions de la gestion vérifiées sur l'API en direct, rôle par
// rôle : chaque route de Routes::table() est appelée avec la session de chaque
// rôle. Sans la permission : 403. Avec : jamais 403 ni 500 (un corps vide
// donne 422, 404 ou 200). Puis rôle relu à chaque requête (compte désactivé,
// rôle changé), CSRF exigé sur chaque POST.

import { connecterApi, tableDesRoutes, roleAutorise } from '../outils/gestion.mjs';

export const titre = 'Gestion : permissions de chaque route, rôle par rôle (API)';

const ROLES = ['administrateur', 'gestionnaire', 'vendeur', 'comptable'];

export default async function ({ rapport: v, env }) {
  const { routes, matrice } = tableDesRoutes();
  const comptes = env.identifiants();
  const aTester = Object.entries(routes).filter(([cle]) => !/ auth\//.test(cle) && cle !== 'GET pouls' && cle !== 'GET reglages/publics');
  v.ok(aTester.length >= 60, `${aTester.length} routes de la gestion à vérifier`);

  const sessions = {};
  for (const role of ROLES) sessions[role] = await connecterApi(comptes[role]);

  for (const role of ROLES) {
    const c = sessions[role];
    const refusTrop = [];
    const refusManquant = [];
    const erreurs500 = [];
    for (const [cle, niveau] of aTester) {
      const [methode, route] = cle.split(' ');
      const multipart = /couverture$|import\/apercu|depenses\/enregistrer/.test(route);
      const options = multipart ? { brut: new FormData(), entetes: { 'Content-Type': null } } : {};
      const r = methode === 'GET' ? await c.get('gestion', route) : await c.post('gestion', route, {}, options);
      const permis = roleAutorise(matrice, role, niveau);
      if (r.statut >= 500) erreurs500.push(`${cle} ${r.statut}`);
      if (permis && r.statut === 403) refusTrop.push(`${cle} : ${r.json?.message ?? r.statut}`);
      if (!permis && r.statut !== 403) refusManquant.push(`${cle} : ${r.statut}`);
    }
    v.ok(refusManquant.length === 0, `${role} : chaque route hors de ses permissions répond 403`, refusManquant);
    v.ok(refusTrop.length === 0, `${role} : aucune route permise ne répond 403`, refusTrop);
    v.ok(erreurs500.length === 0, `${role} : aucune erreur 500 avec un corps vide`, erreurs500);
  }

  // Le message de refus est clair et en français.
  const refus = await sessions.vendeur.get('gestion', 'journal');
  v.ok(refus.statut === 403 && /permission|accès|autoris/i.test(refus.json?.message ?? ''), 'refus : message clair', refus.json?.message);

  // auth/moi : la liste des permissions renvoyée suit la matrice.
  for (const role of ROLES) {
    const moi = await sessions[role].get('gestion', 'auth/moi');
    const attendues = Object.keys(matrice).filter((p) => matrice[p].includes(role)).sort();
    const recues = [...(moi.json?.utilisateur?.permissions ?? [])].sort();
    v.egal(JSON.stringify(recues), JSON.stringify(attendues), `auth/moi (${role}) : permissions conformes à la matrice`);
  }

  // CSRF exigé sur un POST permis.
  const sansCsrf = await sessions.gestionnaire.post('gestion', 'commandes/note', { id: 1, note: 'x' }, { entetes: { 'X-CSRF-Token': null } });
  v.egal(sansCsrf.statut, 403, 'POST sans jeton CSRF : 403');
  const fauxCsrf = await sessions.gestionnaire.post('gestion', 'commandes/note', { id: 1, note: 'x' }, { entetes: { 'X-CSRF-Token': 'a'.repeat(43) } });
  v.egal(fauxCsrf.statut, 403, 'POST avec un jeton CSRF faux : 403');
  const csrfAutre = await sessions.gestionnaire.post('gestion', 'commandes/note', { id: 1, note: 'x' }, { entetes: { 'X-CSRF-Token': sessions.vendeur.csrf } });
  v.egal(csrfAutre.statut, 403, 'POST avec le jeton CSRF d\'une autre session : 403');

  // Rôle relu à chaque requête.
  const idVendeur = env.valeurSql(`SELECT id FROM lib_utilisateurs WHERE courriel = '${comptes.vendeur.courriel}'`);
  env.sql(`UPDATE lib_utilisateurs SET role = 'comptable' WHERE id = ${idVendeur}`);
  const apresRole = await sessions.vendeur.get('gestion', 'compta/resume');
  const caisseApres = await sessions.vendeur.get('gestion', 'caisse');
  v.ok(apresRole.statut !== 403 && caisseApres.statut === 403, 'rôle changé en base : permissions changées dès la requête suivante', [apresRole.statut, caisseApres.statut]);
  env.sql(`UPDATE lib_utilisateurs SET role = 'vendeur', actif = 0 WHERE id = ${idVendeur}`);
  const inactif = await sessions.vendeur.get('gestion', 'commandes');
  v.ok([401, 403].includes(inactif.statut), `compte désactivé : session refusée tout de suite (${inactif.statut})`);
  env.sql(`UPDATE lib_utilisateurs SET actif = 1 WHERE id = ${idVendeur}`);

  // Par l'écran Équipe : rôle changé ou compte désactivé ferme les sessions.
  const g2 = await connecterApi(comptes.gestionnaire);
  const idGest = env.valeurSql(`SELECT id FROM lib_utilisateurs WHERE courriel = '${comptes.gestionnaire.courriel}'`);
  const modif = await sessions.administrateur.post('gestion', 'equipe/modifier', { id: Number(idGest), role: 'vendeur' });
  v.egal(modif.statut, 200, 'équipe/modifier : rôle du gestionnaire changé en vendeur', modif.json?.message);
  const apresModif = await g2.get('gestion', 'commandes');
  v.egal(apresModif.statut, 401, 'rôle changé par l\'administrateur : session du membre fermée');
  const desact = await sessions.administrateur.post('gestion', 'equipe/modifier', { id: Number(idGest), role: 'gestionnaire', actif: false });
  v.egal(desact.statut, 200, 'équipe/modifier : compte désactivé');
  const tentative = await new env.Client().post('gestion', 'auth/connexion', { courriel: comptes.gestionnaire.courriel, mot_de_passe: comptes.gestionnaire.motDePasse });
  v.ok(tentative.statut !== 200 || !tentative.json?.utilisateur, `compte désactivé : connexion impossible (${tentative.statut})`);
  const moiMeme = await sessions.administrateur.post('gestion', 'equipe/modifier', { id: Number(env.valeurSql(`SELECT id FROM lib_utilisateurs WHERE courriel = '${comptes.administrateur.courriel}'`)), actif: false });
  v.ok(moiMeme.statut >= 400 && moiMeme.statut < 500, `se désactiver soi-même : refusé (${moiMeme.statut})`);
  await sessions.administrateur.post('gestion', 'equipe/modifier', { id: Number(idGest), actif: true });

  // Sans session : 401 partout.
  const anonyme = new env.Client();
  const ouverts = [];
  for (const [cle] of aTester) {
    const [methode, route] = cle.split(' ');
    const multipart = /couverture$|import\/apercu|depenses\/enregistrer/.test(route);
    const options = multipart ? { brut: new FormData(), entetes: { 'Content-Type': null } } : {};
    const r = methode === 'GET' ? await anonyme.get('gestion', route) : await anonyme.post('gestion', route, {}, options);
    if (r.statut !== 401) ouverts.push(`${cle} ${r.statut}`);
  }
  v.ok(ouverts.length === 0, 'sans session : chaque route répond 401', ouverts);
}
