// « Mes commandes » : connexion par code à usage unique, liste des commandes,
// détail (messages, annulation, reçu), alertes et profil. Les commandes sont
// revérifiées toutes les 15 secondes quand l'onglet est affiché.

import { h, remplacer, vider } from './commun/dom.js';
import { lire, envoyer, definirJetonCsrf, surNonConnecte } from './commun/http.js';
import { icone } from './commun/icones.js';
import { prix, totalOuConfirmer, date, dateCourte, pluriel, courrielMasque } from './commun/format.js';
import { DISPONIBILITE, libelle } from './commun/libelles.js';
import { couverture } from './couverture.js';
import { lienLivre } from './livre-infos.js';
import { creerVueCommande, pastilleStatut, pastillePaiement } from './vue-commande.js';
import { confirmer } from './dialogue.js';
import { demarrerInterrogation } from './interrogation.js';
import {
  verifier, verifierChamps, erreurChamp, effacerErreurs, effacerEnTapant, occuper, messageFormulaire, normaliserNom,
} from './formulaires.js';
import { initialiserPage, toast, remettreAuPanier } from './page-commune.js';
import { noterConnexion } from './session-client.js';
import { brancherTelephone, formaterTelephone } from './commun/telephone.js';

const $ = (cle) => document.querySelector(`[data-lib="${cle}"]`);
const CLE_CODE = 'evh-lib-code-demande';
const ATTENTE_RENVOI = 60;
const canal = typeof BroadcastChannel === 'function' ? new BroadcastChannel('evh-lib-session') : null;

let client = null;
let commandes = [];
let commandesChargees = false;
let versionCommandes = '';
let alertes = null;
let interrogation = null;
let minuterieRenvoi = 0;
// Change à chaque connexion ou déconnexion : une réponse arrivée pour un
// compte précédent est ignorée.
let generation = 0;

/** Fragment de l'adresse, décodé sans jamais lever d'erreur (« %E0 » mal formé). */
function fragment() {
  const brut = window.location.hash.slice(1);
  try {
    return decodeURIComponent(brut);
  } catch {
    return '';
  }
}

/* ---------- Affichage des trois états ---------- */

function montrer(etat) {
  $('chargement').hidden = etat !== 'chargement';
  $('connexion').hidden = etat !== 'connexion';
  $('espace').hidden = etat !== 'espace';
}

/* ---------- Connexion par code ---------- */

const formCourriel = $('form-courriel');
const formCode = $('form-code');
const champCourriel = document.getElementById('lib-co-courriel');
const champCode = document.getElementById('lib-co-code');
let courrielDemande = '';

/**
 * Vide tout ce qui concerne le compte affiché : sur un appareil partagé, la
 * personne suivante ne doit rien voir des commandes, alertes ou coordonnées
 * de la précédente.
 */
function viderEspace() {
  generation += 1;
  commandes = [];
  commandesChargees = false;
  versionCommandes = '';
  alertes = null;
  vue.oublier();
  const liste = $('liste-commandes');
  remplacer(liste,
    h('div', { class: 'lib-carte-verre lib-squelette-carte' }),
    h('div', { class: 'lib-carte-verre lib-squelette-carte' }));
  liste.setAttribute('aria-busy', 'true');
  liste.hidden = false;
  const detail = $('detail-commande');
  vider(detail);
  detail.hidden = true;
  vider($('liste-alertes'));
  for (const cle of ['nb-commandes', 'nb-alertes']) {
    $(cle).textContent = '';
    $(cle).hidden = true;
  }
  $('bonjour').textContent = 'Bonjour';
  $('courriel-connecte').textContent = '';
  for (const id of ['lib-pr-prenom', 'lib-pr-nom', 'lib-pr-telephone', 'lib-pr-courriel']) {
    document.getElementById(id).value = '';
  }
  effacerErreurs(formProfil);
  messageFormulaire($('message-profil'), '');
}

function afficherConnexion(message = '') {
  arreterSuivi();
  viderEspace();
  client = null;
  definirJetonCsrf('');
  noterConnexion(false);
  montrer('connexion');
  let demande = null;
  try {
    demande = JSON.parse(sessionStorage.getItem(CLE_CODE) || 'null');
  } catch {
    demande = null;
  }
  // Un code demandé il y a moins de 10 minutes : on revient directement à sa saisie.
  if (demande?.courriel && Date.now() - demande.envoye < 10 * 60 * 1000) {
    courrielDemande = demande.courriel;
    afficherSaisieCode(Math.max(0, ATTENTE_RENVOI - Math.round((Date.now() - demande.envoye) / 1000)));
  } else {
    formCode.hidden = true;
    formCourriel.hidden = false;
  }
  messageFormulaire($('erreur-courriel'), message, 'info');
}

function afficherSaisieCode(attente = ATTENTE_RENVOI) {
  formCourriel.hidden = true;
  formCode.hidden = false;
  $('code-envoye').textContent = `Si cette adresse est connue, un code vient de partir à ${courrielMasque(courrielDemande)}. Il est valable 10 minutes.`;
  champCode.value = '';
  effacerErreurs(formCode);
  messageFormulaire($('erreur-code'), '');
  compterRenvoi(attente);
  champCode.focus();
}

function compterRenvoi(secondes) {
  const bouton = $('renvoyer');
  clearInterval(minuterieRenvoi);
  let reste = secondes;
  const maj = () => {
    bouton.disabled = reste > 0;
    bouton.textContent = reste > 0 ? `Renvoyer le code (${reste} s)` : 'Renvoyer le code';
  };
  maj();
  if (reste <= 0) return;
  minuterieRenvoi = setInterval(() => {
    reste -= 1;
    maj();
    if (reste <= 0) clearInterval(minuterieRenvoi);
  }, 1000);
}

async function demanderCode(bouton, zoneErreur) {
  occuper(bouton, true, 'Envoi du code');
  try {
    await envoyer('client', 'code', { courriel: courrielDemande });
    try {
      sessionStorage.setItem(CLE_CODE, JSON.stringify({ courriel: courrielDemande, envoye: Date.now() }));
    } catch {
      // Sans stockage, il faudra simplement retaper l'adresse après un rechargement.
    }
    afficherSaisieCode();
    return true;
  } catch (erreur) {
    if (erreur.erreurs?.courriel) erreurChamp(champCourriel, erreur.erreurs.courriel);
    else messageFormulaire(zoneErreur, erreur.message);
    return false;
  } finally {
    occuper(bouton, false);
  }
}

effacerEnTapant(formCourriel);
formCourriel.addEventListener('submit', (evenement) => {
  evenement.preventDefault();
  messageFormulaire($('erreur-courriel'), '');
  if (!verifierChamps([{ champ: champCourriel, regle: verifier.courriel }])) return;
  courrielDemande = champCourriel.value.trim();
  demanderCode($('bouton-courriel'), $('erreur-courriel'));
});

$('renvoyer').addEventListener('click', async () => {
  messageFormulaire($('erreur-code'), '');
  if (await demanderCode($('renvoyer'), $('erreur-code'))) {
    toast('Un nouveau code est parti. Seul le dernier reçu fonctionne.');
  }
});

$('autre-adresse').addEventListener('click', () => {
  try {
    sessionStorage.removeItem(CLE_CODE);
  } catch {
    // Rien à faire.
  }
  clearInterval(minuterieRenvoi);
  formCode.hidden = true;
  formCourriel.hidden = false;
  champCourriel.value = courrielDemande;
  champCourriel.focus();
});

// Le code se colle ou se tape : dès qu'il a ses 6 chiffres, on l'envoie.
champCode.addEventListener('input', () => {
  const chiffres = champCode.value.replace(/\D/g, '').slice(0, 6);
  if (chiffres !== champCode.value) champCode.value = chiffres;
  if (champCode.getAttribute('aria-invalid')) erreurChamp(champCode, '');
  if (chiffres.length === 6) formCode.requestSubmit();
});

formCode.addEventListener('submit', async (evenement) => {
  evenement.preventDefault();
  const bouton = $('bouton-code');
  if (bouton.disabled) return;
  messageFormulaire($('erreur-code'), '');
  if (!verifierChamps([{ champ: champCode, regle: verifier.code }])) return;
  occuper(bouton, true, 'Vérification');
  try {
    const reponse = await envoyer('client', 'connexion', { courriel: courrielDemande, code: champCode.value.replace(/\D/g, '') });
    try {
      sessionStorage.removeItem(CLE_CODE);
    } catch {
      // Rien à faire.
    }
    clearInterval(minuterieRenvoi);
    canal?.postMessage('connexion');
    connecte(reponse.client, reponse.csrf);
  } catch (erreur) {
    if (erreur.statut === 422) erreurChamp(champCode, erreur.erreurs?.code || erreur.message);
    else messageFormulaire($('erreur-code'), erreur.message);
    champCode.select();
  } finally {
    occuper(bouton, false);
  }
});

/* ---------- Espace connecté ---------- */

function connecte(nouveauClient, csrf) {
  arreterSuivi();
  viderEspace();
  client = nouveauClient;
  definirJetonCsrf(csrf);
  noterConnexion(true);
  montrer('espace');
  afficherClient();
  chargerCommandes();
  chargerAlertes();
  interrogation = demarrerInterrogation(actualiserCommandes);
  router();
}

function arreterSuivi() {
  interrogation?.arreter();
  interrogation = null;
}

function afficherClient() {
  $('bonjour').textContent = client.prenom ? `Bonjour ${client.prenom}` : 'Bonjour';
  $('courriel-connecte').textContent = client.courriel ?? '';
  document.getElementById('lib-pr-prenom').value = client.prenom ?? '';
  document.getElementById('lib-pr-nom').value = client.nom ?? '';
  document.getElementById('lib-pr-telephone').value = formaterTelephone(client.telephone ?? '', { final: true });
  document.getElementById('lib-pr-courriel').value = client.courriel ?? '';
}

$('deconnexion').addEventListener('click', async () => {
  try {
    await envoyer('client', 'deconnexion');
  } catch {
    // Même si le serveur ne répond pas, on quitte l'espace sur cet appareil.
  }
  canal?.postMessage('deconnexion');
  window.history.replaceState(null, '', window.location.pathname);
  // Appareil partagé : la personne suivante ne voit pas l'adresse utilisée.
  champCourriel.value = '';
  afficherConnexion('Vous êtes déconnecté. À bientôt.');
  rendreFocusConnexion();
});

/** Le bouton ou le champ qui avait le focus vient d'être masqué : le focus va au titre. */
function rendreFocusConnexion() {
  const actif = document.activeElement;
  if (actif && actif !== document.body && !$('espace').contains(actif)) return;
  $('connexion-titre').focus({ preventScroll: true });
}

/* ---------- Onglets et adresse ---------- */

function router() {
  if (!client) return;
  const demande = fragment();
  let onglet = 'commandes';
  let reference = '';
  if (demande === 'alertes' || demande === 'profil') onglet = demande;
  else if (demande.startsWith('commande=')) reference = demande.slice(9).toUpperCase();

  for (const lien of document.querySelectorAll('[data-onglet]')) {
    const actif = lien.dataset.onglet === onglet;
    if (actif) lien.setAttribute('aria-current', 'page');
    else lien.removeAttribute('aria-current');
    lien.classList.toggle('est-actif', actif);
  }
  for (const panneau of document.querySelectorAll('[data-panneau]')) {
    panneau.hidden = panneau.dataset.panneau !== onglet;
  }
  afficherDetail(reference);
}
window.addEventListener('hashchange', router);

/* ---------- Commandes ---------- */

async function chargerCommandes() {
  const pour = generation;
  try {
    const reponse = await lire('client', 'commandes');
    if (pour !== generation) return;
    commandes = reponse.commandes ?? [];
    commandesChargees = true;
    versionCommandes = reponse.version ?? '';
    afficherListe();
    router();
  } catch (erreur) {
    if (pour !== generation || erreur.statut === 401) return;
    const zone = $('liste-commandes');
    zone.removeAttribute('aria-busy');
    remplacer(zone, etat('attention', 'Vos commandes ne s\'affichent pas pour le moment.', erreur.message,
      h('button', { type: 'button', class: 'btn btn-ghost', onClick: chargerCommandes }, icone('actualiser', { taille: 18 }), 'Réessayer')));
  }
}

async function actualiserCommandes() {
  if (!client || !commandesChargees) return;
  const pour = generation;
  const reponse = await lire('client', 'commandes', { version: versionCommandes || undefined });
  if (pour !== generation || reponse.inchange) return;
  commandes = reponse.commandes ?? [];
  versionCommandes = reponse.version ?? '';
  afficherListe();
  const ouverte = referenceOuverte();
  if (ouverte) {
    const commande = commandes.find((c) => c.reference === ouverte);
    if (commande) vue.afficher(commande);
  }
}

function etat(nomIcone, titre, texte, action) {
  return h('div', { class: 'lib-etat' },
    icone(nomIcone, { taille: 36, classe: 'lib-etat-icone' }),
    h('p', { class: 'lib-etat-titre', text: titre }),
    texte ? h('p', { text: texte }) : null,
    action);
}

function resumeCommande(commande) {
  const lignes = commande.lignes ?? [];
  const exemplaires = lignes.reduce((n, l) => n + l.quantite, 0);
  const nouveauMessage = (commande.messages ?? []).at(-1)?.auteur === 'equipe';
  return h('li', {},
    h('a', { class: 'lib-cmd-resume', href: `#commande=${encodeURIComponent(commande.reference)}` },
      h('div', { class: 'lib-cmd-resume-couvs', 'aria-hidden': 'true' },
        lignes.slice(0, 3).map((l) => couverture({ id: l.livre_id, titre: l.titre, auteur: l.auteur, couverture: l.couverture }, { sizes: '56px' }))),
      h('div', { class: 'lib-cmd-resume-texte' },
        h('p', { class: 'lib-cmd-resume-ref' },
          h('strong', { text: commande.reference }),
          h('span', { text: `, le ${date(commande.cree_le)}` })),
        h('p', { class: 'lib-cmd-resume-titres', text: lignes.map((l) => l.titre).join(', ') }),
        h('p', { class: 'lib-cmd-resume-meta', text: `${pluriel(exemplaires, 'livre')}, ${commande.prix_a_confirmer ? 'prix à confirmer' : prix(commande.total_cents)}` }),
        h('div', { class: 'lib-cmd-pastilles' },
          pastilleStatut(commande.statut),
          pastillePaiement(commande.statut_paiement),
          nouveauMessage ? h('span', { class: 'lib-statut lib-statut--message' }, icone('courriel', { taille: 14 }), 'Message de la librairie') : null)),
      icone('chevronDroite', { taille: 20, classe: 'lib-cmd-resume-fleche' })));
}

function afficherListe() {
  const zone = $('liste-commandes');
  zone.removeAttribute('aria-busy');
  const nb = $('nb-commandes');
  nb.textContent = String(commandes.length);
  nb.hidden = !commandes.length;
  if (!commandes.length) {
    remplacer(zone, etat('livres', 'Aucune commande pour le moment.',
      'Les commandes passées avec cette adresse apparaîtront ici, avec leur suivi et leurs reçus.',
      h('a', { class: 'btn btn-primary', href: '/librairie.html#catalogue', text: 'Parcourir les livres' })));
    return;
  }
  remplacer(zone, h('ul', { class: 'lib-cmd-liste' }, commandes.map(resumeCommande)));
}

/* ---------- Détail d'une commande ---------- */

const vue = creerVueCommande({
  envoyerMessage: async (texte) => {
    const reponse = await envoyer('client', 'commandes/message', { reference: referenceOuverte(), texte });
    remplacerCommande(reponse.commande);
  },
  annuler: async (commande) => {
    const ok = await confirmer({
      titre: `Annuler la commande ${commande.reference} ?`,
      texte: 'Les livres réservés seront remis en vente. Si vous changez d\'avis ensuite, il faudra passer une nouvelle commande.',
      oui: 'Oui, annuler la commande',
      non: 'Garder ma commande',
      danger: true,
    });
    if (!ok) return;
    try {
      const reponse = await envoyer('client', 'commandes/annuler', { reference: commande.reference });
      remplacerCommande(reponse.commande);
      // Le bouton d'annulation a disparu : le focus va sur l'état de la commande.
      vue.focusEtat();
      toast('Votre commande est annulée. Un courriel de confirmation vous a été envoyé.');
    } catch (erreur) {
      toast(erreur.message, { type: 'erreur' });
      if (erreur.statut === 409) actualiserCommandes().catch(() => {});
    }
  },
  recommander: remettreAuPanier,
});

function referenceOuverte() {
  const demande = fragment();
  return demande.startsWith('commande=') ? demande.slice(9).toUpperCase() : '';
}

function remplacerCommande(commande) {
  if (!commande) return;
  const index = commandes.findIndex((c) => c.reference === commande.reference);
  if (index >= 0) commandes[index] = commande;
  else commandes.unshift(commande);
  versionCommandes = '';
  afficherListe();
  if (referenceOuverte() === commande.reference) vue.afficher(commande);
}

function afficherDetail(reference) {
  const detail = $('detail-commande');
  const liste = $('liste-commandes');
  if (!reference) {
    const revenir = !detail.hidden;
    detail.hidden = true;
    liste.hidden = false;
    if (revenir) document.querySelector('.lib-cmd-liste a')?.focus({ preventScroll: true });
    return;
  }
  // Les commandes ne sont pas encore arrivées : la liste garde son squelette.
  if (!commandesChargees) return;
  const commande = commandes.find((c) => c.reference === reference);
  liste.hidden = true;
  detail.hidden = false;
  const retour = h('a', { class: 'lib-lien-retour', href: '#commandes' }, icone('chevronGauche', { taille: 18 }), 'Toutes mes commandes');
  if (!commande) {
    remplacer(detail, retour, etat('commandes', 'Commande introuvable.', 'Elle n\'apparaît pas parmi les commandes de cette adresse.'));
    return;
  }
  if (!detail.contains(vue.element)) remplacer(detail, retour, vue.element);
  else detail.firstElementChild.replaceWith(retour);
  vue.afficher(commande);
  window.scrollTo({ top: 0 });
  retour.focus({ preventScroll: true });
}

/* ---------- Alertes ---------- */

async function chargerAlertes() {
  const pour = generation;
  try {
    const reponse = await lire('client', 'alertes');
    if (pour !== generation) return;
    alertes = reponse.alertes ?? [];
  } catch (erreur) {
    if (pour !== generation || erreur.statut === 401) return;
    alertes = null;
    remplacer($('liste-alertes'), etat('attention', 'Vos alertes ne s\'affichent pas pour le moment.', erreur.message,
      h('button', { type: 'button', class: 'btn btn-ghost', onClick: chargerAlertes }, icone('actualiser', { taille: 18 }), 'Réessayer')));
    return;
  }
  afficherAlertes();
}

function afficherAlertes() {
  const nb = $('nb-alertes');
  nb.textContent = String(alertes.length);
  nb.hidden = !alertes.length;
  const zone = $('liste-alertes');
  if (!alertes.length) {
    remplacer(zone, etat('cloche', 'Aucune alerte en cours.',
      'Sur la fiche d\'un livre épuisé ou à paraître, « Prévenez-moi » vous inscrit : nous vous écrivons dès qu\'il est disponible.'));
    return;
  }
  remplacer(zone, h('ul', { class: 'lib-alertes-liste' }, alertes.map((alerte) => {
    const livre = alerte.livre ?? {};
    const bouton = h('button', { type: 'button', class: 'lib-lien-bouton', 'aria-label': `Retirer l'alerte pour « ${livre.titre} »` },
      icone('fermer', { taille: 16 }), 'Retirer');
    bouton.addEventListener('click', async () => {
      bouton.disabled = true;
      try {
        await envoyer('client', 'alertes/retirer', { id: alerte.id });
        const rang = alertes.findIndex((a) => a.id === alerte.id);
        alertes = alertes.filter((a) => a.id !== alerte.id);
        afficherAlertes();
        // Le focus passe à l'alerte suivante (ou précédente), sinon à l'onglet Alertes.
        const boutons = zone.querySelectorAll('.lib-alerte-ligne button');
        (boutons[Math.min(rang, boutons.length - 1)] ?? document.querySelector('[data-onglet="alertes"]'))?.focus();
        toast(`Alerte retirée pour « ${livre.titre} ».`);
      } catch (erreur) {
        bouton.disabled = false;
        toast(erreur.message, { type: 'erreur' });
      }
    });
    return h('li', { class: 'lib-alerte-ligne lib-carte-verre' },
      h('a', { class: 'lib-alerte-couv', href: lienLivre(livre.slug), tabindex: '-1', 'aria-hidden': 'true' }, couverture(livre, { sizes: '64px' })),
      h('div', { class: 'lib-alerte-texte' },
        h('a', { class: 'lib-alerte-titre-livre', href: lienLivre(livre.slug), text: livre.titre }),
        livre.auteur?.nom ? h('p', { class: 'lib-ligne-auteur', text: livre.auteur.nom }) : null,
        h('p', { class: 'lib-alerte-meta', text: `${libelle(DISPONIBILITE, livre.disponibilite)}, inscrit le ${dateCourte(alerte.cree_le)}` })),
      bouton);
  })));
}

/* ---------- Profil ---------- */

const formProfil = $('form-profil');
effacerEnTapant(formProfil);
brancherTelephone(document.getElementById('lib-pr-telephone'));
formProfil.addEventListener('submit', async (evenement) => {
  evenement.preventDefault();
  const prenom = document.getElementById('lib-pr-prenom');
  const nom = document.getElementById('lib-pr-nom');
  const telephone = document.getElementById('lib-pr-telephone');
  const message = $('message-profil');
  messageFormulaire(message, '');
  const ok = verifierChamps([
    { champ: prenom, regle: verifier.prenom, normaliser: normaliserNom },
    { champ: nom, regle: verifier.nom, normaliser: normaliserNom },
    { champ: telephone, regle: verifier.telephone, normaliser: (v) => formaterTelephone(v, { final: true }) },
  ]);
  if (!ok) return;
  const bouton = $('bouton-profil');
  occuper(bouton, true, 'Enregistrement');
  try {
    const reponse = await envoyer('client', 'profil', {
      prenom: prenom.value.trim(),
      nom: nom.value.trim(),
      telephone: telephone.value.trim(),
    });
    client = reponse.client ?? client;
    afficherClient();
    messageFormulaire(message, 'C\'est enregistré.', 'succes');
  } catch (erreur) {
    // 422 : message du serveur sous chaque champ refusé (règle des noms, téléphone).
    const erreurs = erreur.erreurs ?? {};
    let premier = null;
    for (const [cle, champ] of [['prenom', prenom], ['nom', nom], ['telephone', telephone]]) {
      if (!erreurs[cle]) continue;
      erreurChamp(champ, erreurs[cle]);
      premier ??= champ;
    }
    if (premier) premier.focus();
    else messageFormulaire(message, erreur.message);
  } finally {
    occuper(bouton, false);
  }
});

/* ---------- Démarrage ---------- */

async function demarrer() {
  montrer('chargement');
  let reponse;
  try {
    reponse = await lire('client', 'moi');
  } catch (erreur) {
    afficherConnexion();
    if (erreur.statut !== 401) messageFormulaire($('erreur-courriel'), erreur.message);
    return;
  }
  connecte(reponse.client, reponse.csrf);
}

initialiserPage();
surNonConnecte(() => {
  if (!client) return;
  afficherConnexion('Votre session a pris fin. Recevez un nouveau code pour continuer.');
  rendreFocusConnexion();
});
// Connexion ou déconnexion dans un autre onglet : cet onglet suit.
canal?.addEventListener('message', (evenement) => {
  if (evenement.data === 'deconnexion') champCourriel.value = '';
  demarrer();
});
demarrer();
