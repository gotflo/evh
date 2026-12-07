// Auteurs, catégories, collections et fournisseurs : création, renommage,
// suppression quand ils ne servent à aucun livre.

import { h, remplacer } from '../../librairie/commun/dom.js';
import { pluriel } from '../../librairie/commun/format.js';
import { obtenir, poster } from '../api.js';
import { peut } from '../etat.js';
import { majParams } from '../routeur.js';
import {
  entetePage, bouton, onglets, chargement, erreurChargement, vide, aide, lienBouton,
} from '../ui/elements.js';
import { tableau } from '../ui/tableau.js';
import { champ, rangee, erreurChamp } from '../ui/champs.js';
import { modaleFormulaire, confirmer } from '../ui/modale.js';
import { succes } from '../ui/toasts.js';
import { traiterErreur } from '../ui/erreurs.js';
import { cellule, lienCourriel, lienTelephone } from './partage.js';

const SECTIONS = [
  { cle: 'auteurs', texte: 'Auteurs' },
  { cle: 'categories', texte: 'Catégories' },
  { cle: 'collections', texte: 'Collections' },
  { cle: 'fournisseurs', texte: 'Fournisseurs' },
];

export function monter(conteneur, { params }) {
  let section = SECTIONS.some((s) => s.cle === params.section) ? params.section : 'auteurs';
  let donnees = null;
  const zoneOnglets = h('div');
  const zoneContenu = h('div', { class: 'g-carte g-carte-plate' }, chargement());

  conteneur.append(h('div', { class: 'g-page' },
    entetePage('Auteurs et catégories', {
      sousTitre: 'Les listes qui servent à ranger les livres. Un élément ne peut être supprimé que s\'il ne sert à aucun livre.',
      retour: { href: '#/catalogue', texte: 'Catalogue' },
    }),
    zoneOnglets,
    zoneContenu));

  function dessinerOnglets() {
    remplacer(zoneOnglets, onglets(SECTIONS.map((s) => ({ ...s, compteur: donnees?.[s.cle]?.length })), section, {
      etiquette: 'Listes',
      surChoix: (cle) => majParams({ section: cle }, { remplacer: true }),
    }));
  }

  async function charger({ silencieux = false } = {}) {
    if (!silencieux) remplacer(zoneContenu, chargement());
    try {
      donnees = await obtenir('referentiels');
      dessinerOnglets();
      dessiner();
    } catch (erreur) {
      if (silencieux && donnees) return;
      remplacer(zoneContenu, erreurChargement(erreur.message, () => charger()));
    }
  }

  function boutonSupprimer(nb, fn, quoi) {
    return bouton('', {
      type: 'fantome',
      petit: true,
      icone: 'corbeille',
      titre: nb ? `Impossible : ${pluriel(nb, 'livre')} ${nb > 1 ? 'utilisent' : 'utilise'} ${quoi}` : 'Supprimer',
      desactive: nb > 0,
      onClick: fn,
    });
  }

  function dessiner() {
    const gererCatalogue = peut('catalogue.gerer');
    const gererStock = peut('stock.gerer');
    let contenu;

    if (section === 'auteurs') {
      contenu = [
        enTete('Un auteur est écrit d\'une seule façon pour tous ses livres. C\'est ce qui permet « Du même auteur » sur la librairie en ligne.', gererCatalogue ? bouton('Nouvel auteur', { type: 'primaire', icone: 'plus', onClick: () => editerAuteur() }) : null),
        tableau({
          legende: 'Auteurs',
          lignes: donnees.auteurs || [],
          colonnes: [
            { cle: 'nom', titre: 'Nom', principale: gererCatalogue, rendu: (a) => cellule(a.nom, a.bio ? a.bio.slice(0, 90) : '') },
            { cle: 'nb', titre: 'Livres', rendu: (a) => lienLivres(a.nb_livres, { auteur: a.id }) },
            gererCatalogue ? { cle: 'actions', titre: 'Actions', classe: 'g-col-actions', rendu: (a) => boutonSupprimer(a.nb_livres, () => supprimer('auteurs/supprimer', a.id, a.nom), 'cet auteur') } : null,
          ].filter(Boolean),
          surClic: gererCatalogue ? (a) => editerAuteur(a) : null,
          vide: vide('Aucun auteur', 'Ajoutez le premier auteur.'),
        }),
      ];
    } else if (section === 'categories') {
      contenu = [
        enTete('Les catégories servent de filtres sur la librairie en ligne. L\'ordre décide de leur place dans la liste.', gererCatalogue ? bouton('Nouvelle catégorie', { type: 'primaire', icone: 'plus', onClick: () => editerCategorie() }) : null),
        tableau({
          legende: 'Catégories',
          lignes: [...(donnees.categories || [])].sort((a, b) => (a.ordre ?? 0) - (b.ordre ?? 0)),
          colonnes: [
            { cle: 'nom', titre: 'Nom', principale: gererCatalogue, rendu: (c) => cellule(c.nom, c.description || '') },
            { cle: 'ordre', titre: 'Ordre', rendu: (c) => String(c.ordre ?? 0) },
            { cle: 'nb', titre: 'Livres', rendu: (c) => lienLivres(c.nb_livres, { categorie: c.id }) },
            gererCatalogue ? { cle: 'actions', titre: 'Actions', classe: 'g-col-actions', rendu: (c) => boutonSupprimer(c.nb_livres, () => supprimer('categories/supprimer', c.id, c.nom), 'cette catégorie') } : null,
          ].filter(Boolean),
          surClic: gererCatalogue ? (c) => editerCategorie(c) : null,
          vide: vide('Aucune catégorie', 'Ajoutez une première catégorie, par exemple « Vie chrétienne ».'),
        }),
      ];
    } else if (section === 'collections') {
      contenu = [
        enTete('Une collection regroupe des livres d\'une même série, comme « Boost ». Elle se crée en l\'inscrivant sur la fiche d\'un livre, et disparaît quand plus aucun livre ne la porte.'),
        tableau({
          legende: 'Collections',
          lignes: donnees.collections || [],
          idLigne: (c) => c.nom,
          colonnes: [
            { cle: 'nom', titre: 'Collection', rendu: (c) => h('strong', {}, c.nom) },
            { cle: 'nb', titre: 'Livres', rendu: (c) => lienLivres(c.nb_livres, { collection: c.nom }) },
          ],
          vide: vide('Aucune collection', 'Inscrivez une collection sur la fiche d\'un livre pour la créer.'),
        }),
      ];
    } else {
      contenu = [
        enTete('Les maisons d\'édition ou personnes chez qui la librairie achète ses livres. On les choisit à chaque réception.', gererStock ? bouton('Nouveau fournisseur', { type: 'primaire', icone: 'plus', onClick: () => editerFournisseur() }) : null),
        tableau({
          legende: 'Fournisseurs',
          lignes: donnees.fournisseurs || [],
          colonnes: [
            { cle: 'nom', titre: 'Nom', principale: gererStock, rendu: (f) => cellule(f.nom, f.contact || '') },
            { cle: 'contact', titre: 'Pour le joindre', rendu: (f) => h('span', { class: 'g-contacts g-contacts-serres' }, lienCourriel(f.courriel), lienTelephone(f.telephone)) },
            { cle: 'note', titre: 'Note', mobile: false, rendu: (f) => h('span', { class: 'g-secondaire' }, f.note || '') },
            gererStock ? { cle: 'actions', titre: 'Actions', classe: 'g-col-actions', rendu: (f) => boutonSupprimer(0, () => supprimer('fournisseurs/supprimer', f.id, f.nom), '') } : null,
          ].filter(Boolean),
          surClic: gererStock ? (f) => editerFournisseur(f) : null,
          vide: vide('Aucun fournisseur', 'Ajoutez celui chez qui vous commandez vos livres.'),
        }),
      ];
    }
    remplacer(zoneContenu, contenu);
  }

  function enTete(texte, action) {
    return h('div', { class: 'g-carte-entete g-carte-entete-plate' }, aide(texte), action);
  }

  function lienLivres(nb, filtre) {
    if (!nb) return h('span', { class: 'g-secondaire' }, 'aucun');
    const recherche = new URLSearchParams(Object.entries(filtre).map(([k, v]) => [k, String(v)]));
    return lienBouton(pluriel(nb, 'livre'), `#/catalogue?${recherche}`, { type: 'fantome', petit: true });
  }

  async function supprimer(route, id, nom) {
    const ok = await confirmer({ titre: `Supprimer « ${nom} » ?`, message: 'Cette suppression est définitive.', ok: 'Supprimer', danger: true });
    if (!ok) return;
    try {
      await poster(route, { id });
      succes('Supprimé');
      charger({ silencieux: true });
    } catch (erreur) {
      traiterErreur(erreur);
    }
  }

  function editerAuteur(a = null) {
    modaleFormulaire({
      titre: a ? 'Modifier l\'auteur' : 'Nouvel auteur',
      ok: a ? 'Enregistrer' : 'Ajouter',
      champs: [
        champ({ libelle: 'Nom tel qu\'il doit s\'afficher', nom: 'nom', requis: true, longueurMax: 160, valeur: a?.nom }),
        champ({ libelle: 'Présentation', nom: 'bio', type: 'textarea', rangees: 4, longueurMax: 2000, valeur: a?.bio, aide: 'Quelques phrases vérifiées, ou rien.' }),
        a?.nb_livres ? aide(`Le nouveau nom s'affichera sur ${pluriel(a.nb_livres, 'livre')}.`) : null,
      ],
      soumettre: async (formulaire) => {
        const nom = formulaire.elements.nom.value.trim();
        if (!nom) {
          erreurChamp(formulaire, 'nom', 'Le nom est obligatoire.');
          return false;
        }
        await poster('auteurs/enregistrer', { id: a?.id, nom, bio: formulaire.elements.bio.value.trim() || null });
        succes(a ? 'Auteur modifié' : 'Auteur ajouté');
        await charger({ silencieux: true });
        return true;
      },
    });
  }

  function editerCategorie(c = null) {
    modaleFormulaire({
      titre: c ? 'Modifier la catégorie' : 'Nouvelle catégorie',
      ok: c ? 'Enregistrer' : 'Ajouter',
      champs: [
        champ({ libelle: 'Nom', nom: 'nom', requis: true, longueurMax: 120, valeur: c?.nom }),
        champ({ libelle: 'Description', nom: 'description', type: 'textarea', rangees: 3, longueurMax: 500, valeur: c?.description }),
        champ({ libelle: 'Ordre', nom: 'ordre', type: 'number', min: 0, max: 999, valeur: c?.ordre ?? 0, aide: 'Les plus petits nombres viennent en premier.' }),
      ],
      soumettre: async (formulaire) => {
        const el = formulaire.elements;
        const nom = el.nom.value.trim();
        if (!nom) {
          erreurChamp(formulaire, 'nom', 'Le nom est obligatoire.');
          return false;
        }
        await poster('categories/enregistrer', {
          id: c?.id, nom, description: el.description.value.trim() || null, ordre: Number.parseInt(el.ordre.value, 10) || 0,
        });
        succes(c ? 'Catégorie modifiée' : 'Catégorie ajoutée');
        await charger({ silencieux: true });
        return true;
      },
    });
  }

  function editerFournisseur(f = null) {
    modaleFormulaire({
      titre: f ? 'Modifier le fournisseur' : 'Nouveau fournisseur',
      ok: f ? 'Enregistrer' : 'Ajouter',
      champs: [
        champ({ libelle: 'Nom', nom: 'nom', requis: true, longueurMax: 160, valeur: f?.nom }),
        champ({ libelle: 'Personne à contacter', nom: 'contact', longueurMax: 160, valeur: f?.contact }),
        rangee(
          champ({ libelle: 'Courriel', nom: 'courriel', type: 'email', inputmode: 'email', longueurMax: 254, valeur: f?.courriel }),
          champ({ libelle: 'Téléphone', nom: 'telephone', type: 'tel', inputmode: 'tel', longueurMax: 30, valeur: f?.telephone }),
        ),
        champ({ libelle: 'Note', nom: 'note', type: 'textarea', rangees: 3, longueurMax: 1000, valeur: f?.note, aide: 'Délais, conditions, numéro de client...' }),
      ],
      soumettre: async (formulaire) => {
        const el = formulaire.elements;
        const nom = el.nom.value.trim();
        if (!nom) {
          erreurChamp(formulaire, 'nom', 'Le nom est obligatoire.');
          return false;
        }
        await poster('fournisseurs/enregistrer', {
          id: f?.id,
          nom,
          contact: el.contact.value.trim() || null,
          courriel: el.courriel.value.trim() || null,
          telephone: el.telephone.value.trim() || null,
          note: el.note.value.trim() || null,
        });
        succes(f ? 'Fournisseur modifié' : 'Fournisseur ajouté');
        await charger({ silencieux: true });
        return true;
      },
    });
  }

  dessinerOnglets();
  charger();

  return {
    surParams(nouveaux) {
      section = SECTIONS.some((s) => s.cle === nouveaux.section) ? nouveaux.section : 'auteurs';
      dessinerOnglets();
      if (donnees) dessiner();
    },
    surPouls(cles) {
      if (cles.some((c) => ['catalogue', 'stock'].includes(c))) charger({ silencieux: true });
    },
  };
}
