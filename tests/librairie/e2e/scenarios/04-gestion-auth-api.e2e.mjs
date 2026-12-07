// Connexion de la gestion par l'API : deux étapes avec le code lu dans
// Mailpit, appareil de confiance, blocages, mot de passe oublié, invitation,
// routes protégées, énumération des comptes par les réponses et les temps.

export const titre = 'Connexion de la gestion par l\'API';

const mediane = (l) => [...l].sort((a, b) => a - b)[Math.floor(l.length / 2)];

export default async function ({ rapport: v, env }) {
  const { Client, sql, valeurSql } = env;
  const comptes = env.identifiants();
  const admin = comptes.administrateur;
  v.ok(Boolean(admin && comptes.vendeur && comptes.comptable && comptes.gestionnaire), 'quatre comptes de développement relus');

  /* ---------- Routes protégées sans session ---------- */
  const anonyme = new Client();
  for (const route of ['pouls', 'auth/moi', 'reglages/publics', 'tableau', 'commandes', 'livres', 'caisse', 'equipe', 'journal', 'auth/sessions']) {
    const r = await anonyme.get('gestion', route);
    v.egal(r.statut, 401, `gestion ${route} sans session : 401`);
  }
  const sansPre = await anonyme.post('gestion', 'auth/code', { code: '123456', se_souvenir: false });
  v.egal(sansPre.statut, 401, 'auth/code sans pré-session : 401');

  /* ---------- Identifiants refusés : message unique, temps semblables ---------- */
  const mauvais = await anonyme.post('gestion', 'auth/connexion', { courriel: admin.courriel, mot_de_passe: 'mauvais-mot-de-passe' });
  const inconnu = await anonyme.post('gestion', 'auth/connexion', { courriel: 'personne@librairie.test', mot_de_passe: 'mauvais-mot-de-passe' });
  v.egal(mauvais.statut, 422, 'mauvais mot de passe : 422');
  v.egal(inconnu.statut, 422, 'adresse inconnue : 422');
  v.egal(mauvais.json?.message, inconnu.json?.message, 'même message pour une adresse connue ou inconnue');
  // Tour 3 : un écart isolé (863 contre 486 ms) non reproduit ensuite (deux sondes de 9 essais,
  // médianes 293/319 et 317/298 ms). Mesure rendue plus stable : un essai de chauffe écarté,
  // cinq essais dont l'ordre alterne, deux comptes connus (3 échecs chacun, sous la limite de 5 ;
  // le gestionnaire est gardé intact pour le blocage mesuré plus bas). 24 échecs en tout pour l'IP (< 30).
  const t = { connue: [], inconnue: [] };
  const connus = [comptes.comptable, comptes.vendeur];
  const essai = async (cote, i) => {
    const courriel = cote === 'connue' ? connus[i % connus.length].courriel : `n${i}@librairie.test`;
    return (await new Client().post('gestion', 'auth/connexion', { courriel, mot_de_passe: `faux-${i}-xxxxxxxx` })).duree;
  };
  await essai('connue', 99);
  await essai('inconnue', 99);
  for (let i = 0; i < 5; i += 1) {
    for (const cote of i % 2 ? ['inconnue', 'connue'] : ['connue', 'inconnue']) t[cote].push(await essai(cote, i));
  }
  const ecart = Math.abs(mediane(t.connue) - mediane(t.inconnue));
  v.ok(ecart < Math.max(60, mediane(t.connue) * 0.3), `temps de refus semblables (connue ${Math.round(mediane(t.connue))} ms, inconnue ${Math.round(mediane(t.inconnue))} ms)`);

  /* ---------- Connexion en deux étapes ---------- */
  sql('DELETE FROM lib_tentatives');
  await env.viderCourriels();
  const g = new Client();
  const debut = Date.now();
  const etape1 = await g.post('gestion', 'auth/connexion', { courriel: admin.courriel, mot_de_passe: admin.motDePasse });
  v.egal(etape1.statut, 200, 'mot de passe juste : 200');
  v.egal(etape1.json?.etape, 'code', 'étape suivante : code');
  v.ok(/\*\*\*/.test(etape1.json?.courriel_masque ?? '') && !etape1.json.courriel_masque.includes(admin.courriel), 'adresse masquée');
  /* Depuis le 5 décembre (API.md section 8), l'étape « code » renvoie le jeton CSRF de la pré-session. */
  v.ok(!etape1.json?.utilisateur && !etape1.json?.permissions, 'aucune session avant le code (ni utilisateur ni permissions)');
  v.ok(typeof etape1.json?.csrf === 'string' && etape1.json.csrf.length >= 20, 'étape « code » : jeton CSRF de la pré-session renvoyé (API.md section 8)');
  const pre = etape1.entetes.getSetCookie?.().find((l) => /evh_lib_pre/.test(l)) ?? '';
  v.ok(/HttpOnly/i.test(pre) && /SameSite=Strict/i.test(pre), 'cookie de pré-session HttpOnly et SameSite=Strict');
  v.egal((await g.get('gestion', 'auth/moi')).statut, 401, 'pré-session seule : auth/moi 401');
  const mail = await env.attendreCourriel(admin.courriel, { apres: debut });
  const code = env.codeDans(mail);
  v.ok(/^\d{6}$/.test(code ?? ''), 'code de connexion reçu par courriel');
  const faux = await g.post('gestion', 'auth/code', { code: code === '000000' ? '111111' : '000000', se_souvenir: false });
  v.egal(faux.statut, 422, 'code faux : 422');
  const renvoi = await g.post('gestion', 'auth/code/renvoyer', {});
  v.ok(renvoi.statut === 429 || renvoi.statut === 200, `renvoi immédiat du code : ${renvoi.statut} (60 s attendues)`);
  const ok = await g.post('gestion', 'auth/code', { code, se_souvenir: true });
  v.egal(ok.statut, 200, 'bon code : 200');
  v.ok(Boolean(ok.json?.csrf) && ok.json?.utilisateur?.role === 'administrateur', 'session ouverte, rôle administrateur');
  const cookies = ok.entetes.getSetCookie?.() ?? [];
  const session = cookies.find((l) => /evh_lib_admin/.test(l)) ?? '';
  const appareil = cookies.find((l) => /evh_lib_appareil/.test(l)) ?? '';
  v.ok(/HttpOnly/i.test(session) && /SameSite=Strict/i.test(session) && /Path=\//i.test(session), 'cookie de session de la gestion : HttpOnly, SameSite=Strict, Path=/');
  v.ok(/HttpOnly/i.test(appareil) && /Max-Age=\d+|expires=/i.test(appareil), 'cookie d\'appareil de confiance posé, persistant');
  const reutilise = await new Client().post('gestion', 'auth/code', { code, se_souvenir: false });
  v.egal(reutilise.statut, 401, 'code réutilisé sans pré-session : 401');

  const moi = await g.get('gestion', 'auth/moi');
  v.egal(moi.statut, 200, 'auth/moi : 200');
  v.ok(Array.isArray(moi.json?.utilisateur?.permissions) && moi.json.utilisateur.permissions.includes('equipe.gerer'), 'permissions de l\'administrateur');
  const pouls = await g.get('gestion', 'pouls');
  v.egal(pouls.statut, 200, 'pouls de la gestion : 200');
  for (const cle of ['commandes', 'catalogue', 'stock', 'non_vues', 'a_preparer', 'messages_non_lus', 'jour']) v.ok(cle in (pouls.json ?? {}), `pouls : champ ${cle}`);
  const p304 = await g.get('gestion', 'pouls', {}, { entetes: { 'If-None-Match': pouls.entetes.get('etag') } });
  v.egal(p304.statut, 304, 'pouls de la gestion : 304 avec le même ETag');
  const rp = await g.get('gestion', 'reglages/publics');
  v.ok(rp.statut === 200 && typeof rp.json?.rabais_max_vendeur_pct === 'number', 'reglages/publics : 200 avec le rabais maximal du vendeur');
  const sansCsrf = await g.post('gestion', 'auth/deconnexion', {}, { entetes: { 'X-CSRF-Token': null } });
  v.egal(sansCsrf.statut, 403, 'POST de la gestion sans jeton CSRF : 403');
  const csrfAutre = await g.post('gestion', 'auth/deconnexion', {}, { entetes: { 'X-CSRF-Token': 'b'.repeat(64) } });
  v.egal(csrfAutre.statut, 403, 'POST de la gestion avec un faux jeton CSRF : 403');

  /* ---------- Appareil de confiance : pas de code ---------- */
  const confiance = new Client();
  confiance.cookies.set([...g.cookies.keys()].find((k) => /appareil/.test(k)), [...g.cookies.entries()].find(([k]) => /appareil/.test(k))?.[1]);
  const directe = await confiance.post('gestion', 'auth/connexion', { courriel: admin.courriel, mot_de_passe: admin.motDePasse });
  v.ok(directe.statut === 200 && Boolean(directe.json?.utilisateur), 'appareil de confiance : connexion sans code');
  const autreCompte = await confiance.post('gestion', 'auth/connexion', { courriel: comptes.vendeur.courriel, mot_de_passe: comptes.vendeur.motDePasse });
  v.egal(autreCompte.json?.etape, 'code', 'appareil de confiance d\'un compte : un autre compte doit quand même passer par le code');

  /* ---------- Déconnexion ---------- */
  const deco = await g.post('gestion', 'auth/deconnexion', {});
  v.egal(deco.statut, 200, 'déconnexion : 200');
  v.egal((await g.get('gestion', 'auth/moi')).statut, 401, 'après déconnexion : 401');

  /* ---------- Blocages ---------- */
  sql('DELETE FROM lib_tentatives');
  const bloque = new Client();
  const statuts = [];
  for (let i = 0; i < 6; i += 1) statuts.push((await bloque.post('gestion', 'auth/connexion', { courriel: comptes.gestionnaire.courriel, mot_de_passe: `mauvais-${i}-xxxx` })).statut);
  v.ok(statuts.slice(0, 5).every((s) => s === 422) && statuts[5] === 423, `5 échecs puis 423 (${statuts.join(',')})`);
  const justeBloque = await bloque.post('gestion', 'auth/connexion', { courriel: comptes.gestionnaire.courriel, mot_de_passe: comptes.gestionnaire.motDePasse });
  v.egal(justeBloque.statut, 423, 'compte bloqué : même le bon mot de passe reçoit 423');
  const inconnuBloque = [];
  for (let i = 0; i < 6; i += 1) inconnuBloque.push((await bloque.post('gestion', 'auth/connexion', { courriel: 'fantome@librairie.test', mot_de_passe: `mauvais-${i}-xxxx` })).statut);
  v.egal(inconnuBloque[5], 423, 'adresse inconnue : bloquée de la même façon (pas d\'énumération)');
  v.ok(typeof justeBloque.json?.message === 'string' && /minute/i.test(justeBloque.json.message), 'message de blocage en clair (durée)', justeBloque.json?.message);

  // Codes faux : 5 essais par code.
  sql('DELETE FROM lib_tentatives');
  await env.viderCourriels();
  const c5 = new Client();
  const d5 = Date.now();
  await c5.post('gestion', 'auth/connexion', { courriel: comptes.comptable.courriel, mot_de_passe: comptes.comptable.motDePasse });
  const bonCode = env.codeDans(await env.attendreCourriel(comptes.comptable.courriel, { apres: d5 }));
  const essais = [];
  for (let i = 0; i < 5; i += 1) essais.push((await c5.post('gestion', 'auth/code', { code: String(100000 + i), se_souvenir: false })).statut);
  const apres = await c5.post('gestion', 'auth/code', { code: bonCode, se_souvenir: false });
  v.ok(apres.statut !== 200, `après 5 codes faux, le bon code est refusé (${essais.join(',')} puis ${apres.statut})`);

  /* ---------- Mot de passe oublié ---------- */
  await env.viderCourriels();
  const o1 = await anonyme.post('gestion', 'auth/oubli', { courriel: comptes.vendeur.courriel });
  const o2 = await anonyme.post('gestion', 'auth/oubli', { courriel: 'personne@librairie.test' });
  v.ok(o1.statut === 200 && o2.statut === 200 && JSON.stringify(o1.json) === JSON.stringify(o2.json), 'mot de passe oublié : même réponse pour une adresse connue ou inconnue');
  const lienMail = await env.attendreCourriel(comptes.vendeur.courriel).catch(() => null);
  v.ok(Boolean(lienMail), 'courriel de réinitialisation reçu');
  const lien = /#\/jeton\/([A-Za-z0-9_-]{20,})/.exec(lienMail?.Text ?? '')?.[1];
  v.ok(Boolean(lien), 'lien de réinitialisation dans le courriel');
  v.ok(new RegExp(`${env.BASE.replace(/[.:/]/g, '\\$&')}/librairie-gestion\\.html#/jeton/`).test(lienMail?.Text ?? ''), 'lien absolu construit sur LIBRAIRIE_URL');
  if (lien) {
    const info = await anonyme.post('gestion', 'auth/jeton', { jeton: lien });
    v.ok(info.statut === 200 && info.json?.type === 'reinitialisation', 'auth/jeton : type réinitialisation');
    const court = await anonyme.post('gestion', 'auth/nouveau-mot-de-passe', { jeton: lien, mot_de_passe: 'court' });
    v.egal(court.statut, 422, 'mot de passe de moins de 10 caractères : 422');
    const courant = await anonyme.post('gestion', 'auth/nouveau-mot-de-passe', { jeton: lien, mot_de_passe: 'motdepasse' });
    v.egal(courant.statut, 422, 'mot de passe courant refusé : 422');
    const nouveau = `Nouveau-${Date.now()}-phrase`;
    const change = await anonyme.post('gestion', 'auth/nouveau-mot-de-passe', { jeton: lien, mot_de_passe: nouveau });
    v.egal(change.statut, 200, 'nouveau mot de passe enregistré');
    const reuse = await anonyme.post('gestion', 'auth/jeton', { jeton: lien });
    v.egal(reuse.statut, 404, 'lien de réinitialisation à usage unique');
    const ancien = await new Client().post('gestion', 'auth/connexion', { courriel: comptes.vendeur.courriel, mot_de_passe: comptes.vendeur.motDePasse });
    v.egal(ancien.statut, 422, 'ancien mot de passe refusé');
    // On remet le mot de passe du fichier d'identifiants pour les scénarios suivants.
    env.php(`$id = (int) $ctx->base()->valeur('SELECT id FROM lib_utilisateurs WHERE courriel = ?', ['${comptes.vendeur.courriel}']); $ctx->equipe()->definirMotDePasse($ctx->equipe()->creerJeton($id, 'reinitialisation'), '${comptes.vendeur.motDePasse}');`);
  }
  const jetonFaux = await anonyme.post('gestion', 'auth/jeton', { jeton: 'J'.repeat(43) });
  v.egal(jetonFaux.statut, 404, 'auth/jeton faux : 404');

  /* ---------- Invitation (lien du courriel) ---------- */
  const idInvite = env.php(`echo $ctx->equipe()->creer('Invité Essai', 'invite.e2e@librairie.test', 'vendeur', 1);`).trim();
  const jetonInvitation = env.php(`echo $ctx->equipe()->creerJeton(${Number(idInvite)}, 'invitation');`).trim();
  const inv = await anonyme.post('gestion', 'auth/jeton', { jeton: jetonInvitation });
  v.ok(inv.statut === 200 && inv.json?.type === 'invitation' && inv.json?.nom === 'Invité Essai', 'invitation : type et nom');
  const active = await anonyme.post('gestion', 'auth/nouveau-mot-de-passe', { jeton: jetonInvitation, mot_de_passe: 'Une phrase de passe solide 2026' });
  v.egal(active.statut, 200, 'invitation : compte activé');
  sql("UPDATE lib_jetons SET expire_le = '2020-01-01 00:00:00'");
  const expire = await anonyme.post('gestion', 'auth/jeton', { jeton: env.php(`echo $ctx->equipe()->creerJeton(${Number(idInvite)}, 'reinitialisation');`).trim() });
  v.egal(expire.statut, 200, 'jeton neuf valable');
  const nbAdmins = Number(valeurSql("SELECT COUNT(*) FROM lib_utilisateurs WHERE role = 'administrateur'"));
  v.ok(nbAdmins >= 1, 'au moins un administrateur');
}
