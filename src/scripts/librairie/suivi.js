// Suivi d'une commande par le lien du courriel (référence et jeton dans le
// fragment de l'adresse). Mise à jour toutes les 15 secondes, onglet affiché.

import { h, remplacer } from './commun/dom.js';
import { envoyer } from './commun/http.js';
import { icone } from './commun/icones.js';
import { creerVueCommande } from './vue-commande.js';
import { confirmer } from './dialogue.js';
import { demarrerInterrogation } from './interrogation.js';
import { initialiserPage, toast, remettreAuPanier } from './page-commune.js';

const $ = (cle) => document.querySelector(`[data-lib="${cle}"]`);

const params = new URLSearchParams(window.location.hash.slice(1));
const reference = (params.get('ref') || '').trim().toUpperCase();
const jeton = (params.get('t') || '').trim();
const LIEN_VALIDE = /^[A-Z0-9-]{4,40}$/.test(reference) && /^[A-Za-z0-9_-]{16,200}$/.test(jeton);

let commande = null;
let interrogation = null;
let chargement = null;

const vue = creerVueCommande({
  envoyerMessage: async (texte) => {
    const reponse = await envoyer('public', 'suivi/message', { reference, jeton, texte });
    afficher(reponse.commande);
  },
  annuler: async (actuelle) => {
    const ok = await confirmer({
      titre: `Annuler la commande ${actuelle.reference} ?`,
      texte: 'Les livres réservés seront remis en vente. Si vous changez d\'avis ensuite, il faudra passer une nouvelle commande.',
      oui: 'Oui, annuler la commande',
      non: 'Garder ma commande',
      danger: true,
    });
    if (!ok) return;
    try {
      const reponse = await envoyer('public', 'suivi/annuler', { reference, jeton });
      afficher(reponse.commande);
      // Le bouton d'annulation a disparu : le focus va sur l'état de la commande.
      vue.focusEtat();
      toast('Votre commande est annulée. Un courriel de confirmation vous a été envoyé.');
    } catch (erreur) {
      toast(erreur.message, { type: 'erreur' });
      if (erreur.statut === 409) actualiser();
    }
  },
  recommander: remettreAuPanier,
});

function afficher(nouvelle) {
  if (!nouvelle) return;
  commande = nouvelle;
  const zone = $('suivi');
  if (!zone.contains(vue.element)) remplacer(zone, vue.element);
  zone.removeAttribute('aria-busy');
  vue.afficher(commande);
  document.title = `Commande ${commande.reference} | Librairie Vases d'Honneur Chicoutimi`;
}

function afficherEtat(titre, texte, actions = []) {
  $('suivi').hidden = true;
  const zone = $('etat');
  remplacer(zone,
    icone('commandes', { taille: 40, classe: 'lib-etat-icone' }),
    h('h1', { class: 'lib-etat-titre', text: titre }),
    h('p', { text: texte }),
    h('div', { class: 'lib-etat-actions' }, actions));
  zone.hidden = false;
}

const lienMesCommandes = () => h('a', { class: 'btn btn-primary', href: '/librairie-commandes.html', text: 'Retrouver mes commandes' });

/** Un seul appel à la fois, même si on le demande deux fois (Réessayer, retour du réseau). */
function charger() {
  chargement ??= chargerSuivi().finally(() => { chargement = null; });
  return chargement;
}

async function chargerSuivi() {
  try {
    const reponse = await envoyer('public', 'suivi', { reference, jeton });
    $('etat').hidden = true;
    $('suivi').hidden = false;
    afficher(reponse.commande);
    interrogation ??= demarrerInterrogation(actualiser);
  } catch (erreur) {
    if (erreur.statut === 404) {
      afficherEtat('Commande introuvable',
        'Ce lien de suivi n\'est pas valide ou il a expiré. Vous pouvez retrouver toutes vos commandes avec votre adresse courriel.',
        [lienMesCommandes()]);
    } else {
      afficherEtat('Le suivi ne s\'affiche pas pour le moment', erreur.message, [
        h('button', { type: 'button', class: 'btn btn-ghost', onClick: charger }, icone('actualiser', { taille: 18 }), 'Réessayer'),
      ]);
    }
  }
}

/** Demande la commande seulement si elle a changé depuis la dernière fois. */
async function actualiser() {
  if (!commande || chargement) return;
  const reponse = await envoyer('public', 'suivi', { reference, jeton, version: commande.version });
  if (!reponse.inchange && reponse.commande) afficher(reponse.commande);
}

initialiserPage();
// Un autre lien de suivi ouvert dans le même onglet : on repart de zéro.
window.addEventListener('hashchange', () => window.location.reload());
if (LIEN_VALIDE) {
  charger();
} else {
  afficherEtat('Lien de suivi incomplet',
    'Ouvrez le lien tel qu\'il apparaît dans le courriel de confirmation, sans le couper. Vous pouvez aussi retrouver vos commandes avec votre adresse courriel.',
    [lienMesCommandes()]);
}
