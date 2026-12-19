// Page panier et réservation. Les étapes vivent dans l'historique du navigateur
// (le bouton Retour du téléphone revient à l'étape précédente). La commande part
// avec une clé d'idempotence : un double clic ou un nouvel essai après une coupure
// ne crée jamais deux commandes.

import { h, remplacer, differer } from './commun/dom.js';
import { lire, envoyer, uuid, adresse } from './commun/http.js';
import { demarrerPouls } from './commun/pouls.js';
import { icone } from './commun/icones.js';
import { prix, prixOuConfirmer, totalOuConfirmer, pluriel } from './commun/format.js';
import { PAIEMENT_PREVU } from './commun/libelles.js';
import { panier } from './panier.js';
import { corpsLignes, avertissementTitre } from './panier-etat.js';
import { lignePanier, blocTotaux, boiteMessages, noteMixte, garderFocus } from './panier-vue.js';
import { couverture } from './couverture.js';
import { blocInterac } from './vue-commande.js';
import {
  verifier, verifierChamps, erreurChamp, effacerErreurs, effacerEnTapant, occuper, messageFormulaire, normaliserNom,
} from './formulaires.js';
import { lireCoordonnees, memoriserCoordonnees, oublierCoordonnees } from './coordonnees.js';
import { brancherTelephone, formaterTelephone } from './commun/telephone.js';
import { connexionProbable, noterConnexion } from './session-client.js';
import { initialiserPage, annoncer } from './page-commune.js';

const $ = (cle) => document.querySelector(`[data-lib="${cle}"]`);
const ETAPES = ['panier', 'coordonnees', 'retrait', 'verification'];
const TITRES = {
  panier: 'Votre panier',
  coordonnees: 'Réserver vos livres',
  retrait: 'Réserver vos livres',
  verification: 'Réserver vos livres',
};
// Dernière réservation de cet onglet (référence et lien de suivi seulement),
// réaffichée si la page est rechargée dans les 10 minutes.
const CLE_CONFIRMATION = 'evh-lib-confirmation';
const DUREE_CONFIRMATION = 10 * 60 * 1000;

// Moyens de paiement tels qu'ils s'écrivent dans une phrase (Interac est une marque).
const MODES_EN_PHRASE = {
  comptant: 'comptant',
  carte: 'carte',
  interac: 'virement Interac',
  cheque: 'chèque',
  autre: 'autre moyen',
};

const champs = {
  prenom: document.getElementById('lib-prenom'),
  nom: document.getElementById('lib-nom'),
  courriel: document.getElementById('lib-courriel'),
  telephone: document.getElementById('lib-telephone'),
  memoriser: document.getElementById('lib-memoriser'),
  note: document.getElementById('lib-note'),
  piege: document.getElementById('lib-site-web'),
};
const formCoordonnees = $('form-coordonnees');
brancherTelephone(champs.telephone);
const formRetrait = $('form-retrait');
const formVerification = $('form-verification');

let etape = 'panier';
let reglages = null;
let messagesPanier = [];
let verificationEnCours = false;
let erreurVerification = '';
// Idempotence : la même clé tant que le contenu de la commande ne change pas.
let cleCommande = '';
let empreinteCommande = '';

/* ---------- Navigation entre les étapes ---------- */

function etapeAccessible(cible) {
  const index = ETAPES.indexOf(cible);
  if (index <= 0) return 'panier';
  if (!panier.lignes().length || reglages?.boutique_ouverte === false) return 'panier';
  if (index >= 2 && !coordonneesValides()) return 'coordonnees';
  if (index >= 3 && (!choix('retrait') || !choix('paiement'))) return 'retrait';
  return cible;
}

function montrerEtape(cible, { historique = 'pousser', focus = true } = {}) {
  etape = etapeAccessible(cible);
  for (const bloc of document.querySelectorAll('[data-etape]')) {
    if (bloc.closest('[data-lib="progression"]')) continue;
    bloc.hidden = bloc.dataset.etape !== etape;
  }
  const index = ETAPES.indexOf(etape);
  const progression = $('progression');
  progression.hidden = !panier.lignes().length;
  for (const item of progression.children) {
    const i = ETAPES.indexOf(item.dataset.etape);
    item.classList.toggle('est-faite', i < index);
    item.classList.toggle('est-courante', i === index);
    if (i === index) item.setAttribute('aria-current', 'step');
    else item.removeAttribute('aria-current');
  }
  $('titre-page').textContent = TITRES[etape];

  if (etape === 'verification') afficherRecap();
  afficherResume();

  const adresseEtape = etape === 'panier' ? `${window.location.pathname}${window.location.search}` : `#${etape}`;
  if (historique === 'pousser' && window.history.state?.etape !== etape) {
    window.history.pushState({ etape }, '', adresseEtape);
  } else if (historique === 'remplacer') {
    window.history.replaceState({ etape }, '', adresseEtape);
  }

  if (focus) {
    const titre = document.querySelector(`[data-etape="${etape}"] .lib-etape-titre`);
    window.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    (titre ?? $('titre-page')).focus?.({ preventScroll: true });
  }
}

window.addEventListener('popstate', (evenement) => {
  if (!$('confirmation').hidden) return;
  montrerEtape(evenement.state?.etape ?? 'panier', { historique: 'aucun' });
});

// « Retour » mène toujours à l'étape d'avant, comme son libellé le dit ; le
// bouton Retour du navigateur, lui, suit l'historique.
for (const bouton of document.querySelectorAll('[data-lib="retour"]')) {
  bouton.addEventListener('click', () => {
    montrerEtape(ETAPES[Math.max(0, ETAPES.indexOf(etape) - 1)]);
  });
}

/* ---------- Étape 1 : le panier ---------- */

function afficherPanier() {
  const lignes = panier.lignes();
  const reponse = panier.reponseServeur();
  const parId = new Map((reponse?.lignes ?? []).map((l) => [l.livre_id, l]));
  const liste = $('lignes');
  // « Un de plus », « Retirer » : la personne au clavier garde sa place.
  const rendreFocus = garderFocus(liste, () => $('titre-page'));
  liste.removeAttribute('aria-busy');
  remplacer($('messages'), boiteMessages(messagesPanier));
  remplacer(liste, lignes.map((ligne) => lignePanier(ligne, parId.get(ligne.livre_id) ?? null, {
    surQuantite: (id, q) => {
      messagesPanier = [];
      panier.fixerQuantite(id, q);
    },
    surRetirer: (id) => {
      messagesPanier = [];
      panier.retirer(id);
      annoncer(`« ${ligne.apercu.titre} » retiré du panier.`);
    },
  })));
  liste.hidden = !lignes.length;
  $('vide').hidden = lignes.length > 0;
  $('resume').hidden = !lignes.length;
  $('progression').hidden = !lignes.length;
  rendreFocus();
}

async function verifierPanier() {
  if (!panier.lignes().length) {
    afficherPanier();
    afficherResume();
    return;
  }
  verificationEnCours = true;
  erreurVerification = '';
  afficherResume();
  try {
    const { messages } = await panier.revalider();
    if (messages.length) messagesPanier = messages;
    const reponse = panier.reponseServeur();
    if (reponse && typeof reponse.boutique_ouverte === 'boolean' && reglages) {
      reglages.boutique_ouverte = reponse.boutique_ouverte;
    }
  } catch (erreur) {
    erreurVerification = erreur.message;
  } finally {
    verificationEnCours = false;
    afficherFermeture();
    afficherPanier();
    afficherResume();
    if (etape !== 'panier' && (!panier.lignes().length || reglages?.boutique_ouverte === false)) {
      montrerEtape('panier', { historique: 'remplacer' });
    }
  }
}

const verifierPlusTard = differer(verifierPanier, 500);

function afficherFermeture() {
  const fermee = reglages?.boutique_ouverte === false;
  $('fermee').hidden = !fermee;
  if (fermee && reglages?.message) $('fermee-texte').textContent = reglages.message;
}

/* ---------- Résumé (colonne de droite) ---------- */

function interacActif() {
  const interac = reglages?.paiement?.interac;
  return Boolean(interac?.actif && interac.courriel);
}

/** Phrase sous le bouton du panier, selon les moyens de paiement vraiment proposés. */
function noteReglement() {
  const surPlace = reglages?.paiement?.sur_place?.actif !== false;
  if (interacActif() && surPlace) {
    return 'Rien à payer maintenant. Vous réglez au retrait, ou par virement Interac avant de venir si vous le choisissez.';
  }
  if (interacActif()) return 'Rien à payer maintenant. Le virement Interac se fait après la réservation, avec les consignes données à la confirmation.';
  return 'Rien à payer maintenant : vous réglez en récupérant vos livres.';
}

const montantLigne = (l) => prixOuConfirmer(Number.isInteger(l.apercu.prix_cents) ? l.apercu.prix_cents * l.quantite : null, 'À confirmer');

function afficherResume() {
  const lignes = panier.lignes();
  const reponse = panier.reponseServeur();
  const zone = $('resume-contenu');
  if (!lignes.length) {
    remplacer(zone);
    return;
  }
  const fermee = reglages?.boutique_ouverte === false;
  const sousEtapes = etape !== 'panier';

  remplacer(zone,
    sousEtapes ? h('ul', { class: 'lib-resume-lignes' }, lignes.map((l) => h('li', {},
      h('div', { class: 'lib-resume-couv', 'aria-hidden': 'true' },
        couverture({ id: l.livre_id, titre: l.apercu.titre, auteur: l.apercu.auteur, couverture: l.apercu.couverture }, { sizes: '44px' })),
      h('span', { class: 'lib-resume-titre' }, l.apercu.titre, h('span', { class: 'lib-resume-qte', text: ` x ${l.quantite}` })),
      h('span', { class: 'lib-resume-prix', text: montantLigne(l) })))) : null,
    blocTotaux(lignes, reponse),
    reponse?.mixte ? noteMixte() : null,
    erreurVerification ? h('p', { class: 'lib-pied-note', text: 'Les prix n\'ont pas pu être vérifiés pour le moment. Ils le seront à la confirmation.' }) : null,
    etape === 'panier'
      ? h('button', {
        type: 'button',
        class: 'btn btn-primary lib-btn-bloc',
        disabled: fermee,
        onClick: () => montrerEtape('coordonnees'),
      }, h('span', { class: 'lib-bouton-texte', text: 'Réserver ces livres' }), icone('chevronDroite', { taille: 18 }))
      : null,
    etape === 'panier'
      ? h('p', { class: 'lib-resume-note' }, icone('info', { taille: 16 }), noteReglement())
      : null);
  zone.parentElement.classList.toggle('est-en-verification', verificationEnCours);
}

/* ---------- Étape 2 : coordonnées ---------- */

function coordonnees() {
  return {
    prenom: normaliserNom(champs.prenom.value),
    nom: normaliserNom(champs.nom.value),
    courriel: champs.courriel.value.trim(),
    telephone: champs.telephone.value.trim(),
  };
}

function coordonneesValides() {
  const c = coordonnees();
  return !verifier.prenom(c.prenom) && !verifier.nom(c.nom) && !verifier.courriel(c.courriel) && !verifier.telephone(c.telephone);
}

function preremplir() {
  const memo = lireCoordonnees();
  if (memo) {
    for (const cle of ['prenom', 'nom', 'courriel', 'telephone']) {
      if (!champs[cle].value) champs[cle].value = cle === 'telephone' ? formaterTelephone(memo[cle], { final: true }) : memo[cle];
    }
    champs.memoriser.checked = true;
    $('oublier').hidden = false;
  }
  // Une personne connectée à « Mes commandes » retrouve ses coordonnées. On ne
  // le demande au serveur que si « Mes commandes » a laissé son indice de connexion.
  if (!connexionProbable()) return;
  lire('client', 'moi').then(({ client }) => {
    if (!client) return;
    for (const cle of ['prenom', 'nom', 'courriel', 'telephone']) {
      if (!champs[cle].value && client[cle]) champs[cle].value = client[cle];
    }
    const zone = $('connecte');
    zone.textContent = `Vous êtes connecté à « Mes commandes » avec l'adresse ${client.courriel}.`;
    zone.hidden = false;
  }).catch((erreur) => {
    if (erreur.statut === 401) noterConnexion(false);
  });
}

// Appareil partagé : on peut effacer tout de suite les coordonnées mémorisées.
$('oublier').addEventListener('click', () => {
  oublierCoordonnees();
  for (const cle of ['prenom', 'nom', 'courriel', 'telephone']) champs[cle].value = '';
  champs.memoriser.checked = false;
  effacerErreurs(formCoordonnees);
  $('oublier').hidden = true;
  const avis = $('oublie');
  avis.textContent = 'Vos coordonnées ne sont plus gardées sur cet appareil.';
  avis.hidden = false;
  champs.prenom.focus();
});

effacerEnTapant(formCoordonnees);
formCoordonnees.addEventListener('submit', (evenement) => {
  evenement.preventDefault();
  const ok = verifierChamps([
    { champ: champs.prenom, regle: verifier.prenom, normaliser: normaliserNom },
    { champ: champs.nom, regle: verifier.nom, normaliser: normaliserNom },
    { champ: champs.courriel, regle: verifier.courriel },
    { champ: champs.telephone, regle: verifier.telephone, normaliser: (v) => formaterTelephone(v, { final: true }) },
  ]);
  if (ok) montrerEtape('retrait');
});

/* ---------- Étape 3 : retrait et paiement ---------- */

function choix(nom) {
  return document.querySelector(`input[name="${nom}"]:checked`)?.value ?? '';
}

function carteChoix({ nom, valeur, titre, texte, coche }) {
  const id = `lib-${nom}-${valeur}`;
  return h('label', { class: 'lib-choix-carte', for: id },
    h('input', { type: 'radio', name: nom, id, value: valeur, checked: coche, required: true }),
    h('span', { class: 'lib-choix-marque', 'aria-hidden': 'true' }),
    h('span', { class: 'lib-choix-texte' },
      h('span', { class: 'lib-choix-titre', text: titre }),
      texte ? h('span', { class: 'lib-choix-detail', text: texte }) : null));
}

function listeModes(modes) {
  const noms = (modes ?? []).map((m) => MODES_EN_PHRASE[m]).filter(Boolean);
  if (noms.length <= 1) return noms.join('');
  return `${noms.slice(0, -1).join(', ')} ou ${noms.at(-1)}`;
}

function optionsPaiement() {
  const options = [];
  const p = reglages?.paiement ?? {};
  if (p.sur_place?.actif) {
    const modes = listeModes(p.sur_place.modes);
    options.push({ valeur: 'sur_place', titre: PAIEMENT_PREVU.sur_place, texte: modes ? `En récupérant vos livres : ${modes}.` : 'En récupérant vos livres.' });
  }
  // Le virement à l'avance n'est jamais proposé si Interac n'est pas actif.
  if (interacActif()) {
    options.push({ valeur: 'interac', titre: PAIEMENT_PREVU.interac, texte: 'Vous envoyez le montant avant de venir. Les consignes vous sont données à la confirmation.' });
  }
  return options;
}

function afficherChoix() {
  const modes = reglages?.modes_retrait ?? [];
  const retraitChoisi = choix('retrait');
  remplacer($('choix-retrait'), modes.map((m) => carteChoix({
    nom: 'retrait',
    valeur: m.cle,
    titre: m.libelle,
    texte: m.details,
    coche: retraitChoisi ? retraitChoisi === m.cle : modes.length === 1,
  })));
  const paiements = optionsPaiement();
  const paiementChoisi = choix('paiement');
  remplacer($('choix-paiement'), paiements.map((p) => carteChoix({
    nom: 'paiement',
    valeur: p.valeur,
    titre: p.titre,
    texte: p.texte,
    coche: paiementChoisi ? paiementChoisi === p.valeur : paiements.length === 1,
  })));
}

formRetrait.addEventListener('change', (evenement) => {
  const groupe = evenement.target.closest('.lib-choix-groupe');
  if (groupe) erreurChamp(groupe, '');
});
effacerEnTapant(formRetrait);
formRetrait.addEventListener('submit', (evenement) => {
  evenement.preventDefault();
  const [groupeRetrait, groupePaiement] = formRetrait.querySelectorAll('.lib-choix-groupe');
  const manqueRetrait = !choix('retrait');
  const manquePaiement = !choix('paiement');
  erreurChamp(groupeRetrait, manqueRetrait ? 'Choisissez où récupérer vos livres.' : '');
  erreurChamp(groupePaiement, manquePaiement ? 'Choisissez comment régler.' : '');
  if (champs.note.value.length > 500) {
    erreurChamp(champs.note, 'Votre mot est un peu long : 500 caractères au plus.');
    champs.note.focus();
    return;
  }
  if (manqueRetrait || manquePaiement) {
    (manqueRetrait ? groupeRetrait : groupePaiement).querySelector('input')?.focus();
    return;
  }
  montrerEtape('verification');
});

/* ---------- Étape 4 : vérification ---------- */

function blocRecap(titre, contenu, cibleModifier) {
  return h('section', { class: 'lib-recap-bloc' },
    h('div', { class: 'lib-recap-tete' },
      h('h3', { text: titre }),
      h('button', {
        type: 'button',
        class: 'lib-lien-bouton',
        'aria-label': `Modifier : ${titre.toLowerCase()}`,
        onClick: () => montrerEtape(cibleModifier),
      }, icone('crayon', { taille: 16 }), 'Modifier')),
    contenu);
}

function afficherRecap() {
  const c = coordonnees();
  const retrait = (reglages?.modes_retrait ?? []).find((m) => m.cle === choix('retrait'));
  const paiement = optionsPaiement().find((p) => p.valeur === choix('paiement'));
  const lignes = panier.lignes();
  const note = champs.note.value.trim();

  remplacer($('recap'),
    blocRecap('Vos coordonnées', h('p', {},
      h('strong', { text: `${c.prenom} ${c.nom}` }), h('br'), c.courriel, h('br'), c.telephone), 'coordonnees'),
    blocRecap('Retrait', h('p', {},
      h('strong', { text: retrait?.libelle ?? '' }),
      retrait?.details ? [h('br'), retrait.details] : null), 'retrait'),
    blocRecap('Paiement', h('p', {},
      h('strong', { text: paiement?.titre ?? '' }), h('br'), paiement?.texte ?? ''), 'retrait'),
    note ? blocRecap('Votre mot', h('p', { class: 'lib-recap-note', text: note }), 'retrait') : null,
    blocRecap(`Vos livres (${pluriel(lignes.reduce((n, l) => n + l.quantite, 0), 'exemplaire')})`,
      h('ul', { class: 'lib-recap-livres' }, lignes.map((l) => h('li', {},
        h('span', { text: `${l.apercu.titre} x ${l.quantite}` }),
        h('span', { text: montantLigne(l) })))),
      'panier'));
}

function corpsCommande() {
  return {
    client: coordonnees(),
    lignes: corpsLignes(panier.lignes()),
    retrait: choix('retrait'),
    paiement_prevu: choix('paiement'),
    note: champs.note.value.trim() || undefined,
    site_web: champs.piege.value,
  };
}

const ETAPE_DU_CHAMP = {
  prenom: 'coordonnees', nom: 'coordonnees', courriel: 'coordonnees', telephone: 'coordonnees',
  retrait: 'retrait', paiement_prevu: 'retrait', note: 'retrait', lignes: 'panier',
};

function afficherErreursServeur(erreurs) {
  const parEtape = new Set();
  const autres = [];
  for (const [cleBrute, message] of Object.entries(erreurs ?? {})) {
    const cle = cleBrute.replace(/^client\./, '').split('.')[0];
    const cible = ETAPE_DU_CHAMP[cle];
    if (!cible) {
      autres.push(message);
      continue;
    }
    parEtape.add(cible);
    if (cle === 'retrait') erreurChamp(formRetrait.querySelectorAll('.lib-choix-groupe')[0], message);
    else if (cle === 'paiement_prevu') erreurChamp(formRetrait.querySelectorAll('.lib-choix-groupe')[1], message);
    else if (cle === 'lignes') messagesPanier = [message];
    else erreurChamp(champs[cle], message);
  }
  const premiere = ETAPES.find((e) => parEtape.has(e));
  if (premiere) {
    montrerEtape(premiere);
    document.querySelector(`[data-etape="${premiere}"] [aria-invalid="true"]`)?.focus();
  }
  return autres;
}

formVerification.addEventListener('submit', async (evenement) => {
  evenement.preventDefault();
  const bouton = $('confirmer');
  if (bouton.disabled) return;
  const zoneErreur = $('erreur-commande');
  messageFormulaire(zoneErreur, '');

  const corps = corpsCommande();
  const empreinte = JSON.stringify(corps);
  if (empreinte !== empreinteCommande) {
    empreinteCommande = empreinte;
    cleCommande = uuid();
  }

  occuper(bouton, true, 'Envoi de la réservation');
  try {
    const reponse = await envoyer('public', 'commande', { cle_idempotence: cleCommande, ...corps });
    if (champs.memoriser.checked) memoriserCoordonnees(corps.client);
    else oublierCoordonnees();
    if (reponse.reference) {
      try {
        // Ni nom, ni téléphone : seulement de quoi retrouver la commande après un rechargement.
        sessionStorage.setItem(CLE_CONFIRMATION, JSON.stringify({ reference: reponse.reference, suivi: reponse.suivi ?? '', quand: Date.now() }));
      } catch {
        // Sans stockage, la confirmation disparaît seulement si la page est rechargée.
      }
    }
    afficherConfirmation({ reponse, client: corps.client, paiement: corps.paiement_prevu });
    panier.vider();
  } catch (erreur) {
    occuper(bouton, false);
    if (erreur.code === 'fermee') {
      if (reglages) reglages.boutique_ouverte = false;
      afficherFermeture();
      montrerEtape('panier');
      return;
    }
    if (erreur.code === 'stock') {
      const titres = new Map(panier.lignes().map((l) => [l.livre_id, l.apercu.titre]));
      messagesPanier = (erreur.donnees?.lignes ?? []).filter((l) => l.message)
        .map((l) => (titres.get(l.livre_id) ? avertissementTitre(titres.get(l.livre_id), l.message) : l.message));
      if (!messagesPanier.length) messagesPanier = [erreur.message];
      montrerEtape('panier');
      verifierPanier();
      return;
    }
    if (erreur.statut === 422 && erreur.erreurs) {
      const autres = afficherErreursServeur(erreur.erreurs);
      if (autres.length) messageFormulaire(zoneErreur, autres.join(' '));
      if (!formVerification.hidden) bouton.focus();
      return;
    }
    messageFormulaire(zoneErreur, erreur.horsLigne
      ? 'La connexion a été coupée. Réessayez : votre réservation ne sera pas enregistrée deux fois.'
      : erreur.message);
    // Le bouton désactivé pendant l'envoi a perdu le focus : on le lui rend pour
    // réessayer au clavier. Le message est lu par sa zone (role="alert").
    bouton.focus();
  }
});

/* ---------- Confirmation ---------- */

function afficherConfirmation({ reponse, client, paiement }) {
  const commande = reponse?.commande ?? null;
  const zone = $('confirmation');
  $('reservation').hidden = true;
  $('progression').hidden = true;
  $('fermee').hidden = true;
  $('titre-page').textContent = 'Réservation confirmée';
  window.history.replaceState({ etape: 'confirmation' }, '', window.location.pathname);

  if (!reponse?.reference || !commande) {
    remplacer(zone, h('div', { class: 'lib-confirmation-carte' },
      h('h2', { class: 'lib-confirmation-titre', text: 'Merci, c\'est envoyé.' }),
      h('p', { text: 'Votre demande est bien partie. Si vous ne recevez pas de courriel de confirmation, écrivez-nous à contact@evhca.com.' }),
      h('a', { class: 'btn btn-ghost', href: '/librairie.html', text: 'Retour à la librairie' })));
    zone.hidden = false;
    zone.focus();
    return;
  }

  const attente = (commande.lignes ?? []).some((l) => l.en_attente > 0);
  // Tous les livres en stock et « prête toute seule » : rien à attendre.
  const prete = commande.statut === 'prete';
  const retrait = commande.retrait;
  const modes = listeModes(reglages?.paiement?.sur_place?.modes);
  const paiementInterac = (commande.paiement_prevu ?? paiement) === 'interac';

  remplacer(zone,
    h('div', { class: 'lib-confirmation-carte' },
      h('span', { class: 'lib-confirmation-icone', 'aria-hidden': 'true' }, icone('coche', { taille: 30 })),
      h('h2', { class: 'lib-confirmation-titre', text: `Merci ${client.prenom}, c'est réservé.` }),
      h('p', { class: 'lib-confirmation-ref' }, 'Votre numéro de commande', h('strong', { text: reponse.reference })),
      h('p', { class: 'lib-confirmation-texte', text: `Une confirmation vient de partir à ${client.courriel}. Elle contient aussi le lien pour suivre votre commande. Pensez à regarder dans les courriels indésirables si elle n'arrive pas.` }),
      h('div', { class: 'lib-confirmation-actions' },
        reponse.suivi ? h('a', { class: 'btn btn-primary', href: reponse.suivi }, 'Suivre ma commande', icone('chevronDroite', { taille: 18 })) : null,
        h('a', { class: 'btn btn-ghost', href: '/librairie.html', text: 'Retour à la librairie' }))),
    h('div', { class: 'lib-confirmation-grille' },
      h('section', { class: 'lib-carte-verre' },
        h('h3', { class: 'lib-carte-titre', text: 'La suite' }),
        h('ol', { class: 'lib-suite' },
          prete
            ? h('li', { text: 'Tous vos livres sont en stock : votre commande est déjà prête, ils vous sont réservés.' })
            : [
              h('li', { text: 'Nous préparons votre commande.' }),
              h('li', { text: attente
                ? 'Certains livres ne sont pas encore arrivés : ils vous sont réservés et nous vous écrivons dès leur arrivée.'
                : 'Nous vous écrivons dès qu\'elle est prête.' }),
            ],
          h('li', {}, 'Vous la récupérez : ', h('strong', { text: retrait?.libelle ?? '' }), retrait?.details ? `, ${retrait.details}` : '', '.'))),
      h('section', { class: 'lib-carte-verre' },
        h('h3', { class: 'lib-carte-titre', text: 'Paiement' }),
        h('p', {}, 'Total de la commande : ', h('strong', { text: totalOuConfirmer(commande) })),
        commande.prix_a_confirmer
          ? h('p', { text: 'Rien à payer pour l\'instant : le montant apparaîtra sur la page de suivi dès qu\'il sera fixé.' })
          : null,
        !commande.prix_a_confirmer && paiementInterac
          ? [
            blocInterac(commande.interac, commande.reste_cents ?? commande.total_cents),
            reglages?.paiement?.interac?.consignes ? h('p', { class: 'lib-pied-note', text: reglages.paiement.interac.consignes }) : null,
          ]
          : null,
        !paiementInterac
          ? h('p', { text: modes ? `Vous réglez sur place en récupérant vos livres : ${modes}.` : 'Vous réglez sur place en récupérant vos livres.' })
          : null)));
  zone.hidden = false;
  zone.focus();
  window.scrollTo({ top: 0 });
}

/** Version courte de la confirmation, après un rechargement de la page. */
function afficherConfirmationGardee({ reference, suivi }) {
  const zone = $('confirmation');
  $('reservation').hidden = true;
  $('progression').hidden = true;
  $('fermee').hidden = true;
  $('titre-page').textContent = 'Réservation confirmée';
  window.history.replaceState({ etape: 'confirmation' }, '', window.location.pathname);
  remplacer(zone, h('div', { class: 'lib-confirmation-carte' },
    h('span', { class: 'lib-confirmation-icone', 'aria-hidden': 'true' }, icone('coche', { taille: 30 })),
    h('h2', { class: 'lib-confirmation-titre', text: 'Votre réservation est enregistrée.' }),
    h('p', { class: 'lib-confirmation-ref' }, 'Votre numéro de commande', h('strong', { text: reference })),
    h('p', { class: 'lib-confirmation-texte', text: 'La confirmation est partie par courriel, avec le lien de suivi. Le suivi montre à tout moment où en est votre commande.' }),
    h('div', { class: 'lib-confirmation-actions' },
      /^\/librairie-suivi\.html#/.test(suivi) ? h('a', { class: 'btn btn-primary', href: suivi }, 'Suivre ma commande', icone('chevronDroite', { taille: 18 })) : null,
      h('a', { class: 'btn btn-ghost', href: '/librairie.html', text: 'Retour à la librairie' }))));
  zone.hidden = false;
  zone.focus();
}

/**
 * La confirmation gardée n'est réaffichée que si l'on recharge la page (ou
 * qu'on y revient par l'historique) dans les 10 minutes et que le panier est
 * vide. Toute autre visite l'efface.
 */
function confirmationGardee() {
  try {
    const brut = sessionStorage.getItem(CLE_CONFIRMATION);
    if (!brut) return null;
    const gardee = JSON.parse(brut);
    const navigation = performance.getEntriesByType?.('navigation')?.[0]?.type ?? '';
    const valable = gardee && typeof gardee.reference === 'string'
      && Date.now() - Number(gardee.quand) < DUREE_CONFIRMATION
      && ['reload', 'back_forward'].includes(navigation)
      && !panier.lignes().length;
    if (!valable) {
      sessionStorage.removeItem(CLE_CONFIRMATION);
      return null;
    }
    return { reference: gardee.reference, suivi: String(gardee.suivi ?? '') };
  } catch {
    return null;
  }
}

/* ---------- Démarrage ---------- */

async function chargerReglages() {
  try {
    const catalogue = await lire('public', 'catalogue', {}, { cache: 'no-cache' });
    reglages = catalogue.reglages ?? null;
  } catch {
    reglages = null;
  }
  afficherFermeture();
  afficherChoix();
}

async function demarrer() {
  initialiserPage({ tiroir: false });
  const gardee = confirmationGardee();
  await chargerReglages();
  if (gardee) {
    afficherConfirmationGardee(gardee);
    return;
  }
  preremplir();
  afficherPanier();
  const demandee = window.location.hash.slice(1);
  montrerEtape(ETAPES.includes(demandee) ? demandee : 'panier', { historique: 'remplacer', focus: false });
  verifierPanier();

  panier.ecouter((lignes, { source }) => {
    if (!$('confirmation').hidden) return;
    afficherPanier();
    afficherResume();
    if (source === 'local' && lignes.length) verifierPlusTard();
    if (source === 'onglet') verifierPanier();
    if (!lignes.length && etape !== 'panier') montrerEtape('panier', { historique: 'remplacer' });
  });

  // Un livre qui s'épuise pendant qu'on remplit le formulaire : on le dit tout de suite.
  demarrerPouls({
    url: adresse('public', 'pouls'),
    visible: 15000,
    cache: null,
    surChangement: (changes) => {
      if (!$('confirmation').hidden) return;
      if (changes.includes('reglages')) chargerReglages();
      verifierPlusTard();
    },
  });
}

demarrer();
