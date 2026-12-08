// Stock : inventaire (tablettes, réservés, disponibles, valeur), réceptions
// passées, historique des mouvements, ajustements avec motif.

import { h, remplacer } from '../../librairie/commun/dom.js';
import {
  prix, date, dateHeure, normaliser, pluriel, nombre,
} from '../../librairie/commun/format.js';
import { TYPE_MOUVEMENT, libelle } from '../../librairie/commun/libelles.js';
import { obtenir, poster, ErreurApi } from '../api.js';
import { peut, poulsMaintenant } from '../etat.js';
import { majParams, naviguer, ouvrirCommande } from '../routeur.js';
import {
  entetePage, bouton, lienBouton, onglets, chargement, erreurChargement, vide, pastilleDispo, bandeau, aide, menuPlus,
} from '../ui/elements.js';
import { tableau } from '../ui/tableau.js';
import { pagination } from '../ui/pagination.js';
import { champ, segments, erreurChamp } from '../ui/champs.js';
import { modaleFormulaire, ouvrirModale, confirmer } from '../ui/modale.js';
import { succes, toast } from '../ui/toasts.js';
import { traiterErreur } from '../ui/erreurs.js';
import {
  chargeurUnique, estAnnulation, champRecherche, selectFiltre, dateFiltre, cellule, titreAvecSerie,
} from './partage.js';

/**
 * Fenêtre d'ajustement du stock d'un livre (correction, perte, don, retour au
 * fournisseur). Gère la baisse sous le réservé : on propose alors de retirer
 * les réservations des commandes les plus récentes.
 */
export function ajusterStock(livre, apres) {
  const idLivre = livre.livre_id ?? livre.id;
  let type = 'ajustement';
  let sens = 'retirer';
  let desallouer = false;
  const zoneSens = h('div');
  const zoneAvertissement = h('div');

  const dessinerSens = () => {
    remplacer(zoneSens, type === 'ajustement'
      ? segments({
        libelle: 'Correction', nom: 'sens', valeur: sens,
        options: [{ valeur: 'ajouter', texte: 'Ajouter des exemplaires' }, { valeur: 'retirer', texte: 'Retirer des exemplaires' }],
        surChange: (v) => {
          sens = v;
          oublierConfirmation();
        },
      })
      : null);
  };

  // La confirmation « retirer les réservations » ne vaut que pour la quantité vue au moment du refus.
  function oublierConfirmation() {
    if (!desallouer) return;
    desallouer = false;
    remplacer(zoneAvertissement);
    remplacer(modale.boutonOk, h('span', {}, 'Enregistrer'));
    modale.boutonOk.classList.replace('g-btn-danger', 'g-btn-primaire');
  }

  const modale = modaleFormulaire({
    titre: 'Ajuster le stock',
    sousTitre: `${livre.titre} : ${livre.stock_physique ?? 0} sur les tablettes, dont ${livre.stock_reserve ?? 0} réservé${(livre.stock_reserve ?? 0) > 1 ? 's' : ''}`,
    ok: 'Enregistrer',
    champs: [
      segments({
        libelle: 'Raison',
        nom: 'type',
        valeur: type,
        options: [
          { valeur: 'ajustement', texte: 'Correction' },
          { valeur: 'perte', texte: 'Perte ou abîmé' },
          { valeur: 'don', texte: 'Don' },
          { valeur: 'retour_fournisseur', texte: 'Retour au fournisseur' },
        ],
        surChange: (v) => {
          type = v;
          dessinerSens();
          oublierConfirmation();
        },
      }),
      zoneSens,
      champ({ libelle: 'Nombre d\'exemplaires', nom: 'quantite', type: 'number', requis: true, min: 1, max: 9999, inputmode: 'numeric' }),
      champ({ libelle: 'Motif', nom: 'note', type: 'textarea', rangees: 2, requis: true, longueurMax: 500, placeholder: 'Ce qui s\'est passé, en quelques mots' }),
      zoneAvertissement,
      aide('Un ajout de stock sert d\'abord les commandes en attente de ce livre, dans l\'ordre d\'arrivée.'),
    ],
    soumettre: async (formulaire) => {
      const n = Number.parseInt(formulaire.elements.quantite.value, 10);
      const note = formulaire.elements.note.value.trim();
      if (!Number.isFinite(n) || n <= 0) {
        erreurChamp(formulaire, 'quantite', 'Entrez un nombre plus grand que zéro.');
        return false;
      }
      if (!note) {
        erreurChamp(formulaire, 'note', 'Le motif est obligatoire.');
        return false;
      }
      const quantite = type === 'ajustement' && sens === 'ajouter' ? n : -n;
      try {
        const reponse = await poster('stock/ajuster', {
          livre_id: idLivre, type, quantite, note, desallouer,
        });
        poulsMaintenant();
        succes('Stock ajusté', { texte: `${livre.titre} : ${quantite > 0 ? '+' : ''}${quantite}` });
        if (reponse.desallouees?.length) {
          toast('Commandes repassées en attente', { type: 'attention', texte: reponse.desallouees.join(', '), duree: 12000 });
        }
        apres?.(reponse);
        return true;
      } catch (erreur) {
        if (erreur instanceof ErreurApi && erreur.statut === 409 && erreur.code === 'sous_reserve') {
          desallouer = true;
          remplacer(zoneAvertissement, bandeau(`${erreur.message} Si vous confirmez, les réservations des commandes les plus récentes seront retirées : elles repasseront « en attente du livre » et l'équipe en sera avertie.`, { type: 'attention' }));
          remplacer(modale.boutonOk, h('span', {}, 'Confirmer et retirer les réservations'));
          modale.boutonOk.classList.replace('g-btn-primaire', 'g-btn-danger');
          return false;
        }
        throw erreur;
      }
    },
  });
  modale.formulaire.elements.quantite.addEventListener('input', oublierConfirmation);
  dessinerSens();
  return modale;
}

const ONGLETS = [
  { cle: 'inventaire', texte: 'Inventaire' },
  { cle: 'receptions', texte: 'Réceptions' },
  { cle: 'mouvements', texte: 'Mouvements' },
];

export function monter(conteneur, { params }) {
  let etat = { ...params };
  let onglet = ONGLETS.some((o) => o.cle === etat.onglet) ? etat.onglet : 'inventaire';
  let stock = null;
  const charger = chargeurUnique();
  const gererStock = peut('stock.gerer');

  const zoneOnglets = h('div');
  const zoneContenu = h('div');

  conteneur.append(h('div', { class: 'g-page' },
    entetePage('Stock', {
      sousTitre: 'Combien d\'exemplaires sont sur les tablettes, combien sont réservés pour des commandes, et ce qui peut encore être vendu.',
      actions: gererStock ? [
        lienBouton('Compter le stock', '#/stock/inventaire', { icone: 'stock' }),
        lienBouton('Recevoir des livres', '#/stock/reception', { type: 'primaire', icone: 'plus' }),
        menuPlus([{ texte: 'Recalculer les réservations', icone: 'actualiser', fn: recalculer }], { seulementIcone: true, texte: 'Autres actions' }),
      ] : [],
    }),
    zoneOnglets,
    zoneContenu));

  function dessinerOnglets() {
    remplacer(zoneOnglets, onglets(ONGLETS, onglet, {
      etiquette: 'Sections du stock',
      surChoix: (cle) => majParams({ onglet: cle, page: null }, { remplacer: true }),
    }));
  }

  async function chargerStock() {
    const reponse = await obtenir('stock');
    stock = reponse;
    return reponse;
  }

  /* ---------- Inventaire ---------- */

  // La recherche reste en place pendant la frappe ; seuls les chiffres et le tableau sont redessinés.
  let zoneKpi = null;
  let zoneTableau = null;
  const rechercheInventaire = champRecherche({
    valeur: etat.q || '', placeholder: 'Titre ou auteur', etiquette: 'Chercher dans le stock', delai: 120,
    surSaisie: (q) => majParams({ q }, { remplacer: true }),
  });

  function vueInventaire({ silencieux = false } = {}) {
    if (!zoneTableau || !zoneContenu.contains(zoneTableau)) {
      zoneKpi = h('div', { class: 'g-grille g-grille-kpi' });
      zoneTableau = h('div', { class: 'g-carte g-carte-plate' }, chargement('Chargement du stock'));
      remplacer(zoneContenu, h('div', { class: 'g-pile' }, zoneKpi, h('div', { class: 'g-outils' }, rechercheInventaire.element), zoneTableau));
    } else if (!silencieux) {
      remplacer(zoneTableau, chargement('Chargement du stock'));
    }
    charger(() => chargerStock()).then(() => dessinerInventaire()).catch((erreur) => {
      if (estAnnulation(erreur) || (silencieux && stock)) return;
      remplacer(zoneTableau, erreurChargement(erreur.message, () => vueInventaire()));
    });
  }

  function estFaible(l) {
    return l.suivi_stock && l.disponible <= l.seuil_alerte;
  }

  function dessinerInventaire() {
    if (!zoneTableau) return;
    const cle = normaliser(etat.q);
    const faibles = etat.faible === '1';
    const livres = (stock.livres || []).filter((l) => {
      if (faibles && !estFaible(l)) return false;
      return !cle || normaliser(`${titreAvecSerie(l)} ${l.auteur || ''}`).includes(cle);
    });
    const nbFaibles = (stock.livres || []).filter(estFaible).length;
    const totaux = stock.totaux || {};
    const avecValeurs = totaux.valeur_cents !== null && totaux.valeur_cents !== undefined;

    remplacer(zoneKpi,
      h('div', { class: 'g-carte g-kpi' }, h('span', { class: 'g-kpi-libelle' }, 'Exemplaires sur les tablettes'), h('span', { class: 'g-kpi-valeur' }, nombre(totaux.exemplaires ?? 0))),
      avecValeurs
        ? h('div', { class: 'g-carte g-kpi' }, h('span', { class: 'g-kpi-libelle' }, 'Valeur du stock'), h('span', { class: 'g-kpi-valeur' }, prix(totaux.valeur_cents)), h('span', { class: 'g-kpi-note' }, 'Au prix coûtant moyen'))
        : null,
      h('button', {
        type: 'button',
        class: ['g-carte', 'g-kpi', 'g-kpi-bouton', nbFaibles && 'g-kpi-alerte', faibles && 'est-actif'],
        'aria-pressed': faibles ? 'true' : 'false',
        onClick: () => majParams({ faible: faibles ? null : '1' }, { remplacer: true }),
      }, h('span', { class: 'g-kpi-libelle' }, 'Stock faible'), h('span', { class: 'g-kpi-valeur' }, String(nbFaibles)), h('span', { class: 'g-kpi-note' }, faibles ? 'Touchez pour tout revoir' : 'Touchez pour les voir seuls')));

    const colonnes = [
      { cle: 'titre', titre: 'Livre', principale: true, rendu: (l) => cellule(titreAvecSerie(l), l.auteur || '') },
      { cle: 'physique', titre: 'Tablettes', droite: true, rendu: (l) => (l.suivi_stock ? String(l.stock_physique) : '-') },
      { cle: 'reserve', titre: 'Réservés', droite: true, rendu: (l) => (l.suivi_stock ? String(l.stock_reserve) : '-') },
      {
        cle: 'dispo', titre: 'Disponibles', droite: true,
        rendu: (l) => (l.suivi_stock ? h('strong', { class: estFaible(l) ? 'g-orange-texte' : '' }, String(l.disponible)) : h('span', { class: 'g-secondaire' }, 'non suivi')),
      },
      { cle: 'attente', titre: 'En précommande', droite: true, rendu: (l) => (l.en_attente ? h('span', { class: 'g-orange-texte g-fort' }, String(l.en_attente)) : '0') },
      { cle: 'seuil', titre: 'Seuil', droite: true, mobile: false, rendu: (l) => String(l.seuil_alerte ?? 0) },
      avecValeurs ? { cle: 'valeur', titre: 'Valeur', droite: true, rendu: (l) => cellule(prix(l.valeur_cents ?? 0), Number.isFinite(l.cout_moyen_cents) ? `${prix(l.cout_moyen_cents)} l'unité` : '') } : null,
      { cle: 'enligne', titre: 'En ligne', mobile: false, rendu: (l) => pastilleDispo(l.disponibilite) },
      gererStock ? {
        cle: 'actions', titre: 'Actions', classe: 'g-col-actions',
        rendu: (l) => bouton('Ajuster', { type: 'fantome', petit: true, icone: 'crayon', onClick: () => ajusterStock(l, () => vueInventaire({ silencieux: true })) }),
      } : null,
    ].filter(Boolean);

    remplacer(zoneTableau, tableau({
      legende: 'Inventaire',
      lignes: livres,
      idLigne: (l) => l.livre_id,
      surClic: (l) => naviguer(`/catalogue/${l.livre_id}`),
      classeLigne: (l) => (estFaible(l) ? 'est-alerte' : ''),
      colonnes,
      vide: vide(faibles ? 'Aucun livre en stock faible' : 'Aucun livre trouvé', faibles ? 'Tout va bien de ce côté.' : 'Essayez un autre mot.'),
    }));
  }

  /* ---------- Réceptions ---------- */

  async function vueReceptions({ silencieux = false } = {}) {
    if (!silencieux) remplacer(zoneContenu, h('div', { class: 'g-carte' }, chargement('Chargement des réceptions')));
    try {
      const reponse = await charger((signal) => obtenir('receptions', { page: etat.page }, { signal }));
      remplacer(zoneContenu, h('div', { class: 'g-carte g-carte-plate' },
        tableau({
          legende: 'Réceptions de livres',
          lignes: reponse.receptions || [],
          surClic: (r) => detailReception(r.id),
          colonnes: [
            { cle: 'date', titre: 'Date', principale: true, rendu: (r) => cellule(date(r.date), r.fournisseur || 'Fournisseur non précisé') },
            { cle: 'facture', titre: 'Facture', rendu: (r) => r.reference_facture || h('span', { class: 'g-secondaire' }, 'aucune') },
            { cle: 'nb', titre: 'Exemplaires', droite: true, rendu: (r) => String(r.nb_exemplaires ?? 0) },
            { cle: 'total', titre: 'Total', droite: true, rendu: (r) => (r.total_cents !== null && r.total_cents !== undefined ? prix(r.total_cents) : '') },
            { cle: 'par', titre: 'Par', mobile: false, rendu: (r) => h('span', { class: 'g-secondaire' }, r.utilisateur || '') },
          ],
          vide: vide('Aucune réception', 'Chaque arrivée de livres enregistrée apparaîtra ici.', gererStock ? lienBouton('Recevoir des livres', '#/stock/reception', { type: 'primaire', icone: 'plus' }) : null),
        }),
        reponse.pagination ? h('div', { class: 'g-carte-pied' }, pagination(reponse.pagination, (n) => majParams({ page: n }), { unite: 'réception' })) : null));
    } catch (erreur) {
      if (estAnnulation(erreur) || silencieux) return;
      remplacer(zoneContenu, h('div', { class: 'g-carte' }, erreurChargement(erreur.message, () => vueReceptions())));
    }
  }

  async function detailReception(id) {
    const modale = ouvrirModale({ titre: 'Réception', taille: 'grande', corps: [chargement()] });
    try {
      const { reception: r } = await obtenir('receptions/detail', { id });
      modale.definirCorps(
        h('div', { class: 'g-infos' },
          info('Date', date(r.date)),
          info('Fournisseur', r.fournisseur || 'Non précisé'),
          info('Facture', r.reference_facture || 'Aucune'),
          info('Enregistrée par', r.utilisateur || ''),
          info('Dépense', r.depense_id ? 'Ajoutée aux dépenses' : 'Aucune dépense liée')),
        r.note ? h('p', { class: 'g-note-client' }, r.note) : null,
        tableau({
          legende: 'Livres reçus',
          lignes: r.lignes || [],
          idLigne: (l) => l.livre_id,
          colonnes: [
            { cle: 'titre', titre: 'Livre', principale: true, rendu: (l) => titreAvecSerie(l) },
            { cle: 'q', titre: 'Quantité', droite: true, rendu: (l) => String(l.quantite) },
            { cle: 'cout', titre: 'Coût unitaire', droite: true, rendu: (l) => prix(l.cout_unitaire_cents) },
            { cle: 'total', titre: 'Total', droite: true, rendu: (l) => prix(l.cout_unitaire_cents * l.quantite) },
          ],
        }),
        r.total_cents !== null && r.total_cents !== undefined ? h('p', { class: 'g-total-ligne' }, `Total : ${prix(r.total_cents)}`) : null,
      );
    } catch (erreur) {
      modale.definirCorps(erreurChargement(erreur.message));
    }
  }

  function info(titre, valeur) {
    return h('div', { class: 'g-info' }, h('span', { class: 'g-info-libelle' }, titre), h('span', { class: 'g-info-valeur' }, valeur));
  }

  /* ---------- Mouvements ---------- */

  async function vueMouvements({ silencieux = false } = {}) {
    if (!silencieux) remplacer(zoneContenu, h('div', { class: 'g-carte' }, chargement('Chargement des mouvements')));
    try {
      if (!stock) await chargerStock();
      const reponse = await charger((signal) => obtenir('stock/mouvements', {
        livre_id: etat.livre, type: etat.type, du: etat.du, au: etat.au, page: etat.page,
      }, { signal }));
      const titres = new Map((stock.livres || []).map((l) => [l.livre_id, titreAvecSerie(l)]));
      const filtreLivre = selectFiltre({
        etiquette: 'Livre',
        valeur: etat.livre,
        classe: 'g-champ-filtre g-champ-large',
        options: [{ valeur: '', texte: 'Tous les livres' }, ...(stock.livres || []).map((l) => ({ valeur: String(l.livre_id), texte: titreAvecSerie(l) }))],
        surChange: (v) => majParams({ livre: v, page: null }),
      });
      const filtreType = selectFiltre({
        etiquette: 'Type',
        valeur: etat.type,
        options: [{ valeur: '', texte: 'Tous les types' }, ...Object.entries(TYPE_MOUVEMENT).map(([valeur, texte]) => ({ valeur, texte }))],
        surChange: (v) => majParams({ type: v, page: null }),
      });
      const du = dateFiltre({ etiquette: 'Depuis le', valeur: etat.du, surChange: (v) => majParams({ du: v, page: null }) });
      const au = dateFiltre({ etiquette: 'Jusqu\'au', valeur: etat.au, surChange: (v) => majParams({ au: v, page: null }) });
      const tousLivres = !etat.livre;

      remplacer(zoneContenu, h('div', { class: 'g-pile' },
        h('div', { class: 'g-outils' }, filtreLivre.element, filtreType.element, h('div', { class: 'g-periode' }, du.element, h('span', { class: 'g-periode-a' }, 'au'), au.element)),
        h('div', { class: 'g-carte g-carte-plate' },
          tableau({
            legende: 'Mouvements de stock',
            lignes: reponse.mouvements || [],
            colonnes: [
              { cle: 'date', titre: 'Date', principale: true, rendu: (m) => cellule(dateHeure(m.date), libelle(TYPE_MOUVEMENT, m.type)) },
              tousLivres ? { cle: 'livre', titre: 'Livre', rendu: (m) => m.livre?.titre ?? m.titre ?? titres.get(m.livre_id) ?? '' } : null,
              {
                cle: 'q', titre: 'Quantité', droite: true,
                rendu: (m) => h('span', { class: ['g-mouvement-signe', m.quantite < 0 ? 'est-negatif' : 'est-positif'] }, m.quantite > 0 ? `+${m.quantite}` : String(m.quantite)),
              },
              { cle: 'apres', titre: 'Stock après', droite: true, rendu: (m) => String(m.stock_apres) },
              {
                cle: 'lien', titre: 'Pour',
                // Le tiroir s'ouvre par-dessus le stock, sans quitter l'écran.
                rendu: (m) => (m.commande ? h('button', { type: 'button', class: 'g-lien-bouton g-ref', onClick: () => ouvrirCommande(m.commande.id) }, m.commande.reference) : (m.reception_id ? 'Réception' : '')),
              },
              { cle: 'note', titre: 'Motif', rendu: (m) => cellule(m.note || '', m.utilisateur || '') },
            ].filter(Boolean),
            vide: vide('Aucun mouvement', 'Aucun mouvement ne correspond à ces filtres.'),
          }),
          reponse.pagination ? h('div', { class: 'g-carte-pied' }, pagination(reponse.pagination, (n) => majParams({ page: n }), { unite: 'mouvement' })) : null)));
    } catch (erreur) {
      if (estAnnulation(erreur) || silencieux) return;
      remplacer(zoneContenu, h('div', { class: 'g-carte' }, erreurChargement(erreur.message, () => vueMouvements())));
    }
  }

  async function recalculer() {
    const ok = await confirmer({
      titre: 'Recalculer les réservations ?',
      message: 'Le nombre d\'exemplaires réservés de chaque livre est recompté à partir des commandes en cours. À faire seulement si un chiffre semble faux.',
      ok: 'Recalculer',
    });
    if (!ok) return;
    try {
      const reponse = await poster('stock/recalculer', {});
      const corriges = reponse.corriges || [];
      if (!corriges.length) succes('Tout était juste', { texte: 'Aucune réservation à corriger.' });
      else {
        const titres = new Map((stock?.livres || []).map((l) => [l.livre_id, titreAvecSerie(l)]));
        ouvrirModale({
          titre: 'Réservations corrigées',
          taille: 'petite',
          corps: [h('ul', { class: 'g-liste' }, corriges.map((c) => h('li', { class: 'g-liste-item' },
            h('span', { class: 'g-liste-item-textes' }, h('span', { class: 'g-liste-item-titre' }, titres.get(c.livre_id) || `Livre n° ${c.livre_id}`)),
            h('span', { class: 'g-liste-item-valeur' }, `${c.avant} devient ${c.apres}`))))],
        });
      }
      poulsMaintenant();
      afficher({ silencieux: true });
    } catch (erreur) {
      traiterErreur(erreur);
    }
  }

  function afficher(options) {
    dessinerOnglets();
    if (onglet === 'receptions') vueReceptions(options);
    else if (onglet === 'mouvements') vueMouvements(options);
    else vueInventaire(options);
  }

  afficher();

  return {
    surParams(nouveaux) {
      const ancien = onglet;
      etat = { ...nouveaux };
      onglet = ONGLETS.some((o) => o.cle === etat.onglet) ? etat.onglet : 'inventaire';
      // Taper dans la recherche de l'inventaire ne recharge rien : le filtre est local.
      if (onglet === 'inventaire' && ancien === 'inventaire' && stock) {
        if (document.activeElement !== rechercheInventaire.entree) rechercheInventaire.entree.value = etat.q || '';
        dessinerOnglets();
        dessinerInventaire();
        return;
      }
      afficher();
    },
    surPouls(cles) {
      if (cles.some((c) => ['stock', 'catalogue', 'commandes'].includes(c))) {
        stock = onglet === 'inventaire' ? stock : null;
        afficher({ silencieux: true });
      }
    },
  };
}

