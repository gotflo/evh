// Comptabilité : résumé d'une période (ventes, marge brute, argent reçu,
// dépenses, résultat de trésorerie), encaissements, dépenses avec pièces,
// clôtures de caisse et exports CSV. Rien ne s'efface : une annulation
// ajoute une écriture inverse.

import { h, remplacer } from '../../librairie/commun/dom.js';
import {
  prix, date, dateHeure, pluriel, nombre, aujourdhui,
} from '../../librairie/commun/format.js';
import {
  MODE_PAIEMENT, TYPE_PAIEMENT, CATEGORIE_DEPENSE, libelle,
} from '../../librairie/commun/libelles.js';
import { obtenir, poster, lien, Operation } from '../api.js';
import { peut } from '../etat.js';
import { majParams, ouvrirCommande } from '../routeur.js';
import {
  bouton, lienBouton, onglets, carte, chargement, vide, erreurChargement, pastille, aide, bandeau, menuPlus, squeletteCartes,
  montantSigne,
} from '../ui/elements.js';
import { champ, rangee, erreurChamp, lireChampMontant } from '../ui/champs.js';
import { modaleFormulaire } from '../ui/modale.js';
import { succes } from '../ui/toasts.js';
import { traiterErreur } from '../ui/erreurs.js';
import { tableau } from '../ui/tableau.js';
import { pagination } from '../ui/pagination.js';
import { periode as bornesPeriode, effetPaiement, texteSigne, titreAvecSerie } from '../calculs.js';
import {
  chargeurUnique, estAnnulation, selectFiltre, dateFiltre, cellule, nomComplet, lienExport,
} from './partage.js';

const PIECE_MAX = 8 * 1024 * 1024;
const PIECE_TYPES = ['application/pdf', 'image/jpeg', 'image/png'];

const PERIODES = [
  { valeur: 'mois', texte: 'Ce mois-ci' },
  { valeur: 'mois_precedent', texte: 'Le mois dernier' },
  { valeur: 'annee', texte: 'Cette année' },
  { valeur: 'annee_precedente', texte: 'L\'an dernier' },
  { valeur: 'perso', texte: 'Autres dates' },
];

const AIDES = {
  ventes: 'Livres remis aux clients pendant la période, rabais déduits. Une commande payée d\'avance compte le jour où les livres sont remis.',
  marge: 'Ventes nettes moins ce que ces mêmes livres ont coûté à l\'achat. Elle dit si les prix de vente couvrent le prix des livres.',
  recu: 'Tout l\'argent entré pendant la période, quel que soit le moyen de paiement, avant les remboursements.',
  depenses: 'Achats de livres, transport, impression, matériel et frais payés pendant la période.',
  tresorerie: 'Argent reçu, moins les remboursements et les dépenses de la période. Il dit si la librairie a plus ou moins d\'argent qu\'au début de la période.',
  recevoir: 'Livres déjà remis mais pas encore payés, à la fin de la période.',
  acomptes: 'Argent déjà reçu pour des livres pas encore remis, à la fin de la période.',
  stock: 'Livres sur les tablettes, au prix d\'achat moyen, aujourd\'hui.',
};

const EXPORTS = [
  { type: 'ventes', titre: 'Ventes', texte: 'Une ligne par vente : date, commande, montants, coût et marge.' },
  { type: 'lignes', titre: 'Livres vendus', texte: 'Une ligne par livre vendu : titre, quantité, prix, coût.' },
  { type: 'paiements', titre: 'Encaissements', texte: 'Paiements et remboursements, avec le moyen de paiement.' },
  { type: 'depenses', titre: 'Dépenses', texte: 'Dépenses avec catégorie, fournisseur et référence.' },
  { type: 'commandes', titre: 'Commandes', texte: 'Toutes les commandes de la période, avec leur étape et leur paiement.' },
  { type: 'stock', titre: 'Stock', texte: 'État du stock aujourd\'hui, avec la valeur au prix d\'achat.' },
  { type: 'clients', titre: 'Clients', texte: 'Coordonnées des clients. À garder pour soi : ce sont des renseignements personnels.', perm: 'clients.gerer' },
];

const optionsDe = (table) => Object.entries(table).map(([valeur, texte]) => ({ valeur, texte }));

function sectionsPermises() {
  return [
    { cle: 'resume', texte: 'Résumé' },
    { cle: 'encaissements', texte: 'Encaissements' },
    { cle: 'depenses', texte: 'Dépenses' },
    { cle: 'clotures', texte: 'Clôtures de caisse' },
    peut('exports') || peut('clients.gerer') ? { cle: 'exports', texte: 'Exports' } : null,
  ].filter(Boolean);
}

function definitions(paires, { total } = {}) {
  return h('dl', { class: 'g-definitions' },
    paires.filter(Boolean).map(([terme, valeur, classe]) => [h('dt', { class: classe }, terme), h('dd', { class: classe }, valeur)]),
    total ? [h('dt', { class: 'g-total' }, total[0]), h('dd', { class: 'g-total' }, total[1])] : null);
}

function verrouiller(formulaire, fige) {
  for (const el of formulaire.elements) {
    if (el.tagName !== 'BUTTON') el.disabled = fige;
  }
}

export function monter(conteneur, { params }) {
  let etat = { ...params };
  const charger = chargeurUnique();
  let donnees = null;
  let fournisseurs = null;

  const zoneOnglets = h('div');
  const zonePeriode = h('div', { class: 'g-outils g-compta-periode' });
  // Refus d'un export (plus de 50 000 lignes) : affiché juste sous les dates.
  const zoneMessageExport = h('div', { class: 'g-compta-export-message', 'aria-live': 'polite' });
  const zoneOutils = h('div');
  const zoneContenu = h('div', { class: 'g-pile' });

  conteneur.append(h('div', { class: 'g-page' },
    h('header', { class: 'g-page-entete' },
      h('div', { class: 'g-page-titres' },
        h('h1', { class: 'g-page-titre' }, 'Comptabilité'),
        h('p', { class: 'g-page-sous-titre' }, 'L\'argent de la librairie : ce qui est vendu, reçu et dépensé.'))),
    zoneOnglets,
    zonePeriode,
    zoneMessageExport,
    zoneOutils,
    zoneContenu));

  const signalerExport = (message) => remplacer(zoneMessageExport, message ? bandeau(message, { type: 'attention' }) : null);
  const exporter = (type, params) => lienExport('Exporter (CSV)', lien('export', { type, ...params }), { surErreur: signalerExport });

  const section = () => (sectionsPermises().some((s) => s.cle === etat.section) ? etat.section : 'resume');

  function bornes() {
    if (etat.periode === 'perso' && etat.du && etat.au) {
      return etat.du <= etat.au ? { du: etat.du, au: etat.au } : { du: etat.au, au: etat.du };
    }
    return bornesPeriode(etat.periode === 'perso' ? 'mois' : (etat.periode || 'mois'), aujourdhui());
  }

  /* ---------- Onglets et période ---------- */

  function dessinerOnglets() {
    remplacer(zoneOnglets, onglets(sectionsPermises(), section(), {
      etiquette: 'Sections de la comptabilité',
      surChoix: (cle) => majParams({
        section: cle === 'resume' ? null : cle, page: null, mode: null, type: null, categorie: null,
      }),
    }));
  }

  function dessinerPeriode() {
    signalerExport(null);
    if (section() === 'clotures') {
      remplacer(zonePeriode);
      zonePeriode.hidden = true;
      return;
    }
    zonePeriode.hidden = false;
    const cle = etat.periode || 'mois';
    const { du, au } = bornes();
    const choix = selectFiltre({
      etiquette: 'Période',
      valeur: cle,
      options: PERIODES,
      surChange: (v) => majParams(v === 'perso'
        ? { periode: 'perso', du, au, page: null }
        : { periode: v === 'mois' ? null : v, du: null, au: null, page: null }),
    });
    const elements = [choix.element];
    if (cle === 'perso') {
      const debut = dateFiltre({ etiquette: 'Du', valeur: du, max: aujourdhui(), surChange: (v) => v && majParams({ du: v, page: null }) });
      const fin = dateFiltre({ etiquette: 'Au', valeur: au, max: aujourdhui(), surChange: (v) => v && majParams({ au: v, page: null }) });
      elements.push(h('div', { class: 'g-periode' }, debut.element, h('span', { class: 'g-periode-a', 'aria-hidden': 'true' }, 'au'), fin.element));
    } else {
      elements.push(h('p', { class: 'g-compta-dates' }, du === au ? `Le ${date(du)}` : `Du ${date(du)} au ${date(au)}`));
    }
    remplacer(zonePeriode, elements);
  }

  /* ---------- Résumé ---------- */

  function kpi({ libelleTexte, valeur, note, aideTexte, accent = false, negatif = false }) {
    return h('div', { class: ['g-carte', 'g-kpi', accent && 'g-kpi-accent', negatif && 'g-kpi-negatif'] },
      h('span', { class: 'g-kpi-libelle' }, libelleTexte),
      h('span', { class: 'g-kpi-valeur' }, valeur),
      note ? h('span', { class: 'g-kpi-note' }, note) : null,
      aideTexte ? h('span', { class: 'g-kpi-aide' }, aideTexte) : null);
  }

  function dessinerResume(r) {
    const v = r.ventes || {};
    const enc = r.encaissements || {};
    const dep = r.depenses || {};
    const parMode = enc.par_mode || {};
    const parCategorie = dep.par_categorie || {};
    const tauxMarge = v.nettes_cents > 0 ? Math.round((v.marge_brute_cents * 100) / v.nettes_cents) : null;
    const tresorerie = r.resultat_tresorerie_cents ?? 0;
    const parLivre = [...(r.par_livre || [])].sort((a, b) => (b.ventes_cents || 0) - (a.ventes_cents || 0));
    const clotures = r.clotures || [];

    remplacer(zoneContenu,
      h('div', { class: 'g-grille g-grille-kpi' },
        kpi({
          libelleTexte: 'Ventes nettes', valeur: prix(v.nettes_cents || 0), note: `${pluriel(v.nb_commandes || 0, 'vente')}, ${pluriel(v.nb_exemplaires || 0, 'livre')}`, aideTexte: AIDES.ventes,
        }),
        kpi({
          libelleTexte: 'Marge brute', valeur: prix(v.marge_brute_cents || 0), note: tauxMarge === null ? null : `${tauxMarge} % des ventes`, aideTexte: AIDES.marge, negatif: (v.marge_brute_cents || 0) < 0,
        }),
        kpi({
          libelleTexte: 'Argent reçu', valeur: prix(enc.total_cents || 0), note: r.remboursements_cents ? `${prix(r.remboursements_cents)} remboursés` : null, aideTexte: AIDES.recu,
        }),
        kpi({ libelleTexte: 'Dépenses', valeur: prix(dep.total_cents || 0), aideTexte: AIDES.depenses }),
        kpi({
          libelleTexte: 'Résultat de trésorerie', valeur: prix(tresorerie), aideTexte: AIDES.tresorerie, accent: tresorerie >= 0, negatif: tresorerie < 0,
        })),
      carte({
        titre: 'Marge brute ou résultat de trésorerie ?',
        classe: 'g-carte-explication',
        corps: h('div', { class: 'g-grille g-grille-2' },
          h('div', {},
            h('p', { class: 'g-fort' }, 'La marge brute regarde les livres.'),
            h('p', { class: 'g-secondaire' }, 'Elle compare le prix de vente des livres remis à leur prix d\'achat. Elle ne tient pas compte du moment où l\'argent est entré, ni des autres dépenses.')),
          h('div', {},
            h('p', { class: 'g-fort' }, 'Le résultat de trésorerie regarde l\'argent.'),
            h('p', { class: 'g-secondaire' }, 'Il compare l\'argent entré à l\'argent sorti pendant la période. Un mois où l\'on achète beaucoup de livres peut finir en négatif même avec une bonne marge.'))),
      }),
      h('div', { class: 'g-grille g-grille-2' },
        carte({
          titre: 'Ventes',
          corps: definitions([
            ['Ventes avant rabais', prix(v.brutes_cents || 0)],
            ['Rabais accordés', v.rabais_cents ? `- ${prix(v.rabais_cents)}` : prix(0)],
            ['Ventes nettes', prix(v.nettes_cents || 0), 'g-fort'],
            ['Coût des livres vendus', v.cout_cents ? `- ${prix(v.cout_cents)}` : prix(0)],
          ], { total: ['Marge brute', prix(v.marge_brute_cents || 0)] }),
        }),
        carte({
          titre: 'Argent reçu',
          corps: definitions([
            ...Object.keys(MODE_PAIEMENT).map((mode) => (parMode[mode] ? [libelle(MODE_PAIEMENT, mode), prix(parMode[mode])] : null)),
            ['Total reçu', prix(enc.total_cents || 0), 'g-fort'],
            ['Remboursements', r.remboursements_cents ? `- ${prix(r.remboursements_cents)}` : prix(0)],
          ], { total: ['Reçu, remboursements déduits', prix((enc.total_cents || 0) - (r.remboursements_cents || 0))] }),
        }),
        carte({
          titre: 'Dépenses',
          corps: (dep.total_cents || 0) > 0
            ? definitions(Object.keys(CATEGORIE_DEPENSE).map((cat) => (parCategorie[cat] ? [libelle(CATEGORIE_DEPENSE, cat), prix(parCategorie[cat])] : null)), { total: ['Total', prix(dep.total_cents)] })
            : h('p', { class: 'g-secondaire' }, 'Aucune dépense pendant la période.'),
        }),
        carte({
          titre: 'À la fin de la période',
          corps: [
            definitions([
              ['À recevoir', prix(r.a_recevoir_cents || 0)],
              ['Acomptes reçus', prix(r.acomptes_cents || 0)],
              ['Valeur du stock (aujourd\'hui)', prix(r.valeur_stock_cents || 0)],
            ]),
            h('ul', { class: 'g-notes-compta' },
              h('li', {}, h('span', { class: 'g-fort' }, 'À recevoir : '), AIDES.recevoir),
              h('li', {}, h('span', { class: 'g-fort' }, 'Acomptes : '), AIDES.acomptes),
              h('li', {}, h('span', { class: 'g-fort' }, 'Valeur du stock : '), AIDES.stock)),
          ],
        })),
      carte({
        titre: 'Ventes par livre',
        classe: 'g-carte-plate',
        corps: tableau({
          legende: 'Ventes par livre sur la période',
          colonnes: [
            { cle: 'titre', titre: 'Livre', rendu: (l) => h('a', { class: 'g-lien-discret g-fort', href: `#/catalogue/${l.livre_id}` }, titreAvecSerie(l)) },
            { cle: 'quantite', titre: 'Exemplaires', droite: true, rendu: (l) => h('span', { class: 'g-nombre' }, nombre(l.quantite || 0)) },
            { cle: 'ventes', titre: 'Ventes nettes', droite: true, rendu: (l) => h('span', { class: 'g-nombre' }, prix(l.ventes_cents || 0)) },
            { cle: 'marge', titre: 'Marge brute', droite: true, rendu: (l) => montantSigne(l.marge_brute_cents) },
          ],
          lignes: parLivre,
          idLigne: (l) => l.livre_id,
          vide: h('div', { class: 'g-vide' }, h('p', { class: 'g-vide-texte' }, 'Aucun livre vendu pendant la période.')),
        }),
      }),
      clotures.length ? carte({
        titre: 'Clôtures de caisse de la période',
        classe: 'g-carte-plate',
        corps: tableauClotures(clotures),
      }) : null);
  }

  /* ---------- Clôtures ---------- */

  function tableauClotures(sessions) {
    return tableau({
      legende: 'Clôtures de caisse',
      colonnes: [
        { cle: 'date', titre: 'Caisse', principale: false, rendu: (s) => cellule(dateHeure(s.ouverte_le), s.fermee_le ? `Fermée le ${dateHeure(s.fermee_le)}` : 'Encore ouverte') },
        { cle: 'par', titre: 'Par', rendu: (s) => cellule(s.ouverte_par || '', s.fermee_par && s.fermee_par !== s.ouverte_par ? `fermée par ${s.fermee_par}` : '') },
        { cle: 'ventes', titre: 'Ventes', droite: true, rendu: (s) => cellule(prix(s.ventes_cents || 0), pluriel(s.nb_ventes || 0, 'vente'), { classeTitre: 'g-nombre' }) },
        { cle: 'attendu', titre: 'Comptant attendu', droite: true, rendu: (s) => cellule(prix(s.comptant_attendu_cents || 0), `fond ${prix(s.fond_initial_cents || 0)}`, { classeTitre: 'g-nombre' }) },
        { cle: 'compte', titre: 'Compté', droite: true, rendu: (s) => (s.fermee_le ? h('span', { class: 'g-nombre' }, prix(s.comptant_compte_cents || 0)) : '') },
        {
          cle: 'ecart',
          titre: 'Écart',
          droite: true,
          rendu: (s) => {
            if (!s.fermee_le) return pastille('Ouverte', 'teal');
            if (!s.ecart_cents) return pastille('Juste', 'vert');
            return pastille(`${s.ecart_cents > 0 ? '+' : '-'} ${prix(Math.abs(s.ecart_cents))}`, s.ecart_cents < 0 ? 'rouge' : 'orange', { titre: s.ecart_cents < 0 ? 'Il manque de l\'argent' : 'Il y a plus d\'argent que prévu' });
          },
        },
        { cle: 'note', titre: 'Note', mobile: false, rendu: (s) => (s.note ? h('span', { class: 'g-secondaire g-pre' }, s.note) : '') },
      ],
      lignes: sessions,
      vide: h('div', { class: 'g-vide' }, h('p', { class: 'g-vide-texte' }, 'Aucune clôture pour le moment.')),
    });
  }

  function dessinerClotures(reponse) {
    remplacer(zoneContenu,
      aide('Chaque fermeture de caisse compare l\'argent compté au comptant attendu (fond de départ + ventes en comptant - remboursements en comptant).'),
      h('div', { class: 'g-carte g-carte-plate' },
        tableauClotures(reponse.sessions || []),
        reponse.pagination ? h('div', { class: 'g-carte-pied' }, pagination(reponse.pagination, (n) => majParams({ page: n }), { unite: 'session de caisse', unites: 'sessions de caisse' })) : null));
  }

  /* ---------- Encaissements ---------- */

  function dessinerOutilsEncaissements() {
    const { du, au } = bornes();
    const mode = selectFiltre({
      etiquette: 'Moyen de paiement', valeur: etat.mode, options: [{ valeur: '', texte: 'Tous les moyens' }, ...optionsDe(MODE_PAIEMENT)], surChange: (v) => majParams({ mode: v, page: null }),
    });
    const type = selectFiltre({
      etiquette: 'Type', valeur: etat.type, options: [{ valeur: '', texte: 'Paiements et remboursements' }, ...optionsDe(TYPE_PAIEMENT)], surChange: (v) => majParams({ type: v, page: null }),
    });
    remplacer(zoneOutils, h('div', { class: 'g-outils' },
      mode.element,
      type.element,
      peut('exports') ? exporter('paiements', { du, au }) : null));
  }

  function dessinerEncaissements(reponse) {
    const totaux = reponse.totaux || {};
    const paiements = reponse.paiements || [];
    const peutAnnuler = peut('paiements.rembourser');
    remplacer(zoneContenu,
      h('div', { class: 'g-grille g-grille-kpi' },
        kpi({ libelleTexte: 'Encaissé', valeur: prix(totaux.encaissements_cents || 0) }),
        kpi({ libelleTexte: 'Remboursé', valeur: prix(totaux.remboursements_cents || 0) }),
        kpi({ libelleTexte: 'Net', valeur: prix((totaux.encaissements_cents || 0) - (totaux.remboursements_cents || 0)), accent: true })),
      h('div', { class: 'g-carte g-carte-plate' },
        tableau({
          legende: 'Encaissements et remboursements',
          colonnes: [
            { cle: 'date', titre: 'Date', rendu: (p) => cellule(date(p.recu_le), p.caisse_session_id ? 'À la caisse' : '') },
            {
              cle: 'commande',
              titre: 'Commande',
              rendu: (p) => (p.commande?.id
                ? h('button', { type: 'button', class: 'g-lien-bouton', onClick: () => ouvrirCommande(p.commande.id) }, h('span', { class: 'g-ref' }, p.commande.reference), p.client ? h('span', { class: 'g-cellule-sous g-bloc' }, typeof p.client === 'string' ? p.client : nomComplet(p.client)) : null)
                : ''),
            },
            { cle: 'mode', titre: 'Moyen', rendu: (p) => cellule(libelle(MODE_PAIEMENT, p.mode), p.reference || '') },
            { cle: 'montant', titre: 'Montant', droite: true, rendu: (p) => montantSigne(effetPaiement(p)) },
            {
              cle: 'etat',
              titre: 'Type',
              rendu: (p) => {
                if (p.annulation_de) return pastille('Annulation d\'un paiement', 'gris');
                if (p.annule) return pastille('Annulé', 'rouge');
                return pastille(libelle(TYPE_PAIEMENT, p.type), p.type === 'remboursement' ? 'orange' : 'vert');
              },
            },
            { cle: 'par', titre: 'Saisi par', mobile: false, rendu: (p) => h('span', { class: 'g-secondaire' }, p.utilisateur || '') },
            peutAnnuler ? {
              cle: 'actions',
              titre: '',
              classe: 'g-col-actions',
              rendu: (p) => (p.annule || p.annulation_de ? '' : menuPlus([
                { texte: 'Annuler ce paiement', icone: 'corbeille', danger: true, fn: () => annulerPaiement(p) },
              ], { seulementIcone: true, petit: true })),
            } : null,
          ].filter(Boolean),
          lignes: paiements,
          classeLigne: (p) => (p.annule || p.annulation_de ? 'est-attenue' : ''),
          vide: vide('Aucun paiement', 'Rien n\'a été encaissé ni remboursé pendant cette période avec ces filtres.'),
        }),
        reponse.pagination ? h('div', { class: 'g-carte-pied' }, pagination(reponse.pagination, (n) => majParams({ page: n }), { unite: 'paiement' })) : null));
  }

  function annulerPaiement(p) {
    const operation = new Operation();
    modaleFormulaire({
      titre: 'Annuler ce paiement',
      sousTitre: `${libelle(MODE_PAIEMENT, p.mode)}, ${prix(p.montant_cents)}, ${date(p.recu_le)}${p.commande?.reference ? `, ${p.commande.reference}` : ''}`,
      ok: 'Annuler le paiement',
      danger: true,
      champs: [
        aide('Rien n\'est effacé : une écriture inverse est ajoutée aujourd\'hui avec votre motif. La commande redevient à payer pour ce montant.'),
        champ({ libelle: 'Motif', nom: 'motif', type: 'textarea', rangees: 2, requis: true, longueurMax: 500, placeholder: 'Erreur de saisie, paiement en double' }),
      ],
      soumettre: async (formulaire) => {
        const motif = formulaire.elements.motif.value.trim();
        if (!motif) {
          erreurChamp(formulaire, 'motif', 'Le motif est obligatoire.');
          return false;
        }
        try {
          verrouiller(formulaire, true);
          await operation.poster('commandes/paiement/annuler', { paiement_id: p.id, motif });
          succes('Paiement annulé');
          recharger({ silencieux: true });
          return true;
        } catch (erreur) {
          verrouiller(formulaire, operation.aReessayer);
          traiterErreur(erreur, { formulaire, operation });
          return false;
        }
      },
    });
  }

  /* ---------- Dépenses ---------- */

  function dessinerOutilsDepenses() {
    const { du, au } = bornes();
    const categorie = selectFiltre({
      etiquette: 'Catégorie', valeur: etat.categorie, options: [{ valeur: '', texte: 'Toutes les catégories' }, ...optionsDe(CATEGORIE_DEPENSE)], surChange: (v) => majParams({ categorie: v, page: null }),
    });
    remplacer(zoneOutils, h('div', { class: 'g-outils' },
      categorie.element,
      peut('exports') ? exporter('depenses', { du, au }) : null,
      peut('compta.gerer') ? bouton('Nouvelle dépense', { type: 'primaire', icone: 'plus', onClick: nouvelleDepense }) : null));
  }

  function dessinerDepenses(reponse) {
    const depenses = reponse.depenses || [];
    const peutGerer = peut('compta.gerer');
    remplacer(zoneContenu,
      h('div', { class: 'g-grille g-grille-kpi' },
        kpi({ libelleTexte: 'Total des dépenses', valeur: prix(reponse.total_cents || 0), note: etat.categorie ? libelle(CATEGORIE_DEPENSE, etat.categorie) : 'Toutes catégories' })),
      h('div', { class: 'g-carte g-carte-plate' },
        tableau({
          legende: 'Dépenses',
          colonnes: [
            { cle: 'date', titre: 'Date', rendu: (d) => date(d.date) },
            {
              cle: 'libelle',
              titre: 'Dépense',
              rendu: (d) => cellule(d.libelle, [libelle(CATEGORIE_DEPENSE, d.categorie), d.fournisseur, d.reception_id ? 'liée à une réception de livres' : null].filter(Boolean).join(', ')),
            },
            { cle: 'mode', titre: 'Payé par', rendu: (d) => cellule(libelle(MODE_PAIEMENT, d.mode), d.reference || '') },
            { cle: 'montant', titre: 'Montant', droite: true, rendu: (d) => h('span', { class: 'g-nombre' }, texteSigne(d.montant_cents, prix)) },
            {
              cle: 'piece',
              titre: 'Pièce',
              rendu: (d) => (d.piece
                ? lienBouton('Voir', lien('compta/piece', { id: d.id }), { type: 'fantome', petit: true, icone: 'telecharger', attrs: { target: '_blank', rel: 'noopener' } })
                : h('span', { class: 'g-manque' }, 'aucune')),
            },
            {
              cle: 'etat',
              titre: 'État',
              mobile: false,
              rendu: (d) => {
                if (d.annulation_de) return pastille('Annulation', 'gris', { titre: d.motif || '' });
                if (d.annulee) return pastille('Annulée', 'rouge', { titre: d.motif || '' });
                return '';
              },
            },
            peutGerer ? {
              cle: 'actions',
              titre: '',
              classe: 'g-col-actions',
              rendu: (d) => (d.annulee || d.annulation_de ? '' : menuPlus([
                { texte: 'Annuler cette dépense', icone: 'corbeille', danger: true, fn: () => annulerDepense(d) },
              ], { seulementIcone: true, petit: true })),
            } : null,
          ].filter(Boolean),
          lignes: depenses,
          classeLigne: (d) => (d.annulee || d.annulation_de ? 'est-attenue' : ''),
          vide: vide('Aucune dépense', 'Rien n\'a été dépensé pendant cette période avec ces filtres.', peutGerer ? bouton('Nouvelle dépense', { type: 'primaire', icone: 'plus', onClick: nouvelleDepense }) : null),
        }),
        reponse.pagination ? h('div', { class: 'g-carte-pied' }, pagination(reponse.pagination, (n) => majParams({ page: n }), { unite: 'dépense' })) : null),
      aide('Les achats de livres enregistrés avec une réception apparaissent ici tout seuls. Ne les saisissez pas une deuxième fois.'));
  }

  async function chargerFournisseurs() {
    if (fournisseurs) return fournisseurs;
    try {
      const reponse = await obtenir('referentiels');
      fournisseurs = reponse.fournisseurs || [];
    } catch {
      fournisseurs = [];
    }
    return fournisseurs;
  }

  async function nouvelleDepense() {
    const liste = await chargerFournisseurs();
    const operation = new Operation();
    let envoi = null;
    const champPiece = champ({
      libelle: 'Pièce justificative', nom: 'piece', type: 'file', attrs: { accept: 'application/pdf,image/jpeg,image/png' }, aide: 'Facture ou reçu, en PDF, JPEG ou PNG, 8 Mo au plus.',
    });
    modaleFormulaire({
      titre: 'Nouvelle dépense',
      ok: 'Enregistrer la dépense',
      champs: [
        rangee(
          champ({ libelle: 'Date', nom: 'date', type: 'date', requis: true, valeur: aujourdhui(), max: aujourdhui() }),
          champ({ libelle: 'Montant', nom: 'montant', type: 'montant', requis: true })),
        champ({ libelle: 'Ce qui a été payé', nom: 'libelle', requis: true, longueurMax: 200, placeholder: 'Envoi de 3 cartons de livres' }),
        rangee(
          champ({ libelle: 'Catégorie', nom: 'categorie', type: 'select', requis: true, options: [{ valeur: '', texte: 'Choisir' }, ...optionsDe(CATEGORIE_DEPENSE)] }),
          champ({ libelle: 'Payé par', nom: 'mode', type: 'select', requis: true, valeur: 'interac', options: optionsDe(MODE_PAIEMENT) })),
        rangee(
          liste.length ? champ({ libelle: 'Fournisseur', nom: 'fournisseur_id', type: 'select', options: [{ valeur: '', texte: 'Aucun' }, ...liste.map((f) => ({ valeur: f.id, texte: f.nom }))] }) : null,
          champ({ libelle: 'Référence', nom: 'reference', longueurMax: 100, placeholder: 'Numéro de facture' })),
        champPiece,
      ],
      soumettre: async (formulaire) => {
        if (!operation.aReessayer) {
          const el = formulaire.elements;
          const montant = lireChampMontant(el.montant);
          let ok = true;
          if (!el.date.value) { erreurChamp(formulaire, 'date', 'La date est obligatoire.'); ok = false; }
          if (el.date.value && el.date.value > aujourdhui()) { erreurChamp(formulaire, 'date', 'La date ne peut pas être dans le futur.'); ok = false; }
          if (!Number.isFinite(montant) || montant <= 0) { erreurChamp(formulaire, 'montant', 'Indiquez un montant plus grand que 0.'); ok = false; }
          if (!el.libelle.value.trim()) { erreurChamp(formulaire, 'libelle', 'Décrivez la dépense en quelques mots.'); ok = false; }
          if (!el.categorie.value) { erreurChamp(formulaire, 'categorie', 'Choisissez une catégorie.'); ok = false; }
          const fichier = el.piece.files?.[0] ?? null;
          if (fichier && fichier.size > PIECE_MAX) { erreurChamp(formulaire, 'piece', 'Ce fichier dépasse 8 Mo.'); ok = false; }
          if (fichier && !PIECE_TYPES.includes(fichier.type)) { erreurChamp(formulaire, 'piece', 'Seuls les PDF, JPEG et PNG sont acceptés.'); ok = false; }
          if (!ok) return false;

          const donnees = new FormData();
          donnees.set('date', el.date.value);
          donnees.set('categorie', el.categorie.value);
          donnees.set('libelle', el.libelle.value.trim());
          donnees.set('montant_cents', String(montant));
          donnees.set('mode', el.mode.value);
          if (el.fournisseur_id?.value) donnees.set('fournisseur_id', el.fournisseur_id.value);
          if (el.reference.value.trim()) donnees.set('reference', el.reference.value.trim());
          if (fichier) donnees.set('piece', fichier);
          envoi = donnees;
        }
        try {
          verrouiller(formulaire, true);
          await operation.televerser('compta/depenses/enregistrer', envoi);
          succes('Dépense enregistrée');
          recharger({ silencieux: true });
          return true;
        } catch (erreur) {
          verrouiller(formulaire, operation.aReessayer);
          traiterErreur(erreur, { formulaire, operation });
          return false;
        }
      },
    });
  }

  function annulerDepense(d) {
    const operation = new Operation();
    modaleFormulaire({
      titre: 'Annuler cette dépense',
      sousTitre: `${d.libelle}, ${prix(d.montant_cents)}, ${date(d.date)}`,
      ok: 'Annuler la dépense',
      danger: true,
      champs: [
        aide('Rien n\'est effacé : une écriture inverse est ajoutée aujourd\'hui avec votre motif. La pièce reste consultable.'),
        d.reception_id ? bandeau('Cette dépense vient d\'une réception de livres. L\'annuler ne retire pas les livres du stock.', { type: 'attention' }) : null,
        champ({ libelle: 'Motif', nom: 'motif', type: 'textarea', rangees: 2, requis: true, longueurMax: 500, placeholder: 'Saisie en double, montant erroné' }),
      ],
      soumettre: async (formulaire) => {
        const motif = formulaire.elements.motif.value.trim();
        if (!motif) {
          erreurChamp(formulaire, 'motif', 'Le motif est obligatoire.');
          return false;
        }
        try {
          verrouiller(formulaire, true);
          await operation.poster('compta/depenses/annuler', { id: d.id, motif });
          succes('Dépense annulée');
          recharger({ silencieux: true });
          return true;
        } catch (erreur) {
          verrouiller(formulaire, operation.aReessayer);
          traiterErreur(erreur, { formulaire, operation });
          return false;
        }
      },
    });
  }

  /* ---------- Exports ---------- */

  function dessinerExports() {
    const { du, au } = bornes();
    const types = EXPORTS.filter((e) => (e.perm ? peut(e.perm) : peut('exports')));
    remplacer(zoneOutils);
    remplacer(zoneContenu,
      aide('Fichiers CSV à ouvrir avec Excel, LibreOffice ou Google Sheets. Ils couvrent la période choisie plus haut, sauf le stock, toujours à aujourd\'hui.'),
      h('div', { class: 'g-grille g-grille-3' }, types.map((e) => h('section', { class: 'g-carte g-export' },
        h('h2', { class: 'g-carte-titre' }, e.titre),
        h('p', { class: 'g-secondaire' }, e.texte),
        e.type === 'commandes' && !peut('clients.gerer')
          ? h('p', { class: 'g-secondaire' }, 'Sans le courriel ni le téléphone des clients, réservés à qui gère les clients.')
          : null,
        lienExport('Télécharger', lien('export', e.type === 'stock' ? { type: e.type } : { type: e.type, du, au }), { surErreur: signalerExport })))));
  }

  /* ---------- Chargement ---------- */

  function placeholder() {
    if (section() === 'resume') return squeletteCartes(5);
    return h('div', { class: 'g-carte' }, chargement('Chargement'));
  }

  async function recharger({ silencieux = false } = {}) {
    const cle = section();
    if (cle === 'exports') {
      dessinerExports();
      return;
    }
    if (!silencieux) remplacer(zoneContenu, placeholder());
    const { du, au } = bornes();
    try {
      donnees = await charger((signal) => {
        if (cle === 'encaissements') return obtenir('compta/paiements', { du, au, mode: etat.mode, type: etat.type, page: etat.page }, { signal });
        if (cle === 'depenses') return obtenir('compta/depenses', { du, au, categorie: etat.categorie, page: etat.page }, { signal });
        if (cle === 'clotures') return obtenir('caisse/sessions', { page: etat.page }, { signal });
        return obtenir('compta/resume', { du, au }, { signal });
      });
      if (cle !== section()) return;
      if (cle === 'encaissements') dessinerEncaissements(donnees);
      else if (cle === 'depenses') dessinerDepenses(donnees);
      else if (cle === 'clotures') dessinerClotures(donnees);
      else dessinerResume(donnees);
    } catch (erreur) {
      if (estAnnulation(erreur) || (silencieux && donnees)) return;
      remplacer(zoneContenu, h('div', { class: 'g-carte' }, erreurChargement(erreur.message, () => recharger())));
    }
  }

  function toutDessiner() {
    dessinerOnglets();
    dessinerPeriode();
    const cle = section();
    if (cle === 'encaissements') dessinerOutilsEncaissements();
    else if (cle === 'depenses') dessinerOutilsDepenses();
    else remplacer(zoneOutils);
    recharger();
  }

  toutDessiner();

  return {
    surParams(nouveaux) {
      etat = { ...nouveaux };
      toutDessiner();
    },
    surPouls(cles) {
      if (section() !== 'exports' && cles.some((c) => ['compta', 'commandes'].includes(c))) recharger({ silencieux: true });
    },
  };
}

