// Liste des commandes : étapes en onglets, recherche et filtres, sélection
// pour préparer plusieurs commandes d'un coup, impression des bons.

import { h, remplacer } from '../../librairie/commun/dom.js';
import { icone } from '../../librairie/commun/icones.js';
import { prix, totalOuConfirmer, relatif, dateHeure, pluriel } from '../../librairie/commun/format.js';
import { STATUT_PAIEMENT, CANAL } from '../../librairie/commun/libelles.js';
import { obtenir, poster } from '../api.js';
import { peut, poulsMaintenant } from '../etat.js';
import { majParams, ouvrirCommande } from '../routeur.js';
import {
  entetePage, bouton, lienBouton, onglets, pastilleCommande, pastillePaiement, chargement, vide, erreurChargement, pendant,
} from '../ui/elements.js';
import { tableau, tableauVivant } from '../ui/tableau.js';
import { pagination } from '../ui/pagination.js';
import { modaleFormulaire, ouvrirModale } from '../ui/modale.js';
import { caseACocher } from '../ui/champs.js';
import { toast } from '../ui/toasts.js';
import { traiterErreur } from '../ui/erreurs.js';
import { imprimer, bonPreparation, listePretes } from '../ui/impression.js';
import {
  chargeurUnique, estAnnulation, champRecherche, selectFiltre, dateFiltre, nomLibrairie, nomComplet, cellule,
} from './partage.js';

const ETAPES = [
  { cle: '', texte: 'Toutes' },
  { cle: 'recue', texte: 'À préparer' },
  { cle: 'en_attente_stock', texte: 'En attente du livre' },
  { cle: 'prete', texte: 'Prêtes' },
  { cle: 'remise', texte: 'Remises' },
  { cle: 'annulee', texte: 'Annulées' },
];

const SOUS_TITRES = {
  '': 'Toutes les commandes, en ligne, par téléphone et au comptoir.',
  recue: 'Les livres sont réservés : il reste à les rassembler, puis à marquer la commande prête.',
  en_attente_stock: 'Au moins un livre manque encore. La commande se complète toute seule à la prochaine réception.',
  prete: 'Elles attendent leur client à la table de la librairie.',
  remise: 'Commandes terminées : tout a été remis.',
  annulee: 'Commandes annulées par le client ou par l\'équipe.',
};

/** Exporté pour la caisse et l'écran client : colonnes communes d'une liste de commandes. */
export function colonnesCommandes({ retrait = true } = {}) {
  return [
    {
      cle: 'reference',
      titre: 'Commande',
      principale: true,
      rendu: (c) => h('span', { class: 'g-cellule' },
        h('span', { class: 'g-cellule-titre' },
          h('span', { class: 'g-ref' }, c.reference),
          !c.vue ? h('span', { class: 'g-nouvelle' }, 'Nouvelle') : null,
          c.messages_non_lus ? h('span', { class: 'g-message-non-lu', title: 'Message non lu' }, icone('courriel', { taille: 15 }), String(c.messages_non_lus)) : null),
        h('span', { class: 'g-cellule-sous', title: dateHeure(c.cree_le) }, `${relatif(c.cree_le)}, ${(CANAL[c.canal] || '').toLowerCase()}`)),
    },
    {
      cle: 'client',
      titre: 'Client',
      rendu: (c) => cellule(nomComplet(c.client) || 'Client au comptoir', c.client?.telephone || c.client?.courriel || '', { classeSous: c.client?.telephone ? 'g-sans-coupure' : '' }),
    },
    {
      cle: 'nb_articles',
      titre: 'Livres',
      rendu: (c) => cellule(pluriel(c.nb_articles || 0, 'livre'), c.en_attente ? `${c.en_attente} en attente` : ''),
    },
    {
      cle: 'total',
      titre: 'Total',
      droite: true,
      rendu: (c) => cellule(totalOuConfirmer(c), !c.prix_a_confirmer && c.reste_cents > 0 && c.statut !== 'annulee' ? `Reste ${prix(c.reste_cents)}` : '', { classeTitre: 'g-nombre' }),
    },
    { cle: 'paiement', titre: 'Paiement', rendu: (c) => pastillePaiement(c.statut_paiement, { annulee: c.statut === 'annulee' }) },
    { cle: 'statut', titre: 'Étape', rendu: (c) => pastilleCommande(c.statut, { partiePrete: c.partie_prete }) },
    retrait ? { cle: 'retrait', titre: 'Retrait', mobile: false, rendu: (c) => h('span', { class: 'g-secondaire' }, c.retrait_libelle || '') } : null,
  ].filter(Boolean);
}

export function monter(conteneur, { params }) {
  let etat = { ...params };
  let donnees = null;
  let idsAvant = new Set();
  const choisis = new Set();
  const charger = chargeurUnique();
  const peutGerer = peut('commandes.gerer');

  const zoneOnglets = h('div');
  // Liste mise à jour en direct sans bouger sous le doigt ni perdre le focus.
  const vivant = tableauVivant();
  const zonePagination = h('div');
  const zoneListe = h('div', { class: 'g-carte g-carte-plate g-liste-commandes' }, vivant.element, zonePagination);
  vivant.dessiner(() => chargement('Chargement des commandes'), { direct: true });
  let signatureOnglets = '';
  let signatureDonnees = '';
  const zoneSelection = h('div');
  const sousTitre = h('p', { class: 'g-page-sous-titre' }, SOUS_TITRES[etat.statut || ''] ?? '');

  const recherche = champRecherche({
    valeur: etat.q || '',
    placeholder: ['Référence, nom, courriel ou téléphone', 'Référence, nom, courriel, tél.', 'Réf., nom, courriel, tél.', 'Réf., nom, tél.'],
    etiquette: 'Rechercher une commande',
    surSaisie: (q) => majParams({ q, page: null }, { remplacer: true }),
  });
  const filtrePaiement = selectFiltre({
    etiquette: 'Paiement',
    valeur: etat.paiement,
    options: [{ valeur: '', texte: 'Tous les paiements' }, ...Object.entries(STATUT_PAIEMENT).map(([valeur, texte]) => ({ valeur, texte }))],
    surChange: (paiement) => majParams({ paiement, page: null }),
  });
  const filtreCanal = selectFiltre({
    etiquette: 'Canal',
    valeur: etat.canal,
    options: [{ valeur: '', texte: 'Tous les canaux' }, ...Object.entries(CANAL).map(([valeur, texte]) => ({ valeur, texte }))],
    surChange: (canal) => majParams({ canal, page: null }),
  });
  const filtreTri = selectFiltre({
    etiquette: 'Ordre',
    valeur: etat.tri || 'recentes',
    options: [{ valeur: 'recentes', texte: 'Plus récentes d\'abord' }, { valeur: 'anciennes', texte: 'Plus anciennes d\'abord' }],
    surChange: (tri) => majParams({ tri: tri === 'recentes' ? null : tri, page: null }),
  });
  const du = dateFiltre({ etiquette: 'Depuis le', valeur: etat.du, surChange: (v) => majParams({ du: v, page: null }) });
  const au = dateFiltre({ etiquette: "Jusqu'au", valeur: etat.au, surChange: (v) => majParams({ au: v, page: null }) });

  // Sur téléphone, les filtres se replient derrière un bouton : la première commande reste visible.
  const filtres = h('div', { class: 'g-outils-filtres', id: 'g-filtres-commandes' },
    filtrePaiement.element,
    filtreCanal.element,
    h('div', { class: 'g-periode' }, du.element, h('span', { class: 'g-periode-a', 'aria-hidden': 'true' }, 'au'), au.element),
    filtreTri.element);
  const boutonFiltres = h('button', {
    type: 'button',
    class: 'g-btn g-btn-secondaire g-filtres-bascule',
    'aria-expanded': 'false',
    'aria-controls': 'g-filtres-commandes',
    onClick: () => {
      const ouvert = !filtres.classList.contains('est-ouvert');
      filtres.classList.toggle('est-ouvert', ouvert);
      boutonFiltres.setAttribute('aria-expanded', String(ouvert));
    },
  });
  function majBoutonFiltres() {
    const actifs = [etat.paiement, etat.canal, etat.du, etat.au, etat.tri && etat.tri !== 'recentes'].filter(Boolean).length;
    remplacer(boutonFiltres, h('span', {}, actifs ? `Filtres (${actifs})` : 'Filtres'), icone('chevronBas', { taille: 16 }));
  }
  majBoutonFiltres();

  const page = h('div', { class: 'g-page' },
    h('header', { class: 'g-page-entete' },
      h('div', { class: 'g-page-titres' }, h('h1', { class: 'g-page-titre' }, 'Commandes'), sousTitre),
      h('div', { class: 'g-page-actions' },
        bouton('Liste des prêtes', { icone: 'imprimer', onClick: (e) => imprimerPretes(e.currentTarget), titre: 'Imprimer la liste papier des commandes prêtes' }),
        peutGerer ? lienBouton('Commande par téléphone', '#/commandes/nouvelle', { type: 'primaire', icone: 'plus' }) : null)),
    zoneOnglets,
    h('div', { class: 'g-outils' },
      recherche.element,
      boutonFiltres,
      filtres),
    zoneListe,
    zoneSelection);

  conteneur.append(page);

  function dessinerOnglets() {
    const compteurs = donnees?.compteurs ?? {};
    const signature = JSON.stringify([etat.statut || '', compteurs]);
    if (signature === signatureOnglets) return;
    signatureOnglets = signature;
    remplacer(zoneOnglets, onglets(
      ETAPES.map((e) => ({ ...e, compteur: e.cle && ['recue', 'en_attente_stock', 'prete'].includes(e.cle) ? compteurs[e.cle] ?? 0 : undefined })),
      etat.statut || '',
      { surChoix: (statut) => { choisis.clear(); majParams({ statut, page: null }); }, etiquette: 'Étapes des commandes' },
    ));
  }

  function dessinerSelection() {
    if (!choisis.size) {
      remplacer(zoneSelection);
      return;
    }
    remplacer(zoneSelection, h('div', { class: 'g-selection-barre', role: 'region', 'aria-label': 'Actions sur la sélection' },
      h('span', { class: 'g-selection-texte' }, `${pluriel(choisis.size, 'commande sélectionnée', 'commandes sélectionnées')}`),
      peutGerer ? bouton('Marquer prêtes', { type: 'or', icone: 'coche', onClick: preparerGroupe }) : null,
      bouton('Imprimer les bons', { type: 'secondaire', icone: 'imprimer', onClick: (e) => imprimerBons(e.currentTarget) }),
      bouton('Tout désélectionner', {
        type: 'fantome',
        onClick: () => {
          choisis.clear();
          dessinerListe({ direct: true });
          dessinerSelection();
        },
      })));
  }

  function dessinerListe({ direct = false } = {}) {
    const commandes = donnees?.commandes ?? [];
    const filtresActifs = etat.q || etat.paiement || etat.canal || etat.du || etat.au;
    // On oublie la sélection des commandes qui ne sont plus affichées.
    const presentes = new Set(commandes.map((c) => c.id));
    for (const id of [...choisis]) if (!presentes.has(id)) choisis.delete(id);

    const nouvelles = idsAvant;
    vivant.dessiner(() => tableau({
        legende: 'Liste des commandes',
        colonnes: colonnesCommandes(),
        lignes: commandes,
        surClic: (c) => ouvrirCommande(c.id),
        selection: { choisis, surChange: dessinerSelection },
        classeLigne: (c) => [!c.vue && 'est-nouvelle', nouvelles.size && !nouvelles.has(c.id) && 'g-vient-d-arriver', c.statut === 'annulee' && 'est-attenue'].filter(Boolean).join(' '),
        vide: vide(
          filtresActifs ? 'Aucune commande ne correspond' : 'Aucune commande ici pour le moment',
          filtresActifs ? 'Essayez une autre recherche ou retirez un filtre.' : 'Les nouvelles commandes apparaîtront ici toutes seules.',
          filtresActifs ? bouton('Retirer les filtres', { onClick: () => majParams({ q: null, paiement: null, canal: null, du: null, au: null, page: null }) }) : null,
        ),
      }), { direct });
    remplacer(zonePagination, donnees?.pagination ? h('div', { class: 'g-carte-pied' }, pagination(donnees.pagination, (n) => majParams({ page: n }), { unite: 'commande' })) : null);
    dessinerSelection();
  }

  async function recharger({ silencieux = false } = {}) {
    if (!silencieux) {
      vivant.dessiner(() => chargement('Chargement des commandes'), { direct: true });
      remplacer(zonePagination);
    }
    try {
      const reponse = await charger((signal) => obtenir('commandes', {
        statut: etat.statut, paiement: etat.paiement, canal: etat.canal, q: etat.q, du: etat.du, au: etat.au, page: etat.page, par_page: 25, tri: etat.tri,
      }, { signal }));
      // Le pouls parlait d'autre chose (message lu, autre page) : rien à redessiner.
      const signature = JSON.stringify(reponse);
      if (silencieux && donnees && signature === signatureDonnees) return;
      signatureDonnees = signature;
      idsAvant = silencieux && donnees ? new Set(donnees.commandes.map((c) => c.id)) : new Set();
      donnees = reponse;
      dessinerOnglets();
      dessinerListe({ direct: !silencieux });
    } catch (erreur) {
      if (estAnnulation(erreur)) return;
      if (silencieux && donnees) return;
      vivant.dessiner(() => erreurChargement(erreur.message, () => recharger()), { direct: true });
    }
  }

  async function preparerGroupe() {
    const ids = [...choisis];
    modaleFormulaire({
      titre: 'Marquer prêtes',
      sousTitre: pluriel(ids.length, 'commande sélectionnée', 'commandes sélectionnées'),
      ok: 'Marquer prêtes',
      champs: [
        h('p', {}, 'Seules les commandes dont tous les livres sont réservés passeront à l\'étape « prête ». Les autres resteront telles quelles, avec la raison.'),
        caseACocher({ libelle: 'Prévenir chaque client par courriel', nom: 'notifier', coche: true }),
      ],
      soumettre: async (formulaire) => {
        const reponse = await poster('commandes/preparer-groupe', { ids, notifier: formulaire.elements.notifier.checked });
        choisis.clear();
        poulsMaintenant();
        await recharger({ silencieux: true });
        const faites = reponse.modifiees?.length ?? 0;
        if (faites) toast(`${pluriel(faites, 'commande marquée prête', 'commandes marquées prêtes')}`, { type: 'succes' });
        if (reponse.refusees?.length) {
          ouvrirModale({
            titre: 'Certaines commandes n\'ont pas changé',
            taille: 'petite',
            corps: [h('ul', { class: 'g-liste' }, reponse.refusees.map((r) => h('li', { class: 'g-liste-item' },
              h('span', { class: 'g-liste-item-textes' }, h('span', { class: 'g-liste-item-titre' }, r.reference), h('span', { class: 'g-liste-item-sous' }, r.raison)))))],
          });
        }
      },
    });
  }

  async function imprimerBons(boutonEl) {
    await pendant(boutonEl, async () => {
      try {
        const [reponse, nom] = await Promise.all([obtenir('commandes/impression', { ids: [...choisis].join(',') }), nomLibrairie()]);
        if (!reponse.commandes?.length) {
          toast('Rien à imprimer', { type: 'info' });
          return;
        }
        imprimer(...reponse.commandes.map((c) => bonPreparation(c, nom)));
      } catch (erreur) {
        traiterErreur(erreur);
      }
    });
  }

  async function imprimerPretes(boutonEl) {
    await pendant(boutonEl, async () => {
      try {
        const [reponse, nom] = await Promise.all([obtenir('commandes/impression', { statut: 'prete' }), nomLibrairie()]);
        if (!reponse.commandes?.length) {
          toast('Aucune commande prête', { type: 'info', texte: 'La liste serait vide.' });
          return;
        }
        imprimer(listePretes(reponse.commandes, nom));
      } catch (erreur) {
        traiterErreur(erreur);
      }
    });
  }

  dessinerOnglets();
  recharger();

  return {
    surParams(nouveaux) {
      const changementEtape = (nouveaux.statut || '') !== (etat.statut || '');
      etat = { ...nouveaux };
      if (changementEtape) choisis.clear();
      sousTitre.textContent = SOUS_TITRES[etat.statut || ''] ?? '';
      if (document.activeElement !== recherche.entree) recherche.entree.value = etat.q || '';
      filtrePaiement.select.value = etat.paiement || '';
      filtreCanal.select.value = etat.canal || '';
      filtreTri.select.value = etat.tri || 'recentes';
      du.entree.value = etat.du || '';
      au.entree.value = etat.au || '';
      majBoutonFiltres();
      dessinerOnglets();
      recharger();
    },
    surPouls(cles) {
      if (cles.some((c) => ['commandes', 'messages', 'non_vues', 'messages_non_lus', 'a_preparer'].includes(c))) recharger({ silencieux: true });
    },
  };
}
