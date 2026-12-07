// Limites du socle livrées le 5 décembre (API.md section 8, entrée du
// socle) : 30 échecs de connexion par IP en 15 minutes donnent 423 pour tout
// le monde derrière cette IP, sauf l'appareil de confiance ; 503 avec
// Retry-After quand le stockage du limiteur est hors service.
//
// Non testable ici : les rafales simultanées (P1) et les 3 vérifications de
// mot de passe en cours (429), car le serveur intégré de PHP sous Windows
// traite une requête à la fois.

import { connecterApi } from '../outils/gestion.mjs';
import { existsSync, renameSync, writeFileSync, rmSync } from 'node:fs';

export const titre = 'Limites du socle : blocage par IP, appareil de confiance, panne du limiteur';

const PRIVE = (process.env.EVH_E2E_PRIVE || 'D:/projets/evh_private_e2e').replace(/\\/g, '/');

export default async function ({ rapport: v, env }) {
  const { sql, valeurSql } = env;
  const comptes = env.identifiants();
  const admin = comptes.administrateur;
  sql('DELETE FROM lib_tentatives');

  /* ---------- Appareil de confiance enregistré avant le blocage ---------- */
  const confiance = await connecterApi(admin, { seSouvenir: true });
  const cookieAppareil = [...confiance.cookies.keys()].find((k) => /appareil|confiance/i.test(k));
  v.ok(Boolean(cookieAppareil), `cookie d'appareil de confiance posé (${cookieAppareil ?? 'aucun'})`);
  await confiance.post('gestion', 'auth/deconnexion', {});

  /* ---------- 30 échecs par IP, adresses toutes différentes ---------- */
  const statuts = [];
  for (let i = 0; i < 31; i += 1) {
    const r = await new env.Client().post('gestion', 'auth/connexion', { courriel: `inconnu${i}.${Date.now()}@exemple.test`, mot_de_passe: 'pas-le-bon-1234' });
    statuts.push(r.statut);
  }
  const premier423 = statuts.indexOf(423);
  v.ok(statuts.slice(0, 30).every((s) => s === 422 || s === 401), `30 premiers échecs : refus ordinaires (${[...new Set(statuts.slice(0, 30))].join(',')})`);
  v.egal(statuts[30], 423, `31e échec depuis la même IP, toutes adresses confondues : 423 (premier 423 au rang ${premier423 + 1})`);

  const bloque = await new env.Client().post('gestion', 'auth/connexion', { courriel: admin.courriel, mot_de_passe: admin.motDePasse });
  v.egal(bloque.statut, 423, 'bon mot de passe sans appareil de confiance pendant le blocage : 423');
  v.ok(/15 minutes/.test(bloque.json?.message ?? ''), `message du blocage clair (« ${bloque.json?.message ?? ''} »)`);
  v.ok(!/inconnu|compte|existe/i.test(bloque.json?.message ?? ''), 'message du blocage : rien sur l\'existence du compte');

  if (cookieAppareil) {
    const caisse = new env.Client();
    caisse.cookies.set(cookieAppareil, confiance.cookies.get(cookieAppareil));
    const r = await caisse.post('gestion', 'auth/connexion', { courriel: admin.courriel, mot_de_passe: admin.motDePasse });
    v.ok(r.statut === 200 && r.json?.etape !== 'code', `appareil de confiance pendant le blocage : session ouverte tout de suite (${r.statut}, étape ${r.json?.etape ?? 'aucune'})`);
    if (r.statut === 200) {
      const moi = await caisse.get('gestion', 'auth/moi');
      v.egal(moi.statut, 200, 'appareil de confiance : auth/moi 200');
      await caisse.post('gestion', 'auth/deconnexion', {});
    }
  }
  sql('DELETE FROM lib_tentatives');

  /* ---------- Panne du stockage du limiteur : 503 et Retry-After ---------- */
  const dossier = `${PRIVE}/cache/ratelimit`;
  const sauve = `${PRIVE}/cache/ratelimit.e2e-sauve`;
  const { parSlug } = await env.catalogue();
  const epuise = parSlug['manifeste-la-bonte-comme-dieu'];
  if (!existsSync(dossier) || existsSync(sauve)) {
    v.note(`panne du limiteur non simulée (dossier ${existsSync(dossier) ? 'présent' : 'absent'}, sauvegarde ${existsSync(sauve) ? 'déjà là' : 'absente'})`);
  } else if (!epuise) {
    v.note('panne du limiteur non simulée : aucun livre épuisé au catalogue');
  } else {
    const adresse = `panne.${Date.now()}@exemple.test`;
    renameSync(dossier, sauve);
    writeFileSync(dossier, 'bloque le dossier du limiteur');
    let r;
    try {
      r = await new env.Client().post('public', 'alerte', { livre_id: epuise.id, courriel: adresse, site_web: '' });
    } finally {
      rmSync(dossier, { force: true });
      renameSync(sauve, dossier);
    }
    v.egal(r.statut, 503, 'stockage du limiteur hors service : 503, jamais de passage sans limite');
    v.egal(r.entetes.get('retry-after'), '120', 'Retry-After: 120');
    v.ok(r.json?.code === 'indisponible' && (r.json?.message ?? '').length > 10 && !/exception|stack|\.php/i.test(r.texte), `réponse 503 propre (« ${r.json?.message ?? r.texte.slice(0, 80)} »)`);
    v.egal(Number(valeurSql(`SELECT (SELECT COUNT(*) FROM lib_alertes WHERE courriel = '${adresse}') + (SELECT COUNT(*) FROM lib_alerte_confirmations WHERE courriel = '${adresse}')`)), 0, 'panne du limiteur : rien créé');
    // PHP garde le résultat de is_dir() dans son cache de chemins (120 s par
    // défaut, par processus) : le retour à la normale peut prendre ce temps,
    // ce qui reste dans la fenêtre annoncée par Retry-After.
    const debutRetour = Date.now();
    let apres;
    do {
      apres = await new env.Client().post('public', 'alerte', { livre_id: epuise.id, courriel: adresse, site_web: '' });
      if (apres.statut === 503) await new Promise((r) => setTimeout(r, 10000));
    } while (apres.statut === 503 && Date.now() - debutRetour < 160000);
    const secondes = Math.round((Date.now() - debutRetour) / 1000);
    v.egal(apres.statut, 200, `limiteur rétabli : la même demande passe (après ${secondes} s, Retry-After annonçait 120 s)`);
  }
  sql('DELETE FROM lib_tentatives');
}
