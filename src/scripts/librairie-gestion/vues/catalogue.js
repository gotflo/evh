// Catalogue : tous les livres (publiés, brouillons, archivés), recherche et
// filtres instantanés, changement de statut groupé, livre du moment,
// duplication, import d'un fichier CSV.

import { h, remplacer } from '../../librairie/commun/dom.js';
import { prix, prixOuConfirmer, normaliser, pluriel } from '../../librairie/commun/format.js';
import { DISPONIBILITE, STATUT_LIVRE } from '../../librairie/commun/libelles.js';
import {
  obtenir, poster, televerser, Operation,
} from '../api.js';
import { peut } from '../etat.js';
import { majParams, naviguer } from '../routeur.js';
import {
  entetePage, bouton, lienBouton, chargement, erreurChargement, vide, couvertureMini, pastilleDispo, pastilleStatutLivre, menuPlus, onglets, aide, bandeau,
} from '../ui/elements.js';
import { tableau } from '../ui/tableau.js';
import { modaleFormulaire, confirmer } from '../ui/modale.js';
import { messageFormulaire } from '../ui/champs.js';
import { succes } from '../ui/toasts.js';
import { traiterErreur } from '../ui/erreurs.js';
import {
  chargeurUnique, estAnnulation, champRecherche, selectFiltre, cellule,
} from './partage.js';

export function monter(conteneur, { params }) {
  let etat = { ...params };
  let livres = null;
  let referentiels = null;
  const choisis = new Set();
  const charger = chargeurUnique();
  const gerer = peut('catalogue.gerer');

  const zoneOnglets = h('div');
  const zoneSelects = h('div', { class: 'g-outils-selects' });
  const zoneFiltres = h('div', { class: 'g-outils' });
  const zoneListe = h('div', { class: 'g-carte g-carte-plate' }, chargement('Chargement du catalogue'));
  const zoneSelection = h('div');

  const recherche = champRecherche({
    valeur: etat.q || '',
    placeholder: 'Titre, auteur, collection ou ISBN',
    etiquette: 'Rechercher un livre',
    delai: 120,
    surSaisie: (q) => majParams({ q }, { remplacer: true }),
  });

  conteneur.append(h('div', { class: 'g-page' },
    entetePage('Catalogue', {
      sousTitre: 'Les livres de la librairie. Un livre en brouillon reste invisible en ligne tant qu\'il n\'est pas publié.',
      actions: [
        lienBouton('Auteurs et catégories', '#/referentiels', { icone: 'filtres' }),
        gerer ? bouton('Importer', { icone: 'televerser', onClick: importer, titre: 'Importer des livres depuis un fichier CSV' }) : null,
        gerer ? lienBouton('Nouveau livre', '#/catalogue/nouveau', { type: 'primaire', icone: 'plus' }) : null,
      ].filter(Boolean),
    }),
    zoneOnglets,
    zoneFiltres,
    zoneListe,
    zoneSelection));

  function filtres() {
    const opt = (liste, texteTous) => [{ valeur: '', texte: texteTous }, ...liste];
    const dispo = selectFiltre({
      etiquette: 'Disponibilité',
      valeur: etat.dispo,
      options: opt(Object.entries(DISPONIBILITE).map(([valeur, texte]) => ({ valeur, texte })), 'Toute disponibilité'),
      surChange: (v) => majParams({ dispo: v }),
    });
    const categorie = selectFiltre({
      etiquette: 'Catégorie',
      valeur: etat.categorie,
      options: opt((referentiels?.categories || []).map((c) => ({ valeur: String(c.id), texte: c.nom })), 'Toutes les catégories'),
      surChange: (v) => majParams({ categorie: v }),
    });
    const auteur = selectFiltre({
      etiquette: 'Auteur',
      valeur: etat.auteur,
      options: opt((referentiels?.auteurs || []).map((a) => ({ valeur: String(a.id), texte: a.nom })), 'Tous les auteurs'),
      surChange: (v) => majParams({ auteur: v }),
    });
    const collections = referentiels?.collections || [];
    const collection = collections.length ? selectFiltre({
      etiquette: 'Collection',
      valeur: etat.collection,
      options: opt(collections.map((c) => ({ valeur: c.nom, texte: c.nom })), 'Toutes les collections'),
      surChange: (v) => majParams({ collection: v }),
    }) : null;
    remplacer(zoneSelects, dispo.element, categorie.element, auteur.element, collection?.element);
  }

  function livresFiltres() {
    const cle = normaliser(etat.q);
    return (livres || []).filter((l) => {
      if (etat.statut && l.statut !== etat.statut) return false;
      if (!etat.statut && l.statut === 'archive') return false;
      if (etat.dispo && l.disponibilite !== etat.dispo) return false;
      if (etat.categorie && String(l.categorie_id ?? l.categorie?.id) !== etat.categorie) return false;
      if (etat.auteur && String(l.auteur_id ?? l.auteur?.id) !== etat.auteur) return false;
      if (etat.collection && l.collection !== etat.collection) return false;
      if (cle) {
        const texte = normaliser(`${l.titre} ${l.sous_titre || ''} ${l.auteur?.nom || ''} ${l.collection || ''} ${l.isbn || ''} ${l.editeur || ''}`);
        if (!texte.includes(cle)) return false;
      }
      return true;
    });
  }

  function dessinerOnglets() {
    const compte = (statut) => (livres || []).filter((l) => l.statut === statut).length;
    remplacer(zoneOnglets, onglets([
      { cle: '', texte: 'En usage', compteur: (livres || []).filter((l) => l.statut !== 'archive').length },
      { cle: 'publie', texte: 'Publiés', compteur: compte('publie') },
      { cle: 'brouillon', texte: 'Brouillons', compteur: compte('brouillon') },
      { cle: 'archive', texte: 'Archivés', compteur: compte('archive') },
    ], etat.statut || '', { etiquette: 'Statut des livres', surChoix: (statut) => { choisis.clear(); majParams({ statut }); } }));
  }

  function stockTexte(l) {
    if (!l.suivi_stock) return cellule('Non suivi', 'Vendu sans compter le stock');
    const sous = [l.stock_reserve ? `${l.stock_reserve} réservé${l.stock_reserve > 1 ? 's' : ''}` : null, l.en_attente ? `${l.en_attente} en attente` : null].filter(Boolean).join(', ');
    return cellule(`${l.disponible ?? 0} disponible${(l.disponible ?? 0) > 1 ? 's' : ''}`, sous || `${l.stock_physique ?? 0} sur les tablettes`, { classeTitre: 'g-nombre' });
  }

  function actionsLivre(l) {
    const elements = [
      { texte: gerer ? 'Modifier' : 'Voir la fiche', icone: 'crayon', fn: () => naviguer(`/catalogue/${l.id}`) },
    ];
    if (gerer) {
      elements.push(l.vedette
        ? { texte: 'Retirer du livre du moment', icone: 'livre', fn: () => vedette(null) }
        : { texte: 'Mettre en livre du moment', icone: 'livre', fn: () => vedette(l.id) });
      elements.push({ texte: 'Dupliquer', icone: 'copier', fn: () => dupliquer(l) });
      if (l.statut !== 'publie') elements.push({ texte: 'Publier', icone: 'oeil', fn: () => changerStatut([l.id], 'publie') });
      if (l.statut !== 'archive') elements.push({ texte: 'Archiver', icone: 'stock', fn: () => changerStatut([l.id], 'archive') });
    }
    if (l.statut === 'publie' && l.slug) elements.push({ texte: 'Voir en ligne', icone: 'lien', fn: () => window.open(`/librairie/${l.slug}`, '_blank', 'noopener') });
    return menuPlus(elements, { texte: `Actions pour ${l.titre}`, petit: true, seulementIcone: true });
  }

  function dessinerListe() {
    const liste = livresFiltres();
    const filtresActifs = etat.q || etat.dispo || etat.categorie || etat.auteur || etat.collection;
    const presents = new Set(liste.map((l) => l.id));
    for (const id of [...choisis]) if (!presents.has(id)) choisis.delete(id);

    remplacer(zoneListe, tableau({
      legende: 'Livres du catalogue',
      lignes: liste,
      surClic: (l) => naviguer(`/catalogue/${l.id}`),
      selection: gerer ? { choisis, surChange: dessinerSelection } : null,
      classeLigne: (l) => (l.statut === 'archive' ? 'est-attenue' : ''),
      colonnes: [
        {
          cle: 'livre',
          titre: 'Livre',
          principale: true,
          rendu: (l) => h('span', { class: 'g-livre-cellule' },
            couvertureMini(l.couverture, l.titre, { taille: 'moyenne' }),
            h('span', { class: 'g-livre-cellule-textes' },
              h('span', { class: 'g-livre-cellule-titre' }, l.titre, l.vedette ? h('span', { class: 'g-nouvelle g-marge-g' }, 'Livre du moment') : null),
              h('span', { class: 'g-livre-cellule-auteur' }, [l.auteur?.nom, l.collection ? `${l.collection}${l.tome ? `, tome ${l.tome}` : ''}` : null].filter(Boolean).join(', ')))),
        },
        { cle: 'statut', titre: 'Statut', rendu: (l) => pastilleStatutLivre(l.statut) },
        {
          cle: 'prix',
          titre: 'Prix',
          droite: true,
          rendu: (l) => cellule(prixOuConfirmer(l.prix_cents, 'À confirmer'), l.prix_barre_cents ? `au lieu de ${prix(l.prix_barre_cents)}` : '', { classeTitre: 'g-nombre' }),
        },
        { cle: 'dispo', titre: 'En ligne', rendu: (l) => pastilleDispo(l.disponibilite, l.restants) },
        { cle: 'stock', titre: 'Stock', rendu: stockTexte },
        { cle: 'actions', titre: 'Actions', classe: 'g-col-actions', rendu: actionsLivre },
      ],
      vide: vide(
        filtresActifs ? 'Aucun livre ne correspond' : 'Aucun livre ici',
        filtresActifs ? 'Essayez un autre mot, ou retirez un filtre.' : (gerer ? 'Ajoutez un premier livre, ou importez un fichier.' : 'Le catalogue est vide pour le moment.'),
        filtresActifs
          ? bouton('Retirer les filtres', { onClick: () => majParams({ q: null, dispo: null, categorie: null, auteur: null, collection: null }) })
          : (gerer ? lienBouton('Nouveau livre', '#/catalogue/nouveau', { type: 'primaire', icone: 'plus' }) : null),
      ),
    }),
    liste.length ? h('div', { class: 'g-carte-pied' }, h('p', { class: 'g-pagination-total' }, pluriel(liste.length, 'livre'))) : null);
    dessinerSelection();
  }

  function dessinerSelection() {
    if (!choisis.size) {
      remplacer(zoneSelection);
      return;
    }
    const ids = [...choisis];
    remplacer(zoneSelection, h('div', { class: 'g-selection-barre', role: 'region', 'aria-label': 'Actions sur la sélection' },
      h('span', { class: 'g-selection-texte' }, pluriel(ids.length, 'livre sélectionné', 'livres sélectionnés')),
      bouton('Publier', { type: 'or', onClick: () => changerStatut(ids, 'publie') }),
      bouton('Remettre en brouillon', { type: 'secondaire', onClick: () => changerStatut(ids, 'brouillon') }),
      bouton('Archiver', { type: 'secondaire', onClick: () => changerStatut(ids, 'archive') }),
      bouton('Désélectionner', { type: 'fantome', onClick: () => { choisis.clear(); dessinerListe(); } })));
  }

  async function changerStatut(ids, statut) {
    if (statut === 'archive') {
      const ok = await confirmer({
        titre: ids.length > 1 ? `Archiver ${ids.length} livres ?` : 'Archiver ce livre ?',
        message: 'Un livre archivé disparaît de la librairie en ligne et de la caisse. Son historique reste intact et vous pourrez le republier.',
        ok: 'Archiver',
      });
      if (!ok) return;
    }
    try {
      const reponse = await poster('livres/statut', { ids, statut });
      choisis.clear();
      const n = reponse.modifies ?? ids.length;
      const participe = { publie: ['publié', 'publiés'], brouillon: ['remis en brouillon', 'remis en brouillon'], archive: ['archivé', 'archivés'] }[statut];
      succes(participe ? `${pluriel(n, 'livre')} ${participe[n > 1 ? 1 : 0]}` : `${pluriel(n, 'livre')} : ${STATUT_LIVRE[statut]}`);
      await recharger({ silencieux: true });
    } catch (erreur) {
      traiterErreur(erreur);
    }
  }

  async function vedette(id) {
    try {
      await poster('livres/vedette', { id });
      succes(id ? 'Livre du moment choisi' : 'Plus de livre du moment', { texte: id ? 'Il apparaît en tête de la librairie en ligne.' : 'La librairie en ligne en choisira un toute seule.' });
      await recharger({ silencieux: true });
    } catch (erreur) {
      traiterErreur(erreur);
    }
  }

  async function dupliquer(l) {
    const ok = await confirmer({
      titre: 'Dupliquer ce livre ?',
      message: `Une copie de « ${l.titre} » sera créée en brouillon, sans stock ni couverture. Pratique pour le tome suivant d'une collection.`,
      ok: 'Dupliquer',
    });
    if (!ok) return;
    try {
      const reponse = await poster('livres/dupliquer', { id: l.id });
      succes('Copie créée en brouillon');
      naviguer(`/catalogue/${reponse.livre.id}`);
    } catch (erreur) {
      traiterErreur(erreur);
    }
  }

  function importer() {
    let apercu = null;
    let avertissementsImport = [];
    // Clé d'idempotence : après une coupure, le nouvel essai ne crée jamais les livres en double.
    const operationImport = new Operation();
    const entree = h('input', { type: 'file', name: 'fichier', accept: '.csv,text/csv', class: 'g-entree g-fichier', required: true });
    const zoneApercu = h('div');
    const modale = modaleFormulaire({
      titre: 'Importer des livres',
      sousTitre: 'À partir d\'un fichier CSV (1 Mo au plus)',
      ok: 'Voir l\'aperçu',
      contexte: { operation: operationImport },
      taille: 'grande',
      champs: [
        aide('Le fichier est d\'abord lu sans rien créer : vous voyez chaque ligne, ses erreurs et les doublons possibles, puis vous validez.'),
        h('div', { class: 'g-champ' }, h('label', { class: 'g-champ-libelle' }, 'Fichier', entree)),
        zoneApercu,
      ],
      soumettre: async (formulaire) => {
        if (!apercu) {
          const fichier = entree.files?.[0];
          if (!fichier) {
            messageFormulaire(formulaire, 'Choisissez un fichier CSV.');
            return false;
          }
          if (fichier.size > 1024 * 1024) {
            messageFormulaire(formulaire, 'Le fichier dépasse 1 Mo. Découpez-le en plusieurs parties.');
            return false;
          }
          const donnees = new FormData();
          donnees.set('fichier', fichier);
          const reponse = await televerser('livres/import/apercu', donnees);
          apercu = reponse.lignes || [];
          // Colonnes ignorées (en-tête inconnu) : dites une fois, au-dessus des lignes.
          avertissementsImport = reponse.avertissements || [];
          dessinerApercu();
          return false;
        }
        const valides = apercu.filter((l) => !l.erreurs?.length && l.garder !== false);
        if (!valides.length) {
          messageFormulaire(formulaire, 'Aucune ligne valide à importer.');
          return false;
        }
        let reponse;
        try {
          reponse = await operationImport.poster('livres/import/valider', { lignes: valides.map((l) => l.donnees) });
        } catch (erreur) {
          // Envoi sans réponse : le même lot repartira tel quel, on fige donc les cases.
          if (operationImport.aReessayer) {
            zoneApercu.querySelectorAll('input').forEach((caseLigne) => { caseLigne.disabled = true; });
            entree.disabled = true;
          }
          throw erreur;
        }
        succes(`${pluriel(reponse.crees ?? valides.length, 'livre créé', 'livres créés')}`, { texte: 'Vérifiez-les, puis publiez-les.' });
        await recharger({ silencieux: true });
        return true;
      },
    });

    function resumeDonnees(donnees) {
      if (!donnees || typeof donnees !== 'object') return '';
      const titre = donnees.titre ?? '';
      const auteur = donnees.auteur ?? donnees.auteur_nom ?? '';
      const montant = Number.isFinite(donnees.prix_cents) ? prix(donnees.prix_cents) : '';
      return [titre, auteur, montant].filter(Boolean).join(', ') || Object.values(donnees).slice(0, 3).join(', ');
    }

    function dessinerApercu() {
      const erreurs = apercu.filter((l) => l.erreurs?.length).length;
      const doublons = apercu.filter((l) => l.doublon_de).length;
      remplacer(zoneApercu,
        avertissementsImport.length ? bandeau(avertissementsImport.join(' '), { type: 'info' }) : null,
        bandeau(`${pluriel(apercu.length, 'ligne lue', 'lignes lues')}. ${erreurs ? `${pluriel(erreurs, 'ligne contient', 'lignes contiennent')} une erreur et ne ${erreurs > 1 ? 'seront' : 'sera'} pas importée${erreurs > 1 ? 's' : ''}.` : 'Aucune erreur.'} ${doublons ? `${pluriel(doublons, 'doublon possible')} : décochez ${doublons > 1 ? 'ceux' : 'celui'} que vous ne voulez pas.` : ''}`, { type: erreurs ? 'attention' : 'info' }),
        h('ul', { class: 'g-liste g-apercu-import' }, apercu.map((l) => {
          const caseGarder = h('input', {
            type: 'checkbox', checked: !l.erreurs?.length && !l.doublon_de, disabled: Boolean(l.erreurs?.length), 'aria-label': `Importer la ligne ${l.numero}`,
            onChange: (e) => { l.garder = e.target.checked; },
          });
          l.garder = caseGarder.checked;
          return h('li', { class: 'g-liste-item' },
            caseGarder,
            h('span', { class: 'g-liste-item-textes' },
              h('span', { class: 'g-liste-item-titre' }, `Ligne ${l.numero} : ${resumeDonnees(l.donnees)}`),
              l.erreurs?.length ? h('span', { class: 'g-champ-erreur' }, l.erreurs.join(' ')) : null,
              l.doublon_de ? h('span', { class: 'g-liste-item-sous' }, `Ressemble à un livre existant : ${l.doublon_de.titre ?? l.doublon_de}`) : null));
        })));
      remplacer(modale.boutonOk, h('span', {}, `Importer les lignes cochées`));
      entree.disabled = true;
    }
  }

  async function recharger({ silencieux = false } = {}) {
    if (!silencieux) remplacer(zoneListe, chargement('Chargement du catalogue'));
    try {
      const [reponse, refs] = await charger((signal) => Promise.all([
        obtenir('livres', {}, { signal }),
        referentiels ? Promise.resolve({ ...referentiels }) : obtenir('referentiels', {}, { signal }),
      ]));
      const premiere = !referentiels;
      livres = reponse.livres || [];
      referentiels = refs;
      if (premiere) filtres();
      dessinerOnglets();
      dessinerListe();
    } catch (erreur) {
      if (estAnnulation(erreur) || (silencieux && livres)) return;
      remplacer(zoneListe, erreurChargement(erreur.message, () => recharger()));
    }
  }

  // Le champ de recherche reste en place : le reconstruire lui ferait perdre le focus.
  zoneFiltres.append(recherche.element, zoneSelects);
  filtres();
  recharger();

  return {
    surParams(nouveaux) {
      etat = { ...nouveaux };
      if (document.activeElement !== recherche.entree) recherche.entree.value = etat.q || '';
      filtres();
      if (livres) {
        dessinerOnglets();
        dessinerListe();
      }
    },
    surPouls(cles) {
      if (cles.includes('catalogue')) referentiels = null;
      if (cles.some((c) => ['catalogue', 'stock'].includes(c))) recharger({ silencieux: true });
    },
  };
}

