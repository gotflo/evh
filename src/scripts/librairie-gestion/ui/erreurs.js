// Traitement commun des erreurs de l'API : champs en erreur (422), conflit de
// version (409), caisse fermée, coupure réseau. Le message du serveur est
// toujours déjà rédigé pour être lu tel quel.

import { h } from '../../librairie/commun/dom.js';
import { ErreurApi } from '../api.js';
import { afficherErreurs, messageFormulaire } from './champs.js';
import { toast } from './toasts.js';
import { ouvrirModale } from './modale.js';
import { bouton } from './elements.js';
import { emettre, peut } from '../etat.js';
import { messageAttente } from '../calculs.js';

/** Texte d'un 429 ou d'un 503, avec le délai de Retry-After s'il est connu. */
export const texteAttente = (erreur) => messageAttente(erreur.message, erreur.reessayerDans);

let conflitOuvert = false;

/** Fenêtre « modifié par quelqu'un d'autre » : propose de recharger. */
export function signalerConflit(message, recharger) {
  if (conflitOuvert) return;
  conflitOuvert = true;
  const modale = ouvrirModale({
    titre: 'Modifié entre-temps',
    taille: 'petite',
    corps: [
      h('p', { class: 'g-modale-texte' }, message || "Quelqu'un d'autre vient de modifier cet élément."),
      h('p', { class: 'g-modale-texte g-secondaire' }, 'Rechargez pour voir la version à jour, puis refaites votre changement si besoin.'),
    ],
    pied: [
      bouton('Fermer', { type: 'fantome', onClick: () => modale.fermer() }),
      bouton('Recharger', {
        type: 'primaire',
        icone: 'actualiser',
        onClick: () => {
          modale.fermer();
          recharger?.();
        },
      }),
    ],
    surFermer: () => {
      conflitOuvert = false;
    },
  });
}

/**
 * options : formulaire (pour afficher les erreurs sur place), recharger
 * (fonction appelée après un conflit de version), operation (Operation en
 * attente d'un nouvel essai), champs (nom du champ côté serveur vers nom du
 * champ du formulaire, par exemple { montant_cents: 'montant' }).
 */
export function traiterErreur(erreur, {
  formulaire, recharger, operation, champs,
} = {}) {
  if (!(erreur instanceof ErreurApi)) {
    if (erreur?.name === 'AbortError') return;
    console.error(erreur);
    toast("Quelque chose n'a pas fonctionné", { type: 'erreur', texte: 'Rechargez la page et réessayez.' });
    return;
  }

  // Session expirée : l'écran de connexion s'affiche déjà (surNonConnecte).
  if (erreur.statut === 401) return;

  // Jeton de sécurité périmé (session renouvelée dans un autre onglet) : on relit
  // la session pour reprendre le bon jeton, puis la personne refait son geste.
  if (erreur.statut === 403 && erreur.code === 'csrf') {
    emettre('csrf');
    const texte = 'La session vient d\'être rafraîchie. Refaites votre dernière action.';
    if (!formulaire || !messageFormulaire(formulaire, texte)) toast('Session rafraîchie', { type: 'info', texte });
    return;
  }

  if (erreur.statut === 409 && erreur.code === 'version') {
    signalerConflit(erreur.message, recharger);
    return;
  }

  if (erreur.statut === 409 && erreur.code === 'caisse_fermee') {
    // Le serveur dit déjà pourquoi (comptant, vente ou remise) ; on ajoute quoi
    // faire. « Un autre mode » n'a de sens que dans un formulaire de paiement.
    const avecCaisse = peut('caisse.utiliser');
    const choixMode = Boolean(formulaire?.elements?.namedItem?.('mode'));
    const conseil = avecCaisse
      ? `Ouvrez-la dans l'écran Caisse${choixMode ? ', ou choisissez un autre mode' : ''}.`
      : (choixMode ? 'Choisissez un autre mode, ou demandez à un vendeur d\'ouvrir la caisse.' : 'Demandez à un vendeur d\'ouvrir la caisse.');
    const texte = `${erreur.message} ${conseil}`;
    if (!formulaire || !messageFormulaire(formulaire, texte)) {
      toast('La caisse est fermée', {
        type: 'attention',
        texte: avecCaisse ? erreur.message : `${erreur.message} Demandez à un vendeur d'ouvrir la caisse.`,
        action: avecCaisse ? { texte: 'Aller à la caisse', fn: () => { window.location.hash = '#/caisse'; } } : null,
      });
    }
    return;
  }

  // Serveur saturé (429) ou momentanément indisponible (503) : la demande n'a
  // pas été traitée. Le message du serveur dit déjà combien de temps patienter.
  if (erreur.statut === 429 || (erreur.statut === 503 && !operation?.aReessayer)) {
    const texte = texteAttente(erreur);
    if (!formulaire || !messageFormulaire(formulaire, texte, 'attention')) {
      toast(erreur.statut === 429 ? 'Patientez un instant' : 'Service momentanément indisponible', { type: 'attention', texte });
    }
    return;
  }

  let message = erreur.message;
  if (operation?.aReessayer) {
    message = `${erreur.message} Votre demande a peut-être été reçue. Appuyez de nouveau sur le bouton : elle sera renvoyée à l'identique, sans risque de doublon.`;
  }

  if (formulaire) {
    if (erreur.statut === 422 && erreur.erreurs) {
      const erreurs = {};
      for (const [cle, texte] of Object.entries(erreur.erreurs)) erreurs[champs?.[cle] ?? cle] = texte;
      afficherErreurs(formulaire, erreurs, erreur.message);
      return;
    }
    if (messageFormulaire(formulaire, message)) return;
  }

  toast(erreur.horsLigne ? 'Connexion perdue' : 'Action impossible', { type: 'erreur', texte: message });
}
