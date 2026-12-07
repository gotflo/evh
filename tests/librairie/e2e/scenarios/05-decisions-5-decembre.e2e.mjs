// Décisions du 5 décembre (API.md section 8, fin) : alertes à double
// confirmation, prénoms et noms limités aux lettres, code absent du sujet des
// courriels, durées de conservation (purges des tâches), marges des
// couvertures retirées. Tant qu'une décision n'est pas livrée, le scénario
// le note sans échec ; une fois livrée, chaque point est vérifié.

import { connecterApi } from '../outils/gestion.mjs';
import { pause } from '../outils/cdp.mjs';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

export const titre = 'Décisions du 5 décembre (confirmation, noms, sujets, conservation, couvertures)';

export default async function ({ rapport: v, env }) {
  const { valeurSql, sql } = env;
  const { parSlug } = await env.catalogue();
  const livre = parSlug['manifeste-la-bonte-comme-dieu'];

  /* ---------- Alertes à double confirmation ---------- */
  const adresse = `confirm.${Date.now()}@exemple.test`;
  const pub = new env.Client();
  const r1 = await pub.post('public', 'alerte', { livre_id: livre.id, courriel: adresse, prenom: 'Rose', site_web: '' });
  const livree = r1.json?.confirmation === true;
  if (!livree) {
    v.note(`double confirmation pas encore livrée (réponse ${r1.statut} ${JSON.stringify(r1.json)})`);
  } else {
    v.egal(Number(valeurSql(`SELECT COUNT(*) FROM lib_alertes WHERE courriel = '${adresse}' AND retiree_le IS NULL AND notifiee_le IS NULL`)), 0, 'alerte non confirmée : pas encore active');
    const mail = await env.attendreCourriel(adresse, { delai: 10000 }).catch(() => null);
    v.ok(Boolean(mail), 'courriel de confirmation envoyé');
    const lien = mail && /https?:\/\/[^\s"<>]+#alerte-confirmer=([A-Za-z0-9_-]+)/.exec(mail.Text + mail.HTML);
    v.ok(Boolean(lien), 'lien #alerte-confirmer= absolu dans le courriel');
    v.ok(mail && !/Rose/.test(mail.Text + mail.HTML + mail.Subject), 'courriel à une adresse non confirmée : prénom saisi absent');
    v.ok(mail && /^Bonjour,/m.test(mail.Text), 'courriel de confirmation : « Bonjour, » sans prénom');
    const r2 = await pub.post('public', 'alerte', { livre_id: livre.id, courriel: adresse, site_web: '' });
    v.egal(JSON.stringify(r2.json), JSON.stringify(r1.json), 'deuxième demande : même réponse');
    for (let i = 0; i < 4; i += 1) await new env.Client().post('public', 'alerte', { livre_id: livre.id, courriel: adresse, site_web: '' });
    await pause(1500);
    const nb = (await env.courriels({ a: adresse })).length;
    v.ok(nb <= 3, `au plus 3 courriels de confirmation par adresse et par 24 h (${nb})`);
    if (lien) {
      const faux = await pub.post('public', 'alerte/confirmer', { jeton: 'x'.repeat(43) });
      v.egal(faux.statut, 404, 'jeton de confirmation faux : 404');
      const ok = await pub.post('public', 'alerte/confirmer', { jeton: lien[1] });
      v.ok(ok.statut === 200 && ok.json?.livre?.titre === livre.titre, 'confirmation : 200 avec le titre du livre', ok.json);
      v.egal(Number(valeurSql(`SELECT COUNT(*) FROM lib_alertes WHERE courriel = '${adresse}' AND retiree_le IS NULL AND notifiee_le IS NULL`)), 1, 'alerte active après confirmation');
      const deux = await pub.post('public', 'alerte/confirmer', { jeton: lien[1] });
      v.egal(deux.statut, 404, 'lien de confirmation réutilisé : 404 (usage unique)');
      v.egal(Number(valeurSql(`SELECT COUNT(*) FROM lib_alertes WHERE courriel = '${adresse}'`)), 1, 'lien réutilisé : toujours une seule alerte');
      // Une alerte retirée par son titulaire ne se réactive que par une nouvelle confirmation.
      const jetonRetrait = env.uuid().replace(/-/g, '') + 'abcdefghijk';
      const hache = env.php(`echo hash('sha256', '${jetonRetrait}');`).trim();
      sql(`UPDATE lib_alertes SET jeton_hash = '${hache}' WHERE courriel = '${adresse}'`);
      const retrait = await pub.post('public', 'alerte/retirer', { jeton: jetonRetrait });
      if (retrait.statut !== 200) v.note(`retrait par jeton posé en base : ${retrait.statut} (hachage différent de sha256 brut ?)`);
      else {
        sql(`DELETE FROM lib_tentatives`);
        const reprise = await new env.Client().post('public', 'alerte', { livre_id: livre.id, courriel: adresse, site_web: '' });
        v.egal(reprise.json?.confirmation, true, 'alerte retirée puis redemandée : confirmation exigée');
        v.egal(Number(valeurSql(`SELECT COUNT(*) FROM lib_alertes WHERE courriel = '${adresse}' AND retiree_le IS NULL AND notifiee_le IS NULL`)), 0, 'alerte retirée : pas réactivée sans le nouveau lien');
      }
    }
    // Personne connectée à Mes commandes avec la même adresse : inscrite tout de suite.
    const cmd = await env.creerCommande({ lignes: [{ livre_id: parSlug['boost-5-oint-et-consacre'].id, quantite: 1 }] });
    const courrielCli = cmd.corps.client.courriel;
    const cli = new env.Client();
    const debut = Date.now();
    await cli.post('client', 'code', { courriel: courrielCli });
    const code = env.codeDans(await env.attendreCourriel(courrielCli, { apres: debut, sujet: /code|connexion/i }));
    await cli.post('client', 'connexion', { courriel: courrielCli, code });
    const direct = await cli.post('public', 'alerte', { livre_id: livre.id, courriel: courrielCli, site_web: '' });
    v.egal(direct.json?.confirmation, false, 'personne connectée, même adresse : inscrite sans confirmation');
    const autre = await cli.post('public', 'alerte', { livre_id: livre.id, courriel: `autre.${Date.now()}@exemple.test`, site_web: '' });
    v.egal(autre.json?.confirmation, true, 'personne connectée, autre adresse : confirmation demandée');
  }

  /* ---------- Noms limités aux lettres ---------- */
  const cas = [
    ['<b>Marie</b>', false], ['Zoé-Élise', true], ["O'Neil", true], ['Jr.', true], ['مريم', true],
    ['Marie2', false], ['@SUM(1)', false], ['=1+1', false], ['A'.repeat(61), false], ['A'.repeat(60), true], ['Maïa Ça', true],
  ];
  const resultats = [];
  for (const [prenom, accepte] of cas) {
    const r = await new env.Client().post('public', 'commande', {
      cle_idempotence: env.uuid(), client: { prenom, nom: 'Tremblay', courriel: `nom.${Date.now()}.${Math.random()}@exemple.test`, telephone: '418 555-0101' },
      lignes: [{ livre_id: parSlug['boost-5-oint-et-consacre'].id, quantite: 1 }], retrait: 'eglise', paiement_prevu: 'sur_place', site_web: '',
    });
    resultats.push({ prenom: prenom.slice(0, 20), accepte, statut: r.statut, message: r.json?.erreurs?.prenom });
  }
  const restreint = resultats.some((x) => !x.accepte && x.statut === 422);
  if (!restreint) {
    v.note('noms limités aux lettres : pas encore livré (balises et chiffres acceptés)');
  } else {
    const fautes = resultats.filter((x) => (x.accepte && x.statut !== 201) || (!x.accepte && x.statut !== 422));
    v.ok(fautes.length === 0, 'prénoms : lettres de toutes langues, espace, trait d\'union, apostrophe et point acceptés ; le reste refusé en 422', fautes);
    const message = resultats.find((x) => x.statut === 422)?.message ?? '';
    v.ok(message.length > 10 && !/regex|pattern|caract[eè]res? invalides?$/i.test(message), `message clair sur le champ (« ${message} »)`);
  }

  /* ---------- Code absent du sujet ---------- */
  const courrielCode = (await env.creerCommande({ lignes: [{ livre_id: parSlug['boost-5-oint-et-consacre'].id, quantite: 1 }] })).corps.client.courriel;
  const t = Date.now();
  await new env.Client().post('client', 'code', { courriel: courrielCode });
  const mailCode = await env.attendreCourriel(courrielCode, { apres: t, sujet: /code|connexion/i });
  const comptes = env.identifiants();
  const t2 = Date.now();
  await new env.Client().post('gestion', 'auth/connexion', { courriel: comptes.comptable.courriel, mot_de_passe: comptes.comptable.motDePasse });
  const mailGestion = await env.attendreCourriel(comptes.comptable.courriel, { apres: t2 });
  const dansSujet = /\b\d{6}\b/.test(mailCode.Subject) || /\b\d{6}\b/.test(mailGestion.Subject);
  if (dansSujet) v.note(`code encore dans le sujet (« ${mailCode.Subject} », « ${mailGestion.Subject} ») : pas encore livré`);
  else {
    v.ok(true, 'code absent du sujet (Mes commandes et gestion)');
    v.ok(/\b\d{6}\b/.test(mailCode.Text) && /\b\d{6}\b/.test(mailGestion.Text), 'code présent dans le corps');
  }

  /* ---------- Durées de conservation ---------- */
  const sortie = env.taches();
  if (!/purge|conservation|ip/i.test(String(sortie ?? ''))) v.note('tâches : aucune mention des purges dans la sortie');
  const ancien = (jours) => `DATE_SUB(NOW(), INTERVAL ${jours} DAY)`;
  const cmdVieille = await env.creerCommande({ lignes: [{ livre_id: parSlug['boost-5-oint-et-consacre'].id, quantite: 1 }] });
  sql(`UPDATE lib_commandes SET cree_le = ${ancien(370)} WHERE reference = '${cmdVieille.reference}'`);
  sql(`UPDATE lib_courriels SET statut = 'envoye', envoye_le = ${ancien(91)}, cree_le = ${ancien(91)} WHERE destinataire = '${cmdVieille.corps.client.courriel}'`);
  sql(`INSERT INTO lib_tentatives (type, cle_hmac, cree_le) VALUES ('essai_e2e', REPEAT('a', 64), ${ancien(31)})`);
  const avantTent = Number(valeurSql(`SELECT COUNT(*) FROM lib_tentatives WHERE cree_le < ${ancien(30)}`));
  const idLivre = parSlug['manifeste-la-bonte-comme-dieu'].id;
  const marque = `purge.${Date.now()}`;
  sql(`INSERT INTO lib_alerte_confirmations (livre_id, courriel, jeton_hash, cree_le, expire_le) VALUES (${idLivre}, '${marque}.attente@exemple.test', SHA2('${marque}a', 256), ${ancien(8)}, ${ancien(1)})`);
  sql(`INSERT INTO lib_alertes (livre_id, courriel, jeton_hash, cree_le, notifiee_le) VALUES (${idLivre}, '${marque}.envoyee@exemple.test', SHA2('${marque}b', 256), ${ancien(400)}, ${ancien(370)})`);
  sql(`INSERT INTO lib_alertes (livre_id, courriel, jeton_hash, cree_le, retiree_le) VALUES (${idLivre}, '${marque}.retiree@exemple.test', SHA2('${marque}c', 256), ${ancien(400)}, ${ancien(370)})`);
  sql(`INSERT INTO lib_alertes (livre_id, courriel, jeton_hash, cree_le) VALUES (${idLivre}, '${marque}.active@exemple.test', SHA2('${marque}d', 256), ${ancien(400)})`);
  sql(`INSERT INTO lib_idempotence (cle, route, empreinte, cree_le) VALUES ('${env.uuid()}', 'essai_e2e', REPEAT('b', 64), ${ancien(31)})`);
  sql(`INSERT INTO lib_journal (acteur, action, details, ip_hmac, cree_le) VALUES ('systeme', 'essai.e2e', '${marque}', REPEAT('c', 64), ${ancien(370)})`);
  env.taches();
  v.egal(valeurSql(`SELECT COUNT(*) FROM lib_alerte_confirmations WHERE courriel = '${marque}.attente@exemple.test'`), '0', 'alertes non confirmées depuis plus de 7 jours : purgées');
  v.egal(valeurSql(`SELECT COUNT(*) FROM lib_alertes WHERE courriel IN ('${marque}.envoyee@exemple.test', '${marque}.retiree@exemple.test')`), '0', 'alertes envoyées ou retirées depuis plus de 12 mois : supprimées');
  v.egal(valeurSql(`SELECT COUNT(*) FROM lib_alertes WHERE courriel = '${marque}.active@exemple.test'`), '1', 'alerte encore active, même ancienne : gardée');
  v.egal(valeurSql(`SELECT COUNT(*) FROM lib_idempotence WHERE route = 'essai_e2e' AND cree_le < ${ancien(30)}`), '0', 'clés d\'idempotence de plus de 30 jours : supprimées');
  v.egal(valeurSql(`SELECT COALESCE(MAX(ip_hmac IS NULL), 1) FROM lib_journal WHERE details = '${marque}'`), '1', 'ip_hmac du journal de plus de 12 mois effacé');
  const confid = (await (await fetch(`${env.BASE}/confidentialite.html`)).text()).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const durees = [/90 jours/, /7 jours/, /12 mois/, /30 jours/].filter((m) => !m.test(confid));
  v.ok(durees.length === 0, 'page Confidentialité : durées de conservation décrites (90 jours, 7 jours, 12 mois, 30 jours)', durees.map(String));
  v.egal(valeurSql(`SELECT ip_hmac IS NULL FROM lib_commandes WHERE reference = '${cmdVieille.reference}'`), '1', 'ip_hmac d\'une commande de plus de 12 mois effacé');
  v.egal(valeurSql(`SELECT COUNT(*) FROM lib_courriels WHERE destinataire = '${cmdVieille.corps.client.courriel}'`), '0', 'courriels envoyés il y a plus de 90 jours : adresse et contenu vidés');
  v.egal(Number(valeurSql(`SELECT COUNT(*) FROM lib_tentatives WHERE cree_le < ${ancien(30)}`)), 0, `tentatives de plus de 30 jours supprimées (${avantTent} avant)`);

  /* ---------- Marges des couvertures ---------- */
  const dossier = mkdtempSync(join(tmpdir(), 'evh-couv-'));
  const fichier = join(dossier, 'marges.png').replace(/\\/g, '/');
  env.php(`$i = imagecreatetruecolor(800, 900); imagefill($i, 0, 0, imagecolorallocate($i, 252, 252, 252)); imagefilledrectangle($i, 200, 150, 599, 749, imagecolorallocate($i, 20, 90, 110)); imagestring($i, 5, 260, 300, 'LIVRE', imagecolorallocate($i, 240, 200, 80)); imagepng($i, '${fichier}');`);
  const adm = await connecterApi(comptes.administrateur);
  const fd = new FormData();
  fd.append('id', String(parSlug['boost-6-les-3-niveaux-de-consecration'].id));
  fd.append('fichier', new Blob([await (await import('node:fs/promises')).readFile(fichier)], { type: 'image/png' }), 'marges.png');
  const up = await adm.appeler('gestion', 'livres/couverture', { methode: 'POST', brut: fd, entetes: { 'Content-Type': null } });
  v.egal(up.statut, 200, 'couverture téléversée', up.json?.message ?? up.json?.erreurs);
  const ratio = Number(up.json?.livre?.couverture?.ratio ?? valeurSql(`SELECT couverture_ratio FROM lib_livres WHERE id = ${parSlug['boost-6-les-3-niveaux-de-consecration'].id}`));
  if (Math.abs(ratio - 800 / 900) < 0.02) v.note(`marges des couvertures : pas encore retirées (ratio ${ratio})`);
  else v.ok(Math.abs(ratio - 400 / 600) < 0.03, `marges unies retirées : ratio ${ratio} (contenu 0,667, image 0,889)`);
  writeFileSync(join(dossier, 'fin.txt'), 'ok');
}
