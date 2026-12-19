// Impression : on remplit une zone dédiée, cachée à l'écran, et la feuille
// d'impression ne montre qu'elle (bons de préparation, reçus, liste papier).

import { h, remplacer, vider } from '../../librairie/commun/dom.js';
import { prix, prixOuConfirmer, totalOuConfirmer, dateHeure, date, pluriel } from '../../librairie/commun/format.js';
import { MODE_PAIEMENT, STATUT_COMMANDE, libelle } from '../../librairie/commun/libelles.js';
import { minusculeInitiale, titreAvecSerie } from '../calculs.js';

const MENTION_RECU = 'Reçu de vente. Ce document n\'est pas un reçu pour fins d\'impôt.';

function zone() {
  let el = document.getElementById('g-impression');
  if (!el) {
    el = h('div', { id: 'g-impression', class: 'g-impression' });
    document.body.append(el);
  }
  return el;
}

/** Imprime les nœuds donnés, puis vide la zone. */
export function imprimer(...contenu) {
  const el = zone();
  remplacer(el, ...contenu);
  document.body.classList.add('g-en-impression');
  const finir = () => {
    document.body.classList.remove('g-en-impression');
    vider(el);
    window.removeEventListener('afterprint', finir);
  };
  window.addEventListener('afterprint', finir);
  // Laisser le navigateur peindre la zone avant d'ouvrir la boîte d'impression.
  requestAnimationFrame(() => setTimeout(() => {
    window.print();
    // Certains navigateurs mobiles n'envoient pas afterprint.
    setTimeout(() => {
      if (document.body.classList.contains('g-en-impression')) finir();
    }, 1500);
  }, 60));
}

function entete(nomLibrairie, titre, sousTitre) {
  return h('header', { class: 'gi-entete' },
    h('img', { src: '/img/logo/cropped-Sans-titre-3-1-180x180.png', alt: '', class: 'gi-logo' }),
    h('div', {},
      h('p', { class: 'gi-librairie' }, nomLibrairie || 'Librairie Vases d\'Honneur Chicoutimi'),
      h('h1', { class: 'gi-titre' }, titre),
      sousTitre ? h('p', { class: 'gi-sous-titre' }, sousTitre) : null));
}

function nomClient(client) {
  if (!client) return '';
  return [client.prenom, client.nom].filter(Boolean).join(' ');
}

/** Bon de préparation d'une commande (une page par commande). */
export function bonPreparation(commande, nomLibrairie) {
  const lignes = (commande.lignes || []).filter((l) => (l.quantite - (l.quantite_annulee || 0)) > 0);
  return h('section', { class: 'gi-page' },
    entete(nomLibrairie, `Bon de préparation ${commande.reference}`, `Commande du ${dateHeure(commande.cree_le)}`),
    h('div', { class: 'gi-deux' },
      h('div', {},
        h('p', { class: 'gi-etiquette' }, 'Client'),
        h('p', { class: 'gi-fort' }, nomClient(commande.client)),
        commande.client?.telephone ? h('p', {}, commande.client.telephone) : null,
        commande.client?.courriel ? h('p', {}, commande.client.courriel) : null),
      h('div', {},
        h('p', { class: 'gi-etiquette' }, 'Retrait'),
        h('p', { class: 'gi-fort' }, commande.retrait?.libelle || ''),
        h('p', {}, `Étape : ${libelle(STATUT_COMMANDE, commande.statut)}`),
        h('p', {}, `Reste à payer : ${totalOuConfirmer(commande, commande.reste_cents || 0)}`))),
    h('table', { class: 'gi-tableau' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Prêt'), h('th', {}, 'Livre'), h('th', { class: 'gi-droite' }, 'Qté'), h('th', { class: 'gi-droite' }, 'À remettre'), h('th', { class: 'gi-droite' }, 'En attente'))),
      h('tbody', {}, lignes.map((l) => h('tr', {},
        h('td', { class: 'gi-case' }, h('span', { class: 'gi-carre' })),
        h('td', {}, h('strong', {}, titreAvecSerie(l)), h('br'), h('span', { class: 'gi-pale' }, l.auteur || '')),
        h('td', { class: 'gi-droite' }, String(l.quantite)),
        h('td', { class: 'gi-droite' }, String(l.quantite_allouee ?? l.pretes ?? 0)),
        h('td', { class: 'gi-droite' }, String(l.en_attente || 0)))))),
    commande.note_client ? h('div', { class: 'gi-note' }, h('p', { class: 'gi-etiquette' }, 'Note du client'), h('p', {}, commande.note_client)) : null,
    commande.note_interne ? h('div', { class: 'gi-note' }, h('p', { class: 'gi-etiquette' }, 'Note interne'), h('p', {}, commande.note_interne)) : null);
}

/** Liste papier des commandes prêtes (secours si le réseau tombe le dimanche). */
export function listePretes(commandes, nomLibrairie) {
  const total = commandes.reduce((t, c) => t + (c.reste_cents || 0), 0);
  return h('section', { class: 'gi-page' },
    entete(nomLibrairie, 'Commandes prêtes à remettre', `Imprimée le ${dateHeure(new Date().toISOString())}, ${pluriel(commandes.length, 'commande')}`),
    h('table', { class: 'gi-tableau' },
      h('thead', {}, h('tr', {},
        h('th', {}, 'Remise'), h('th', {}, 'Commande'), h('th', {}, 'Client'), h('th', {}, 'Livres'), h('th', { class: 'gi-droite' }, 'Reste à payer'))),
      h('tbody', {}, commandes.map((c) => h('tr', {},
        h('td', { class: 'gi-case' }, h('span', { class: 'gi-carre' })),
        h('td', {}, h('strong', {}, c.reference), h('br'), h('span', { class: 'gi-pale' }, date(c.cree_le))),
        h('td', {}, nomClient(c.client) || c.client?.nom || '', c.client?.telephone ? [h('br'), h('span', { class: 'gi-pale' }, c.client.telephone)] : null),
        h('td', {}, (c.lignes || []).filter((l) => (l.quantite_allouee ?? l.pretes ?? 0) > 0)
          .map((l) => h('div', {}, `${l.quantite_allouee ?? l.pretes} x ${titreAvecSerie(l)}`))),
        h('td', { class: 'gi-droite' }, totalOuConfirmer(c, c.reste_cents || 0)))))),
    h('p', { class: 'gi-total' }, `Total restant à encaisser : ${prix(total)}`));
}

/** Reçu de vente ou de retrait au comptoir. */
export function recu(commande, { monnaie = 0, nomLibrairie, contact } = {}) {
  const lignes = (commande.lignes || []).filter((l) => (l.quantite_remise || 0) > 0 || l.quantite > (l.quantite_annulee || 0));
  const paiements = (commande.paiements || []).filter((p) => !p.annule && !p.annulation_de);
  // Quantité facturée, exemplaires déjà remis et exemplaires encore à venir :
  // après une remise partielle, le reçu ne doit pas laisser croire que tout a été donné.
  const quantites = (l) => {
    const facturee = Math.max(0, l.quantite - (l.quantite_annulee || 0));
    const remise = Math.min(facturee, l.quantite_remise || 0);
    return { facturee, remise, aVenir: facturee - remise };
  };
  const avecAVenir = lignes.some((l) => quantites(l).aVenir > 0);
  const modePaiement = (p) => minusculeInitiale(libelle(MODE_PAIEMENT, p.mode));
  return h('section', { class: 'gi-page gi-recu' },
    entete(nomLibrairie, 'Reçu', `${commande.reference}, ${dateHeure(new Date().toISOString())}`),
    nomClient(commande.client) ? h('p', {}, `Client : ${nomClient(commande.client)}`) : null,
    h('table', { class: 'gi-tableau' },
      h('thead', {}, h('tr', {},
        h('th', {}, 'Livre'),
        avecAVenir
          ? [h('th', { class: 'gi-droite' }, 'Remis'), h('th', { class: 'gi-droite' }, 'À venir')]
          : h('th', { class: 'gi-droite' }, 'Qté'),
        h('th', { class: 'gi-droite' }, 'Prix'),
        h('th', { class: 'gi-droite' }, 'Total'))),
      h('tbody', {}, lignes.map((l) => {
        const { facturee, remise, aVenir } = quantites(l);
        return h('tr', {},
          h('td', {}, titreAvecSerie(l)),
          avecAVenir
            ? [h('td', { class: 'gi-droite' }, String(remise)), h('td', { class: 'gi-droite' }, String(aVenir))]
            : h('td', { class: 'gi-droite' }, String(facturee)),
          h('td', { class: 'gi-droite' }, prixOuConfirmer(l.prix_unitaire_cents, 'À confirmer')),
          h('td', { class: 'gi-droite' }, Number.isFinite(l.prix_unitaire_cents) ? prix(l.prix_unitaire_cents * facturee) : 'À confirmer'));
      }))),
    avecAVenir ? h('p', { class: 'gi-pale' }, 'Les livres à venir vous seront remis à leur arrivée.') : null,
    h('dl', { class: 'gi-montants' },
      h('dt', {}, commande.prix_a_confirmer ? 'Prix déjà connus' : 'Sous-total'), h('dd', {}, prix(commande.sous_total_cents || 0)),
      commande.rabais_cents ? [h('dt', {}, 'Rabais'), h('dd', {}, `- ${prix(commande.rabais_cents)}`)] : null,
      h('dt', { class: 'gi-fort' }, 'Total'), h('dd', { class: 'gi-fort' }, totalOuConfirmer(commande, commande.total_cents || 0)),
      paiements.map((p) => [
        h('dt', {}, `${p.type === 'remboursement' ? 'Remboursé' : 'Payé'} (${modePaiement(p)})`),
        h('dd', {}, prix(Math.abs(p.montant_cents || 0))),
      ]),
      monnaie > 0 ? [h('dt', {}, 'Monnaie rendue'), h('dd', {}, prix(monnaie))] : null,
      !commande.prix_a_confirmer && (commande.reste_cents || 0) > 0 ? [h('dt', { class: 'gi-fort' }, 'Reste à payer'), h('dd', { class: 'gi-fort' }, prix(commande.reste_cents))] : null),
    h('p', { class: 'gi-mention' }, MENTION_RECU),
    contact ? h('p', { class: 'gi-pale' }, [contact.courriel, contact.telephone].filter(Boolean).join(', ')) : null,
    h('p', { class: 'gi-merci' }, 'Merci, et bonne lecture.'));
}
