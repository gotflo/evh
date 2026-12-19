// Détail d'une commande, tel que la personne le voit : étapes, livres, paiement,
// retrait, messages, et reçu imprimable. Partagé par le suivi (lien du courriel)
// et par « Mes commandes ».

import { h, remplacer, vider } from './commun/dom.js';
import { icone } from './commun/icones.js';
import { prix, prixOuConfirmer, totalOuConfirmer, date, dateCourte, dateHeure, heure, pluriel } from './commun/format.js';
import { STATUT_COMMANDE, STATUT_PAIEMENT, MODE_PAIEMENT, PAIEMENT_PREVU, libelle } from './commun/libelles.js';
import { couverture } from './couverture.js';
import { lienLivre } from './livre-infos.js';
import { creerFil } from './messages.js';
import { site } from '../../data/site.js';

/** Coordonnées de l'église pour l'en-tête du reçu, tirées des données communes du site. */
function coordonneesEglise() {
  const chiffres = String(site.telephone ?? '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  const telephone = chiffres.length === 10
    ? `(${chiffres.slice(0, 3)}) ${chiffres.slice(3, 6)}-${chiffres.slice(6)}`
    : String(site.telephone ?? '');
  const a = site.address ?? {};
  return {
    nom: site.name,
    adresse: `${a.streetAddress}, ${a.addressLocality} (Québec) ${a.postalCode}`,
    contact: [site.email, telephone].filter(Boolean).join(', '),
  };
}

export function pastilleStatut(statut) {
  return h('span', { class: ['lib-statut', `lib-statut--${statut}`], text: libelle(STATUT_COMMANDE, statut) });
}

export function pastillePaiement(statut) {
  return h('span', { class: ['lib-statut-paiement', `lib-statut-paiement--${statut}`], text: libelle(STATUT_PAIEMENT, statut) });
}

/** Phrase qui dit simplement où en est la commande et ce qui va suivre. */
export function phraseStatut(commande) {
  const lieu = commande.retrait?.libelle ? ` ${commande.retrait.libelle}.` : '';
  const dejaRemis = (commande.lignes ?? []).some((l) => l.quantite_remise > 0);
  switch (commande.statut) {
    case 'recue':
      return 'Nous avons bien reçu votre commande. Nous la préparons et nous vous écrirons dès qu\'elle sera prête.';
    case 'en_attente_stock':
      if (commande.partie_prete) {
        return `Une partie de votre commande est prête : vous pouvez déjà la récupérer.${lieu ? ` Retrait :${lieu}` : ''} Le reste vous attendra à son arrivée.`;
      }
      return dejaRemis
        ? 'Vous avez déjà reçu une partie de vos livres. Le reste n\'est pas encore arrivé : nous vous écrirons dès que tout sera là.'
        : 'Un livre de votre commande n\'est pas encore arrivé. Nous vous écrirons dès que tout sera là.';
    case 'prete':
      return dejaRemis
        ? `Le reste de votre commande est prêt, il vous attend.${lieu ? ` Retrait :${lieu}` : ''}`
        : `Votre commande est prête, elle vous attend.${lieu ? ` Retrait :${lieu}` : ''}`;
    case 'remise':
      return 'Vos livres vous ont été remis. Bonne lecture.';
    case 'annulee':
      return 'Cette commande a été annulée.';
    default:
      return '';
  }
}

function etapes(commande) {
  const liste = commande.etapes ?? [];
  // Étape atteinte la plus avancée, même « en partie » (une partie prête ou remise).
  const derniere = liste.reduce((index, etape, i) => (etape.fait || etape.partiel ? i : index), -1);
  return h('ol', { class: 'lib-etapes' }, liste.map((etape, i) => {
    const etat = etape.cle === 'annulee' ? 'annulee'
      : etape.fait ? (i === derniere ? 'courante' : 'faite')
        : etape.partiel ? 'partielle' : 'avenir';
    return h('li', { class: ['lib-etape', `lib-etape--${etat}`], 'aria-current': i === derniere && etape.cle !== 'annulee' ? 'step' : null },
      h('span', { class: 'lib-etape-marque', 'aria-hidden': 'true' },
        etape.fait || etape.partiel ? icone(etape.cle === 'annulee' ? 'fermer' : 'coche', { taille: 14 }) : null),
      h('span', { class: 'lib-etape-texte' },
        h('span', { class: 'lib-etape-nom', text: etape.libelle }),
        etape.date
          ? h('time', { class: 'lib-etape-date', datetime: etape.date, text: `${dateCourte(etape.date)}, ${heure(etape.date)}` })
          : h('span', { class: 'lib-etape-date', text: etape.fait || etape.partiel ? '' : 'À venir' })));
  }));
}

/** Ce qui s'est passé, du plus récent au plus ancien (paiement, livre arrivé, remis...). */
function nouvelles(commande) {
  const liste = commande.historique ?? [];
  // Une seule nouvelle (« Commande reçue ») : les étapes la disent déjà.
  if (liste.length < 2) return null;
  return h('section', { class: 'lib-cmd-nouvelles', 'aria-labelledby': 'lib-cmd-nouvelles-titre' },
    h('h3', { class: 'lib-cmd-nouvelles-titre', id: 'lib-cmd-nouvelles-titre', text: 'Les nouvelles de votre commande' }),
    h('ol', { class: 'lib-cmd-nouvelles-liste' }, liste.map((n) => h('li', { class: 'lib-cmd-nouvelle' },
      n.date ? h('time', { class: 'lib-cmd-nouvelle-date', datetime: n.date, text: `${dateCourte(n.date)}, ${heure(n.date)}` }) : null,
      h('span', { class: 'lib-cmd-nouvelle-texte', text: n.texte })))));
}

/** État d'une ligne en mots : remis, prêt ou réservé, en attente, annulé. */
function etatLigne(ligne, commande) {
  const morceaux = [];
  if (ligne.quantite_annulee >= ligne.quantite) return 'Annulé';
  if (ligne.quantite_remise > 0) morceaux.push(`${ligne.quantite_remise} remis`);
  if (ligne.pretes > 0 && commande.statut !== 'remise') {
    const pret = commande.statut === 'prete' || commande.partie_prete;
    morceaux.push(pret ? `${ligne.pretes} prêt${ligne.pretes > 1 ? 's' : ''}` : `${ligne.pretes} réservé${ligne.pretes > 1 ? 's' : ''}`);
  }
  if (ligne.en_attente > 0) morceaux.push(`${ligne.en_attente} en attente du livre`);
  if (ligne.quantite_annulee > 0) morceaux.push(`${ligne.quantite_annulee} annulé${ligne.quantite_annulee > 1 ? 's' : ''}`);
  return morceaux.join(', ');
}

function lignes(commande) {
  return h('ul', { class: 'lib-cmd-lignes' }, (commande.lignes ?? []).map((ligne) => {
    const lien = ligne.slug ? lienLivre(ligne.slug) : null;
    const annulee = ligne.quantite_annulee >= ligne.quantite;
    return h('li', { class: ['lib-cmd-ligne', annulee && 'est-annulee'] },
      h('div', { class: 'lib-cmd-ligne-couv', 'aria-hidden': 'true' },
        couverture({ id: ligne.livre_id, titre: ligne.titre, auteur: ligne.auteur, couverture: ligne.couverture }, { sizes: '64px' })),
      h('div', { class: 'lib-cmd-ligne-texte' },
        lien ? h('a', { class: 'lib-cmd-ligne-titre', href: lien, text: ligne.titre }) : h('p', { class: 'lib-cmd-ligne-titre', text: ligne.titre }),
        ligne.collection ? h('p', { class: 'lib-cmd-ligne-auteur', text: ligne.tome ? `${ligne.collection}, tome ${ligne.tome}` : ligne.collection }) : null,
        ligne.auteur ? h('p', { class: 'lib-cmd-ligne-auteur', text: ligne.auteur }) : null,
        h('p', { class: 'lib-cmd-ligne-etat', text: etatLigne(ligne, commande) })),
      h('div', { class: 'lib-cmd-ligne-prix' },
        Number.isInteger(ligne.prix_unitaire_cents)
          ? [
            h('span', { class: 'lib-cmd-ligne-qte', text: `${ligne.quantite} x ${prix(ligne.prix_unitaire_cents)}` }),
            h('strong', { text: prix(ligne.total_cents) }),
          ]
          : h('span', { class: 'lib-cmd-ligne-qte', text: `${ligne.quantite > 1 ? `${ligne.quantite} exemplaires, p` : 'P'}rix à confirmer` })));
  }));
}

function totaux(commande) {
  const sansPrix = Boolean(commande.prix_a_confirmer);
  const rangs = sansPrix
    ? (commande.sous_total_cents > 0 ? [['Prix déjà connus', commande.sous_total_cents]] : [])
    : [['Sous-total', commande.sous_total_cents]];
  if (commande.rabais_cents > 0) rangs.push(['Rabais', -commande.rabais_cents]);
  return h('dl', { class: 'lib-cmd-totaux' },
    rangs.map(([nom, montant]) => h('div', { class: 'lib-totaux-ligne' }, h('dt', { text: nom }), h('dd', { text: prix(montant) }))),
    h('div', { class: 'lib-totaux-ligne lib-totaux-ligne--total' }, h('dt', { text: 'Total' }), h('dd', { text: totalOuConfirmer(commande) })),
    commande.paye_cents
      ? h('div', { class: 'lib-totaux-ligne' }, h('dt', { text: 'Déjà payé' }), h('dd', { text: prix(commande.paye_cents) }))
      : null,
    commande.statut !== 'annulee' && !sansPrix && commande.reste_cents > 0
      ? h('div', { class: 'lib-totaux-ligne lib-totaux-ligne--reste' }, h('dt', { text: 'Reste à payer' }), h('dd', { text: prix(commande.reste_cents) }))
      : null);
}

function paiements(commande) {
  const liste = commande.paiements ?? [];
  if (!liste.length) return null;
  return h('ul', { class: 'lib-cmd-paiements', 'aria-label': 'Paiements reçus' }, liste.map((p) => h('li', {},
    h('span', { text: `${p.type === 'remboursement' ? 'Remboursement' : libelle(MODE_PAIEMENT, p.mode)}, ${date(p.date)}` }),
    h('strong', { text: prix(p.type === 'remboursement' ? -Math.abs(p.montant_cents) : p.montant_cents) }))));
}

function copiable(texte, etiquette, role) {
  const bouton = h('button', { type: 'button', class: 'lib-copier', 'aria-label': `Copier ${etiquette}`, dataset: { role } }, icone('copier', { taille: 16 }));
  bouton.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(texte);
      bouton.classList.add('est-copie');
      bouton.setAttribute('aria-label', `${etiquette} copié`);
      setTimeout(() => {
        bouton.classList.remove('est-copie');
        bouton.setAttribute('aria-label', `Copier ${etiquette}`);
      }, 1800);
    } catch {
      // Copie refusée par le navigateur : le texte reste sélectionnable.
    }
  });
  return h('span', { class: 'lib-copiable' }, h('code', { text: texte }), bouton);
}

/** Consignes du virement Interac (adresse et message à inscrire). */
export function blocInterac(interac, montantCents) {
  if (!interac?.courriel) return null;
  return h('div', { class: 'lib-interac' },
    h('p', { class: 'lib-interac-titre', text: 'Virement Interac' }),
    h('ol', { class: 'lib-interac-etapes' },
      h('li', {}, `Envoyez ${montantCents ? prix(montantCents) : 'le montant de la commande'} à l'adresse `, copiable(interac.courriel, 'l\'adresse', 'copier-adresse')),
      h('li', {}, 'Inscrivez dans le message du virement ', copiable(interac.message, 'le message', 'copier-message'))),
    h('p', { class: 'lib-interac-note', text: 'Le paiement apparaît ici dès que l\'équipe l\'a reçu.' }));
}

function retrait(commande) {
  if (!commande.retrait) return null;
  return h('div', { class: 'lib-cmd-retrait' },
    icone('lieu', { taille: 20, classe: 'lib-cmd-retrait-icone' }),
    h('div', {},
      h('p', { class: 'lib-cmd-retrait-nom', text: commande.retrait.libelle }),
      commande.retrait.details ? h('p', { class: 'lib-cmd-retrait-details', text: commande.retrait.details }) : null));
}

/** Reçu, visible seulement à l'impression. */
function recu(commande) {
  const paye = commande.statut_paiement === 'payee';
  const eglise = coordonneesEglise();
  return h('section', { class: 'lib-recu', 'aria-hidden': 'true' },
    h('header', { class: 'lib-recu-tete' },
      h('p', { class: 'lib-recu-eglise', text: eglise.nom }),
      h('p', { text: `Librairie, ${eglise.adresse}` }),
      h('p', { text: eglise.contact })),
    h('h2', { class: 'lib-recu-titre', text: paye ? 'Reçu de vente' : 'Récapitulatif de commande' }),
    h('p', {}, h('strong', { text: `Commande ${commande.reference}` }), `, passée le ${dateHeure(commande.cree_le)}`),
    commande.client ? h('p', { text: `${commande.client.prenom} ${commande.client.nom}, ${commande.client.courriel}` }) : null,
    h('table', { class: 'lib-recu-table' },
      h('thead', {}, h('tr', {}, h('th', { text: 'Livre' }), h('th', { text: 'Qté' }), h('th', { text: 'Prix' }), h('th', { text: 'Total' }))),
      h('tbody', {}, (commande.lignes ?? []).map((l) => h('tr', {},
        h('td', { text: l.collection ? `${l.titre} (${l.tome ? `${l.collection}, tome ${l.tome}` : l.collection})` : l.titre }),
        h('td', { text: String(l.quantite - (l.quantite_annulee || 0)) }),
        h('td', { text: prixOuConfirmer(l.prix_unitaire_cents, 'À confirmer') }),
        h('td', { text: prixOuConfirmer(l.total_cents, 'À confirmer') }))))),
    totaux(commande),
    paiements(commande),
    h('p', {
      class: 'lib-recu-mention',
      text: paye
        ? 'Reçu de vente. Ce reçu n\'est pas un reçu officiel aux fins de l\'impôt.'
        : 'Ce récapitulatif n\'est pas un reçu.',
    }),
    h('p', { class: 'lib-recu-date', text: `Imprimé le ${dateHeure(new Date().toISOString())}` }));
}

/**
 * Crée la vue d'une commande.
 * @param {object} actions
 *   envoyerMessage(texte) : Promise<CommandeClient>
 *   annuler()             : Promise<void> (la page demande confirmation et met à jour)
 *   recommander(commande) : remet les livres au panier
 * @returns {{ element: HTMLElement, afficher: (commande: object) => void, focusEtat: () => void, oublier: () => void }}
 */
export function creerVueCommande({ envoyerMessage, annuler, recommander }) {
  const tete = h('header', { class: 'lib-cmd-tete' });
  const etat = h('section', { class: 'lib-carte-verre lib-cmd-etat', 'aria-labelledby': 'lib-cmd-etat-titre' });
  const livres = h('section', { class: 'lib-carte-verre lib-cmd-livres', 'aria-labelledby': 'lib-cmd-livres-titre' });
  const paiement = h('section', { class: 'lib-carte-verre lib-cmd-paiement', 'aria-labelledby': 'lib-cmd-paiement-titre' });
  const actions = h('div', { class: 'lib-cmd-actions' });
  const fil = creerFil({ surEnvoyer: envoyerMessage });
  const messages = h('section', { class: 'lib-carte-verre lib-cmd-messages', 'aria-labelledby': 'lib-cmd-messages-titre' },
    h('h2', { class: 'lib-carte-titre', id: 'lib-cmd-messages-titre' }, icone('courriel', { taille: 20 }), 'Messages'),
    fil.element);
  const zoneRecu = h('div', { class: 'lib-recu-zone' });
  let referenceAffichee = '';

  const element = h('article', { class: 'lib-cmd' },
    tete,
    h('div', { class: 'lib-cmd-grille' },
      h('div', { class: 'lib-cmd-principal' }, etat, livres, messages),
      h('div', { class: 'lib-cmd-cote' }, paiement, actions)),
    zoneRecu);

  /** Phrase d'état, qui reçoit le focus quand le contrôle actif disparaît (après une annulation). */
  function focusEtat() {
    etat.querySelector('.lib-cmd-phrase')?.focus();
  }

  function afficher(commande) {
    // Une mise à jour (sondage, envoi, annulation) redessine les blocs : le
    // contrôle qui avait le focus le retrouve, ou l'état de la commande s'il a disparu.
    const actif = document.activeElement;
    const roleActif = actif && element.contains(actif) ? actif.dataset.role : '';
    dessiner(commande);
    if (roleActif && !element.contains(actif)) {
      const cible = element.querySelector(`[data-role="${roleActif}"]`);
      if (cible && !cible.disabled) cible.focus({ preventScroll: true });
      else focusEtat();
    }
  }

  function dessiner(commande) {
    remplacer(tete,
      h('p', { class: 'lib-surtitre', text: 'Commande' }),
      h('h1', { class: 'lib-cmd-reference', text: commande.reference }),
      h('p', { class: 'lib-cmd-meta' },
        `Passée le ${dateHeure(commande.cree_le)}`,
        commande.canal && commande.canal !== 'en_ligne' ? `, ${commande.canal === 'telephone' ? 'par téléphone' : 'au comptoir'}` : ''),
      h('div', { class: 'lib-cmd-pastilles' }, pastilleStatut(commande.statut), pastillePaiement(commande.statut_paiement)));

    remplacer(etat,
      h('h2', { class: 'lib-carte-titre', id: 'lib-cmd-etat-titre' }, icone('horloge', { taille: 20 }), 'Où en est votre commande'),
      h('p', { class: 'lib-cmd-phrase', tabindex: '-1', text: phraseStatut(commande) }),
      etapes(commande),
      nouvelles(commande),
      retrait(commande));

    remplacer(livres,
      h('h2', { class: 'lib-carte-titre', id: 'lib-cmd-livres-titre' }, icone('livres', { taille: 20 }),
        `Vos livres (${pluriel((commande.lignes ?? []).reduce((n, l) => n + l.quantite, 0), 'exemplaire')})`),
      lignes(commande),
      commande.note_client ? h('p', { class: 'lib-cmd-note' }, h('strong', { text: 'Votre note : ' }), commande.note_client) : null);

    const sansPrix = commande.statut !== 'annulee' && commande.prix_a_confirmer;
    const reste = commande.statut === 'annulee' || sansPrix ? 0 : commande.reste_cents;
    remplacer(paiement,
      h('h2', { class: 'lib-carte-titre', id: 'lib-cmd-paiement-titre' }, icone('argent', { taille: 20 }), 'Paiement'),
      totaux(commande),
      paiements(commande),
      sansPrix
        ? h('p', { class: 'lib-cmd-prevu', text: 'Le prix n\'est pas encore fixé : il n\'y a rien à payer pour l\'instant. Le montant s\'affichera ici dès qu\'il sera connu.' })
        : null,
      reste > 0 && commande.paiement_prevu === 'sur_place'
        ? h('p', { class: 'lib-cmd-prevu', text: `${libelle(PAIEMENT_PREVU, 'sur_place')} : vous réglez ${prix(reste)} en récupérant vos livres.` })
        : null,
      reste > 0 ? blocInterac(commande.interac, reste) : null);

    const peutImprimer = commande.statut !== 'annulee';
    remplacer(actions,
      peutImprimer ? h('button', {
        type: 'button',
        class: 'btn btn-ghost lib-btn-bloc',
        dataset: { role: 'imprimer' },
        onClick: () => window.print(),
      }, icone('imprimer', { taille: 18 }), commande.statut_paiement === 'payee' ? 'Imprimer le reçu' : 'Imprimer le récapitulatif') : null,
      recommander ? h('button', {
        type: 'button',
        class: 'btn btn-ghost lib-btn-bloc',
        dataset: { role: 'recommander' },
        onClick: () => recommander(commande),
      }, icone('panier', { taille: 18 }), 'Commander à nouveau ces livres') : null,
      commande.annulable ? h('button', {
        type: 'button',
        class: 'lib-lien-bouton lib-lien-bouton--danger',
        dataset: { role: 'annuler' },
        onClick: () => annuler(commande),
      }, 'Annuler la commande') : null);

    if (commande.reference !== referenceAffichee) {
      referenceAffichee = commande.reference;
      fil.reinitialiser();
    }
    fil.afficher(commande.messages ?? []);
    remplacer(zoneRecu, peutImprimer ? recu(commande) : null);
  }

  /** Vide la vue (déconnexion) : rien de la commande précédente ne reste dans la page. */
  function oublier() {
    referenceAffichee = '';
    fil.reinitialiser();
    for (const bloc of [tete, etat, livres, paiement, actions, zoneRecu]) vider(bloc);
  }

  return { element, afficher, focusEtat, oublier };
}
