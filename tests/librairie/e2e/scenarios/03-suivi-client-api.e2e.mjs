// Suivi par jeton, « Mes commandes » (code par courriel, session, CSRF),
// accès aux commandes d'autrui (IDOR), énumération de comptes, limites des
// codes et des messages, alertes « Prévenez-moi » par l'API.

export const titre = 'Suivi, Mes commandes et alertes par l\'API';

const mediane = (liste) => [...liste].sort((a, b) => a - b)[Math.floor(liste.length / 2)];

export default async function ({ rapport: v, env }) {
  const { Client, sql, valeurSql } = env;
  const { parSlug } = await env.catalogue();
  const enStock = parSlug['devenir-un-porteur-de-gloire'];
  const epuise = parSlug['manifeste-la-bonte-comme-dieu'];
  const c = new Client();

  const a = await env.creerCommande({ lignes: [{ livre_id: enStock.id, quantite: 1 }], client: { courriel: 'alice.e2e@exemple.test', prenom: 'Alice' } });
  const b = await env.creerCommande({ lignes: [{ livre_id: enStock.id, quantite: 2 }], client: { courriel: 'bruno.e2e@exemple.test', prenom: 'Bruno' } });

  /* ---------- Suivi par jeton ---------- */
  const s = await c.post('public', 'suivi', { reference: a.reference, jeton: a.jeton });
  v.egal(s.statut, 200, 'suivi avec le bon jeton : 200');
  v.egal(s.json?.commande?.reference, a.reference, 'suivi : bonne commande');
  const version = s.json?.commande?.version;
  const inch = await c.post('public', 'suivi', { reference: a.reference, jeton: a.jeton, version });
  v.ok(inch.json?.inchange === true && !inch.json.commande, 'suivi avec version à jour : inchange');
  const refus = [
    ['jeton faux', { reference: a.reference, jeton: 'x'.repeat(43) }],
    ['jeton d\'une autre commande', { reference: a.reference, jeton: b.jeton }],
    ['référence d\'une autre commande', { reference: b.reference, jeton: a.jeton }],
    ['référence inconnue', { reference: 'LIB-2026-9999', jeton: a.jeton }],
    ['jeton vide', { reference: a.reference, jeton: '' }],
    ['jeton tronqué', { reference: a.reference, jeton: a.jeton.slice(0, -1) }],
  ];
  const messages = new Set();
  for (const [nom, corps] of refus) {
    const r = await c.post('public', 'suivi', corps);
    v.ok(r.statut === 404 || r.statut === 422, `suivi, ${nom} : refusé (${r.statut})`);
    v.ok(!r.json?.commande, `suivi, ${nom} : aucune donnée de commande`);
    if (r.statut === 404) messages.add(r.json?.message);
  }
  v.egal(messages.size, 1, 'suivi : même message quelle que soit la cause du refus', [...messages]);
  const minuscule = await c.post('public', 'suivi', { reference: a.reference.toLowerCase(), jeton: a.jeton });
  v.note(`suivi avec la référence en minuscules : ${minuscule.statut}`);

  // Temps de réponse : jeton faux sur une référence connue ou inconnue.
  const temps = { connue: [], inconnue: [] };
  for (let i = 0; i < 8; i += 1) {
    temps.connue.push((await c.post('public', 'suivi', { reference: a.reference, jeton: 'y'.repeat(43) })).duree);
    temps.inconnue.push((await c.post('public', 'suivi', { reference: 'LIB-2026-8888', jeton: 'y'.repeat(43) })).duree);
  }
  const ecart = Math.abs(mediane(temps.connue) - mediane(temps.inconnue));
  v.ok(ecart < 25, `suivi : temps de refus semblables pour une référence connue ou inconnue (écart ${ecart.toFixed(1)} ms)`);

  /* ---------- Message et annulation par le suivi ---------- */
  const vide = await c.post('public', 'suivi/message', { reference: a.reference, jeton: a.jeton, texte: '   ' });
  v.egal(vide.statut, 422, 'message vide : 422');
  const long = await c.post('public', 'suivi/message', { reference: a.reference, jeton: a.jeton, texte: 'm'.repeat(2001) });
  v.egal(long.statut, 422, 'message de 2001 caractères : 422');
  const pile = await c.post('public', 'suivi/message', { reference: a.reference, jeton: a.jeton, texte: 'm'.repeat(2000) });
  v.egal(pile.statut, 201, 'message de 2000 caractères : 201');
  const msgFaux = await c.post('public', 'suivi/message', { reference: a.reference, jeton: b.jeton, texte: 'intrus' });
  v.egal(msgFaux.statut, 404, 'message avec le jeton d\'une autre commande : 404');
  const balises = '<img src=x onerror=alert(1)> <b>gras</b> & "guillemets"';
  const html = await c.post('public', 'suivi/message', { reference: a.reference, jeton: a.jeton, texte: balises });
  v.egal(html.json?.commande?.messages?.at(-1)?.texte, balises, 'message : texte brut rendu tel quel par l\'API (jamais transformé en HTML)');
  const statutsMsg = [];
  for (let i = 0; i < 10; i += 1) statutsMsg.push((await c.post('public', 'suivi/message', { reference: a.reference, jeton: a.jeton, texte: `Message ${i}` })).statut);
  v.ok(statutsMsg.includes(429), '10 messages par heure et par commande, ensuite 429', statutsMsg.join(','));
  const nbMessages = Number(valeurSql(`SELECT COUNT(*) FROM lib_messages m JOIN lib_commandes c ON c.id = m.commande_id WHERE c.reference = '${a.reference}'`));
  v.ok(nbMessages <= 10, `au plus 10 messages enregistrés en une heure (${nbMessages})`);

  const annulFaux = await c.post('public', 'suivi/annuler', { reference: b.reference, jeton: a.jeton });
  v.egal(annulFaux.statut, 404, 'annulation avec le jeton d\'une autre commande : 404');
  v.egal(valeurSql(`SELECT statut FROM lib_commandes WHERE reference = '${b.reference}'`), 'recue', 'la commande d\'autrui n\'est pas annulée');
  const reserveAvant = Number(valeurSql(`SELECT stock_reserve FROM lib_livres WHERE id = ${enStock.id}`));
  const annul = await c.post('public', 'suivi/annuler', { reference: a.reference, jeton: a.jeton });
  v.egal(annul.statut, 200, 'annulation par le suivi : 200');
  v.egal(annul.json?.commande?.statut, 'annulee', 'commande annulée');
  v.egal(Number(valeurSql(`SELECT stock_reserve FROM lib_livres WHERE id = ${enStock.id}`)), reserveAvant - 1, 'réservation libérée');
  const reannul = await c.post('public', 'suivi/annuler', { reference: a.reference, jeton: a.jeton });
  v.egal(reannul.statut, 409, 'deuxième annulation : 409');
  const msgAnnulee = await c.post('public', 'suivi/message', { reference: a.reference, jeton: a.jeton, texte: 'Encore là ?' });
  v.note(`message sur une commande annulée : ${msgAnnulee.statut}`);

  // Commande prête : plus annulable par le client.
  sql(`UPDATE lib_commandes SET statut = 'prete', marquee_prete = 1, version = version + 1 WHERE reference = '${b.reference}'`);
  const annulPrete = await c.post('public', 'suivi/annuler', { reference: b.reference, jeton: b.jeton });
  v.egal(annulPrete.statut, 409, 'commande prête : annulation refusée (409)');
  const vuePrete = await c.post('public', 'suivi', { reference: b.reference, jeton: b.jeton });
  v.egal(vuePrete.json?.commande?.annulable, false, 'commande prête : annulable false');

  /* ---------- Jeton révoqué ou expiré ---------- */
  const cmdJ = await env.creerCommande({ lignes: [{ livre_id: enStock.id, quantite: 1 }] });
  sql(`UPDATE lib_commande_jetons j JOIN lib_commandes c ON c.id = j.commande_id SET j.expire_le = '2020-01-01 00:00:00' WHERE c.reference = '${cmdJ.reference}'`);
  v.egal((await c.post('public', 'suivi', { reference: cmdJ.reference, jeton: cmdJ.jeton })).statut, 404, 'jeton expiré : 404');
  sql(`UPDATE lib_commande_jetons j JOIN lib_commandes c ON c.id = j.commande_id SET j.expire_le = '2030-01-01 00:00:00', j.revoque_le = '2026-01-01 00:00:00' WHERE c.reference = '${cmdJ.reference}'`);
  v.egal((await c.post('public', 'suivi', { reference: cmdJ.reference, jeton: cmdJ.jeton })).statut, 404, 'jeton révoqué : 404');

  /* ---------- Mes commandes : code par courriel ---------- */
  const connu = 'client.un@exemple.test';
  const inconnu = `personne.${Date.now()}@exemple.test`;
  await env.viderCourriels();
  const rc = await c.post('client', 'code', { courriel: connu });
  const ri = await c.post('client', 'code', { courriel: inconnu });
  v.egal(rc.statut, 200, 'code pour une adresse connue : 200');
  v.egal(ri.statut, 200, 'code pour une adresse inconnue : 200');
  v.egal(JSON.stringify(rc.json), JSON.stringify(ri.json), 'réponses identiques, adresse connue ou non');
  const avecFiche = Number(valeurSql(`SELECT COUNT(*) FROM lib_clients WHERE courriel = '${inconnu}'`));
  v.egal(avecFiche, 0, 'une demande de code ne crée aucune fiche client');
  const mailConnu = await env.attendreCourriel(connu, { sujet: /./ }).catch(() => null);
  v.ok(Boolean(mailConnu), 'courriel de code reçu (adresse connue)');
  const mailInconnu = await env.attendreCourriel(inconnu, { sujet: /./, delai: 5000 }).catch(() => null);
  v.note(`adresse inconnue : ${mailInconnu ? 'un courriel de code part aussi' : 'aucun courriel'}`);
  const code = mailConnu ? env.codeDans(mailConnu) : null;
  v.ok(/^\d{6}$/.test(code ?? ''), 'code à 6 chiffres dans le courriel');

  // Renvoi immédiat (60 s) : même réponse pour une adresse connue et inconnue.
  const renvoiConnu = await c.post('client', 'code', { courriel: connu });
  const renvoiInconnu = await c.post('client', 'code', { courriel: inconnu });
  v.egal(renvoiConnu.statut, renvoiInconnu.statut, `renvoi dans les 60 s : même statut connue/inconnue (${renvoiConnu.statut}/${renvoiInconnu.statut})`);
  v.egal(renvoiConnu.json?.message ?? '', renvoiInconnu.json?.message ?? '', 'renvoi dans les 60 s : même message connue/inconnue');

  // Temps de réponse de la demande de code (envoi immédiat pour une adresse connue).
  const tConnue = [];
  const tInconnue = [];
  for (let i = 0; i < 3; i += 1) {
    tConnue.push((await c.post('client', 'code', { courriel: `client.deux@exemple.test` })).duree);
    tInconnue.push((await c.post('client', 'code', { courriel: `n${i}.${Date.now()}@exemple.test` })).duree);
  }
  v.note(`demande de code : ${tConnue.map(Math.round).join('/')} ms (connue) contre ${tInconnue.map(Math.round).join('/')} ms (inconnue)`);

  // Mauvais codes : 5 essais.
  const session = new Client();
  const faux = code === '000000' ? '111111' : '000000';
  const essais = [];
  for (let i = 0; i < 5; i += 1) essais.push((await session.post('client', 'connexion', { courriel: connu, code: faux })).statut);
  v.ok(essais.every((x) => x === 422 || x === 429), 'code faux : 422', essais);
  const apres5 = await session.post('client', 'connexion', { courriel: connu, code });
  v.ok(apres5.statut !== 200, `après 5 essais faux, le bon code ne passe plus (${apres5.statut})`);

  // Nouveau code et connexion.
  sql("DELETE FROM lib_tentatives");
  sql("UPDATE lib_codes SET cree_le = DATE_SUB(cree_le, INTERVAL 2 MINUTE)");
  await env.viderCourriels();
  const debut = Date.now();
  const rcode = await c.post('client', 'code', { courriel: connu });
  v.egal(rcode.statut, 200, 'nouvelle demande de code après 60 s : 200');
  const mail2 = await env.attendreCourriel(connu, { apres: debut }).catch(() => null);
  const code2 = mail2 ? env.codeDans(mail2) : null;
  const conn = await session.post('client', 'connexion', { courriel: connu, code: code2 });
  v.egal(conn.statut, 200, 'connexion avec le bon code : 200');
  v.ok(Boolean(conn.json?.csrf), 'connexion : jeton CSRF reçu');
  const cookie = conn.entetes.getSetCookie?.().find((l) => /evh_lib_client/.test(l)) ?? '';
  v.ok(/HttpOnly/i.test(cookie), 'cookie de session HttpOnly');
  v.ok(/SameSite=Strict/i.test(cookie), 'cookie de session SameSite=Strict');
  v.ok(/Path=\//i.test(cookie), 'cookie de session Path=/');
  const reutilise = await new Client().post('client', 'connexion', { courriel: connu, code: code2 });
  v.ok(reutilise.statut !== 200, 'code déjà utilisé : refusé');

  const moi = await session.get('client', 'moi');
  v.egal(moi.json?.client?.courriel, connu, 'moi : client connecté');
  const liste = await session.get('client', 'commandes');
  v.ok(liste.json?.commandes?.length >= 1 && liste.json.commandes.every((x) => x.client?.courriel === connu), 'commandes : seulement celles du client');
  v.ok(!liste.json.commandes.some((x) => x.reference === b.reference), 'commandes : pas celles d\'un autre client');
  const inchC = await session.get('client', 'commandes', { version: liste.json.version });
  v.egal(inchC.json?.inchange, true, 'commandes avec version à jour : inchange');

  // CSRF et IDOR.
  const sansCsrf = await session.post('client', 'profil', { prenom: 'X', nom: 'Y', telephone: '418 555-0000' }, { entetes: { 'X-CSRF-Token': null } });
  v.egal(sansCsrf.statut, 403, 'profil sans jeton CSRF : 403');
  const csrfFaux = await session.post('client', 'profil', { prenom: 'X', nom: 'Y', telephone: '418 555-0000' }, { entetes: { 'X-CSRF-Token': 'a'.repeat(64) } });
  v.egal(csrfFaux.statut, 403, 'profil avec un faux jeton CSRF : 403');
  const idorAnnul = await session.post('client', 'commandes/annuler', { reference: b.reference });
  v.egal(idorAnnul.statut, 404, 'annuler la commande d\'un autre client : 404');
  const idorMsg = await session.post('client', 'commandes/message', { reference: b.reference, texte: 'intrus' });
  v.egal(idorMsg.statut, 404, 'écrire sur la commande d\'un autre client : 404');
  const idorAlerte = await session.post('client', 'alertes/retirer', { id: 1 });
  v.ok([404, 200].includes(idorAlerte.statut), `retirer l'alerte d'un autre : ${idorAlerte.statut}`);
  const profil = await session.post('client', 'profil', { prenom: 'Client', nom: 'Un', telephone: '418 555-0101', courriel: 'pirate@exemple.test', id: 2 });
  v.egal(profil.statut, 200, 'profil : 200');
  v.egal(profil.json?.client?.courriel, connu, 'profil : le courriel ne change pas');
  v.egal(valeurSql("SELECT courriel FROM lib_clients WHERE courriel = 'client.deux@exemple.test'"), 'client.deux@exemple.test', 'profil : la fiche d\'un autre n\'est pas touchée');

  const deco = await session.post('client', 'deconnexion', {});
  v.egal(deco.statut, 200, 'déconnexion : 200');
  v.egal((await session.get('client', 'moi')).statut, 401, 'après déconnexion : 401');
  v.egal((await new Client().get('client', 'commandes')).statut, 401, 'commandes sans session : 401');

  // Limites des codes : 3 par adresse et par heure.
  sql('DELETE FROM lib_tentatives');
  sql('DELETE FROM lib_codes');
  const cible = `limite.${Date.now()}@exemple.test`;
  const suite = [];
  for (let i = 0; i < 5; i += 1) {
    suite.push((await c.post('client', 'code', { courriel: cible })).statut);
    sql('UPDATE lib_codes SET cree_le = DATE_SUB(cree_le, INTERVAL 2 MINUTE)');
    sql("UPDATE lib_tentatives SET cree_le = DATE_SUB(cree_le, INTERVAL 2 MINUTE) WHERE type LIKE '%envoi%' OR type LIKE '%renvoi%' OR type LIKE '%60%'");
  }
  v.note(`demandes de code répétées pour une même adresse (60 s simulées entre chaque) : ${suite.join(',')}`);
  const nbCourriels = (await env.courriels({ a: cible })).length;
  v.ok(nbCourriels <= 3, `au plus 3 codes envoyés par adresse et par heure (${nbCourriels})`);

  /* ---------- Alertes « Prévenez-moi » ---------- */
  const al = await c.post('public', 'alerte', { livre_id: epuise.id, courriel: 'alerte.e2e@exemple.test', prenom: 'Aline', site_web: '' });
  v.egal(al.statut, 200, 'alerte sur un livre épuisé : 200');
  const al2 = await c.post('public', 'alerte', { livre_id: epuise.id, courriel: 'ALERTE.e2e@exemple.test ', prenom: 'Aline', site_web: '' });
  v.egal(JSON.stringify(al2.json), JSON.stringify(al.json), 'alerte déjà inscrite : même réponse');
  if (al.json?.confirmation === true) {
    /* Double confirmation (API.md section 8) : rien d'actif avant le lien, au plus 3 courriels par 24 h. */
    v.egal(Number(valeurSql(`SELECT COUNT(*) FROM lib_alertes WHERE livre_id = ${epuise.id}`)), 0, 'aucune alerte active avant la confirmation');
    const attente = Number(valeurSql(`SELECT COUNT(*) FROM lib_alerte_confirmations WHERE livre_id = ${epuise.id} AND courriel = 'alerte.e2e@exemple.test' AND utilise_le IS NULL`));
    v.ok(attente >= 1 && attente <= 3, `confirmation en attente pour la même adresse, casse ignorée (${attente})`);
  } else {
    v.egal(Number(valeurSql(`SELECT COUNT(*) FROM lib_alertes WHERE livre_id = ${epuise.id}`)), 1, 'une seule alerte pour la même adresse');
  }
  const alDispo = await c.post('public', 'alerte', { livre_id: enStock.id, courriel: 'alerte.e2e@exemple.test', site_web: '' });
  v.egal(alDispo.statut, 409, 'alerte sur un livre réservable : 409 disponible');
  const alPiege = await c.post('public', 'alerte', { livre_id: epuise.id, courriel: 'robot@exemple.test', site_web: 'x' });
  v.egal(alPiege.statut, 200, 'alerte, champ piège : 200 factice');
  v.egal(Number(valeurSql("SELECT (SELECT COUNT(*) FROM lib_alertes WHERE courriel = 'robot@exemple.test') + (SELECT COUNT(*) FROM lib_alerte_confirmations WHERE courriel = 'robot@exemple.test')")), 0, 'alerte, champ piège : rien créé (ni alerte ni confirmation)');
  for (const [nom, corps, attendu] of [
    ['courriel invalide', { livre_id: epuise.id, courriel: 'pas-un-courriel', site_web: '' }, 422],
    ['livre inconnu', { livre_id: 999999, courriel: 'a@exemple.test', site_web: '' }, [404, 422]],
    ['prénom de 81 caractères', { livre_id: epuise.id, courriel: 'b@exemple.test', prenom: 'p'.repeat(81), site_web: '' }, 422],
  ]) {
    const r = await c.post('public', 'alerte', corps);
    v.ok([].concat(attendu).includes(r.statut), `alerte, ${nom} : ${r.statut}`);
  }
  const retraitFaux = await c.post('public', 'alerte/retirer', { jeton: 'z'.repeat(43) });
  v.egal(retraitFaux.statut, 404, 'désinscription avec un jeton faux : 404');
  /* ---------- Blocage du suivi après des liens faux depuis une même IP ---------- */
  const valide = await env.creerCommande({ lignes: [{ livre_id: enStock.id, quantite: 1 }] });
  const fauxLiens = [];
  for (let i = 0; i < 35 && !fauxLiens.includes(429); i += 1) {
    fauxLiens.push((await c.post('public', 'suivi', { reference: 'LIB-2026-7777', jeton: `faux${i}`.padEnd(43, 'q') })).statut);
  }
  v.ok(fauxLiens.includes(429), `liens de suivi faux répétés : limités (${fauxLiens.length} essais)`);
  const apresBlocage = await c.post('public', 'suivi', { reference: valide.reference, jeton: valide.jeton });
  v.egal(apresBlocage.statut, 200, 'après 30 liens faux depuis la même IP, un lien valide fonctionne encore', 'C-002');

  const alertesEnRafale = [];
  for (let i = 0; i < 25; i += 1) alertesEnRafale.push((await c.post('public', 'alerte', { livre_id: epuise.id, courriel: `rafale${i}@exemple.test`, site_web: '' })).statut);
  v.ok(alertesEnRafale.includes(429), `alertes en rafale depuis une même IP : limitées (${alertesEnRafale.join(',')})`);
}
