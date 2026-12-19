// Fiche d'un livre : création et modification de tous les champs, couverture
// par glisser-déposer, publication, livre du moment, stock et derniers
// mouvements, doublons possibles.

import { h, remplacer } from '../../librairie/commun/dom.js';
import { icone } from '../../librairie/commun/icones.js';
import { prix, date, dateHeure, pluriel } from '../../librairie/commun/format.js';
import { TYPE_MOUVEMENT, libelle } from '../../librairie/commun/libelles.js';
import {
  obtenir, poster, televerser, ErreurApi,
} from '../api.js';
import { peut } from '../etat.js';
import { naviguer } from '../routeur.js';
import {
  entetePage, bouton, lienBouton, carte, chargement, erreurChargement, couvertureMini, pastilleDispo, pastilleStatutLivre, bandeau, aide, pendant, menuPlus,
} from '../ui/elements.js';
import {
  champ, interrupteur, segments, rangee, zoneMessage, effacerErreurs, erreurChamp, messageFormulaire, lireChampMontant,
} from '../ui/champs.js';
import { modaleFormulaire, confirmer } from '../ui/modale.js';
import { succes } from '../ui/toasts.js';
import { traiterErreur, signalerConflit } from '../ui/erreurs.js';
import { ajusterStock } from './stock.js';

const LANGUES = [
  { valeur: 'fr', texte: 'Français' },
  { valeur: 'en', texte: 'Anglais' },
  { valeur: 'autre', texte: 'Autre langue' },
];
const TAILLE_MAX = 8 * 1024 * 1024;

export function monter(conteneur, { correspondance }) {
  const nouveau = correspondance[1] === 'nouveau';
  const id = nouveau ? null : Number(correspondance[1]);
  const gerer = peut('catalogue.gerer');
  let livre = null;
  let mouvements = [];
  let doublons = [];
  let referentiels = null;
  let modifie = false;
  let avertissements = [];
  let statutChoisi = 'brouillon';

  const zone = h('div', { class: 'g-page' },
    entetePage(nouveau ? 'Nouveau livre' : 'Fiche du livre', { retour: { href: '#/catalogue', texte: 'Catalogue' } }),
    chargement('Chargement de la fiche'));
  conteneur.append(zone);

  async function charger() {
    try {
      const [refs, detail] = await Promise.all([
        obtenir('referentiels'),
        nouveau ? Promise.resolve(null) : obtenir('livres/detail', { id }),
      ]);
      referentiels = refs;
      if (detail) {
        livre = detail.livre;
        mouvements = detail.mouvements || [];
        doublons = detail.doublons || [];
      }
      modifie = false;
      dessiner();
    } catch (erreur) {
      remplacer(zone,
        entetePage('Fiche du livre', { retour: { href: '#/catalogue', texte: 'Catalogue' } }),
        erreur instanceof ErreurApi && erreur.statut === 404
          ? erreurChargement('Ce livre est introuvable. Il a peut-être été retiré.')
          : erreurChargement(erreur.message, () => charger()));
    }
  }

  function optionsAuteurs() {
    return [{ valeur: '', texte: 'Choisir un auteur' }, ...(referentiels.auteurs || []).map((a) => ({ valeur: String(a.id), texte: a.nom }))];
  }
  function optionsCategories() {
    return [{ valeur: '', texte: 'Sans catégorie' }, ...(referentiels.categories || []).map((c) => ({ valeur: String(c.id), texte: c.nom }))];
  }

  function dessiner() {
    const l = livre || {};
    statutChoisi = l.statut || 'brouillon';
    const desactive = !gerer;

    const champAuteur = champ({
      libelle: 'Auteur', nom: 'auteur_id', type: 'select', requis: true, options: optionsAuteurs(), valeur: l.auteur_id ?? l.auteur?.id ?? '', desactive,
    });
    const champCategorie = champ({
      libelle: 'Catégorie', nom: 'categorie_id', type: 'select', options: optionsCategories(), valeur: l.categorie_id ?? l.categorie?.id ?? '', desactive,
    });
    const listeCollections = h('datalist', { id: 'g-collections' }, (referentiels.collections || []).map((c) => h('option', { value: c.nom })));

    const formulaire = h('form', { class: 'g-form g-fiche-livre', novalidate: true },
      zoneMessage(),
      avertissements.length ? bandeau(avertissements.join(' '), { type: 'attention' }) : null,
      doublons.length ? bandeau(['Un livre semblable existe déjà : ', doublons.map((d, i) => [i ? ', ' : '', h('a', { href: `#/catalogue/${d.id}` }, d.titre)])], { type: 'attention' }) : null,
      h('div', { class: 'g-colonnes' },
        h('div', { class: 'g-pile' },
          carte({
            titre: 'Le livre',
            corps: h('div', { class: 'g-form' },
              champ({ libelle: 'Titre', nom: 'titre', requis: true, longueurMax: 200, valeur: l.titre, desactive }),
              champ({ libelle: 'Sous-titre', nom: 'sous_titre', longueurMax: 200, valeur: l.sous_titre, desactive }),
              h('div', { class: 'g-champ-avec-ajout' }, champAuteur, gerer ? bouton('Nouvel auteur', { type: 'fantome', petit: true, icone: 'plus', onClick: () => ajouterAuteur(champAuteur.querySelector('select')) }) : null),
              h('div', { class: 'g-champ-avec-ajout' }, champCategorie, gerer ? bouton('Nouvelle catégorie', { type: 'fantome', petit: true, icone: 'plus', onClick: () => ajouterCategorie(champCategorie.querySelector('select')) }) : null),
              rangee(
                champ({
                  libelle: 'Collection', nom: 'collection', longueurMax: 120, valeur: l.collection, desactive, attrs: { list: 'g-collections' },
                  aide: 'Par exemple « Boost ». Écrivez-la toujours de la même façon.',
                }),
                champ({ libelle: 'Tome', nom: 'tome', type: 'number', min: 1, max: 999, valeur: l.tome, desactive }),
              ),
              listeCollections,
              rangee(
                champ({ libelle: 'Éditeur', nom: 'editeur', longueurMax: 160, valeur: l.editeur, desactive }),
                champ({
                  libelle: 'ISBN', nom: 'isbn', longueurMax: 20, inputmode: 'numeric', valeur: l.isbn, desactive,
                  aide: 'Le numéro sous le code-barres. Il permet de vendre à la douchette.',
                }),
              ),
              rangee(
                champ({ libelle: 'Pages', nom: 'pages', type: 'number', min: 1, max: 5000, valeur: l.pages, desactive }),
                champ({ libelle: 'Langue', nom: 'langue', type: 'select', options: LANGUES, valeur: l.langue || 'fr', desactive }),
                champ({ libelle: 'Format', nom: 'format', longueurMax: 60, placeholder: 'Broché, relié...', valeur: l.format, desactive }),
              )),
          }),
          carte({
            titre: 'Description',
            aide: 'Texte simple, sans mise en forme. Laissez une ligne vide entre deux paragraphes. Rien n\'est inventé : n\'écrivez que ce que vous savez du livre.',
            corps: champ({ nom: 'description', type: 'textarea', rangees: 9, longueurMax: 6000, valeur: l.description, desactive, attrs: { 'aria-label': 'Description du livre' } }),
          }),
          carte({
            titre: 'Prix et stock',
            corps: h('div', { class: 'g-form' },
              rangee(
                champ({
                  libelle: 'Prix de vente', nom: 'prix_cents', type: 'montant', valeur: l.prix_cents, desactive,
                  aide: 'Laissez vide si le prix n\'est pas encore fixé : le site affiche « Prix à confirmer ». Les réservations déjà prises recevront le prix dès que vous l\'entrerez ici.',
                }),
                champ({
                  libelle: 'Prix barré', nom: 'prix_barre_cents', type: 'montant', valeur: l.prix_barre_cents, desactive,
                  aide: 'L\'ancien prix, affiché barré pendant une promotion. Laissez vide sinon.',
                }),
              ),
              nouveau
                ? champ({
                  libelle: 'Coût d\'achat par exemplaire', nom: 'cout_moyen_cents', type: 'montant', desactive,
                  aide: 'Ce que la librairie paie un exemplaire. Il sert à calculer la marge. Ensuite, il se met à jour à chaque réception.',
                })
                : (l.cout_moyen_cents !== null && l.cout_moyen_cents !== undefined
                  ? h('p', { class: 'g-aide' }, icone('info', { taille: 16 }), h('span', {}, `Coût moyen d'achat : ${prix(l.cout_moyen_cents)}. Il se met à jour tout seul à chaque réception de livres.`))
                  : null),
              rangee(
                champ({
                  libelle: 'Seuil d\'alerte', nom: 'seuil_alerte', type: 'number', min: 0, max: 9999, valeur: l.seuil_alerte ?? 2, desactive,
                  aide: 'À ce nombre ou moins, le livre s\'affiche « Plus que N exemplaires » et apparaît dans le stock faible.',
                }),
                champ({
                  libelle: 'Limite par commande', nom: 'limite_par_commande', type: 'number', min: 1, max: 999, valeur: l.limite_par_commande, desactive,
                  aide: 'Laissez vide pour la limite générale des réglages.',
                }),
              ),
              interrupteur({
                libelle: 'Suivre le stock', nom: 'suivi_stock', coche: l.suivi_stock ?? true, desactive,
                aide: 'Décochez pour un livre qu\'on ne compte pas (imprimé à la demande, par exemple).',
              }),
              interrupteur({
                libelle: 'Accepter les précommandes', nom: 'precommande_ouverte', coche: l.precommande_ouverte ?? true, desactive,
                aide: 'Quand le livre est épuisé ou pas encore paru, on peut quand même le réserver.',
              })),
          })),
        h('div', { class: 'g-pile' },
          carte({
            titre: 'Publication',
            corps: h('div', { class: 'g-form' },
              segments({
                libelle: 'Statut',
                nom: 'statut',
                valeur: statutChoisi,
                desactive,
                options: [
                  { valeur: 'brouillon', texte: 'Brouillon' },
                  { valeur: 'publie', texte: 'Publié' },
                  { valeur: 'archive', texte: 'Archivé' },
                ],
                surChange: (v) => {
                  statutChoisi = v;
                  modifie = true;
                },
              }),
              champ({
                libelle: 'Date de sortie', nom: 'date_sortie', type: 'date', valeur: l.date_sortie, desactive,
                aide: 'Dans le futur, le livre s\'affiche « À paraître ».',
              }),
              interrupteur({
                libelle: 'Livre du moment', nom: 'vedette', coche: Boolean(l.vedette), desactive,
                aide: 'Mis en avant en tête de la librairie en ligne. Un seul à la fois.',
              }),
              h('details', { class: 'g-details' },
                h('summary', {}, icone('lien', { taille: 18 }), h('span', {}, 'Adresse de la page'), icone('chevronBas', { taille: 16 })),
                h('div', { class: 'g-details-corps' },
                  champ({
                    libelle: 'Fin de l\'adresse', nom: 'slug', longueurMax: 190, valeur: l.slug, desactive, attrs: { pattern: '[a-z0-9-]+', spellcheck: 'false' },
                    aide: 'Créée toute seule à partir du titre. À changer seulement si besoin : les anciens liens partagés ne marcheraient plus.',
                  })))),
          }),
          nouveau ? carte({ titre: 'Couverture', corps: aide('Enregistrez d\'abord le livre, puis ajoutez sa couverture ici.') }) : carteCouverture(),
          nouveau ? null : carteStock(),
          nouveau ? null : carteMouvements())));

    formulaire.addEventListener('input', () => { modifie = true; });
    formulaire.addEventListener('change', () => { modifie = true; });
    formulaire.addEventListener('submit', (e) => {
      e.preventDefault();
      enregistrer(formulaire);
    });

    const boutonEnregistrer = gerer ? bouton(nouveau ? 'Créer le livre' : 'Enregistrer', { type: 'primaire', soumettre: true, icone: 'coche' }) : null;
    if (boutonEnregistrer) {
      boutonEnregistrer.setAttribute('form', 'g-fiche-livre');
      formulaire.id = 'g-fiche-livre';
    }

    const actions = [];
    if (!nouveau && l.statut === 'publie' && l.slug) actions.push(lienBouton('Voir en ligne', `/librairie/${l.slug}`, { icone: 'lien', attrs: { target: '_blank', rel: 'noopener' } }));
    if (!nouveau && gerer) actions.push(menuPlus([{ texte: 'Dupliquer', icone: 'copier', fn: dupliquer }]));

    remplacer(zone,
      entetePage(nouveau ? 'Nouveau livre' : l.titre, {
        sousTitre: nouveau ? 'Remplissez ce que vous savez. Le livre reste en brouillon tant que vous ne le publiez pas.' : null,
        retour: { href: '#/catalogue', texte: 'Catalogue' },
        actions: [
          !nouveau ? h('span', { class: 'g-pastilles' }, pastilleStatutLivre(l.statut), pastilleDispo(l.disponibilite, l.restants)) : null,
          ...actions,
        ].filter(Boolean),
      }),
      formulaire,
      boutonEnregistrer ? h('div', { class: 'g-barre-enregistrer' },
        h('p', { class: 'g-secondaire' }, nouveau ? '' : `Modifié ${l.modifie_le ? `le ${dateHeure(l.modifie_le)}` : ''}`),
        bouton('Annuler les changements', {
          type: 'fantome',
          onClick: async () => {
            if (!modifie) return;
            const ok = await confirmer({ titre: 'Annuler les changements ?', message: 'La fiche reviendra à sa dernière version enregistrée.', ok: 'Annuler les changements', annuler: 'Garder mes changements' });
            if (ok) {
              avertissements = [];
              if (nouveau) naviguer('/catalogue');
              else {
                modifie = false;
                dessiner();
              }
            }
          },
        }),
        boutonEnregistrer) : null);
  }

  function lireFormulaire(formulaire) {
    const el = formulaire.elements;
    const texte = (nom) => el[nom]?.value.trim() || null;
    const entier = (nom) => {
      const v = el[nom]?.value.trim();
      return v ? Number.parseInt(v, 10) : null;
    };
    const corps = {
      titre: texte('titre'),
      sous_titre: texte('sous_titre'),
      auteur_id: el.auteur_id.value ? Number(el.auteur_id.value) : null,
      categorie_id: el.categorie_id.value ? Number(el.categorie_id.value) : null,
      collection: texte('collection'),
      tome: entier('tome'),
      editeur: texte('editeur'),
      isbn: texte('isbn'),
      pages: entier('pages'),
      langue: el.langue.value || 'fr',
      format: texte('format'),
      date_sortie: texte('date_sortie'),
      description: el.description.value.trim() || null,
      prix_cents: lireChampMontant(el.prix_cents),
      prix_barre_cents: lireChampMontant(el.prix_barre_cents),
      seuil_alerte: entier('seuil_alerte') ?? 0,
      suivi_stock: el.suivi_stock.checked,
      precommande_ouverte: el.precommande_ouverte.checked,
      limite_par_commande: entier('limite_par_commande'),
      statut: statutChoisi,
      vedette: el.vedette.checked,
    };
    const slug = texte('slug');
    if (slug && slug !== livre?.slug) corps.slug = slug;
    if (nouveau) corps.cout_moyen_cents = lireChampMontant(el.cout_moyen_cents);
    else {
      corps.id = livre.id;
      corps.version = livre.version;
    }
    return corps;
  }

  async function enregistrer(formulaire) {
    effacerErreurs(formulaire);
    const corps = lireFormulaire(formulaire);
    const el = formulaire.elements;
    let invalide = false;
    const refuser = (nom, texte) => {
      erreurChamp(formulaire, nom, texte);
      invalide = true;
    };
    if (!corps.titre) refuser('titre', 'Le titre est obligatoire.');
    if (!corps.auteur_id) refuser('auteur_id', 'Choisissez l\'auteur, ou créez-le avec « Nouvel auteur ».');
    if ((corps.prix_cents === null && el.prix_cents.value.trim()) || corps.prix_cents < 0) refuser('prix_cents', 'Montant illisible. Exemple : 25,00.');
    if (el.prix_barre_cents.value.trim() && corps.prix_barre_cents === null) refuser('prix_barre_cents', 'Montant illisible.');
    if (corps.prix_barre_cents !== null && corps.prix_cents !== null && corps.prix_barre_cents <= corps.prix_cents) {
      refuser('prix_barre_cents', 'Le prix barré doit être plus élevé que le prix de vente.');
    }
    if (corps.prix_barre_cents !== null && !el.prix_cents.value.trim()) refuser('prix_cents', 'Entrez d\'abord le prix de vente.');
    if (corps.isbn && !/^[0-9Xx -]{10,20}$/.test(corps.isbn)) refuser('isbn', 'Un ISBN compte 10 ou 13 chiffres.');
    if (invalide) {
      messageFormulaire(formulaire, 'Quelques champs sont à revoir.');
      formulaire.querySelector('[aria-invalid="true"]')?.focus();
      return;
    }
    const boutonOk = document.querySelector('button[form="g-fiche-livre"]');
    await pendant(boutonOk, async () => {
      try {
        const reponse = await poster('livres/enregistrer', corps);
        avertissements = reponse.avertissements || [];
        modifie = false;
        if (nouveau) {
          succes('Livre créé', { texte: 'Ajoutez maintenant sa couverture.' });
          naviguer(`/catalogue/${reponse.livre.id}`, {}, { remplacer: true });
          return;
        }
        livre = reponse.livre;
        succes('Fiche enregistrée');
        const detail = await obtenir('livres/detail', { id }).catch(() => null);
        if (detail) {
          livre = detail.livre;
          mouvements = detail.mouvements || [];
          doublons = detail.doublons || [];
        }
        dessiner();
      } catch (erreur) {
        if (erreur instanceof ErreurApi && erreur.statut === 409 && erreur.code === 'version') {
          signalerConflit('Quelqu\'un d\'autre vient de modifier ce livre. Rechargez pour voir sa version, puis refaites vos changements.', () => {
            modifie = false;
            charger();
          });
          return;
        }
        traiterErreur(erreur, { formulaire });
      }
    });
  }

  /* ---------- Couverture ---------- */

  function carteCouverture() {
    const l = livre;
    const apercu = h('div', { class: 'g-couverture-apercu' }, grandeCouverture(l));
    const entree = h('input', {
      type: 'file', accept: 'image/jpeg,image/png,image/webp', class: 'g-visuel-cache', id: 'g-fichier-couverture', disabled: !gerer,
    });
    const etatEnvoi = h('p', { class: 'g-secondaire', 'aria-live': 'polite' });
    const zoneDepot = h('label', { class: ['g-depot', !gerer && 'est-inactif'], for: 'g-fichier-couverture' },
      icone('televerser', { taille: 24 }),
      h('span', { class: 'g-fort' }, l.couverture ? 'Remplacer la couverture' : 'Ajouter une couverture'),
      h('span', { class: 'g-secondaire' }, 'Glissez une image ici, ou touchez pour la choisir. JPEG, PNG ou WebP, 8 Mo au plus. L\'image n\'est jamais recadrée.'));

    async function envoyer(fichier) {
      if (!fichier) return;
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(fichier.type)) {
        etatEnvoi.textContent = 'Ce fichier n\'est pas une image JPEG, PNG ou WebP.';
        return;
      }
      if (fichier.size > TAILLE_MAX) {
        etatEnvoi.textContent = 'L\'image dépasse 8 Mo. Réduisez-la avant de l\'envoyer.';
        return;
      }
      const urlLocale = URL.createObjectURL(fichier);
      remplacer(apercu, h('span', { class: 'g-couv g-couv-grande est-en-envoi' }, h('img', { src: urlLocale, alt: '' })));
      etatEnvoi.textContent = 'Envoi de l\'image en cours.';
      zoneDepot.classList.add('est-occupe');
      try {
        const donnees = new FormData();
        donnees.set('id', String(l.id));
        donnees.set('fichier', fichier);
        const reponse = await televerser('livres/couverture', donnees);
        livre = { ...livre, ...reponse.livre };
        remplacer(apercu, grandeCouverture(livre));
        etatEnvoi.textContent = 'Couverture enregistrée.';
        succes('Couverture enregistrée');
      } catch (erreur) {
        remplacer(apercu, grandeCouverture(livre));
        etatEnvoi.textContent = erreur.message || 'L\'envoi a échoué.';
      } finally {
        URL.revokeObjectURL(urlLocale);
        zoneDepot.classList.remove('est-occupe');
        entree.value = '';
      }
    }

    entree.addEventListener('change', () => envoyer(entree.files?.[0]));
    if (gerer) {
      ['dragenter', 'dragover'].forEach((type) => zoneDepot.addEventListener(type, (e) => {
        e.preventDefault();
        zoneDepot.classList.add('est-survole');
      }));
      ['dragleave', 'drop'].forEach((type) => zoneDepot.addEventListener(type, (e) => {
        e.preventDefault();
        zoneDepot.classList.remove('est-survole');
      }));
      zoneDepot.addEventListener('drop', (e) => envoyer(e.dataTransfer?.files?.[0]));
    }

    const retirer = gerer && l.couverture ? bouton('Retirer la couverture', {
      type: 'fantome',
      petit: true,
      icone: 'corbeille',
      onClick: async () => {
        const ok = await confirmer({ titre: 'Retirer la couverture ?', message: 'Le livre s\'affichera avec une couverture typographique (titre et auteur).', ok: 'Retirer', danger: true });
        if (!ok) return;
        try {
          const reponse = await poster('livres/couverture/retirer', { id: l.id });
          livre = { ...livre, ...reponse.livre };
          dessiner();
          succes('Couverture retirée');
        } catch (erreur) {
          traiterErreur(erreur);
        }
      },
    }) : null;

    return carte({
      titre: 'Couverture',
      actions: retirer ? [retirer] : [],
      corps: h('div', { class: 'g-couverture' }, apercu, gerer ? [entree, zoneDepot, etatEnvoi] : null),
    });
  }

  function grandeCouverture(l) {
    return h('span', { class: 'g-couverture-cadre' }, couvertureMini(l.couverture ? { ...l.couverture, petite: l.couverture.grande || l.couverture.petite } : null, l.titre, { taille: 'grande' }));
  }

  /* ---------- Stock et mouvements ---------- */

  function carteStock() {
    const l = livre;
    if (!l.suivi_stock) {
      return carte({ titre: 'Stock', corps: aide('Le stock de ce livre n\'est pas suivi : il se vend sans compter les exemplaires.') });
    }
    const chiffres = [
      ['Sur les tablettes', l.stock_physique ?? 0, 'Exemplaires physiquement présents.'],
      ['Réservés', l.stock_reserve ?? 0, 'Mis de côté pour des commandes pas encore remises.'],
      ['Disponibles', l.disponible ?? 0, 'Ce qui peut encore être vendu ou réservé.'],
      ['En précommande', l.en_attente ?? 0, 'Exemplaires commandés qui attendent une réception.'],
    ];
    return carte({
      titre: 'Stock',
      actions: peut('stock.gerer') ? [
        bouton('Ajuster', { type: 'fantome', petit: true, icone: 'crayon', onClick: () => ajusterStock(l, () => charger()) }),
        lienBouton('Recevoir', '#/stock/reception', { type: 'fantome', petit: true, icone: 'plus' }),
      ] : [],
      corps: [
        h('div', { class: 'g-chiffres' }, chiffres.map(([titre, valeur, explication]) => h('div', { class: 'g-chiffre', title: explication },
          h('span', { class: 'g-chiffre-valeur' }, String(valeur)),
          h('span', { class: 'g-chiffre-libelle' }, titre)))),
        l.alertes_en_attente ? h('p', { class: 'g-aide g-marge-haut' }, icone('cloche', { taille: 16 }), h('span', {}, `${pluriel(l.alertes_en_attente, 'personne attend', 'personnes attendent')} d'être prévenue${l.alertes_en_attente > 1 ? 's' : ''} de son arrivée.`)) : null,
        l.cout_moyen_cents !== null && l.cout_moyen_cents !== undefined
          ? h('p', { class: 'g-secondaire g-marge-haut' }, `Valeur au prix coûtant : ${prix((l.stock_physique ?? 0) * l.cout_moyen_cents)}`)
          : null,
      ],
    });
  }

  function carteMouvements() {
    return carte({
      titre: 'Derniers mouvements',
      actions: [lienBouton('Tout voir', `#/stock?onglet=mouvements&livre=${livre.id}`, { type: 'fantome', petit: true })],
      corps: mouvements.length
        ? h('ul', { class: 'g-liste' }, mouvements.map((m) => h('li', { class: 'g-liste-item' },
          h('span', { class: ['g-mouvement-signe', m.quantite < 0 ? 'est-negatif' : 'est-positif'] }, m.quantite > 0 ? `+${m.quantite}` : String(m.quantite)),
          h('span', { class: 'g-liste-item-textes' },
            h('span', { class: 'g-liste-item-titre' }, libelle(TYPE_MOUVEMENT, m.type), m.commande ? ` (${m.commande.reference})` : ''),
            h('span', { class: 'g-liste-item-sous' }, [date(m.date), m.utilisateur, m.note].filter(Boolean).join(', '))),
          h('span', { class: 'g-liste-item-valeur g-secondaire' }, `reste ${m.stock_apres}`))))
        : h('p', { class: 'g-secondaire' }, 'Aucun mouvement pour le moment.'),
    });
  }

  /* ---------- Ajouts rapides ---------- */

  function ajouterAuteur(select) {
    modaleFormulaire({
      titre: 'Nouvel auteur',
      taille: 'petite',
      ok: 'Ajouter',
      champs: [
        champ({ libelle: 'Nom tel qu\'il doit s\'afficher', nom: 'nom', requis: true, longueurMax: 160, placeholder: 'Pasteure Lilliane Sanogo' }),
        aide('Vérifiez d\'abord qu\'il n\'existe pas déjà, écrit autrement.'),
      ],
      soumettre: async (formulaire) => {
        const nom = formulaire.elements.nom.value.trim();
        if (!nom) {
          erreurChamp(formulaire, 'nom', 'Le nom est obligatoire.');
          return false;
        }
        const reponse = await poster('auteurs/enregistrer', { nom });
        referentiels.auteurs = [...(referentiels.auteurs || []), reponse.auteur].sort((a, b) => a.nom.localeCompare(b.nom, 'fr'));
        select.append(h('option', { value: String(reponse.auteur.id) }, reponse.auteur.nom));
        select.value = String(reponse.auteur.id);
        modifie = true;
        succes('Auteur ajouté');
        return true;
      },
    });
  }

  function ajouterCategorie(select) {
    modaleFormulaire({
      titre: 'Nouvelle catégorie',
      taille: 'petite',
      ok: 'Ajouter',
      champs: [champ({ libelle: 'Nom', nom: 'nom', requis: true, longueurMax: 120, placeholder: 'Vie chrétienne' })],
      soumettre: async (formulaire) => {
        const nom = formulaire.elements.nom.value.trim();
        if (!nom) {
          erreurChamp(formulaire, 'nom', 'Le nom est obligatoire.');
          return false;
        }
        const reponse = await poster('categories/enregistrer', { nom });
        referentiels.categories = [...(referentiels.categories || []), reponse.categorie];
        select.append(h('option', { value: String(reponse.categorie.id) }, reponse.categorie.nom));
        select.value = String(reponse.categorie.id);
        modifie = true;
        succes('Catégorie ajoutée');
        return true;
      },
    });
  }

  async function dupliquer() {
    if (modifie) {
      const ok = await confirmer({ titre: 'Changements non enregistrés', message: 'La copie partira de la dernière version enregistrée.', ok: 'Dupliquer quand même' });
      if (!ok) return;
    }
    try {
      const reponse = await poster('livres/dupliquer', { id: livre.id });
      modifie = false;
      succes('Copie créée en brouillon');
      naviguer(`/catalogue/${reponse.livre.id}`);
    } catch (erreur) {
      traiterErreur(erreur);
    }
  }

  charger();

  return {
    peutQuitter: () => !modifie || !gerer,
    surPouls(cles) {
      // Une modification par quelqu'un d'autre ne doit pas effacer une saisie en cours.
      if (!nouveau && !modifie && cles.some((c) => ['catalogue', 'stock'].includes(c))) {
        obtenir('livres/detail', { id }).then((detail) => {
          if (modifie) return;
          // Rien de changé pour ce livre : on ne touche pas à la fiche.
          if (JSON.stringify([detail.livre, detail.mouvements || [], detail.doublons || []]) === JSON.stringify([livre, mouvements, doublons])) return;
          const actif = document.activeElement;
          const nomActif = conteneur.contains(actif) ? actif.getAttribute('name') : null;
          livre = detail.livre;
          mouvements = detail.mouvements || [];
          doublons = detail.doublons || [];
          dessiner();
          // Le focus revient sur le même champ (la fiche n'était pas modifiée, rien n'est perdu).
          if (nomActif) conteneur.querySelector(`[name="${CSS.escape(nomActif)}"]`)?.focus({ preventScroll: true });
        }).catch(() => {});
      }
    },
  };
}

