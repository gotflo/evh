// Listes d'attente : pour chaque livre épuisé ou à paraître, les personnes
// qui ont demandé à être prévenues. Le courriel part tout seul quand le livre
// redevient disponible ; le bouton permet de les prévenir tout de suite.

import { h, remplacer } from '../../librairie/commun/dom.js';
import { date, pluriel, normaliser } from '../../librairie/commun/format.js';
import { obtenir, poster } from '../api.js';
import { majParams } from '../routeur.js';
import {
  entetePage, onglets, chargement, vide, erreurChargement, couvertureMini, pastille, pastilleDispo, bouton, aide, pendant,
} from '../ui/elements.js';
import { confirmer } from '../ui/modale.js';
import { succes } from '../ui/toasts.js';
import { traiterErreur } from '../ui/erreurs.js';
import { chargeurUnique, estAnnulation, champRecherche, lienCourriel, titreAvecSerie } from './partage.js';

export function monter(conteneur, { params }) {
  let vue = params.vue === 'toutes' ? 'toutes' : 'attente';
  let recherche = '';
  let donnees = null;
  const charger = chargeurUnique();

  const zoneOnglets = h('div');
  const zoneListe = h('div', { class: 'g-pile' }, h('div', { class: 'g-carte' }, chargement('Chargement des listes d\'attente')));
  const champ = champRecherche({
    placeholder: 'Titre ou auteur',
    etiquette: 'Chercher un livre',
    surSaisie: (q) => {
      recherche = q;
      dessiner();
    },
  });

  conteneur.append(h('div', { class: 'g-page g-page-etroite' },
    entetePage('Listes d\'attente', {
      sousTitre: 'Les personnes qui veulent être prévenues quand un livre revient en stock ou paraît.',
    }),
    aide('Le courriel « Le livre est disponible » part tout seul dès qu\'un livre peut de nouveau être commandé. Utilisez le bouton seulement pour prévenir tout de suite.'),
    zoneOnglets,
    h('div', { class: 'g-outils' }, champ.element),
    zoneListe));

  function dessinerOnglets() {
    const livres = donnees?.livres ?? [];
    remplacer(zoneOnglets, onglets([
      { cle: 'attente', texte: 'À prévenir', compteur: livres.filter((l) => (l.en_attente || 0) > 0).length },
      { cle: 'toutes', texte: 'Toutes les listes' },
    ], vue, {
      etiquette: 'Listes d\'attente',
      surChoix: (cle) => majParams({ vue: cle === 'toutes' ? 'toutes' : null }, { remplacer: true }),
    }));
  }

  function correspond(entree) {
    if (!recherche) return true;
    const cible = normaliser(`${entree.livre?.titre || ''} ${entree.livre?.auteur?.nom || ''}`);
    return normaliser(recherche).split(/\s+/).every((mot) => cible.includes(mot));
  }

  function carteLivre(entree) {
    const l = entree.livre || {};
    const enAttente = entree.en_attente || 0;
    const personnes = entree.personnes || [];
    const boutonPrevenir = l.reservable && enAttente > 0
      ? bouton(`Prévenir ${pluriel(enAttente, 'personne')}`, { type: 'primaire', petit: true, icone: 'courriel', onClick: (e) => prevenir(entree, e.currentTarget) })
      : null;

    return h('section', { class: 'g-carte' },
      h('div', { class: 'g-attente' },
        couvertureMini(l.couverture, l.titre, { taille: 'moyenne' }),
        h('div', { class: 'g-attente-textes' },
          h('a', { class: 'g-attente-titre g-lien-discret', href: `#/catalogue/${l.id}` }, l.titre ? titreAvecSerie(l) : 'Livre'),
          l.auteur?.nom ? h('span', { class: 'g-secondaire' }, l.auteur.nom) : null,
          h('div', { class: 'g-attente-chiffres' },
            pastilleDispo(l.disponibilite, l.restants),
            enAttente > 0 ? pastille(`${pluriel(enAttente, 'personne')} à prévenir`, 'orange') : null,
            entree.notifiees ? pastille(`${pluriel(entree.notifiees, 'personne prévenue', 'personnes prévenues')}`, 'vert') : null),
          !l.reservable && enAttente > 0
            ? h('p', { class: 'g-champ-aide' }, 'Le livre ne peut pas encore être commandé : les personnes seront prévenues dès qu\'il le pourra.')
            : null,
          boutonPrevenir ? h('div', { class: 'g-attente-actions' }, boutonPrevenir) : null)),
      personnes.length
        ? h('details', { class: 'g-attente-personnes', dataset: { livre: entree.livre?.id }, open: ouverts.has(entree.livre?.id) },
          h('summary', {}, `Voir ${pluriel(personnes.length, 'inscription')}`),
          h('ul', { class: 'g-liste' }, personnes.map((p) => h('li', {},
            h('div', { class: 'g-liste-item' },
              h('span', { class: 'g-liste-item-textes' },
                h('span', { class: 'g-liste-item-titre' }, p.prenom || 'Sans prénom'),
                lienCourriel(p.courriel),
                h('span', { class: 'g-liste-item-sous' }, `Inscription le ${date(p.cree_le)}`)),
              p.notifiee_le ? pastille(`Avis envoyé le ${date(p.notifiee_le)}`, 'vert') : pastille('En attente', 'orange'))))))
        : null);
  }

  // Listes dépliées par la personne : le rafraîchissement ne les referme pas.
  const ouverts = new Set();
  zoneListe.addEventListener('toggle', (e) => {
    const details = e.target;
    if (!(details instanceof HTMLDetailsElement) || !details.dataset.livre) return;
    const id = Number(details.dataset.livre);
    if (details.open) ouverts.add(id);
    else ouverts.delete(id);
  }, true);

  function dessiner() {
    if (!donnees) return;
    const livres = (donnees.livres ?? [])
      .filter((e) => vue === 'toutes' || (e.en_attente || 0) > 0)
      .filter(correspond);
    if (!livres.length) {
      remplacer(zoneListe, h('div', { class: 'g-carte' }, vide(
        recherche ? 'Aucun livre ne correspond' : (vue === 'attente' ? 'Personne à prévenir' : 'Aucune liste d\'attente'),
        recherche ? 'Essayez un autre mot.' : 'Quand un livre est épuisé, les visiteurs peuvent laisser leur courriel pour être prévenus. Leurs demandes apparaîtront ici.',
      )));
      return;
    }
    remplacer(zoneListe, livres.map(carteLivre));
  }

  async function prevenir(entree, boutonEl) {
    const l = entree.livre;
    const ok = await confirmer({
      titre: 'Prévenir maintenant',
      message: `Un courriel « ${titreAvecSerie(l)} est disponible » partira vers ${pluriel(entree.en_attente, 'personne')} en attente.`,
      ok: 'Envoyer les courriels',
    });
    if (!ok) return;
    await pendant(boutonEl, async () => {
      try {
        const reponse = await poster('alertes/notifier', { livre_id: l.id });
        succes('Courriels en route', { texte: `${pluriel(reponse.en_file ?? entree.en_attente, 'courriel')} dans la file d'envoi.` });
        await recharger({ silencieux: true });
      } catch (erreur) {
        traiterErreur(erreur);
      }
    });
  }

  async function recharger({ silencieux = false } = {}) {
    if (!silencieux) remplacer(zoneListe, h('div', { class: 'g-carte' }, chargement('Chargement des listes d\'attente')));
    try {
      const reponse = await charger((signal) => obtenir('alertes', {}, { signal }));
      // Rien de changé : on ne redessine pas (focus et défilement gardés).
      if (silencieux && donnees && JSON.stringify(reponse) === JSON.stringify(donnees)) return;
      donnees = reponse;
      dessinerOnglets();
      dessiner();
    } catch (erreur) {
      if (estAnnulation(erreur) || (silencieux && donnees)) return;
      remplacer(zoneListe, h('div', { class: 'g-carte' }, erreurChargement(erreur.message, () => recharger())));
    }
  }

  dessinerOnglets();
  recharger();

  return {
    surParams(nouveaux) {
      vue = nouveaux.vue === 'toutes' ? 'toutes' : 'attente';
      dessinerOnglets();
      dessiner();
    },
    surPouls(cles) {
      if (cles.some((c) => ['catalogue', 'stock'].includes(c))) recharger({ silencieux: true });
    },
  };
}
