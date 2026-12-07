// Liste des clients : recherche, nombre de commandes, total acheté, dernière
// commande. Un clic ouvre la fiche dans le tiroir (paramètre « client »).

import { h, remplacer } from '../../librairie/commun/dom.js';
import { prix, relatif, date, nombre } from '../../librairie/commun/format.js';
import { obtenir, lien } from '../api.js';
import { peut } from '../etat.js';
import { majParams, ouvrirClient } from '../routeur.js';
import {
  entetePage, chargement, vide, erreurChargement, bouton, avatar, pastille, aide,
} from '../ui/elements.js';
import { toast } from '../ui/toasts.js';
import { tableau } from '../ui/tableau.js';
import { pagination } from '../ui/pagination.js';
import {
  chargeurUnique, estAnnulation, champRecherche, nomComplet, cellule, lienExport,
} from './partage.js';

export function monter(conteneur, { params }) {
  let etat = { ...params };
  let donnees = null;
  const charger = chargeurUnique();

  const zoneListe = h('div', { class: 'g-carte g-carte-plate' }, chargement('Chargement des clients'));
  const recherche = champRecherche({
    valeur: etat.q || '',
    placeholder: 'Nom, courriel ou téléphone',
    etiquette: 'Rechercher un client',
    surSaisie: (q) => majParams({ q, page: null }, { remplacer: true }),
  });

  const actions = peut('clients.gerer')
    ? [lienExport('Exporter (CSV)', lien('export', { type: 'clients' }), {
      surErreur: (message) => message && toast("L'export n'a pas pu être préparé", { type: 'attention', texte: message }),
    })]
    : [];

  conteneur.append(h('div', { class: 'g-page' },
    entetePage('Clients', {
      sousTitre: 'Les personnes qui ont commandé en ligne, par téléphone ou acheté au comptoir avec leurs coordonnées.',
      actions,
    }),
    h('div', { class: 'g-outils' }, recherche.element),
    zoneListe,
    aide('Une fiche est créée toute seule à la première commande. Les coordonnées servent seulement à la librairie : ne les copiez pas ailleurs.')));

  function dessiner() {
    const liste = donnees?.clients ?? [];
    remplacer(zoneListe,
      tableau({
        legende: 'Liste des clients',
        colonnes: [
          {
            cle: 'nom',
            titre: 'Client',
            principale: true,
            rendu: (c) => h('span', { class: 'g-cellule-avec-avatar' },
              avatar(c.anonymise ? '?' : nomComplet(c), { taille: 34 }),
              cellule(c.anonymise ? 'Client anonymisé' : (nomComplet(c) || 'Sans nom'), c.anonymise ? '' : (c.courriel || ''))),
          },
          { cle: 'telephone', titre: 'Téléphone', rendu: (c) => (c.telephone ? h('span', { class: 'g-nombre' }, c.telephone) : h('span', { class: 'g-manque' }, 'non renseigné')) },
          { cle: 'nb_commandes', titre: 'Commandes', droite: true, rendu: (c) => h('span', { class: 'g-nombre' }, nombre(c.nb_commandes ?? 0)) },
          {
            cle: 'total', titre: 'Total acheté', droite: true, rendu: (c) => (c.total_cents === null || c.total_cents === undefined ? '' : h('span', { class: 'g-nombre' }, prix(c.total_cents))),
          },
          {
            cle: 'derniere',
            titre: 'Dernière commande',
            rendu: (c) => (c.derniere_commande_le ? h('span', { title: date(c.derniere_commande_le) }, relatif(c.derniere_commande_le)) : h('span', { class: 'g-manque' }, 'aucune')),
          },
          { cle: 'etat', titre: '', mobile: false, rendu: (c) => (c.anonymise ? pastille('Anonymisé', 'gris') : '') },
        ],
        lignes: liste,
        surClic: (c) => ouvrirClient(c.id),
        classeLigne: (c) => (c.anonymise ? 'est-attenue' : ''),
        vide: vide(
          etat.q ? 'Aucun client ne correspond' : 'Aucun client pour le moment',
          etat.q ? 'Vérifiez l\'orthographe ou cherchez par courriel ou téléphone.' : 'Les fiches apparaîtront ici avec les premières commandes.',
          etat.q ? bouton('Effacer la recherche', { onClick: () => majParams({ q: null, page: null }) }) : null,
        ),
      }),
      donnees?.pagination ? h('div', { class: 'g-carte-pied' }, pagination(donnees.pagination, (n) => majParams({ page: n }), { unite: 'clients' })) : null);
  }

  async function recharger({ silencieux = false } = {}) {
    if (!silencieux) remplacer(zoneListe, chargement('Chargement des clients'));
    try {
      donnees = await charger((signal) => obtenir('clients', { q: etat.q, page: etat.page }, { signal }));
      dessiner();
    } catch (erreur) {
      if (estAnnulation(erreur) || (silencieux && donnees)) return;
      remplacer(zoneListe, erreurChargement(erreur.message, () => recharger()));
    }
  }

  recharger();

  return {
    surParams(nouveaux) {
      etat = { ...nouveaux };
      if (document.activeElement !== recherche.entree) recherche.entree.value = etat.q || '';
      recharger();
    },
    surPouls(cles) {
      if (cles.includes('commandes')) recharger({ silencieux: true });
    },
  };
}
