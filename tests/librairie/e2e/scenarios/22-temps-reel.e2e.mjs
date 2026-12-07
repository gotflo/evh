// Phase 2. Retour en temps réel entre la gestion et le côté client, avec deux
// contextes Chrome ouverts en même temps (équipe et client) : chaque délai est
// mesuré entre l'écriture et l'affichage sans rechargement.
// Attendu : gestion en 4 s environ (pouls toutes les 4 s, marge 4 s), suivi et
// Mes commandes en 15 s environ (interrogation, marge 10 s), catalogue public
// en 15 s environ (pouls public, marge 10 s).

import { connecterGestion, connecterMesCommandes, ouvrirVitrine, ouvrirFiche, capture } from '../outils/parcours.mjs';
import { connecterApi } from '../outils/gestion.mjs';
import { pause } from '../outils/cdp.mjs';

export const titre = 'Temps réel entre la gestion et le côté client (deux contextes)';

const GESTION = 30;
const CLIENT = 25;

export default async function ({ navigateur, rapport: v, env }) {
  const { BASE, valeurSql, sql } = env;
  const { parSlug } = await env.catalogue();
  const comptes = env.identifiants();
  const adm = await connecterApi(comptes.administrateur);
  const ges = await connecterApi(comptes.gestionnaire);
  const delais = [];

  async function mesurer(libelle, page, expression, limite) {
    const t = Date.now();
    const ok = await page.attendreSans(expression, { delai: (limite + 20) * 1000, intervalle: 200 });
    const s = Math.round((Date.now() - t) / 100) / 10;
    delais.push(`${libelle} : ${ok ? `${s} s` : 'jamais'}`);
    v.ok(ok && s <= limite, `${libelle} : affiché sans recharger en ${ok ? `${s} s` : 'plus de ' + (limite + 20) + ' s'} (limite ${limite} s)`);
    return ok;
  }
  const idDe = (ref) => Number(valeurSql(`SELECT id FROM lib_commandes WHERE reference = '${ref}'`));
  const detail = async (c, id) => (await c.get('gestion', 'commandes/detail', { id })).json.commande;

  /* ---------- Deux contextes ---------- */
  const G = await navigateur.contexte();
  const g1 = await G.page({ largeur: 1440, hauteur: 900 });
  await connecterGestion(g1, env, comptes.administrateur);
  await g1.aller(`${BASE}/librairie-gestion.html#/commandes`);
  await g1.attendre("!!document.querySelector('.g-coquille') && !!document.querySelector('.g-page-titre')", { message: 'gestion : commandes' });
  const g2 = await G.page({ largeur: 1280, hauteur: 800 });
  await g2.aller(`${BASE}/librairie-gestion.html#/`);
  await g2.attendre("!!document.querySelector('.g-coquille')", { message: 'gestion : second onglet' });
  v.ok(true, 'gestion ouverte dans deux onglets (session partagée)');
  v.note(`visibilité des pages sans fenêtre : ${await g1.eval('document.visibilityState')} / ${await g2.eval('document.visibilityState')}`);

  const P = await navigateur.contexte();
  const p1 = await P.page({ largeur: 390, hauteur: 844, mobile: true, echelle: 3 });
  const p2 = await P.page({ largeur: 1280, hauteur: 800 });
  const p3 = await P.page({ largeur: 1280, hauteur: 800 });

  /* ---------- 1. Commande en ligne vue par l'équipe ---------- */
  const courrielX = `rt.${Date.now()}@exemple.test`;
  const badge = (chemin) => `Number(document.querySelector('a.g-nav-lien[data-chemin="${chemin}"] .g-compteur')?.textContent || 0)`;
  const avantBadge = await g1.eval(badge('/commandes'));
  const cmdX = await env.creerCommande({
    lignes: [{ livre_id: parSlug['devenir-un-porteur-de-gloire'].id, quantite: 2 }, { livre_id: parSlug['le-fruit-d-une-vie-ordonnee'].id, quantite: 1 }],
    client: { prenom: 'Xavier', nom: 'Simard', courriel: courrielX },
  });
  const idX = idDe(cmdX.reference);
  await Promise.all([
    mesurer('nouvelle commande dans la liste de la gestion', g1, `document.querySelector('.g-contenu')?.innerText.includes('${cmdX.reference}')`, GESTION / 5),
    mesurer('nouvelle commande : compteur du menu', g1, `${badge('/commandes')} > ${avantBadge}`, GESTION / 5),
    mesurer('nouvelle commande : titre de l\'onglet', g1, "/^\\(\\d+\\)/.test(document.title)", GESTION / 5),
    mesurer('nouvelle commande : compteur du second onglet', g2, `${badge('/commandes')} > ${avantBadge}`, GESTION / 5),
    mesurer('nouvelle commande : avis « Nouvelle commande »', g1, `[...document.querySelectorAll('.g-toast')].some((t) => t.textContent.includes('${cmdX.reference}'))`, GESTION / 5),
  ]);
  await capture(g1, 'p2-tr-nouvelle-commande-1440');

  /* ---------- 2. Le client suit sa commande ---------- */
  await p1.aller(BASE + cmdX.suivi);
  await p1.attendre(`document.querySelector('.lib-cmd-reference')?.textContent === '${cmdX.reference}'`, { message: 'suivi ouvert' });
  await connecterMesCommandes(p2, env, courrielX);
  await p2.attendre(`document.body.innerText.includes('${cmdX.reference}')`, { message: 'Mes commandes : commande listée' });

  // Marquer prête dans le tiroir de la gestion.
  await g1.aller(`${BASE}/librairie-gestion.html#/commandes?commande=${idX}`);
  await g1.attendre("[...document.querySelectorAll('dialog.g-tiroir[open] .g-tiroir-actions button')].some((b) => b.textContent.includes('Marquer prête'))", { message: 'tiroir : Marquer prête' });
  const debutPrete = Date.now();
  await g1.eval("[...document.querySelectorAll('dialog.g-tiroir[open] .g-tiroir-actions button')].find((b) => b.textContent.includes('Marquer prête')).click()");
  await g1.attendre("!!document.querySelector('dialog.g-modale[open] button[type=submit]')", { message: 'modale Marquer prête' });
  await capture(g1, 'p2-tr-modale-prete-1440');
  await g1.cliquer('dialog.g-modale[open] button[type=submit]');
  await g1.attendre("!document.querySelector('dialog.g-modale[open]')", { message: 'modale fermée' });
  v.egal(valeurSql(`SELECT statut FROM lib_commandes WHERE id = ${idX}`), 'prete', 'gestion : commande marquée prête par le tiroir');
  await Promise.all([
    mesurer('prête : page de suivi du client', p1, "document.querySelector('.lib-statut')?.textContent.includes('Prête')", CLIENT),
    mesurer('prête : liste de Mes commandes', p2, `[...document.querySelectorAll('.lib-cmd-resume')].some((a) => a.getAttribute('href').includes('${cmdX.reference}') && a.textContent.includes('Prête'))`, CLIENT),
  ]);
  const mailPrete = await env.attendreCourriel(courrielX, { sujet: /prête/i, apres: debutPrete }).catch(() => null);
  v.ok(Boolean(mailPrete), 'prête : courriel « commande prête » au client');

  /* ---------- 3. Messages dans les deux sens ---------- */
  const debutMsg = Date.now();
  await g1.saisir('dialog.g-tiroir[open] textarea[name=texte]', 'Bonjour Xavier, vos livres vous attendent au comptoir.');
  await g1.cliquer('dialog.g-tiroir[open] .g-form-message-client button[type=submit]');
  await g1.attendre("[...document.querySelectorAll('dialog.g-tiroir[open] .g-bulle-equipe')].some((b) => b.textContent.includes('vous attendent'))", { message: 'message de l\'équipe affiché' });
  await mesurer('message de l\'équipe : page de suivi', p1, "[...document.querySelectorAll('.lib-message-texte')].some((e) => e.textContent.includes('vous attendent'))", CLIENT);
  await mesurer('message de l\'équipe : pastille dans Mes commandes', p2, `[...document.querySelectorAll('.lib-cmd-resume')].some((a) => a.getAttribute('href').includes('${cmdX.reference}') && a.textContent.includes('Message de la librairie'))`, CLIENT);
  const mailMsg = await env.attendreCourriel(courrielX, { sujet: /message/i, apres: debutMsg }).catch(() => null);
  v.ok(Boolean(mailMsg), 'message de l\'équipe : courriel au client');
  if (mailMsg) v.ok(/librairie-suivi\.html#ref=/.test(mailMsg.Text + mailMsg.HTML), 'courriel du message : lien de suivi');

  await g1.aller(`${BASE}/librairie-gestion.html#/commandes`);
  await g1.attendre("!document.querySelector('dialog.g-tiroir[open]')");
  const avantMsgG1 = await g1.eval(badge('/messages'));
  await p1.saisir('.lib-fil-form textarea', 'Merci, je passe dimanche.');
  await p1.cliquer('.lib-fil-form button[type=submit]');
  await p1.attendre("[...document.querySelectorAll('.lib-message-texte')].some((e) => e.textContent.includes('dimanche'))", { message: 'message client affiché' });
  await Promise.all([
    mesurer('message du client : compteur « Messages » de la gestion', g1, `${badge('/messages')} > ${avantMsgG1}`, GESTION / 5),
    mesurer('message du client : compteur du second onglet', g2, `${badge('/messages')} > ${avantMsgG1}`, GESTION / 5),
    mesurer('message du client : avis « Nouveau message »', g1, "[...document.querySelectorAll('.g-toast')].some((t) => t.textContent.includes('Nouveau message'))", GESTION / 5),
  ]);
  await g1.aller(`${BASE}/librairie-gestion.html#/messages`);
  await g1.attendre("document.querySelector('.g-contenu')?.innerText.includes('dimanche')", { message: 'écran Messages' });
  v.ok(true, 'écran Messages : le message du client est listé');

  /* ---------- 4. Remise partielle puis remise ---------- */
  let c = await detail(adm, idX);
  const ligneGloire = c.lignes.find((l) => l.livre_id === parSlug['devenir-un-porteur-de-gloire'].id);
  const texteAvant = await p1.eval("document.querySelector('main').innerText");
  const rp = await adm.post('gestion', 'commandes/remettre', { id: idX, version: c.version, lignes: [{ ligne_id: ligneGloire.id, quantite: 1 }] });
  v.egal(rp.statut, 200, 'remise partielle acceptée', rp.json?.message);
  await mesurer('remise partielle : page de suivi', p1, `document.querySelector('main').innerText !== ${JSON.stringify(texteAvant)} && /1 remis/.test(document.querySelector('main').innerText)`, CLIENT);
  v.note(`remise partielle, statut affiché au client : « ${await p1.eval("document.querySelector('.lib-statut')?.textContent")} »`);
  c = await detail(adm, idX);
  const rt = await adm.post('gestion', 'commandes/remettre', { id: idX, version: c.version });
  v.egal(rt.statut, 200, 'remise du reste acceptée', rt.json?.message);
  await Promise.all([
    mesurer('remise : page de suivi', p1, "document.querySelector('.lib-statut')?.textContent.includes('Remise')", CLIENT),
    mesurer('remise : Mes commandes', p2, `[...document.querySelectorAll('.lib-cmd-resume')].some((a) => a.getAttribute('href').includes('${cmdX.reference}') && a.textContent.includes('Remise'))`, CLIENT),
  ]);

  /* ---------- 5. Annulation par l'équipe ---------- */
  const cmdA = await env.creerCommande({ lignes: [{ livre_id: parSlug['boost-5-oint-et-consacre'].id, quantite: 1 }], client: { prenom: 'Xavier', nom: 'Simard', courriel: courrielX } });
  await mesurer('nouvelle commande de la même adresse : Mes commandes', p2, `document.body.innerText.includes('${cmdA.reference}')`, CLIENT);
  const idA = idDe(cmdA.reference);
  c = await detail(adm, idA);
  const debutAnn = Date.now();
  const ann = await adm.post('gestion', 'commandes/annuler', { cle_idempotence: env.uuid(), id: idA, version: c.version, motif: 'Livre abîmé, nous vous écrivons.', notifier: true });
  v.egal(ann.statut, 200, 'annulation par l\'équipe acceptée', ann.json?.message);
  await mesurer('annulation par l\'équipe : Mes commandes', p2, `[...document.querySelectorAll('.lib-cmd-resume')].some((a) => a.getAttribute('href').includes('${cmdA.reference}') && a.textContent.includes('Annulée'))`, CLIENT);
  const mailAnn = await env.attendreCourriel(courrielX, { sujet: /annul/i, apres: debutAnn }).catch(() => null);
  v.ok(Boolean(mailAnn) && mailAnn.Subject.includes(cmdA.reference), 'annulation par l\'équipe : courriel au client avec la référence');

  /* ---------- 6. Annulation par le client vue par l'équipe ---------- */
  const cmdY = await env.creerCommande({ lignes: [{ livre_id: parSlug['boost-5-oint-et-consacre'].id, quantite: 1 }] });
  const idY = idDe(cmdY.reference);
  await g1.aller(`${BASE}/librairie-gestion.html#/commandes?commande=${idY}`);
  await g1.attendre(`document.querySelector('dialog.g-tiroir[open]')?.innerText.includes('${cmdY.reference}')`, { message: 'tiroir Y' });
  await p1.aller(BASE + cmdY.suivi);
  await p1.attendre(`document.querySelector('.lib-cmd-reference')?.textContent === '${cmdY.reference}'`);
  await p1.attendre("!!document.querySelector('[data-role=annuler]')", { message: 'bouton « Annuler la commande »' });
  const clic = await p1.cliquer('[data-role=annuler]');
  // Tour 3 : un clic resté sans effet une fois (page défilée jusqu'au pied). On note l'état avant de réessayer.
  if (!(await p1.attendreSans("!!document.querySelector('dialog.lib-dialogue[open]')", { delai: 4000 }))) {
    const etat = await p1.eval("({ reference: document.querySelector('.lib-cmd-reference')?.textContent, bouton: !!document.querySelector('[data-role=annuler]'), defilement: Math.round(scrollY), hash: location.hash.slice(0, 12) })");
    v.note(`annulation par le client : premier clic sans fenêtre de confirmation (${JSON.stringify({ couvert: clic?.couvert, dessus: clic?.dessus, ...etat })}), second clic`);
    await p1.cliquer('[data-role=annuler]');
    await p1.attendre("!!document.querySelector('dialog.lib-dialogue[open]')");
  }
  await p1.cliquer('dialog.lib-dialogue .lib-btn-danger');
  await p1.attendre("document.querySelector('.lib-statut')?.textContent.includes('Annulée')");
  await mesurer('annulation par le client : tiroir ouvert dans la gestion', g1, "/Annulée/.test(document.querySelector('dialog.g-tiroir[open]')?.innerText || '')", GESTION / 5);
  await g1.aller(`${BASE}/librairie-gestion.html#/commandes`);
  await g1.attendre(`document.querySelector('.g-contenu')?.innerText.includes('${cmdY.reference}')`);
  v.ok(await g1.eval(`[...document.querySelectorAll('tr')].some((tr) => tr.innerText.includes('${cmdY.reference}') && /Annulée/.test(tr.innerText))`), 'annulation par le client : liste de la gestion à jour');

  /* ---------- 7. Deux membres sur la même commande ---------- */
  const cmdZ = await env.creerCommande({ lignes: [{ livre_id: parSlug['boost-5-oint-et-consacre'].id, quantite: 1 }] });
  const idZ = idDe(cmdZ.reference);
  const vAdm = (await detail(adm, idZ)).version;
  const vGes = (await detail(ges, idZ)).version;
  await g1.aller(`${BASE}/librairie-gestion.html#/commandes?commande=${idZ}`);
  await g1.attendre("[...document.querySelectorAll('dialog.g-tiroir[open] .g-tiroir-actions button')].some((b) => b.textContent.includes('Marquer prête'))", { message: 'tiroir Z' });
  const r1 = await ges.post('gestion', 'commandes/preparer', { id: idZ, version: vGes, partielle: false, notifier: false });
  const r2 = await adm.post('gestion', 'commandes/preparer', { id: idZ, version: vAdm, partielle: false, notifier: false });
  v.egal(r1.statut, 200, 'deux membres : le premier marque prête');
  v.egal(r2.statut, 409, 'deux membres : le second, avec l\'ancienne version, reçoit 409', r2.json);
  v.note(`message du 409 de version : « ${r2.json?.message} »`);
  await mesurer('deux membres : le tiroir ouvert se met à jour', g1, "/Prête/.test(document.querySelector('dialog.g-tiroir[open] .g-tiroir-titre, dialog.g-tiroir[open]')?.innerText || '') && ![...document.querySelectorAll('dialog.g-tiroir[open] .g-tiroir-actions button')].some((b) => b.textContent.includes('Marquer prête'))", GESTION / 5);

  /* ---------- 8. Réception de stock : précommande, FIFO, alerte ---------- */
  const livreP = parSlug['developper-la-mentalite-de-conquete'];
  const cmdF1 = await env.creerCommande({ lignes: [{ livre_id: livreP.id, quantite: 2 }] });
  await pause(1100);
  const cmdF2 = await env.creerCommande({ lignes: [{ livre_id: livreP.id, quantite: 1 }] });
  v.egal(valeurSql(`SELECT statut FROM lib_commandes WHERE reference = '${cmdF1.reference}'`), 'en_attente_stock', 'précommande : première commande en attente du livre');
  await ouvrirFiche(p3, livreP.slug);
  v.ok(await p3.eval("/précommande/i.test(document.querySelector('[data-lib=achat]').innerText)"), 'fiche : « En précommande » avant la réception');
  await p1.aller(BASE + cmdF1.suivi);
  await p1.attendre(`document.querySelector('.lib-cmd-reference')?.textContent === '${cmdF1.reference}'`);
  const today = env.aujourdhui();
  const rec1 = await adm.post('gestion', 'receptions/enregistrer', { cle_idempotence: env.uuid(), date: today, lignes: [{ livre_id: livreP.id, quantite: 2, cout_unitaire_cents: 600 }], creer_depense: false });
  v.egal(rec1.statut, 201, 'réception de 2 exemplaires enregistrée', rec1.json?.message);
  v.egal(JSON.stringify(rec1.json?.commandes_completees ?? []), JSON.stringify([cmdF1.reference]), 'FIFO : la plus ancienne commande (2 ex.) est complétée, pas la suivante');
  v.egal(valeurSql(`SELECT statut FROM lib_commandes WHERE reference = '${cmdF2.reference}'`), 'en_attente_stock', 'FIFO : la commande suivante attend encore');
  await mesurer('réception : suivi de la commande complétée', p1, "!/attente du livre/i.test(document.querySelector('.lib-statut')?.textContent || 'attente du livre')", CLIENT);
  v.note(`statut affiché après la réception : « ${await p1.eval("document.querySelector('.lib-statut')?.textContent")} »`);
  const rec2 = await adm.post('gestion', 'receptions/enregistrer', { cle_idempotence: env.uuid(), date: today, lignes: [{ livre_id: livreP.id, quantite: 4, cout_unitaire_cents: 600 }], creer_depense: false });
  v.egal(JSON.stringify(rec2.json?.commandes_completees ?? []), JSON.stringify([cmdF2.reference]), 'deuxième réception : la commande suivante est complétée');
  await mesurer('réception : la fiche publique passe en stock', p3, "!/précommande/i.test(document.querySelector('[data-lib=achat]').innerText) && /stock|exemplaire|disponible/i.test(document.querySelector('[data-lib=achat]').innerText)", CLIENT);
  v.note(`fiche après réception : « ${(await p3.eval("document.querySelector('[data-lib=achat]').innerText")).replace(/\s+/g, ' ').slice(0, 120)} »`);

  // Alerte « Prévenez-moi » envoyée au retour du livre.
  const livreE = parSlug['manifeste-la-bonte-comme-dieu'];
  const adresseAlerte = `rt.alerte.${Date.now()}@exemple.test`;
  const al = await new env.Client().post('public', 'alerte', { livre_id: livreE.id, courriel: adresseAlerte, site_web: '' });
  v.egal(al.statut, 200, 'alerte enregistrée pour un livre épuisé');
  if (al.json?.confirmation) v.note('double confirmation livrée : la confirmation de l\'alerte n\'est pas faite ici, le courriel « disponible » ne doit pas partir');
  await ouvrirFiche(p3, livreE.slug);
  const rec3 = await adm.post('gestion', 'receptions/enregistrer', { cle_idempotence: env.uuid(), date: today, lignes: [{ livre_id: livreE.id, quantite: 3, cout_unitaire_cents: 500 }], creer_depense: false });
  v.note(`réception d'un livre attendu : alertes_en_file = ${rec3.json?.alertes_en_file}`);
  await mesurer('réception : la fiche d\'un livre épuisé devient réservable', p3, "!!document.querySelector('[data-lib=achat] .lib-btn-ajout')", CLIENT);
  env.taches();
  const mailAlerte = await env.attendreCourriel(adresseAlerte, { sujet: /disponible/i, delai: 10000 }).catch(() => null);
  if (al.json?.confirmation) v.ok(!mailAlerte, 'alerte non confirmée : aucun courriel « disponible »');
  else v.ok(Boolean(mailAlerte), 'retour du livre : courriel « disponible » envoyé à la personne inscrite');

  /* ---------- 9. Vente à la caisse ---------- */
  const livreC = parSlug['je-suis-une-personne-heureuse-mon-secret'];
  const dispo = Number(valeurSql(`SELECT stock_physique - stock_reserve FROM lib_livres WHERE id = ${livreC.id}`));
  await ouvrirFiche(p3, livreC.slug);
  const avantCaisse = await p3.eval("document.querySelector('[data-lib=achat]').innerText");
  const ouv = await adm.post('gestion', 'caisse/ouvrir', { fond_initial_cents: 5000 });
  v.ok([200, 201].includes(ouv.statut), 'caisse ouverte', ouv.json?.message);
  const total = dispo * livreC.prix_cents;
  const vente = await adm.post('gestion', 'caisse/vente', { cle_idempotence: env.uuid(), lignes: [{ livre_id: livreC.id, quantite: dispo }], rabais_cents: 0, paiements: [{ mode: 'comptant', montant_cents: total, recu_cents: total }], envoyer_recu: false });
  v.egal(vente.statut, 201, `vente à la caisse des ${dispo} exemplaires disponibles`, vente.json?.message);
  await mesurer('vente à la caisse : disponibilité de la fiche publique', p3, `document.querySelector('[data-lib=achat]').innerText !== ${JSON.stringify(avantCaisse)}`, CLIENT);
  v.note(`fiche après la vente : « ${(await p3.eval("document.querySelector('[data-lib=achat]').innerText")).replace(/\s+/g, ' ').slice(0, 120)} »`);

  /* ---------- 10. Catalogue et réglages visibles côté public ---------- */
  await ouvrirVitrine(p3);
  const livreD = parSlug['j-ai-donne-ma-vie-a-jesus-que-dois-je-faire'];
  const carte = (id) => `document.querySelector('[data-lib=grille] .lib-carte[data-id="${id}"]')`;
  const dep = await adm.post('gestion', 'livres/statut', { ids: [livreD.id], statut: 'brouillon' });
  v.egal(dep.statut, 200, 'livre dépublié', dep.json?.message);
  await mesurer('livre dépublié : retiré de la vitrine', p3, `!${carte(livreD.id)}`, CLIENT);
  await adm.post('gestion', 'livres/statut', { ids: [livreD.id], statut: 'publie' });
  await mesurer('livre republié : de retour dans la vitrine', p3, `!!${carte(livreD.id)}`, CLIENT);

  const livreM = parSlug['le-fruit-d-une-vie-ordonnee'];
  const fiche = (await adm.get('gestion', 'livres/detail', { id: livreM.id })).json.livre;
  const champs = ['id', 'version', 'titre', 'sous_titre', 'auteur_id', 'categorie_id', 'collection', 'tome', 'editeur', 'isbn', 'pages', 'langue', 'format', 'date_sortie', 'description', 'prix_cents', 'prix_barre_cents', 'seuil_alerte', 'suivi_stock', 'precommande_ouverte', 'limite_par_commande', 'statut', 'vedette'];
  const corps = Object.fromEntries(champs.map((k) => [k, fiche[k] ?? null]));
  corps.prix_cents = 1725;
  const prixM = await adm.post('gestion', 'livres/enregistrer', corps);
  v.egal(prixM.statut, 200, 'prix changé dans la gestion', prixM.json?.erreurs ?? prixM.json?.message);
  await mesurer('prix changé : carte de la vitrine', p3, `/17,25/.test(${carte(livreM.id)}?.innerText || '')`, CLIENT);

  const ved = await adm.post('gestion', 'livres/vedette', { id: livreM.id });
  v.egal(ved.statut, 200, 'livre du moment changé', ved.json?.message);
  await mesurer('livre du moment changé : vitrine', p3, "/fruit/i.test(document.querySelector('[data-lib=vedette]')?.innerText || '')", CLIENT);

  const ferme = await adm.post('gestion', 'reglages/enregistrer', { boutique_ouverte: false, message: 'Réservations en pause pour l\'inventaire.' });
  v.egal(ferme.statut, 200, 'boutique fermée dans les réglages', ferme.json?.message);
  await mesurer('boutique fermée : bandeau de la vitrine', p3, "!document.querySelector('[data-lib=fermee]').hidden && /inventaire/.test(document.querySelector('[data-lib=fermee]').innerText)", CLIENT);
  await capture(p3, 'p2-tr-boutique-fermee-1280');
  await adm.post('gestion', 'reglages/enregistrer', { boutique_ouverte: true, message: null });
  await mesurer('boutique rouverte : bandeau retiré', p3, "document.querySelector('[data-lib=fermee]').hidden", CLIENT);

  /* ---------- 11. Onglets de la gestion synchronisés ---------- */
  await g1.aller(`${BASE}/librairie-gestion.html#/`);
  await g1.attendre("!!document.querySelector('.g-personne') && !document.querySelector('dialog[open]')");
  await g1.cliquer('.g-personne');
  await g1.attendre("!document.querySelector('.g-menu-deroulant').hidden");
  await g1.eval("[...document.querySelectorAll('.g-menu-deroulant .g-menu-item')].find((b) => /déconnecter/i.test(b.textContent)).click()");
  await g1.attendre("!!document.querySelector('input[name=courriel]')", { message: 'gestion déconnectée' });
  await mesurer('déconnexion : le second onglet de la gestion suit', g2, "!!document.querySelector('input[name=courriel]') && !document.querySelector('.g-coquille')", 3);

  v.note(`délais mesurés : ${delais.join(' ; ')}`);
  const erreursG = g1.erreurs({ ignorer: [/status of 40[19]/, /favicon/] }).concat(g2.erreurs({ ignorer: [/status of 40[19]/, /favicon/] }));
  v.ok(erreursG.length === 0, 'gestion : console sans erreur pendant le temps réel', erreursG.slice(0, 5));
  const erreursP = [p1, p2, p3].flatMap((p) => p.erreurs({ ignorer: [/status of 40[149]/, /favicon/, /ViewTransition/] }));
  v.ok(erreursP.length === 0, 'côté client : console sans erreur pendant le temps réel', erreursP.slice(0, 5));
  await G.fermer();
  await P.fermer();
}
