// Détail d'une commande dans un tiroir latéral : étapes, livres, montants,
// paiements, messages avec le client, note interne, historique. Ouvert par
// le paramètre « commande » de l'adresse, depuis n'importe quel écran.

import { h, remplacer } from '../../librairie/commun/dom.js';
import { icone } from '../../librairie/commun/icones.js';
import {
  prix, prixOuConfirmer, totalOuConfirmer, dateHeure, date, relatif, pluriel, aujourdhui,
} from '../../librairie/commun/format.js';
import { MODE_PAIEMENT, TYPE_PAIEMENT, PAIEMENT_PREVU, CANAL, libelle } from '../../librairie/commun/libelles.js';
import { obtenir, poster, ErreurApi } from '../api.js';
import { peut, poulsMaintenant } from '../etat.js';
import { fermerTiroirs, ouvrirClient, effacerAction } from '../routeur.js';
import { creerTiroir } from '../ui/tiroir.js';
import {
  bouton, pastilleCommande, pastillePaiement, carte, bandeau, squelette, erreurChargement, couvertureMini, pendant, aide, menuPlus,
  montantSigne,
} from '../ui/elements.js';
import {
  champ, caseACocher, segments, rangee, lireChampMontant, erreurChamp, messageFormulaire,
} from '../ui/champs.js';
import { modaleFormulaire, confirmer, ouvrirModale } from '../ui/modale.js';
import { toast, succes } from '../ui/toasts.js';
import { traiterErreur } from '../ui/erreurs.js';
import { imprimer, bonPreparation } from '../ui/impression.js';
import {
  remboursementDu, decalerJour, effetPaiement, minusculeInitiale,
} from '../calculs.js';
import { operationPour, operationsEnSuspens } from '../stockage.js';
import {
  nomComplet, lienCourriel, lienTelephone, nomLibrairie, titreAvecSerie,
} from './partage.js';

const TYPES_COURRIEL = {
  confirmation: 'Confirmation de commande',
  prete: 'Commande prête',
  annulee: 'Annulation',
  paiement: 'Reçu de paiement',
  recu_caisse: 'Reçu de caisse',
  message: 'Message de la librairie',
  rappel_retrait: 'Rappel de retrait',
  equipe_nouvelle: 'Avis à l\'équipe : nouvelle commande',
  equipe_message: 'Avis à l\'équipe : message du client',
  equipe_annulee: 'Avis à l\'équipe : annulée par le client',
  dernier_avis: 'Dernier avis avant annulation',
  equipe_interac: 'Avis à l\'équipe : virement à confirmer',
  equipe_courriel: 'Avis à l\'équipe : courriel reçu',
};
const STATUTS_COURRIEL = {
  en_attente: 'En attente d\'envoi',
  envoye: 'Envoyé',
  echec: 'Échec, nouvel essai prévu',
  abandonne: 'Abandonné après plusieurs essais',
};
const MODES = Object.entries(MODE_PAIEMENT).map(([valeur, texte]) => ({ valeur, texte }));

let tiroir = null;
let idOuvert = null;
let commande = null;
let chargementEnCours = 0;
let brouillonMessage = '';
let brouillonNote = null;
// Action venue d'un lien de courriel, jouée une fois la commande chargée.
let actionEnAttente = null;

const zones = {};
// Fenêtres d'action ouvertes : prévenues quand la commande change sous leurs yeux.
const suivis = new Set();

function creer() {
  tiroir = creerTiroir({ etiquette: 'Détail de la commande', surFermer: () => fermerTiroirs() });
  zones.alerte = h('div', { class: 'g-tiroir-zone' });
  zones.actions = h('div', { class: 'g-tiroir-actions' });
  zones.client = h('div');
  zones.lignes = h('div');
  zones.montants = h('div');
  zones.paiements = h('div');
  zones.messages = h('div');
  zones.note = h('div');
  zones.historique = h('div');
  tiroir.definirCorps(zones.alerte, zones.actions, zones.client, zones.lignes, zones.montants, zones.paiements, zones.messages, zones.note, zones.historique);
}

export const tiroirCommande = {
  synchroniser(id, action = null) {
    if (!id) {
      if (tiroir?.estOuvert) tiroir.fermer();
      idOuvert = null;
      return;
    }
    if (!tiroir) creer();
    if (action) {
      actionEnAttente = action;
      effacerAction();
      if (id === idOuvert && commande) setTimeout(jouerAction, 0);
    }
    if (id !== idOuvert) {
      idOuvert = id;
      commande = null;
      brouillonMessage = '';
      brouillonNote = null;
      montrerChargement();
      charger();
    }
    tiroir.ouvrir();
  },
  surPouls(cles) {
    if (idOuvert && tiroir?.estOuvert && cles.some((c) => ['commandes', 'messages', 'compta', 'stock'].includes(c))) {
      charger({ silencieux: true });
    }
  },
};

function montrerChargement() {
  tiroir.definirTitre(h('h2', {}, 'Commande'));
  tiroir.definirOutils();
  Object.values(zones).forEach((z) => remplacer(z));
  remplacer(zones.alerte, h('div', { class: 'g-carte' }, squelette(4)), h('div', { class: 'g-carte' }, squelette(6)));
}

async function charger({ silencieux = false } = {}) {
  const id = idOuvert;
  const numero = ++chargementEnCours;
  try {
    const reponse = await obtenir('commandes/detail', { id });
    if (numero !== chargementEnCours || id !== idOuvert) return;
    const premiere = !commande;
    const avant = commande;
    commande = reponse.commande;
    if (!premiere && avant && commande.version === avant.version) {
      // Rien n'a bougé dans la commande (le pouls parlait d'une autre) : on ne
      // touche à rien, sauf l'état des courriels, qui change sans nouvelle version.
      if (JSON.stringify(commande.courriels || []) !== JSON.stringify(avant.courriels || [])) dessinerHistorique();
      return;
    }
    dessiner({ garderFocus: !premiere });
    suivis.forEach((verifier) => verifier(commande));
    // L'ouverture marque la commande vue et ses messages lus : compteurs à jour tout de suite.
    if (premiere) {
      poulsMaintenant();
      jouerAction();
    }
  } catch (erreur) {
    if (numero !== chargementEnCours || silencieux) return;
    Object.values(zones).forEach((z) => remplacer(z));
    if (erreur instanceof ErreurApi && erreur.statut === 404) {
      remplacer(zones.alerte, h('div', { class: 'g-carte' }, erreurChargement('Cette commande est introuvable. Le lien est peut-être incomplet.')));
    } else {
      remplacer(zones.alerte, h('div', { class: 'g-carte' }, erreurChargement(erreur.message, () => charger())));
    }
  }
}

/** Remplace la commande par celle renvoyée par une action, puis redessine. */
function appliquer(reponse) {
  if (reponse?.commande && reponse.commande.id === idOuvert) {
    commande = reponse.commande;
    dessiner({ garderFocus: true });
  } else {
    charger({ silencieux: true });
  }
  poulsMaintenant();
}

/* ---------- Dessin ---------- */

/** Repère l'élément qui a le focus (zone, clé ou texte) et les menus ouverts. */
function memoriserFocus() {
  const actif = document.activeElement;
  const zone = Object.keys(zones).find((cle) => zones[cle].contains(actif));
  const menus = [...zones.actions.querySelectorAll('details')].map((d) => d.open);
  if (!zone || !actif) return { menus };
  return {
    menus,
    zone,
    cle: actif.dataset?.cle || null,
    balise: actif.tagName,
    etiquette: actif.getAttribute('aria-label'),
    texte: actif.textContent.trim(),
  };
}

function rendreFocus(memoire) {
  zones.actions.querySelectorAll('details').forEach((d, i) => {
    if (memoire.menus[i]) d.open = true;
  });
  if (!memoire.zone || zones[memoire.zone].contains(document.activeElement)) return;
  const candidats = memoire.cle
    ? zones[memoire.zone].querySelectorAll(`[data-cle="${CSS.escape(memoire.cle)}"]`)
    : [...zones[memoire.zone].querySelectorAll(memoire.balise)].filter((el) => el.getAttribute('aria-label') === memoire.etiquette && el.textContent.trim() === memoire.texte);
  const cible = [...candidats].find((el) => !el.disabled);
  if (cible) cible.focus({ preventScroll: true });
  else if (tiroir.element.contains(document.activeElement) === false && tiroir.estOuvert) tiroir.element.querySelector('h2, button')?.focus({ preventScroll: true });
}

function dessiner({ garderFocus = false } = {}) {
  const memoire = garderFocus ? memoriserFocus() : null;
  const c = commande;
  tiroir.definirTitre(
    h('h2', {}, c.reference),
    h('span', { class: 'g-pastilles' }, pastilleCommande(c.statut, { partiePrete: c.partie_prete }), pastillePaiement(c.statut_paiement, { annulee: c.statut === 'annulee' })),
  );
  tiroir.definirOutils(bouton('', {
    type: 'fantome', icone: 'imprimer', titre: 'Imprimer le bon de préparation', onClick: (e) => imprimerBon(e.currentTarget),
  }));
  dessinerAlerte();
  dessinerActions();
  dessinerClient();
  dessinerLignes();
  dessinerMontants();
  dessinerPaiements();
  dessinerMessages();
  dessinerNote();
  dessinerHistorique();
  if (memoire) rendreFocus(memoire);
}

/**
 * Action demandée par un bouton d'un courriel de l'équipe : la fenêtre
 * s'ouvre déjà remplie, la personne n'a plus qu'à vérifier et confirmer.
 */
function jouerAction() {
  const demande = actionEnAttente;
  actionEnAttente = null;
  if (!demande || !commande) return;
  const c = commande;
  if (demande.action === 'preparer') {
    if (peut('commandes.gerer') && c.actions?.marquer_prete) preparer(false);
    else toast(c.statut === 'prete' ? 'Cette commande est déjà prête' : 'Cette commande ne peut pas être marquée prête maintenant', { type: 'info' });
  } else if (demande.action === 'encaisser') {
    if (peut('paiements.enregistrer') && c.reste_cents > 0 && c.statut !== 'annulee') {
      const montant = Number.parseInt(demande.montant, 10);
      paiement('encaissement', {
        montant: Number.isFinite(montant) && montant > 0 ? Math.min(montant, c.reste_cents) : null,
        mode: Object.hasOwn(MODE_PAIEMENT, demande.mode) ? demande.mode : null,
        reference: demande.reference || null,
      });
    } else {
      toast(c.reste_cents > 0 ? 'Vous ne pouvez pas enregistrer de paiement' : (c.prix_a_confirmer ? 'Le prix de cette commande n\'est pas encore fixé' : 'Cette commande est déjà payée'), { type: 'info' });
    }
  } else if (demande.action === 'repondre') {
    const zoneTexte = zones.messages.querySelector('textarea');
    if (zoneTexte) {
      zoneTexte.scrollIntoView({ block: 'center' });
      zoneTexte.focus();
    }
  }
}

function enAttente() {
  return (commande.lignes || []).reduce((t, l) => t + (l.en_attente || 0), 0);
}

function dessinerAlerte() {
  const c = commande;
  const messages = [];
  const attente = enAttente();
  if (c.statut === 'en_attente_stock') {
    messages.push(bandeau(c.partie_prete
      ? `Une partie est prête et peut être remise. ${pluriel(attente, 'livre attend', 'livres attendent')} encore une réception.`
      : `${pluriel(attente, 'livre attend', 'livres attendent')} une réception. La commande se complétera toute seule à l'arrivée du stock.`, { type: 'info' }));
  }
  if (c.prix_a_confirmer && c.statut !== 'annulee') {
    const sansPrix = (c.lignes || []).filter((l) => l.prix_unitaire_cents === null && l.quantite > (l.quantite_annulee || 0));
    messages.push(bandeau(['Prix à confirmer : ', sansPrix.map((l, i) => [i ? ', ' : '', h('a', { href: `#/catalogue/${l.livre_id}` }, titreAvecSerie(l))]),
      '. Entrez le prix dans la fiche du livre : il se met tout seul dans cette commande, et le client le voit dans son suivi. Ces livres ne peuvent pas être remis avant.'], { type: 'attention' }));
  }
  if (c.statut === 'prete' && !c.prix_a_confirmer && c.reste_cents > 0) {
    messages.push(bandeau(`Il reste ${prix(c.reste_cents)} à payer au moment du retrait.`, { type: 'attention' }));
  }
  if (c.statut === 'remise' && c.reste_cents > 0) {
    messages.push(bandeau(`Les livres sont remis, mais ${prix(c.reste_cents)} restent à payer.`, { type: 'attention' }));
  }
  if (c.paiement_prevu === 'interac' && c.statut_paiement !== 'payee' && c.statut !== 'annulee') {
    messages.push(bandeau('Le client a choisi de payer par virement Interac. Vérifiez le virement, puis enregistrez-le avec « Encaisser ».', { type: 'info' }));
  }
  for (const operation of operationsEnSuspens(`commande-${c.id}:`)) {
    messages.push(bandeau(`${operation.libelle || 'Une opération'} attend la réponse du serveur. La connexion a coupé avant sa confirmation.`, {
      type: 'attention',
      action: bouton('Reprendre', { petit: true, icone: 'actualiser', onClick: () => reprendre(operation) }),
    }));
  }
  remplacer(zones.alerte, messages);
}

/**
 * Une opération restée sans réponse : on la renvoie telle quelle (même clé,
 * même corps), ou on l'abandonne en connaissance de cause.
 */
function reprendre(operation) {
  const zoneMsg = h('div', { 'aria-live': 'polite' });
  const boutonReessayer = bouton('Réessayer', { type: 'primaire', icone: 'actualiser' });
  const modale = ouvrirModale({
    titre: 'Un envoi attend une réponse',
    taille: 'petite',
    corps: [
      operation.libelle ? h('p', { class: 'g-modale-texte g-fort' }, operation.libelle) : null,
      h('p', { class: 'g-modale-texte' }, 'La connexion a coupé avant la réponse du serveur : la demande est peut-être déjà enregistrée.'),
      h('p', { class: 'g-modale-texte' }, 'Appuyez sur « Réessayer » : la même demande est renvoyée, et elle ne sera jamais comptée deux fois.'),
      zoneMsg,
    ],
    pied: [
      bouton('Abandonner', {
        type: 'fantome',
        onClick: async () => {
          const ok = await confirmer({
            titre: 'Abandonner cet envoi ?',
            message: 'S\'il a été reçu, il apparaît déjà dans la commande. Vérifiez les paiements et l\'historique avant de le refaire.',
            ok: 'Abandonner',
            danger: true,
          });
          if (!ok) return;
          operation.terminer();
          modale.fermer();
          if (commande) dessinerAlerte();
        },
      }),
      boutonReessayer,
    ],
    surFermer: () => {
      if (commande) dessinerAlerte();
    },
  });
  boutonReessayer.addEventListener('click', () => pendant(boutonReessayer, async () => {
    remplacer(zoneMsg);
    try {
      const reponse = await operation.poster();
      modale.fermer();
      appliquer(reponse);
      succes('Envoi confirmé', { texte: operation.libelle || null });
    } catch (erreur) {
      if (operation.aReessayer) {
        remplacer(zoneMsg, bandeau(`${erreur.message} Réessayez dans un instant.`, { type: 'erreur' }));
      } else {
        modale.fermer();
        traiterErreur(erreur, { recharger: () => charger() });
        charger({ silencieux: true });
      }
    }
  }));
  boutonReessayer.focus();
}

/** Si une opération de ce genre attend déjà une réponse, on la reprend au lieu d'en créer une autre. */
function operationLibre(cle) {
  const operation = operationPour(cle);
  if (operation.aReessayer) {
    reprendre(operation);
    return null;
  }
  return operation;
}

/**
 * Prévient une fenêtre d'action si la commande change pendant qu'elle est
 * ouverte : la personne vérifie la version à jour au lieu d'agir sur l'ancienne.
 */
function surveillerVersion(modale, version, rouvrir) {
  let signale = false;
  const verifier = (nouvelle) => {
    if (signale || !nouvelle || nouvelle.version === version || modale.element.classList.contains('est-sortant')) return;
    signale = true;
    modale.corps.prepend(bandeau('Cette commande vient de changer. Vérifiez les quantités dans la version à jour.', {
      type: 'attention',
      action: bouton('Voir la version à jour', {
        petit: true,
        onClick: () => {
          modale.fermer();
          rouvrir();
        },
      }),
    }));
  };
  suivis.add(verifier);
  modale.element.addEventListener('close', () => suivis.delete(verifier));
}

function dessinerActions() {
  const c = commande;
  const a = c.actions || {};
  const gerer = peut('commandes.gerer');
  const principales = [];
  const autres = [];

  if (gerer && a.marquer_prete) {
    principales.push(bouton('Marquer prête', { type: 'or', icone: 'coche', onClick: () => preparer(false) }));
  }
  if (gerer && a.remettre) {
    principales.push(bouton('Remettre au client', { type: c.statut === 'prete' ? 'primaire' : 'secondaire', icone: 'cadeau', onClick: remettre }));
  }
  if (peut('paiements.enregistrer') && c.reste_cents > 0 && c.statut !== 'annulee') {
    principales.push(bouton('Encaisser', { type: 'secondaire', icone: 'argent', onClick: () => paiement('encaissement') }));
  }
  if (gerer && a.marquer_prete_partielle) {
    principales.push(bouton('Préparer la partie disponible', { type: 'secondaire', icone: 'coche', onClick: () => preparer(true) }));
  }

  if (peut('paiements.rembourser') && c.paye_cents > 0) autres.push({ texte: 'Rembourser', icone: 'argent', fn: () => paiement('remboursement') });
  if (gerer && a.retour) autres.push({ texte: 'Retour de livres', icone: 'retour', fn: retour });
  if (gerer && c.client?.courriel) {
    autres.push({ texte: 'Renvoyer la confirmation', icone: 'courriel', fn: () => renvoyerCourriel('confirmation') });
    if (c.statut === 'prete' || c.partie_prete) autres.push({ texte: 'Renvoyer « commande prête »', icone: 'courriel', fn: () => renvoyerCourriel('prete') });
  }
  if (gerer && a.annuler) autres.push({ texte: 'Annuler la commande', icone: 'fermer', fn: annuler, danger: true });

  const plus = autres.length ? menuPlus(autres) : null;
  if (!principales.length && !plus) {
    remplacer(zones.actions);
    return;
  }
  remplacer(zones.actions, h('div', { class: 'g-actions-barre' }, principales, plus));
}

function dessinerClient() {
  const c = commande;
  const idClient = c.client?.id ?? null;
  remplacer(zones.client, carte({
    titre: 'Client',
    actions: idClient && peut('clients.voir') ? [bouton('Voir la fiche', { type: 'fantome', petit: true, icone: 'personne', onClick: () => ouvrirClient(idClient) })] : [],
    corps: [
      h('p', { class: 'g-client-nom' }, nomComplet(c.client) || 'Client au comptoir'),
      h('div', { class: 'g-contacts' }, lienCourriel(c.client?.courriel), lienTelephone(c.client?.telephone)),
      h('div', { class: 'g-infos g-infos-commande' },
        info('Reçue', dateHeure(c.cree_le)),
        info('Canal', libelle(CANAL, c.canal)),
        info('Retrait', c.retrait ? [c.retrait.libelle, c.retrait.details ? h('span', { class: 'g-secondaire g-bloc' }, c.retrait.details) : null] : null),
        info('Paiement prévu', libelle(PAIEMENT_PREVU, c.paiement_prevu))),
      c.note_client ? h('div', { class: 'g-note-client' }, h('p', { class: 'g-info-libelle' }, 'Note du client'), h('p', {}, c.note_client)) : null,
    ],
  }));
}

function info(libelleTexte, valeur) {
  return h('div', { class: 'g-info' },
    h('span', { class: 'g-info-libelle' }, libelleTexte),
    h('span', { class: 'g-info-valeur' }, valeur ?? h('span', { class: 'g-manque' }, 'non renseigné')));
}

function dessinerLignes() {
  const lignes = commande.lignes || [];
  remplacer(zones.lignes, carte({
    titre: pluriel(lignes.reduce((t, l) => t + l.quantite, 0), 'livre commandé', 'livres commandés'),
    corps: h('ul', { class: 'g-lignes-commande' }, lignes.map((l) => {
      const morceaux = [];
      if (l.quantite_remise) morceaux.push(h('span', { class: 'g-qte g-qte-remise' }, `${l.quantite_remise} remis`));
      if (l.quantite_allouee ?? l.pretes) morceaux.push(h('span', { class: 'g-qte g-qte-prete' }, `${l.quantite_allouee ?? l.pretes} réservé${(l.quantite_allouee ?? l.pretes) > 1 ? 's' : ''}`));
      if (l.en_attente) morceaux.push(h('span', { class: 'g-qte g-qte-attente' }, `${l.en_attente} en attente`));
      if (l.quantite_annulee) morceaux.push(h('span', { class: 'g-qte g-qte-annulee' }, `${l.quantite_annulee} annulé${l.quantite_annulee > 1 ? 's' : ''}`));
      return h('li', { class: 'g-ligne-commande' },
        couvertureMini(l.couverture, l.titre, { taille: 'moyenne' }),
        h('div', { class: 'g-ligne-commande-textes' },
          h('p', { class: 'g-livre-cellule-titre' }, titreAvecSerie(l)),
          l.auteur ? h('p', { class: 'g-livre-cellule-auteur' }, l.auteur) : null,
          h('div', { class: 'g-qtes' }, morceaux)),
        h('div', { class: 'g-ligne-commande-prix' },
          h('span', { class: 'g-fort g-nombre' }, prixOuConfirmer(l.total_cents, 'À confirmer')),
          h('span', { class: 'g-secondaire g-nombre' }, Number.isFinite(l.prix_unitaire_cents) ? `${l.quantite} x ${prix(l.prix_unitaire_cents)}` : pluriel(l.quantite, 'exemplaire'))));
    })),
  }));
}

function dessinerMontants() {
  const c = commande;
  remplacer(zones.montants, carte({
    titre: 'Montants',
    corps: h('dl', { class: 'g-definitions' },
      h('dt', {}, c.prix_a_confirmer ? 'Prix déjà connus' : 'Sous-total'), h('dd', {}, prix(c.sous_total_cents)),
      c.rabais_cents ? [h('dt', {}, 'Rabais'), h('dd', {}, `- ${prix(c.rabais_cents)}`)] : null,
      h('dt', { class: 'g-total' }, 'Total'), h('dd', { class: 'g-total' }, totalOuConfirmer(c)),
      h('dt', {}, 'Payé'), h('dd', {}, prix(c.paye_cents)),
      h('dt', { class: c.reste_cents > 0 ? 'g-fort' : '' }, 'Reste à payer'),
      h('dd', { class: c.reste_cents > 0 ? 'g-fort g-rouge' : '' }, totalOuConfirmer(c, c.reste_cents))),
  }));
}

function dessinerPaiements() {
  const liste = commande.paiements || [];
  const actions = [];
  if (peut('paiements.enregistrer') && commande.statut !== 'annulee') actions.push(bouton('Ajouter', { type: 'fantome', petit: true, icone: 'plus', onClick: () => paiement('encaissement') }));
  remplacer(zones.paiements, carte({
    titre: 'Paiements',
    actions,
    corps: liste.length
      ? h('ul', { class: 'g-liste' }, liste.map((p) => {
        const annulable = peut('paiements.rembourser') && !p.annule && !p.annulation_de;
        // Effet sur l'argent de la librairie : l'annulation d'un remboursement fait revenir l'argent.
        const effet = effetPaiement(p);
        return h('li', { class: ['g-liste-item', p.annule && 'est-annule'] },
          h('span', { class: ['g-paiement-icone', effet < 0 && 'est-negatif'] }, icone(p.mode === 'carte' ? 'carte' : 'argent', { taille: 18 })),
          h('span', { class: 'g-liste-item-textes' },
            h('span', { class: 'g-liste-item-titre' },
              p.annulation_de
                ? `Annulation d'un ${p.type === 'remboursement' ? 'remboursement' : 'paiement'}`
                : `${libelle(TYPE_PAIEMENT, p.type)}, ${minusculeInitiale(libelle(MODE_PAIEMENT, p.mode))}`,
              p.annule ? h('span', { class: 'g-pastille g-p-gris g-marge-g' }, 'annulé') : null),
            h('span', { class: 'g-liste-item-sous' },
              [date(p.recu_le || p.date), p.reference, p.utilisateur ? `par ${p.utilisateur}` : null].filter(Boolean).join(', ')),
            p.note ? h('span', { class: 'g-liste-item-sous' }, p.note) : null),
          h('span', { class: 'g-liste-item-valeur' }, montantSigne(effet)),
          annulable ? bouton('', {
            type: 'fantome', petit: true, icone: 'corbeille', titre: 'Annuler ce paiement', onClick: () => annulerPaiement(p),
          }) : null);
      }))
      : h('p', { class: 'g-secondaire' }, 'Aucun paiement enregistré.'),
  }));
}

function dessinerMessages() {
  const messages = commande.messages || [];
  const gerer = peut('commandes.gerer');
  const fil = h('div', { class: 'g-fil', role: 'log', 'aria-label': 'Messages avec le client' },
    messages.length
      ? messages.map((m) => h('div', { class: ['g-bulle', m.auteur === 'equipe' ? 'g-bulle-equipe' : 'g-bulle-client'] },
        h('p', { class: 'g-bulle-texte' }, m.texte),
        h('p', { class: 'g-bulle-meta' },
          m.auteur === 'equipe' ? (m.utilisateur || 'La librairie') : (nomComplet(commande.client) || 'Client'),
          ', ',
          h('time', { datetime: m.date, title: dateHeure(m.date) }, relatif(m.date)))))
      : h('p', { class: 'g-secondaire' }, 'Aucun message pour cette commande.'));

  let formulaire = null;
  if (gerer && commande.statut !== 'annulee') {
    const zone = champ({
      libelle: 'Écrire au client', nom: 'texte', type: 'textarea', rangees: 3, requis: true, longueurMax: 2000, valeur: brouillonMessage,
      placeholder: 'Bonjour, votre livre est arrivé...',
    });
    const boutonEnvoyer = bouton('Envoyer', { type: 'primaire', soumettre: true, icone: 'courriel' });
    formulaire = h('form', { class: 'g-form g-form-message-client', novalidate: true },
      zone,
      h('div', { class: 'g-form-bas' },
        commande.client?.courriel ? caseACocher({ libelle: 'Prévenir le client par courriel', nom: 'notifier', coche: true }) : h('p', { class: 'g-secondaire' }, 'Pas de courriel : le client verra le message dans son suivi.'),
        boutonEnvoyer));
    const textarea = formulaire.elements.texte;
    textarea.addEventListener('input', () => { brouillonMessage = textarea.value; });
    formulaire.addEventListener('submit', async (evenement) => {
      evenement.preventDefault();
      const texte = textarea.value.trim();
      if (!texte) {
        erreurChamp(formulaire, 'texte', 'Écrivez votre message.');
        textarea.focus();
        return;
      }
      await pendant(boutonEnvoyer, async () => {
        try {
          const reponse = await poster('commandes/message', { id: commande.id, texte, notifier: formulaire.elements.notifier?.checked ?? false });
          brouillonMessage = '';
          appliquer(reponse);
          succes('Message envoyé');
        } catch (erreur) {
          traiterErreur(erreur, { formulaire, recharger: () => charger() });
        }
      });
    });
  }

  // On garde le focus et la saisie si la personne est en train d'écrire pendant une mise à jour.
  const actif = zones.messages.querySelector('textarea');
  const ecrit = actif && document.activeElement === actif;
  if (ecrit) {
    const ancienFil = zones.messages.querySelector('.g-fil');
    ancienFil?.replaceWith(fil);
  } else {
    remplacer(zones.messages, carte({ titre: 'Messages', classe: 'g-carte-messages', corps: [fil, formulaire] }));
  }
  fil.scrollTop = fil.scrollHeight;
}

function dessinerNote() {
  if (!peut('commandes.gerer')) {
    remplacer(zones.note, commande.note_interne ? carte({ titre: 'Note interne', corps: h('p', { class: 'g-pre' }, commande.note_interne) }) : null);
    return;
  }
  const actif = zones.note.querySelector('textarea');
  if (actif && (document.activeElement === actif || brouillonNote !== null)) return;

  const zone = champ({
    nom: 'note_interne', type: 'textarea', rangees: 3, longueurMax: 2000, valeur: commande.note_interne || '',
    placeholder: 'Visible seulement par l\'équipe', attrs: { 'aria-label': 'Note interne' },
  });
  const boutonOk = bouton('Enregistrer la note', { type: 'secondaire', petit: true, soumettre: true, desactive: true });
  const formulaire = h('form', { class: 'g-form', novalidate: true }, zone, h('div', { class: 'g-form-bas g-form-bas-droite' }, boutonOk));
  const textarea = formulaire.elements.note_interne;
  textarea.addEventListener('input', () => {
    brouillonNote = textarea.value;
    boutonOk.disabled = textarea.value === (commande.note_interne || '');
  });
  formulaire.addEventListener('submit', async (evenement) => {
    evenement.preventDefault();
    await pendant(boutonOk, async () => {
      try {
        await poster('commandes/note', { id: commande.id, note_interne: textarea.value.trim() });
        commande.note_interne = textarea.value.trim();
        brouillonNote = null;
        boutonOk.disabled = true;
        succes('Note enregistrée');
      } catch (erreur) {
        traiterErreur(erreur);
      }
    });
    boutonOk.disabled = brouillonNote === null;
  });
  remplacer(zones.note, carte({ titre: 'Note interne', aide: 'Pour l\'équipe seulement. Le client ne la voit jamais.', corps: formulaire }));
}

function dessinerHistorique() {
  const historique = commande.historique || [];
  const courriels = commande.courriels || [];
  remplacer(zones.historique, carte({
    titre: 'Historique',
    corps: [
      historique.length
        ? h('ol', { class: 'g-chronologie' }, [...historique].reverse().map((e) => h('li', {},
          h('p', { class: 'g-chronologie-texte' }, e.texte),
          h('p', { class: 'g-chronologie-meta' }, [dateHeure(e.date), e.utilisateur].filter(Boolean).join(', ')))))
        : h('p', { class: 'g-secondaire' }, 'Rien à signaler pour le moment.'),
      courriels.length
        ? h('div', { class: 'g-courriels' },
          h('p', { class: 'g-info-libelle' }, 'Courriels envoyés'),
          h('ul', { class: 'g-liste' }, courriels.map((m) => h('li', { class: 'g-liste-item' },
            icone('courriel', { taille: 16 }),
            h('span', { class: 'g-liste-item-textes' },
              h('span', {}, TYPES_COURRIEL[m.type] ?? m.type),
              h('span', { class: 'g-liste-item-sous' }, [STATUTS_COURRIEL[m.statut] ?? m.statut, m.envoye_le ? dateHeure(m.envoye_le) : null].filter(Boolean).join(', ')))))))
        : null,
    ],
  }));
}

/* ---------- Actions ---------- */

async function imprimerBon(boutonEl) {
  await pendant(boutonEl, async () => {
    imprimer(bonPreparation(commande, await nomLibrairie()));
  });
}

function preparer(partielle) {
  const c = commande;
  // Version vue à l'ouverture : si la commande change entre-temps, le serveur refuse (409) au lieu d'agir sur autre chose.
  const { version } = c;
  const avecCourriel = Boolean(c.client?.courriel);
  const modale = modaleFormulaire({
    titre: partielle ? 'Préparer la partie disponible' : 'Marquer la commande prête',
    sousTitre: c.reference,
    ok: 'Marquer prête',
    champs: [
      h('p', {}, partielle
        ? 'Les livres déjà réservés sont prêts à remettre. Les autres resteront en attente, et le client en sera informé.'
        : 'Les livres sont rassemblés et attendent le client à la table de la librairie.'),
      avecCourriel
        ? caseACocher({ libelle: `Prévenir ${c.client.prenom || 'le client'} par courriel`, nom: 'notifier', coche: true })
        : aide('Pas d\'adresse courriel : pensez à prévenir le client par téléphone.'),
    ],
    soumettre: async (formulaire) => {
      const reponse = await poster('commandes/preparer', {
        id: c.id, version, partielle, notifier: formulaire.elements.notifier?.checked ?? false,
      });
      appliquer(reponse);
      succes(partielle ? 'Partie disponible marquée prête' : 'Commande marquée prête');
    },
    contexte: { recharger: () => charger() },
  });
  surveillerVersion(modale, version, () => preparer(partielle));
}

function remettre() {
  const c = commande;
  const { version } = c;
  const lignes = (c.lignes || []).filter((l) => (l.quantite_allouee ?? l.pretes ?? 0) > 0);
  const entrees = new Map();
  const champs = lignes.map((l) => {
    const max = l.quantite_allouee ?? l.pretes;
    const bloc = champ({
      libelle: titreAvecSerie(l), nom: `ligne_${l.id}`, type: 'number', valeur: max, min: 0, max, inputmode: 'numeric', classe: 'g-champ-quantite',
      aide: `${max} réservé${max > 1 ? 's' : ''}`,
    });
    entrees.set(l.id, { entree: bloc.querySelector('input'), max });
    return bloc;
  });

  let modale = null;
  modale = modaleFormulaire({
    titre: 'Remettre les livres',
    sousTitre: `${c.reference}, ${nomComplet(c.client)}`,
    ok: 'Confirmer la remise',
    champs: [
      !c.prix_a_confirmer && c.reste_cents > 0
        ? bandeau(`Il reste ${prix(c.reste_cents)} à payer. Encaissez d'abord si le client paie maintenant.`, {
          type: 'attention',
          action: peut('paiements.enregistrer') ? bouton('Encaisser', {
            petit: true,
            onClick: () => {
              modale?.fermer();
              paiement('encaissement');
            },
          }) : null,
        })
        : null,
      h('p', {}, 'Indiquez combien d\'exemplaires de chaque livre vous donnez maintenant.'),
      h('div', { class: 'g-quantites' }, champs),
    ],
    soumettre: async (formulaire) => {
      const choix = [];
      for (const [ligneId, { entree, max }] of entrees) {
        const n = Number.parseInt(entree.value, 10);
        if (!Number.isFinite(n) || n < 0 || n > max) {
          erreurChamp(formulaire, entree.name, `Entre 0 et ${max}.`);
          entree.focus();
          return false;
        }
        if (n > 0) choix.push({ ligne_id: ligneId, quantite: n });
      }
      if (!choix.length) {
        messageFormulaire(formulaire, 'Aucun livre à remettre : indiquez au moins un exemplaire.');
        return false;
      }
      // Toujours les quantités vues et confirmées, jamais « tout ce qui est réservé » par défaut.
      const reponse = await poster('commandes/remettre', { id: c.id, version, lignes: choix });
      appliquer(reponse);
      succes('Remise enregistrée');
      return true;
    },
    contexte: { recharger: () => charger() },
  });
  surveillerVersion(modale, version, remettre);
}

function paiement(type, preremplir = {}) {
  const c = commande;
  const rembourser = type === 'remboursement';
  const operation = operationLibre(`commande-${c.id}:paiement-${type}`);
  if (!operation) return null;
  const aujourd = aujourdhui();
  let modeChoisi = preremplir.mode || (rembourser ? (dernierMode() || 'comptant') : (c.paiement_prevu === 'interac' ? 'interac' : 'comptant'));
  const bandeauComptant = bandeau('Le comptant est rattaché à la caisse ouverte. Si elle est fermée, ouvrez-la d\'abord dans l\'écran Caisse.', { type: 'info' });
  bandeauComptant.hidden = modeChoisi !== 'comptant';

  const modale = modaleFormulaire({
    titre: rembourser ? 'Rembourser le client' : 'Encaisser un paiement',
    sousTitre: `${c.reference}, ${rembourser ? `payé jusqu'ici : ${prix(c.paye_cents)}` : `reste à payer : ${prix(c.reste_cents)}`}`,
    ok: rembourser ? 'Enregistrer le remboursement' : 'Enregistrer le paiement',
    champs: [
      segments({
        libelle: 'Mode', nom: 'mode', options: MODES, valeur: modeChoisi,
        surChange: (v) => {
          modeChoisi = v;
          bandeauComptant.hidden = v !== 'comptant';
        },
      }),
      bandeauComptant,
      rangee(
        champ({
          libelle: 'Montant', nom: 'montant', type: 'montant', requis: true, valeur: rembourser ? null : (preremplir.montant ?? c.reste_cents),
          aide: rembourser ? `Au plus ${prix(c.paye_cents)}.` : null,
        }),
        champ({
          libelle: rembourser ? 'Date du remboursement' : 'Date de réception', nom: 'recu_le', type: 'date', requis: true, valeur: aujourd, max: aujourd, min: decalerJour(aujourd, -365),
        }),
      ),
      champ({
        libelle: 'Référence', nom: 'reference', longueurMax: 100, placeholder: 'Numéro de virement, de chèque...', valeur: preremplir.reference || null,
      }),
      champ({ libelle: 'Note', nom: 'note', longueurMax: 500 }),
      !rembourser && c.client?.courriel ? caseACocher({ libelle: 'Envoyer un reçu au client par courriel', nom: 'recu_courriel', coche: true }) : null,
    ],
    soumettre: async (formulaire) => {
      const montant = lireChampMontant(formulaire.elements.montant);
      if (!montant || montant <= 0) {
        erreurChamp(formulaire, 'montant', 'Entrez un montant plus grand que zéro.');
        formulaire.elements.montant.focus();
        return false;
      }
      if (rembourser && montant > c.paye_cents) {
        erreurChamp(formulaire, 'montant', `Le remboursement ne peut pas dépasser ce qui a été payé (${prix(c.paye_cents)}).`);
        return false;
      }
      if (!rembourser && montant > c.reste_cents) {
        erreurChamp(formulaire, 'montant', `Le paiement ne peut pas dépasser le reste à payer (${prix(c.reste_cents)}).`);
        formulaire.elements.montant.focus();
        return false;
      }
      operation.libelle = `${rembourser ? 'Remboursement' : 'Encaissement'} de ${prix(montant)} (${minusculeInitiale(libelle(MODE_PAIEMENT, modeChoisi))}) pour ${c.reference}`;
      verrouiller(formulaire, true);
      try {
        const reponse = await operation.poster('commandes/paiement', {
          commande_id: c.id,
          type,
          mode: modeChoisi,
          montant_cents: montant,
          recu_le: formulaire.elements.recu_le.value || aujourd,
          reference: formulaire.elements.reference.value.trim() || null,
          note: formulaire.elements.note.value.trim() || null,
          recu_courriel: formulaire.elements.recu_courriel?.checked ?? false,
        });
        appliquer(reponse);
        succes(rembourser ? 'Remboursement enregistré' : 'Paiement enregistré', { texte: prix(montant) });
        return true;
      } catch (erreur) {
        verrouiller(formulaire, operation.aReessayer);
        traiterErreur(erreur, { formulaire, operation, champs: { montant_cents: 'montant' } });
        return false;
      }
    },
    surFermer: () => quandFermee(c.id),
  });
  surveillerVersion(modale, c.version, () => paiement(type, preremplir));
  return modale;
}

/** Après une fenêtre d'argent : si l'envoi attend encore une réponse, le bandeau du tiroir le rappelle. */
function quandFermee(id) {
  if (commande?.id === id) dessinerAlerte();
}

/** Fige le formulaire pendant qu'une opération d'argent attend un nouvel essai. */
function verrouiller(formulaire, fige) {
  for (const el of formulaire.elements) {
    if (el.tagName !== 'BUTTON') el.disabled = fige;
  }
}

function dernierMode() {
  const encaissements = (commande.paiements || []).filter((p) => p.type === 'encaissement' && !p.annule);
  return encaissements.length ? encaissements[encaissements.length - 1].mode : null;
}

function annulerPaiement(p) {
  const operation = operationLibre(`commande-${commande.id}:annuler-paiement-${p.id}`);
  if (!operation) return;
  const id = commande.id;
  modaleFormulaire({
    titre: 'Annuler ce paiement',
    sousTitre: `${libelle(MODE_PAIEMENT, p.mode)}, ${prix(p.montant_cents)}, ${date(p.recu_le)}`,
    ok: 'Annuler le paiement',
    danger: true,
    champs: [
      aide('Rien n\'est effacé : une écriture inverse est ajoutée aujourd\'hui avec votre motif, et tout reste visible dans la comptabilité.'),
      champ({ libelle: 'Motif', nom: 'motif', type: 'textarea', rangees: 2, requis: true, longueurMax: 500, placeholder: 'Erreur de saisie, montant en double...' }),
    ],
    soumettre: async (formulaire) => {
      const motif = formulaire.elements.motif.value.trim();
      if (!motif) {
        erreurChamp(formulaire, 'motif', 'Le motif est obligatoire.');
        return false;
      }
      operation.libelle = `Annulation d'un paiement de ${prix(p.montant_cents)}`;
      try {
        verrouiller(formulaire, true);
        const reponse = await operation.poster('commandes/paiement/annuler', { paiement_id: p.id, motif });
        appliquer(reponse);
        succes('Paiement annulé');
        return true;
      } catch (erreur) {
        verrouiller(formulaire, operation.aReessayer);
        traiterErreur(erreur, { formulaire, operation });
        return false;
      }
    },
    surFermer: () => quandFermee(id),
  });
}

function annuler() {
  const c = commande;
  const { version } = c;
  const du = remboursementDu(c);
  const operation = operationLibre(`commande-${c.id}:annuler`);
  if (!operation) return;
  const peutRembourser = peut('commandes.annuler_payee');
  let modeChoisi = dernierMode() || 'comptant';

  const champsRemboursement = du === null ? [
    h('hr', { class: 'g-separateur' }),
    bandeau('Le montant à rembourser est à confirmer : la commande affichée n\'est pas à jour. Fermez puis rouvrez la commande avant de l\'annuler.', { type: 'attention' }),
  ] : du > 0 ? [
    h('hr', { class: 'g-separateur' }),
    h('p', { class: 'g-groupe-titre' }, `Remboursement à faire : ${prix(du)}`),
    aide('C\'est ce que le client a payé, moins les livres qu\'il a déjà reçus et qu\'il garde.'),
    peutRembourser
      ? [
        segments({ libelle: 'Rembourser par', nom: 'mode', options: MODES, valeur: modeChoisi, surChange: (v) => { modeChoisi = v; } }),
        champ({ libelle: 'Référence du remboursement', nom: 'reference', longueurMax: 100 }),
      ]
      : bandeau('Cette commande a déjà été payée. Seul un gestionnaire ou un administrateur peut l\'annuler, avec le remboursement.', { type: 'attention' }),
  ] : [];

  const modale = modaleFormulaire({
    titre: 'Annuler la commande',
    sousTitre: `${c.reference}, ${nomComplet(c.client)}`,
    ok: 'Annuler la commande',
    danger: true,
    champs: [
      h('p', {}, 'Tout ce qui n\'a pas encore été remis sera annulé. Les livres réservés retournent dans le stock et servent les commandes en attente.'),
      champ({ libelle: 'Motif', nom: 'motif', type: 'textarea', rangees: 2, requis: true, longueurMax: 500, placeholder: 'Demande du client, commande en double...' }),
      c.client?.courriel ? caseACocher({ libelle: 'Prévenir le client par courriel', nom: 'notifier', coche: true }) : null,
      champsRemboursement,
    ],
    soumettre: async (formulaire) => {
      const motif = formulaire.elements.motif.value.trim();
      if (!motif) {
        erreurChamp(formulaire, 'motif', 'Le motif est obligatoire.');
        formulaire.elements.motif.focus();
        return false;
      }
      if (du === null || (du > 0 && !peutRembourser)) return false;
      const corps = { id: c.id, version, motif, notifier: formulaire.elements.notifier?.checked ?? false };
      if (du > 0) {
        corps.remboursement = { mode: modeChoisi, montant_cents: du, reference: formulaire.elements.reference?.value.trim() || null };
      }
      operation.libelle = `Annulation de la commande ${c.reference}${du > 0 ? `, avec un remboursement de ${prix(du)}` : ''}`;
      try {
        verrouiller(formulaire, true);
        const reponse = await operation.poster('commandes/annuler', corps);
        appliquer(reponse);
        toast('Commande annulée', { type: 'succes', texte: du > 0 ? `Remboursement de ${prix(du)} enregistré.` : null });
        return true;
      } catch (erreur) {
        verrouiller(formulaire, operation.aReessayer);
        traiterErreur(erreur, { formulaire, operation, recharger: () => { modale.fermer(); charger(); } });
        return false;
      }
    },
    surFermer: () => quandFermee(c.id),
  });
  if (du === null || (du > 0 && !peutRembourser)) modale.boutonOk.disabled = true;
  surveillerVersion(modale, version, annuler);
}

function retour() {
  const c = commande;
  const { version } = c;
  const lignes = (c.lignes || []).filter((l) => (l.quantite_remise || 0) > 0);
  const operation = operationLibre(`commande-${c.id}:retour`);
  if (!operation) return;
  const peutRembourser = peut('paiements.rembourser');
  const entrees = new Map();
  let modeChoisi = dernierMode() || 'comptant';

  const champMontantRemb = champ({ libelle: 'Montant à rembourser', nom: 'montant', type: 'montant', aide: `Au plus ${prix(c.paye_cents)}.` });
  const majMontant = () => {
    const brut = [...entrees.values()].reduce((t, { entree, ligne }) => t + (Number.parseInt(entree.value, 10) || 0) * ligne.prix_unitaire_cents, 0);
    const proportion = c.sous_total_cents > 0 ? c.total_cents / c.sous_total_cents : 1;
    const propose = Math.min(c.paye_cents, Math.round(brut * proportion));
    const entreeMontant = champMontantRemb.querySelector('input');
    if (!entreeMontant.dataset.touche) entreeMontant.value = propose ? (propose / 100).toFixed(2).replace('.', ',') : '';
  };
  champMontantRemb.querySelector('input').addEventListener('input', (e) => { e.target.dataset.touche = 'oui'; });

  const champsLignes = lignes.map((l) => {
    const bloc = champ({
      libelle: titreAvecSerie(l), nom: `ligne_${l.id}`, type: 'number', valeur: 0, min: 0, max: l.quantite_remise, inputmode: 'numeric', classe: 'g-champ-quantite',
      aide: `${l.quantite_remise} remis`,
    });
    const entree = bloc.querySelector('input');
    entree.addEventListener('input', majMontant);
    entrees.set(l.id, { entree, ligne: l });
    return bloc;
  });

  const blocRemboursement = h('div', { class: 'g-form', hidden: true },
    segments({ libelle: 'Rembourser par', nom: 'mode', options: MODES, valeur: modeChoisi, surChange: (v) => { modeChoisi = v; } }),
    champMontantRemb);

  const modale = modaleFormulaire({
    titre: 'Retour de livres',
    sousTitre: c.reference,
    ok: 'Enregistrer le retour',
    champs: [
      h('p', {}, 'Combien d\'exemplaires le client rapporte-t-il ?'),
      h('div', { class: 'g-quantites' }, champsLignes),
      caseACocher({ libelle: 'Remettre ces livres en stock', nom: 'remettre_en_stock', coche: true, aide: 'Décochez si le livre est abîmé et ne peut pas être revendu.' }),
      peutRembourser && c.paye_cents > 0
        ? caseACocher({
          libelle: 'Rembourser le client',
          nom: 'rembourser',
          coche: false,
          attrs: { onChange: (e) => { blocRemboursement.hidden = !e.target.checked; majMontant(); } },
        })
        : null,
      blocRemboursement,
    ],
    soumettre: async (formulaire) => {
      const choix = [];
      for (const [ligneId, { entree, ligne }] of entrees) {
        const n = Number.parseInt(entree.value, 10) || 0;
        if (n < 0 || n > ligne.quantite_remise) {
          erreurChamp(formulaire, entree.name, `Entre 0 et ${ligne.quantite_remise}.`);
          return false;
        }
        if (n > 0) choix.push({ ligne_id: ligneId, quantite: n });
      }
      if (!choix.length) {
        messageFormulaire(formulaire, 'Indiquez au moins un exemplaire rapporté.');
        return false;
      }
      const corps = { id: c.id, version, lignes: choix, remettre_en_stock: formulaire.elements.remettre_en_stock.checked };
      if (formulaire.elements.rembourser?.checked) {
        const montant = lireChampMontant(formulaire.elements.montant);
        if (!montant || montant <= 0 || montant > c.paye_cents) {
          erreurChamp(formulaire, 'montant', `Entre 0,01 $ et ${prix(c.paye_cents)}.`);
          return false;
        }
        corps.remboursement = { mode: modeChoisi, montant_cents: montant };
      }
      operation.libelle = `Retour de ${pluriel(choix.reduce((t, l) => t + l.quantite, 0), 'livre')} pour ${c.reference}${corps.remboursement ? `, avec un remboursement de ${prix(corps.remboursement.montant_cents)}` : ''}`;
      try {
        verrouiller(formulaire, true);
        const reponse = await operation.poster('commandes/retour', corps);
        appliquer(reponse);
        succes('Retour enregistré');
        return true;
      } catch (erreur) {
        verrouiller(formulaire, operation.aReessayer);
        traiterErreur(erreur, { formulaire, operation, recharger: () => charger() });
        return false;
      }
    },
    surFermer: () => quandFermee(c.id),
  });
  surveillerVersion(modale, version, retour);
}

async function renvoyerCourriel(type) {
  const ok = await confirmer({
    titre: type === 'prete' ? 'Renvoyer « commande prête »' : 'Renvoyer la confirmation',
    message: `Un courriel sera envoyé à ${commande.client.courriel}, avec un lien de suivi à jour.`,
    ok: 'Envoyer',
  });
  if (!ok) return;
  try {
    await poster('commandes/courriel', { id: commande.id, type });
    succes('Courriel en route');
    charger({ silencieux: true });
  } catch (erreur) {
    traiterErreur(erreur);
  }
}
