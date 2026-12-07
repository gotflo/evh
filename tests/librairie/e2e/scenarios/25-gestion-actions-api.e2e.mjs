// Phase 2. Actions de la gestion sur l'API en direct (administrateur) avec
// leurs effets : saisie téléphone, paiements et remboursements, annulation
// d'une commande payée, stock (ajustement, inventaire), import CSV, couverture
// et pièce justificative (types refusés), clients (note, anonymisation),
// équipe (invitation), journal, mon compte.

import { connecterApi } from '../outils/gestion.mjs';
import { readFile } from 'node:fs/promises';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

export const titre = 'Gestion : actions et effets sur l\'API (administrateur)';

export default async function ({ rapport: v, env }) {
  const { valeurSql } = env;
  const { parSlug } = await env.catalogue();
  const comptes = env.identifiants();
  const adm = await connecterApi(comptes.administrateur);
  const detail = async (id) => (await adm.get('gestion', 'commandes/detail', { id })).json?.commande;
  const multipart = (route, champs) => {
    const fd = new FormData();
    for (const [k, val] of Object.entries(champs)) { if (Array.isArray(val)) fd.append(k, val[0], val[1]); else fd.append(k, val); }
    return adm.appeler('gestion', route, { methode: 'POST', brut: fd, entetes: { 'Content-Type': null } });
  };

  /* ---------- Saisie téléphone ---------- */
  const courrielTel = `tel.${Date.now()}@exemple.test`;
  const corpsTel = { cle_idempotence: env.uuid(), client: { prenom: 'Jean', nom: 'Bouchard', courriel: courrielTel, telephone: '418 555-0111' }, lignes: [{ livre_id: parSlug['devenir-un-porteur-de-gloire'].id, quantite: 2 }], retrait: 'eglise', paiement_prevu: 'sur_place', note_interne: 'Appel du mardi', notifier: true };
  const tel = await adm.post('gestion', 'commandes/creer', corpsTel);
  v.egal(tel.statut, 201, 'commande par téléphone créée', tel.json?.erreurs ?? tel.json?.message);
  const idTel = tel.json?.commande?.id;
  v.egal(tel.json?.commande?.canal, 'telephone', 'canal « telephone »');
  const rejeu = await adm.post('gestion', 'commandes/creer', corpsTel);
  v.ok(rejeu.json?.commande?.id === idTel && Number(valeurSql(`SELECT COUNT(*) FROM lib_commandes WHERE client_courriel = '${courrielTel}'`)) === 1, 'même clé d\'idempotence : même commande, pas de doublon', rejeu.statut);
  v.egal(rejeu.statut, 200, 'même clé d\'idempotence : 200 au rejeu (API.md, Idempotence)', 'C-006');
  // Clé liée à la route et à la personne (API.md section 8, revue R2).
  const vendeurCle = await connecterApi(comptes.vendeur);
  const autrePersonne = await vendeurCle.post('gestion', 'commandes/creer', corpsTel);
  v.ok(autrePersonne.statut === 422 && autrePersonne.json?.erreurs?.cle_idempotence && !autrePersonne.json?.commande && !JSON.stringify(autrePersonne.json).includes(courrielTel), 'clé rejouée par une autre personne : 422 sur cle_idempotence, rien de la commande d\'origine', autrePersonne.json);
  const contenuDifferent = await adm.post('gestion', 'commandes/creer', { ...corpsTel, note_interne: 'Autre note' });
  v.ok(contenuDifferent.statut === 422 && autrePersonne.json?.message === contenuDifferent.json?.message, 'clé rejouée par une autre personne : même message qu\'un contenu différent', [autrePersonne.json?.message, contenuDifferent.json?.message]);
  const mailTel = await env.attendreCourriel(courrielTel).catch(() => null);
  v.ok(Boolean(mailTel), 'commande par téléphone : courriel de confirmation au client');

  /* ---------- Paiements ---------- */
  let c = await detail(idTel);
  const trop = await adm.post('gestion', 'commandes/paiement', { cle_idempotence: env.uuid(), commande_id: idTel, type: 'encaissement', mode: 'carte', montant_cents: c.total_cents * 10, recu_courriel: false });
  v.egal(trop.statut, 422, 'encaissement plus grand que le reste : 422');
  const comptant = await adm.post('gestion', 'commandes/paiement', { cle_idempotence: env.uuid(), commande_id: idTel, type: 'encaissement', mode: 'comptant', montant_cents: 1000, recu_courriel: false });
  v.ok(comptant.statut === 409 && comptant.json?.code === 'caisse_fermee', 'comptant sans caisse ouverte : 409 caisse_fermee', comptant.json);
  const cle = env.uuid();
  const pay = await adm.post('gestion', 'commandes/paiement', { cle_idempotence: cle, commande_id: idTel, type: 'encaissement', mode: 'carte', montant_cents: c.total_cents, recu_courriel: true });
  v.egal(pay.statut, 200, 'encaissement par carte du total');
  const payBis = await adm.post('gestion', 'commandes/paiement', { cle_idempotence: cle, commande_id: idTel, type: 'encaissement', mode: 'carte', montant_cents: c.total_cents, recu_courriel: true });
  v.ok(payBis.statut === 200, 'même clé : rejeu sans deuxième paiement');
  const autreRoute = await adm.post('gestion', 'receptions/enregistrer', { cle_idempotence: cle, date: env.aujourdhui(), lignes: [{ livre_id: parSlug['insatisfait'].id, quantite: 1, cout_unitaire_cents: 500 }] });
  v.ok(autreRoute.statut === 422 && autreRoute.json?.erreurs?.cle_idempotence && !autreRoute.json?.commande, 'clé rejouée sur une autre route : 422 sur cle_idempotence, rien de l\'opération d\'origine', [autreRoute.statut, autreRoute.json]);
  v.egal(Number(valeurSql(`SELECT COUNT(*) FROM lib_paiements WHERE commande_id = ${idTel}`)), 1, 'un seul paiement enregistré');
  c = await detail(idTel);
  v.egal(c.statut_paiement, 'payee', 'commande payée');

  // Annulation d'une commande payée : remboursement exigé et calculé par le serveur.
  const sansRemb = await adm.post('gestion', 'commandes/annuler', { cle_idempotence: env.uuid(), id: idTel, version: c.version, motif: 'Essai', notifier: false });
  v.egal(sansRemb.statut, 422, 'annuler une commande payée sans remboursement : 422');
  v.egal(c.remboursement_du_cents, c.total_cents, 'remboursement dû calculé par le serveur');
  const faux = await adm.post('gestion', 'commandes/annuler', { cle_idempotence: env.uuid(), id: idTel, version: c.version, motif: 'Essai', notifier: false, remboursement: { mode: 'carte', montant_cents: 1 } });
  v.egal(faux.statut, 422, 'remboursement différent du montant dû : 422');
  const annule = await adm.post('gestion', 'commandes/annuler', { cle_idempotence: env.uuid(), id: idTel, version: c.version, motif: 'Le client a changé d\'avis.', notifier: true, remboursement: { mode: 'carte', montant_cents: c.remboursement_du_cents } });
  v.egal(annule.statut, 200, 'annulation avec remboursement exact', annule.json?.message);
  v.egal(annule.json?.commande?.statut_paiement, 'remboursee', 'commande remboursée');
  v.egal(valeurSql(`SELECT stock_reserve FROM lib_livres WHERE id = ${parSlug['devenir-un-porteur-de-gloire'].id}`), valeurSql(`SELECT COALESCE(SUM(l.quantite_allouee), 0) FROM lib_commande_lignes l JOIN lib_commandes c ON c.id = l.commande_id WHERE l.livre_id = ${parSlug['devenir-un-porteur-de-gloire'].id} AND c.statut IN ('recue','en_attente_stock','prete')`), 'stock réservé cohérent après annulation');

  /* ---------- Stock ---------- */
  const livreS = parSlug['le-fruit-d-une-vie-ordonnee'].id;
  const sansNote = await adm.post('gestion', 'stock/ajuster', { livre_id: livreS, type: 'perte', quantite: -1, note: '' });
  v.egal(sansNote.statut, 422, 'ajustement sans note : 422');
  const avantStock = Number(valeurSql(`SELECT stock_physique FROM lib_livres WHERE id = ${livreS}`));
  const perte = await adm.post('gestion', 'stock/ajuster', { livre_id: livreS, type: 'perte', quantite: -1, note: 'Exemplaire abîmé' });
  v.egal(perte.statut, 200, 'perte d\'un exemplaire enregistrée');
  v.egal(Number(valeurSql(`SELECT stock_physique FROM lib_livres WHERE id = ${livreS}`)), avantStock - 1, 'stock physique diminué');
  const cmdRes = await env.creerCommande({ lignes: [{ livre_id: parSlug['insatisfait'].id, quantite: 1 }] });
  const physique = Number(valeurSql(`SELECT stock_physique FROM lib_livres WHERE id = ${parSlug['insatisfait'].id}`));
  const sous = await adm.post('gestion', 'stock/ajuster', { livre_id: parSlug['insatisfait'].id, type: 'perte', quantite: -physique, note: 'Essai sous réservé' });
  v.ok(sous.statut === 409 && sous.json?.code === 'sous_reserve', 'baisse sous le réservé sans désallouer : 409 sous_reserve', sous.json);
  const inv = await adm.post('gestion', 'stock/inventaire', { lignes: [{ livre_id: livreS, compte: avantStock + 2 }], note: 'Inventaire de décembre' });
  v.egal(inv.statut, 200, 'inventaire enregistré');
  v.ok(inv.json?.ecarts?.some((e) => e.livre_id === livreS && e.apres === avantStock + 2), 'inventaire : écart rapporté', inv.json?.ecarts);
  const recalc = await adm.post('gestion', 'stock/recalculer', {});
  v.ok(recalc.statut === 200 && Array.isArray(recalc.json?.corriges) && recalc.json.corriges.length === 0, 'recalcul du stock : rien à corriger (cohérent)', recalc.json?.corriges);
  void cmdRes;

  /* ---------- Import CSV ---------- */
  const csv = '﻿titre;auteur;categorie;prix;isbn;description;colonne_inconnue\n'
    + 'Livre importé un;Auteur Import;;12,50;;Une description;x\n'
    + '=HYPERLINK("http://exemple.test");Auteur Import;;10;;;x\n'
    + ';Sans titre;;5;;;x\n'
    + 'Livre au prix faux;Auteur Import;;douze;;;x\n'
    + 'ISBN faux;Auteur Import;;10;9781234567890;;x\n';
  const apercu = await multipart('livres/import/apercu', { fichier: [new Blob([csv], { type: 'text/csv' }), 'import.csv'] });
  v.egal(apercu.statut, 200, 'import CSV : aperçu', apercu.json?.message);
  const lignes = apercu.json?.lignes ?? [];
  v.egal(lignes.length, 5, 'aperçu : cinq lignes lues (BOM et point-virgule)');
  v.ok(lignes[0]?.erreurs?.length === 0 && lignes[0]?.donnees?.prix_cents === 1250, 'ligne valide : prix « 12,50 » lu 1250 cents', lignes[0]);
  v.ok(lignes[2]?.erreurs?.length > 0, 'ligne sans titre : erreur', lignes[2]?.erreurs);
  v.ok(lignes[3]?.erreurs?.length > 0, 'prix « douze » : erreur', lignes[3]?.erreurs);
  v.ok(lignes[4]?.erreurs?.length > 0, 'ISBN à clé fausse : erreur', lignes[4]?.erreurs);
  v.ok((apercu.json?.avertissements ?? []).some((a) => /colonne_inconnue/i.test(a)), 'colonne inconnue signalée', apercu.json?.avertissements);
  v.note(`ligne « =HYPERLINK » : ${lignes[1]?.erreurs?.length ? `refusée (${lignes[1].erreurs.join(', ')})` : `acceptée, titre « ${lignes[1]?.donnees?.titre} »`}`);
  const valides = lignes.filter((l) => !l.erreurs?.length).map((l) => l.donnees);
  const sansCle = await adm.post('gestion', 'livres/import/valider', { lignes: valides });
  v.ok(sansCle.statut === 422 && sansCle.json?.erreurs?.cle_idempotence, 'import validé sans cle_idempotence : 422', [sansCle.statut, sansCle.json?.erreurs]);
  const cleImport = env.uuid();
  const valider = await adm.post('gestion', 'livres/import/valider', { cle_idempotence: cleImport, lignes: valides });
  v.ok(valider.statut === 200 && valider.json?.crees === valides.length, `import validé : ${valider.json?.crees} livre(s) créé(s) en brouillon`, valider.json);
  const validerBis = await adm.post('gestion', 'livres/import/valider', { cle_idempotence: cleImport, lignes: valides });
  v.ok(validerBis.statut === 200 && Number(valeurSql("SELECT COUNT(*) FROM lib_livres WHERE titre = 'Livre importé un'")) === 1, 'import rejoué avec la même clé : aucun doublon', [validerBis.statut, validerBis.json]);
  v.egal(valeurSql("SELECT statut FROM lib_livres WHERE titre = 'Livre importé un'"), 'brouillon', 'livre importé en brouillon, pas visible du public');
  const pirate = await adm.post('gestion', 'livres/import/valider', { cle_idempotence: env.uuid(), lignes: [{ titre: '', prix_cents: -5 }] });
  v.egal(pirate.statut, 422, 'validation : données revalidées par le serveur (titre vide, prix négatif refusés)');
  const win = Buffer.from('titre,prix\nCaf\xE9 \xE0 la cr\xE8me,9.99\n', 'latin1');
  const ap2 = await multipart('livres/import/apercu', { fichier: [new Blob([win], { type: 'text/csv' }), 'import-windows.csv'] });
  v.egal(ap2.json?.lignes?.[0]?.donnees?.titre, 'Café à la crème', 'CSV en Windows-1252 avec virgule : accents lus');

  /* ---------- Couverture et pièce : types refusés ---------- */
  const dossier = mkdtempSync(join(tmpdir(), 'evh-fichiers-'));
  const png = join(dossier, 'c.png').replace(/\\/g, '/');
  env.php(`$i = imagecreatetruecolor(600, 900); imagefill($i, 0, 0, imagecolorallocate($i, 20, 90, 110)); imagepng($i, '${png}');`);
  const idCouv = parSlug['boost-7-les-3-niveaux-de-consecration'].id;
  const okCouv = await multipart('livres/couverture', { id: String(idCouv), fichier: [new Blob([await readFile(png)], { type: 'image/png' }), 'couverture.png'] });
  v.egal(okCouv.statut, 200, 'couverture PNG acceptée', okCouv.json?.message);
  const html = await multipart('livres/couverture', { id: String(idCouv), fichier: [new Blob(['<html><script>alert(1)</script></html>'], { type: 'image/png' }), 'faux.png'] });
  v.egal(html.statut, 422, 'couverture : HTML déguisé en PNG refusé');
  const svg = await multipart('livres/couverture', { id: String(idCouv), fichier: [new Blob(['<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'], { type: 'image/svg+xml' }), 'image.svg'] });
  v.egal(svg.statut, 422, 'couverture : SVG refusé');
  const fd = { cle_idempotence: env.uuid(), date: env.aujourdhui(), categorie: 'transport', libelle: 'Livraison', montant_cents: '2500', mode: 'interac' };
  const pieceHtml = await multipart('compta/depenses/enregistrer', { ...fd, piece: [new Blob(['<html><script>alert(1)</script></html>'], { type: 'application/pdf' }), 'facture.pdf'] });
  v.egal(pieceHtml.statut, 422, 'pièce : HTML déguisé en PDF refusé');
  const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
  const pieceOk = await multipart('compta/depenses/enregistrer', { ...fd, cle_idempotence: env.uuid(), piece: [new Blob([pdf], { type: 'application/pdf' }), 'facture.pdf'] });
  v.egal(pieceOk.statut, 201, 'dépense avec pièce PDF enregistrée', pieceOk.json?.erreurs ?? pieceOk.json?.message);
  const idDep = pieceOk.json?.depense?.id;
  if (idDep) {
    const piece = await adm.get('gestion', 'compta/piece', { id: idDep });
    v.ok(piece.statut === 200 && /attachment/.test(piece.entetes.get('content-disposition') || '') && piece.entetes.get('x-content-type-options') === 'nosniff', 'pièce téléchargée : attachment et nosniff', [piece.statut, piece.entetes.get('content-disposition'), piece.entetes.get('content-type')]);
    const vend = await connecterApi(comptes.vendeur);
    v.egal((await vend.get('gestion', 'compta/piece', { id: idDep })).statut, 403, 'pièce : vendeur refusé');
    const ann = await adm.post('gestion', 'compta/depenses/annuler', { cle_idempotence: env.uuid(), id: idDep, motif: 'Saisie en double' });
    v.egal(ann.statut, 200, 'dépense annulée par contre-écriture');
    const liste = (await adm.get('gestion', 'compta/depenses', { du: env.aujourdhui(-1), au: env.aujourdhui(1) })).json;
    v.ok(liste?.depenses?.some((d) => d.annulation_de === idDep && d.montant_cents < 0), 'contre-écriture négative listée', liste?.depenses?.map((d) => [d.id, d.montant_cents, d.annulation_de]));
  }
  const dep = await adm.post('gestion', 'compta/depenses/enregistrer', { ...fd, cle_idempotence: env.uuid() });
  v.egal(dep.statut, 415, 'dépense en JSON (sans multipart) : 415');

  /* ---------- Clients ---------- */
  const cmdCli = await env.creerCommande({ lignes: [{ livre_id: parSlug['boost-5-oint-et-consacre'].id, quantite: 1 }] });
  const idCli = Number(valeurSql(`SELECT client_id FROM lib_commandes WHERE reference = '${cmdCli.reference}'`));
  // Revue du 6 décembre : fils[].commande.client.prenom dans GET messages (prénom du client, null une fois anonymisé).
  const filDe = async () => (await adm.get('gestion', 'messages')).json?.fils?.find((f) => f.commande?.reference === cmdCli.reference);
  const msgCli = await new env.Client().post('public', 'suivi/message', { reference: cmdCli.reference, jeton: cmdCli.jeton, texte: 'Bonjour, je passe samedi.' });
  v.egal(msgCli.statut, 201, 'message du client pour le fil de la gestion');
  const fil = await filDe();
  v.ok(fil?.commande?.client?.prenom === cmdCli.corps.client.prenom, 'messages : fils[].commande.client.prenom = prénom du client', fil?.commande);
  v.egal((await adm.post('gestion', 'clients/note', { id: idCli, note_interne: 'Préfère être appelé' })).statut, 200, 'note interne du client');
  const anonActif = await adm.post('gestion', 'clients/anonymiser', { id: idCli, confirmation: 'ANONYMISER' });
  v.egal(anonActif.statut, 409, 'anonymiser un client avec une commande active : 409');
  const idCmdCli = Number(valeurSql(`SELECT id FROM lib_commandes WHERE reference = '${cmdCli.reference}'`));
  const cc = await detail(idCmdCli);
  await adm.post('gestion', 'commandes/annuler', { cle_idempotence: env.uuid(), id: idCmdCli, version: cc.version, motif: 'Essai', notifier: false });
  const mauvaise = await adm.post('gestion', 'clients/anonymiser', { id: idCli, confirmation: 'oui' });
  v.egal(mauvaise.statut, 422, 'anonymiser sans le mot de confirmation : 422');
  const anon = await adm.post('gestion', 'clients/anonymiser', { id: idCli, confirmation: 'ANONYMISER' });
  v.egal(anon.statut, 200, 'client anonymisé');
  const filAnon = await filDe();
  v.ok(filAnon && (filAnon.commande?.client === null || filAnon.commande?.client?.prenom === null), 'messages après anonymisation : prénom du client à null', filAnon?.commande);
  const apres = (await adm.get('gestion', 'clients/detail', { id: idCli })).json?.client;
  v.ok(apres?.anonymise && !String(apres?.courriel ?? '').includes(cmdCli.corps.client.courriel), 'données personnelles retirées', apres);
  v.egal(valeurSql(`SELECT COALESCE(client_courriel LIKE '%exemple.test%', 0) FROM lib_commandes WHERE reference = '${cmdCli.reference}'`), '0', 'adresse retirée aussi des commandes du client');

  /* ---------- Équipe, journal, compte ---------- */
  const inv2 = await adm.post('gestion', 'equipe/inviter', { nom: 'Nouvelle Personne', courriel: `nouvelle.${Date.now()}@librairie.test`, role: 'vendeur' });
  v.egal(inv2.statut, 201, 'invitation d\'un membre', inv2.json?.message);
  const doublon = await adm.post('gestion', 'equipe/inviter', { nom: 'Doublon', courriel: comptes.vendeur.courriel, role: 'vendeur' });
  v.ok(doublon.statut === 409 || doublon.statut === 422, `invitation d'une adresse déjà membre refusée (${doublon.statut})`);
  const idAdm = Number(valeurSql(`SELECT id FROM lib_utilisateurs WHERE courriel = '${comptes.administrateur.courriel}'`));
  const dernier = await adm.post('gestion', 'equipe/modifier', { id: idAdm, role: 'vendeur' });
  v.ok(dernier.statut >= 400 && dernier.statut < 500, `retirer le dernier administrateur : refusé (${dernier.statut})`);
  // Un administrateur invité qui n'a pas encore accepté ne compte pas (G4).
  const invAdm = await adm.post('gestion', 'equipe/inviter', { nom: 'Hélène Gagnon', courriel: `admin.${Date.now()}@librairie.test`, role: 'administrateur' });
  v.egal(invAdm.statut, 201, 'invitation d\'un administrateur');
  const dernier2 = await adm.post('gestion', 'equipe/modifier', { id: idAdm, role: 'vendeur' });
  v.ok(dernier2.statut === 409 && dernier2.json?.code === 'dernier_admin', 'autre administrateur invité mais pas encore actif : 409 dernier_admin', [dernier2.statut, dernier2.json]);
  v.egal(valeurSql(`SELECT role FROM lib_utilisateurs WHERE id = ${idAdm}`), 'administrateur', 'rôle de l\'administrateur inchangé');
  const journal = (await adm.get('gestion', 'journal')).json?.entrees ?? [];
  v.ok(journal.length > 5 && journal.every((e) => typeof e.texte === 'string' && e.texte.length > 0), 'journal : entrées rédigées');
  v.ok(journal.some((e) => /rembours/i.test(e.texte)) && journal.some((e) => /anonym/i.test(e.texte)), 'journal : remboursement et anonymisation tracés', journal.slice(0, 8).map((e) => e.texte));
  const mdpCourt = await adm.post('gestion', 'auth/mot-de-passe', { actuel: comptes.administrateur.motDePasse, nouveau: 'court' });
  v.egal(mdpCourt.statut, 422, 'mon compte : mot de passe trop court refusé');
  const sessions = await adm.get('gestion', 'auth/sessions');
  v.ok(sessions.statut === 200 && Array.isArray(sessions.json?.sessions), 'mon compte : sessions listées');
  const resume = await adm.get('gestion', 'compta/resume', { du: env.aujourdhui(-30), au: env.aujourdhui() });
  v.ok(resume.statut === 200 && (resume.json?.taxes === undefined || (Array.isArray(resume.json.taxes) && resume.json.taxes.length === 0)), 'comptabilité : résumé sans taxes');
  v.ok(resume.json?.remboursements_cents > 0, 'comptabilité : remboursement compté', resume.json?.remboursements_cents);

  /* ---------- Exports : coordonnées et plafond de 50 000 lignes ---------- */
  const compt = await connecterApi(comptes.comptable);
  const entete = async (client) => {
    const r = await client.get('gestion', 'export', { type: 'commandes', du: env.aujourdhui(-1), au: env.aujourdhui(1) });
    return { statut: r.statut, entete: r.texte.replace(/^\uFEFF/, '').split(/\r?\n/)[0], texte: r.texte };
  };
  const expAdm = await entete(adm);
  const expCompt = await entete(compt);
  v.ok(expAdm.statut === 200 && /courriel/i.test(expAdm.entete) && /t[ée]l[ée]phone/i.test(expAdm.entete), 'export commandes avec clients.gerer : courriel et téléphone présents', expAdm.entete);
  v.ok(expCompt.statut === 200 && !/courriel|t[ée]l[ée]phone/i.test(expCompt.entete) && !/@exemple\.test/.test(expCompt.texte), 'export commandes sans clients.gerer (comptable) : ni courriel ni téléphone', expCompt.entete);
  const chiffres = '(SELECT 0 d UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9)';
  env.sql(`INSERT INTO lib_clients (courriel, prenom, nom, cree_le, modifie_le) SELECT CONCAT('masse', n, '@exemple.test'), 'Masse', 'Essai', NOW(), NOW() FROM (SELECT a.d + b.d * 10 + c.d * 100 + e.d * 1000 + f.d * 10000 AS n FROM ${chiffres} a, ${chiffres} b, ${chiffres} c, ${chiffres} e, ${chiffres} f) t WHERE n <= 50000`);
  try {
    const gros = await adm.get('gestion', 'export', { type: 'clients', du: env.aujourdhui(-1), au: env.aujourdhui(1) });
    v.ok(gros.statut === 422 && (gros.json?.message ?? '').length > 10 && !/text\/csv/.test(gros.entetes.get('content-type') || ''), `export de plus de 50 000 lignes : 422 avec un message, jamais de fichier coupé (« ${gros.json?.message ?? gros.texte.slice(0, 80)} »)`, [gros.statut, gros.json?.erreurs]);
  } finally {
    env.sql("DELETE FROM lib_clients WHERE courriel LIKE 'masse%@exemple.test'");
  }

  /* ---------- Caisse fermée, même pour une vente à 0 $ ---------- */
  const livreCaisse = parSlug['boost-5-oint-et-consacre'];
  const zero = await adm.post('gestion', 'caisse/vente', { cle_idempotence: env.uuid(), lignes: [{ livre_id: livreCaisse.id, quantite: 1 }], rabais_cents: livreCaisse.prix_cents, paiements: [], envoyer_recu: false });
  v.ok(zero.statut === 409 && zero.json?.code === 'caisse_fermee', 'vente à 0 $ sans caisse ouverte : 409 caisse_fermee', [zero.statut, zero.json]);
  const ouverte = await adm.post('gestion', 'caisse/ouvrir', { fond_initial_cents: 5000 });
  if (ouverte.statut === 200) {
    const corpsVente = { cle_idempotence: env.uuid(), lignes: [{ livre_id: livreCaisse.id, quantite: 1 }], rabais_cents: 0, paiements: [{ mode: 'carte', montant_cents: livreCaisse.prix_cents }], envoyer_recu: false };
    const vente = await adm.post('gestion', 'caisse/vente', corpsVente);
    const venteBis = await adm.post('gestion', 'caisse/vente', corpsVente);
    v.ok(vente.statut === 201 && venteBis.json?.commande?.id === vente.json?.commande?.id, 'caisse : vente rejouée avec la même clé, même commande', [vente.statut, venteBis.statut]);
    v.egal(venteBis.statut, 200, 'caisse : 200 au rejeu (API.md, Idempotence)', 'C-006');
    await adm.post('gestion', 'caisse/fermer', { comptant_compte_cents: 4900, note: 'Écart pour essai' });
  }

  /* ---------- Tableau de bord sans compta.voir : aucun montant ---------- */
  await multipart('compta/depenses/enregistrer', { ...fd, cle_idempotence: env.uuid(), libelle: 'Fournitures', montant_cents: '1234' });
  const vendeurT = await connecterApi(comptes.vendeur);
  const sensibles = (liste) => (liste ?? []).map((a) => a.texte).filter((t) => /[Dd]épense|[Cc]aisse fermée/.test(t));
  const montant = /\d[\d\s\u00A0\u202F]*,\d\d\s*\$|\$\s*\d|écart de/i;
  const aVendeur = sensibles((await vendeurT.get('gestion', 'tableau', { periode: 'jour' })).json?.activite);
  const aAdm = sensibles((await adm.get('gestion', 'tableau', { periode: 'jour' })).json?.activite);
  v.ok(aAdm.some((t) => montant.test(t)), "tableau de l'administrateur : dépense et écart de caisse avec montants", aAdm.slice(0, 4));
  v.ok(aVendeur.length > 0 && aVendeur.every((t) => !montant.test(t)), 'tableau du vendeur (sans compta.voir) : dépense et caisse fermée sans montant ni écart', aVendeur.slice(0, 4));
  writeFileSync(join(dossier, 'fin.txt'), 'ok');
}
