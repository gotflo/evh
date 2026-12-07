// Commande publique par l'API : validation de chaque champ, champ piège,
// idempotence (rejeu, double envoi simultané, corps différent), stock et
// précommandes, boutique fermée, limites de fréquence.

export const titre = 'Commande publique par l\'API';

export default async function ({ rapport: v, env }) {
  const { Client, uuid, sql, valeurSql } = env;
  const { parSlug, reglages } = await env.catalogue();
  const enStock = parSlug['devenir-un-porteur-de-gloire'];
  const limite = parSlug.insatisfait;
  const precommande = parSlug['les-4-m-de-la-femme-de-dieu'];
  const epuise = parSlug['manifeste-la-bonte-comme-dieu'];
  const aParaitre = parSlug['7-alertes-avant-que-ton-couple-ne-se-brise'];
  const c = new Client();
  let numero = 0;
  const courrielNeuf = () => { numero += 1; return `cmd.${numero}.${Date.now()}@exemple.test`; };
  const corps = (modif = {}) => ({
    cle_idempotence: uuid(),
    client: { prenom: 'Marie', nom: 'Tremblay', courriel: courrielNeuf(), telephone: '418 555-0123' },
    lignes: [{ livre_id: enStock.id, quantite: 1 }],
    retrait: 'eglise',
    paiement_prevu: 'sur_place',
    note: 'Je passerai dimanche.',
    site_web: '',
    ...modif,
  });
  const nbCommandes = () => Number(valeurSql('SELECT COUNT(*) FROM lib_commandes'));

  v.ok(reglages.modes_retrait.length >= 1 && reglages.paiement.sur_place.actif, 'réglages publics par défaut : retrait à l\'église, paiement sur place');
  // Décision du 6 décembre : aucune taxe, la clé « taxes » a disparu des réglages (les commandes gardent taxes: [] et taxes_cents: 0).
  v.ok(!('taxes' in reglages), 'réglages publics : aucune clé taxes (aucune taxe)', Object.keys(reglages));

  /* ---------- Validation champ par champ ---------- */
  const invalides = [
    ['prénom vide', { client: { prenom: '', nom: 'T', courriel: courrielNeuf(), telephone: '418 555-0123' } }, 'prenom'],
    ['prénom de 81 caractères', { client: { prenom: 'a'.repeat(81), nom: 'T', courriel: courrielNeuf(), telephone: '418 555-0123' } }, 'prenom'],
    ['prénom fait d\'espaces', { client: { prenom: '   ', nom: 'T', courriel: courrielNeuf(), telephone: '418 555-0123' } }, 'prenom'],
    ['nom vide', { client: { prenom: 'M', nom: '', courriel: courrielNeuf(), telephone: '418 555-0123' } }, 'nom'],
    ['courriel sans arobase', { client: { prenom: 'M', nom: 'T', courriel: 'marie.exemple.com', telephone: '418 555-0123' } }, 'courriel'],
    ['courriel de 255 caractères', { client: { prenom: 'M', nom: 'T', courriel: `${'a'.repeat(243)}@exemple.com`, telephone: '418 555-0123' } }, 'courriel'],
    ['courriel avec retour à la ligne', { client: { prenom: 'M', nom: 'T', courriel: 'a@b.com\nBcc: x@y.com', telephone: '418 555-0123' } }, 'courriel'],
    ['téléphone de 9 chiffres', { client: { prenom: 'M', nom: 'T', courriel: courrielNeuf(), telephone: '418 555 012' } }, 'telephone'],
    ['téléphone avec lettres', { client: { prenom: 'M', nom: 'T', courriel: courrielNeuf(), telephone: '418 555 ABCD' } }, 'telephone'],
    ['téléphone de 21 caractères', { client: { prenom: 'M', nom: 'T', courriel: courrielNeuf(), telephone: '+1 (418) 555-0123 000' } }, 'telephone'],
    ['note de 501 caractères', { note: 'n'.repeat(501) }, 'note'],
    ['retrait inconnu', { retrait: 'poste' }, 'retrait'],
    ['paiement Interac inactif', { paiement_prevu: 'interac' }, 'paiement_prevu'],
    ['paiement inconnu', { paiement_prevu: 'bitcoin' }, 'paiement_prevu'],
    ['aucune ligne', { lignes: [] }, 'lignes'],
    ['21 lignes', { lignes: Array.from({ length: 21 }, (_, i) => ({ livre_id: i + 1, quantite: 1 })) }, 'lignes'],
    ['même livre deux fois', { lignes: [{ livre_id: enStock.id, quantite: 1 }, { livre_id: enStock.id, quantite: 1 }] }, 'lignes'],
    ['quantité nulle', { lignes: [{ livre_id: enStock.id, quantite: 0 }] }, 'lignes'],
    ['quantité négative', { lignes: [{ livre_id: enStock.id, quantite: -2 }] }, 'lignes'],
    ['quantité décimale', { lignes: [{ livre_id: enStock.id, quantite: 1.5 }] }, 'lignes'],
    ['quantité au-delà de la limite', { lignes: [{ livre_id: enStock.id, quantite: reglages.limite_par_livre + 1 }] }, 'lignes'],
    ['livre inconnu', { lignes: [{ livre_id: 999999, quantite: 1 }] }, null],
    ['clé d\'idempotence absente', { cle_idempotence: undefined }, 'cle_idempotence'],
    ['clé d\'idempotence qui n\'est pas un UUID', { cle_idempotence: 'abc' }, 'cle_idempotence'],
    ['clé d\'idempotence UUID v1', { cle_idempotence: 'c232ab00-9414-11ec-b3c8-9f6bdeced846' }, 'cle_idempotence'],
  ];
  const avant = nbCommandes();
  for (const [nom, modif, champ] of invalides) {
    const r = await c.post('public', 'commande', corps(modif));
    const okStatut = r.statut === 422 || (champ === null && [404, 409, 422].includes(r.statut));
    v.ok(okStatut, `${nom} : refusé (${r.statut})`, r.texte.slice(0, 200));
    if (champ) v.ok(Boolean(r.json?.erreurs?.[champ]), `${nom} : erreur sur « ${champ} »`, r.json?.erreurs ?? r.texte.slice(0, 200));
    if (r.json?.message) v.ok(!/SQLSTATE|Exception|\.php/.test(r.json.message), `${nom} : message lisible`);
  }
  v.egal(nbCommandes(), avant, 'aucune commande créée par les corps invalides');

  /* ---------- Champ piège ---------- */
  const piege = await c.post('public', 'commande', corps({ site_web: 'http://spam.test' }));
  v.egal(piege.statut, 201, 'champ piège rempli : 201 factice');
  v.egal(piege.json?.reference, null, 'champ piège : référence null');
  v.egal(nbCommandes(), avant, 'champ piège : rien créé en base');

  /* ---------- Commande valide et contenu de la réponse ---------- */
  const corpsOk = corps();
  const r1 = await c.post('public', 'commande', corpsOk);
  v.egal(r1.statut, 201, 'commande valide : 201');
  v.ok(/^LIB-\d{4}-\d{4}$/.test(r1.json?.reference ?? ''), 'référence au format LIB-AAAA-NNNN', r1.json?.reference);
  v.ok(/^\/librairie-suivi\.html#ref=LIB-\d{4}-\d{4}&t=[A-Za-z0-9_-]{40,}$/.test(r1.json?.suivi ?? ''), 'lien de suivi avec jeton dans le fragment', r1.json?.suivi);
  const cmd = r1.json?.commande ?? {};
  v.egal(cmd.total_cents, enStock.prix_cents, 'total recalculé par le serveur (prix du catalogue)');
  v.egal(cmd.taxes_cents ?? 0, 0, 'aucune taxe dans la commande');
  v.ok(Array.isArray(cmd.taxes) && cmd.taxes.length === 0, 'liste des taxes vide');
  v.egal(cmd.statut, 'recue', 'statut « recue »');
  v.egal(cmd.statut_paiement, 'non_payee', 'paiement « non_payee »');
  v.egal(cmd.annulable, true, 'commande annulable par le client');
  v.ok(cmd.client?.courriel === corpsOk.client.courriel.toLowerCase(), 'courriel du client dans la commande');
  const jetonHache = valeurSql(`SELECT COUNT(*) FROM lib_commande_jetons j JOIN lib_commandes c ON c.id = j.commande_id WHERE c.reference = '${r1.json.reference}'`);
  v.ok(Number(jetonHache) >= 1, 'jeton de suivi enregistré');
  const jeton = new URLSearchParams(r1.json.suivi.split('#')[1]).get('t');
  v.egal(Number(valeurSql(`SELECT COUNT(*) FROM lib_commande_jetons WHERE jeton_hash = '${jeton.replace(/'/g, '')}'`)), 0, 'jeton jamais stocké en clair');
  const ip = valeurSql(`SELECT ip_hmac FROM lib_commandes WHERE reference = '${r1.json.reference}'`);
  v.ok(ip && ip !== '127.0.0.1' && !/^\d+\.\d+\.\d+\.\d+$/.test(ip), 'adresse IP stockée sous forme d\'empreinte');

  /* ---------- Prix envoyé par le client : ignoré ---------- */
  const triche = await c.post('public', 'commande', corps({ lignes: [{ livre_id: enStock.id, quantite: 1, prix_unitaire_cents: 1 }], total_cents: 1 }));
  v.ok(triche.statut === 201 || triche.statut === 422, `prix envoyé par le client : accepté sans effet ou refusé (${triche.statut})`);
  if (triche.statut === 201) v.egal(triche.json.commande.total_cents, enStock.prix_cents, 'prix envoyé par le client ignoré');

  /* ---------- Idempotence ---------- */
  const rejeu = await c.post('public', 'commande', corpsOk);
  v.egal(rejeu.statut, 200, 'rejeu même clé même corps : 200');
  v.egal(rejeu.json?.reference, r1.json.reference, 'rejeu : même référence');
  v.ok(rejeu.json?.suivi && rejeu.json.suivi !== r1.json.suivi, 'rejeu : nouveau lien de suivi (jeton neuf)');
  const autre = await c.post('public', 'commande', { ...corpsOk, note: 'Autre note' });
  v.egal(autre.statut, 422, 'même clé, corps différent : 422');
  const memeEmpreinte = await c.post('public', 'commande', JSON.parse(JSON.stringify({ site_web: '', note: corpsOk.note, paiement_prevu: 'sur_place', retrait: 'eglise', lignes: corpsOk.lignes, client: corpsOk.client, cle_idempotence: corpsOk.cle_idempotence })));
  v.egal(memeEmpreinte.statut, 200, 'même clé, mêmes champs dans un autre ordre : 200 (empreinte normalisée)');

  const simultane = corps();
  const avantSim = nbCommandes();
  const reponses = await Promise.all(Array.from({ length: 5 }, () => c.post('public', 'commande', simultane)));
  const statuts = reponses.map((r) => r.statut).sort();
  v.egal(nbCommandes(), avantSim + 1, 'cinq envois simultanés avec la même clé : une seule commande', statuts);
  v.ok(reponses.every((r) => [200, 201].includes(r.statut)), 'envois simultanés : réponses 200 ou 201', statuts);
  v.egal(new Set(reponses.map((r) => r.json?.reference)).size, 1, 'envois simultanés : une seule référence');

  /* ---------- Stock, précommande, épuisé, à paraître ---------- */
  const resteLimite = Number(valeurSql(`SELECT stock_physique - stock_reserve FROM lib_livres WHERE id = ${limite.id}`));
  const mixte = await c.post('public', 'commande', corps({ lignes: [{ livre_id: limite.id, quantite: resteLimite + 2 }, { livre_id: enStock.id, quantite: 1 }] }));
  v.egal(mixte.statut, 201, 'stock limité + précommande ouverte : accepté');
  const ligneLimite = mixte.json?.commande?.lignes?.find((l) => l.livre_id === limite.id);
  v.egal(ligneLimite?.pretes, resteLimite, 'part réservée = disponible');
  v.egal(ligneLimite?.en_attente, 2, 'le reste passe en attente');
  v.egal(mixte.json?.commande?.statut, 'en_attente_stock', 'commande mixte : en attente du livre');
  v.egal(Number(valeurSql(`SELECT stock_physique - stock_reserve FROM lib_livres WHERE id = ${limite.id}`)), 0, 'stock limité : plus rien de disponible');

  const ep = await c.post('public', 'commande', corps({ lignes: [{ livre_id: epuise.id, quantite: 1 }] }));
  v.egal(ep.statut, 409, 'livre épuisé sans précommande : 409');
  v.egal(ep.json?.code, 'stock', 'épuisé : code « stock »');
  v.ok(Array.isArray(ep.json?.lignes) && ep.json.lignes[0]?.livre_id === epuise.id && typeof ep.json.lignes[0]?.message === 'string', 'épuisé : ligne et message', ep.json);

  const pre = await c.post('public', 'commande', corps({ lignes: [{ livre_id: precommande.id, quantite: 2 }] }));
  v.egal(pre.statut, 201, 'précommande : 201');
  v.egal(pre.json?.commande?.lignes?.[0]?.en_attente, 2, 'précommande : tout en attente');
  const ap = await c.post('public', 'commande', corps({ lignes: [{ livre_id: aParaitre.id, quantite: 1 }] }));
  v.egal(ap.statut, 201, 'livre à paraître (précommande ouverte) : 201');

  /* ---------- Livre devenu non publié ---------- */
  sql(`UPDATE lib_livres SET statut = 'archive' WHERE id = ${parSlug['le-fruit-d-une-vie-ordonnee'].id}`);
  env.signalerPouls('catalogue');
  const archive = await c.post('public', 'commande', corps({ lignes: [{ livre_id: parSlug['le-fruit-d-une-vie-ordonnee'].id, quantite: 1 }] }));
  v.ok([404, 409, 422].includes(archive.statut), `livre archivé : refusé (${archive.statut})`, archive.texte.slice(0, 200));
  const panierArchive = await c.post('public', 'panier', { lignes: [{ livre_id: parSlug['le-fruit-d-une-vie-ordonnee'].id, quantite: 1 }] });
  v.ok(panierArchive.statut === 200 && panierArchive.json.lignes[0].livre === null, 'panier avec un livre archivé : livre null', panierArchive.json?.lignes?.[0]);
  sql(`UPDATE lib_livres SET statut = 'publie' WHERE id = ${parSlug['le-fruit-d-une-vie-ordonnee'].id}`);
  env.signalerPouls('catalogue');

  /* ---------- Panier : bornes et revalidation ---------- */
  const p = await c.post('public', 'panier', { lignes: [{ livre_id: enStock.id, quantite: 50 }, { livre_id: epuise.id, quantite: 1 }, { livre_id: precommande.id, quantite: 1 }] });
  v.egal(p.statut, 200, 'panier : 200');
  const pl = Object.fromEntries((p.json?.lignes ?? []).map((l) => [l.livre_id, l]));
  v.egal(pl[enStock.id]?.quantite_ok, reglages.limite_par_livre, 'panier : quantité bornée à la limite');
  v.ok(typeof pl[enStock.id]?.avertissement === 'string', 'panier : avertissement sur la quantité bornée');
  v.egal(pl[epuise.id]?.quantite_ok, 0, 'panier : livre épuisé à 0');
  v.egal(p.json?.mixte, true, 'panier : mixte (réservé + en attente)');
  v.egal(p.json?.total_cents, p.json?.sous_total_cents, 'panier : total = sous-total (aucune taxe)');

  /* ---------- Boutique fermée ---------- */
  env.reglages({ boutique_ouverte: false, message: 'Pause de Noël, retour le 6 janvier.' });
  const ferme = await c.post('public', 'commande', corps());
  v.egal(ferme.statut, 409, 'boutique fermée : 409');
  v.egal(ferme.json?.code, 'fermee', 'boutique fermée : code « fermee »');
  const catFerme = (await c.get('public', 'catalogue')).json;
  v.egal(catFerme.reglages.boutique_ouverte, false, 'catalogue : boutique_ouverte false');
  v.ok(catFerme.livres.every((l) => l.reservable === false), 'catalogue : plus aucun livre réservable');
  v.egal(catFerme.reglages.message, 'Pause de Noël, retour le 6 janvier.', 'catalogue : message de fermeture');
  const panierFerme = await c.post('public', 'panier', { lignes: [{ livre_id: enStock.id, quantite: 1 }] });
  v.egal(panierFerme.json?.boutique_ouverte, false, 'panier : boutique_ouverte false');
  env.reglages({ boutique_ouverte: true, message: null });

  /* ---------- Paiement Interac actif ---------- */
  env.reglages({ paiement: { sur_place: { actif: true, modes: ['comptant', 'carte', 'interac'] }, interac: { actif: true, courriel: 'librairie@exemple.test', consignes: 'Inscrivez votre numéro de commande dans le message du virement.' } } });
  const inter = await c.post('public', 'commande', corps({ paiement_prevu: 'interac' }));
  v.egal(inter.statut, 201, 'paiement Interac actif : 201');
  v.egal(inter.json?.commande?.interac?.courriel, 'librairie@exemple.test', 'commande Interac : adresse du virement');
  v.egal(inter.json?.commande?.interac?.message, inter.json?.reference, 'commande Interac : message = référence');

  /* ---------- Limites de fréquence ---------- */
  const meme = courrielNeuf();
  const parCourriel = [];
  for (let i = 0; i < 6; i += 1) {
    const r = await c.post('public', 'commande', corps({ client: { prenom: 'Lu', nom: 'Ci', courriel: meme, telephone: '418 555-0123' } }));
    parCourriel.push(r.statut);
  }
  v.ok(parCourriel.slice(0, 5).every((s) => s === 201) && parCourriel[5] === 429, '5 commandes par heure par courriel, la 6e refusée (429)', parCourriel);

  const deja = Number(valeurSql("SELECT COUNT(*) FROM lib_commandes WHERE canal = 'en_ligne' AND cree_le >= DATE_SUB((SELECT MAX(cree_le) FROM lib_commandes), INTERVAL 1 HOUR)"));
  const parIp = [];
  for (let i = 0; i < 40 && !parIp.includes(429); i += 1) {
    const r = await c.post('public', 'commande', corps());
    parIp.push(r.statut);
  }
  const acceptees = parIp.filter((s) => s === 201).length;
  v.ok(parIp.includes(429), `limite par IP atteinte (après ${acceptees} commandes de plus, ${deja} déjà passées)`, parIp.join(','));
  v.note(`Limite par IP : ${acceptees} commandes acceptées en plus des ${deja} de la dernière heure (plan : 30 par heure et par IP).`);
  const r429 = await c.post('public', 'commande', corps());
  v.ok(r429.statut === 429 && typeof r429.json?.message === 'string' && !/Too Many/.test(r429.json.message), 'réponse 429 rédigée en français', r429.json);
}
