// Journal d'activité (administrateur) : qui a fait quoi, quand. Filtre par
// personne et par type d'élément ; un lien ouvre l'élément concerné.

import { h, remplacer } from '../../librairie/commun/dom.js';
import { heure, date, aujourdhui } from '../../librairie/commun/format.js';
import { obtenir } from '../api.js';
import { peut } from '../etat.js';
import { majParams, ouvrirCommande, ouvrirClient } from '../routeur.js';
import {
  entetePage, chargement, vide, erreurChargement, avatar, bouton, aide,
} from '../ui/elements.js';
import { pagination } from '../ui/pagination.js';
import { decalerJour } from '../calculs.js';
import { chargeurUnique, estAnnulation, selectFiltre } from './partage.js';

const ENTITES = {
  commande: 'Commandes',
  paiement: 'Paiements',
  livre: 'Livres',
  auteur: 'Auteurs',
  categorie: 'Catégories',
  fournisseur: 'Fournisseurs',
  stock: 'Stock',
  reception: 'Réceptions',
  client: 'Clients',
  alerte: "Listes d'attente",
  caisse: 'Caisse',
  depense: 'Dépenses',
  reglages: 'Réglages',
  utilisateur: 'Équipe',
};

function jourDe(valeur) {
  return String(valeur || '').slice(0, 10);
}

function titreJour(jour) {
  const auj = aujourdhui();
  if (jour === auj) return 'Aujourd\'hui';
  if (jour === decalerJour(auj, -1)) return 'Hier';
  return date(jour);
}

function lienEntite(e) {
  if (!e.entite_id) return null;
  if (e.entite === 'commande') return bouton('Voir la commande', { type: 'fantome', petit: true, onClick: () => ouvrirCommande(e.entite_id) });
  if (e.entite === 'client' && peut('clients.voir')) return bouton('Voir le client', { type: 'fantome', petit: true, onClick: () => ouvrirClient(e.entite_id) });
  if (e.entite === 'livre') return h('a', { class: 'g-btn g-btn-fantome g-btn-petit', href: `#/catalogue/${e.entite_id}` }, h('span', {}, 'Voir le livre'));
  return null;
}

export function monter(conteneur, { params }) {
  let etat = { ...params };
  let donnees = null;
  let personnes = [];
  const charger = chargeurUnique();

  const zoneFiltres = h('div', { class: 'g-outils' });
  const zoneListe = h('div', { class: 'g-carte' }, chargement('Chargement du journal'));

  conteneur.append(h('div', { class: 'g-page g-page-etroite' },
    entetePage('Journal d\'activité', {
      sousTitre: 'Tout ce qui a été fait dans la gestion, du plus récent au plus ancien.',
    }),
    zoneFiltres,
    zoneListe,
    aide('Le journal ne peut pas être modifié. Il ne contient pas de coordonnées de clients, seulement des références.')));

  function dessinerFiltres() {
    const filtrePersonne = selectFiltre({
      etiquette: 'Personne',
      valeur: etat.utilisateur_id || '',
      options: [{ valeur: '', texte: 'Toute l\'équipe' }, ...personnes.map((p) => ({ valeur: String(p.id), texte: p.nom }))],
      surChange: (v) => majParams({ utilisateur_id: v, page: null }),
    });
    const filtreEntite = selectFiltre({
      etiquette: 'Élément',
      valeur: etat.entite || '',
      options: [{ valeur: '', texte: 'Tous les éléments' }, ...Object.entries(ENTITES).map(([valeur, texte]) => ({ valeur, texte }))],
      surChange: (v) => majParams({ entite: v, page: null }),
    });
    remplacer(zoneFiltres, personnes.length ? filtrePersonne.element : null, filtreEntite.element);
  }

  function dessiner() {
    const entrees = donnees?.entrees ?? [];
    if (!entrees.length) {
      const filtres = etat.utilisateur_id || etat.entite;
      remplacer(zoneListe, vide(
        filtres ? 'Rien ne correspond' : 'Le journal est vide',
        filtres ? 'Essayez un autre filtre.' : 'Les actions de l\'équipe apparaîtront ici.',
        filtres ? bouton('Retirer les filtres', { onClick: () => majParams({ utilisateur_id: null, entite: null, page: null }) }) : null,
      ));
      return;
    }
    const groupes = new Map();
    for (const e of entrees) {
      const jour = jourDe(e.date);
      if (!groupes.has(jour)) groupes.set(jour, []);
      groupes.get(jour).push(e);
    }
    remplacer(zoneListe,
      [...groupes.entries()].map(([jour, liste]) => h('section', { class: 'g-journal-jour' },
        h('h2', { class: 'g-journal-titre' }, titreJour(jour)),
        h('ol', { class: 'g-liste' }, liste.map((e) => h('li', {},
          h('div', { class: 'g-liste-item g-journal-entree' },
            h('span', { class: 'g-journal-heure g-nombre' }, heure(e.date)),
            avatar(e.utilisateur || 'Système', { taille: 30 }),
            h('span', { class: 'g-liste-item-textes' },
              h('span', { class: 'g-journal-texte' }, e.texte || e.action),
              h('span', { class: 'g-liste-item-sous' }, e.utilisateur || 'Système')),
            lienEntite(e))))))),
      donnees?.pagination ? h('div', { class: 'g-journal-pied' }, pagination(donnees.pagination, (n) => majParams({ page: n }), { unite: 'actions' })) : null);
  }

  async function recharger({ silencieux = false } = {}) {
    if (!silencieux) remplacer(zoneListe, chargement('Chargement du journal'));
    try {
      donnees = await charger((signal) => obtenir('journal', { utilisateur_id: etat.utilisateur_id, entite: etat.entite, page: etat.page }, { signal }));
      dessiner();
    } catch (erreur) {
      if (estAnnulation(erreur) || (silencieux && donnees)) return;
      remplacer(zoneListe, erreurChargement(erreur.message, () => recharger()));
    }
  }

  async function chargerPersonnes() {
    if (!peut('equipe.gerer')) return;
    try {
      const reponse = await obtenir('equipe');
      personnes = [...(reponse.utilisateurs || [])].sort((a, b) => a.nom.localeCompare(b.nom, 'fr'));
      dessinerFiltres();
    } catch {
      // Sans la liste de l'équipe, le filtre par personne n'est simplement pas proposé.
    }
  }

  dessinerFiltres();
  chargerPersonnes();
  recharger();

  return {
    surParams(nouveaux) {
      etat = { ...nouveaux };
      dessinerFiltres();
      recharger();
    },
    surPouls(cles) {
      // Nouvelle action quelque part : on rafraîchit la première page seulement.
      if (!etat.page || etat.page === '1') {
        if (cles.some((c) => ['commandes', 'catalogue', 'stock', 'compta', 'reglages', 'equipe'].includes(c))) recharger({ silencieux: true });
      }
    },
  };
}
