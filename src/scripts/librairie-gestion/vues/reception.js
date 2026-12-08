// Réception de livres : fournisseur, quantités, coût unitaire, dépense créée
// en même temps. Les exemplaires reçus servent d'abord les précommandes, par
// ordre d'arrivée, et les personnes en liste d'attente sont prévenues.

import { h, remplacer } from '../../librairie/commun/dom.js';
import { icone } from '../../librairie/commun/icones.js';
import {
  prix, normaliser, pluriel, aujourdhui, montantSaisie,
} from '../../librairie/commun/format.js';
import { MODE_PAIEMENT } from '../../librairie/commun/libelles.js';
import { obtenir, poster, Operation } from '../api.js';
import { poulsMaintenant } from '../etat.js';
import { naviguer } from '../routeur.js';
import {
  entetePage, bouton, lienBouton, carte, chargement, erreurChargement, couvertureMini, aide, pendant, bandeau,
} from '../ui/elements.js';
import {
  champ, caseACocher, rangee, zoneMessage, effacerErreurs, erreurChamp, messageFormulaire, lireChampMontant,
} from '../ui/champs.js';
import { modaleFormulaire, ouvrirModale, confirmer } from '../ui/modale.js';
import { succes } from '../ui/toasts.js';
import { traiterErreur } from '../ui/erreurs.js';
import { decalerJour, estIsbn, normaliserIsbn } from '../calculs.js';
import { champRecherche, titreAvecSerie } from './partage.js';

export function monter(conteneur) {
  const operation = new Operation();
  let livres = [];
  let fournisseurs = [];
  let lignes = [];
  let modifie = false;

  const zone = h('div', { class: 'g-page' },
    entetePage('Recevoir des livres', { retour: { href: '#/stock', texte: 'Stock' } }),
    chargement('Préparation du formulaire'));
  conteneur.append(zone);

  Promise.all([obtenir('livres'), obtenir('referentiels')])
    .then(([reponseLivres, refs]) => {
      livres = (reponseLivres.livres || []).filter((l) => l.statut !== 'archive');
      fournisseurs = refs.fournisseurs || [];
      dessiner();
    })
    .catch((erreur) => remplacer(zone, entetePage('Recevoir des livres', { retour: { href: '#/stock', texte: 'Stock' } }), erreurChargement(erreur.message)));

  function dessiner() {
    const jour = aujourdhui();
    const zoneLignes = h('div', { class: 'g-reception-lignes' });
    const zoneTotal = h('div');
    const zoneResultats = h('div', { class: 'g-resultats' });
    const selectFournisseur = h('select', { name: 'fournisseur_id', class: 'g-entree', id: 'g-rec-fournisseur' },
      h('option', { value: '' }, 'Non précisé'),
      fournisseurs.map((f) => h('option', { value: String(f.id) }, f.nom)));

    const recherche = champRecherche({
      placeholder: 'Titre, auteur ou ISBN du livre reçu',
      etiquette: 'Chercher un livre reçu',
      delai: 100,
      surSaisie: (q) => montrerResultats(q),
      surEntree: (q) => {
        // Code-barres lu ou un seul livre trouvé : ajouté tout de suite.
        const parIsbn = estIsbn(q) ? livres.find((l) => l.isbn && normaliserIsbn(l.isbn) === normaliserIsbn(q)) : null;
        const trouves = chercher(q);
        const livre = parIsbn || (trouves.length === 1 ? trouves[0] : null);
        if (!livre) return;
        ajouter(livre);
        recherche.entree.value = '';
        remplacer(zoneResultats);
      },
    });

    function chercher(q) {
      const cle = normaliser(q);
      return cle ? livres.filter((l) => normaliser(`${l.titre} ${l.auteur?.nom || ''} ${l.isbn || ''}`).includes(cle)).slice(0, 8) : [];
    }

    function montrerResultats(q) {
      const cle = normaliser(q);
      if (!cle) {
        remplacer(zoneResultats);
        return;
      }
      const trouves = chercher(q);
      remplacer(zoneResultats, trouves.length
        ? trouves.map((l) => h('button', {
          type: 'button',
          class: 'g-resultat',
          onClick: () => {
            ajouter(l);
            recherche.entree.value = '';
            remplacer(zoneResultats);
            recherche.entree.focus();
          },
        },
        couvertureMini(l.couverture, l.titre),
        h('span', { class: 'g-livre-cellule-textes' },
          h('span', { class: 'g-livre-cellule-titre' }, titreAvecSerie(l)),
          h('span', { class: 'g-livre-cellule-auteur' }, [l.auteur?.nom, l.en_attente ? `${l.en_attente} en précommande` : null].filter(Boolean).join(', '))),
        icone('plus', { taille: 18 })))
        : h('p', { class: 'g-secondaire g-resultats-vide' }, 'Aucun livre trouvé. S\'il est nouveau, créez d\'abord sa fiche dans le catalogue.'));
    }

    function ajouter(livre) {
      modifie = true;
      if (lignes.some((l) => l.livre.id === livre.id)) {
        dessinerLignes(livre.id);
        return;
      }
      lignes.push({ livre, quantite: null, cout: Number.isFinite(livre.cout_moyen_cents) && livre.cout_moyen_cents > 0 ? livre.cout_moyen_cents : null });
      dessinerLignes(livre.id);
    }

    function majTotal() {
      const total = lignes.reduce((t, l) => t + (Number.isFinite(l.quantite) && Number.isFinite(l.cout) ? l.quantite * l.cout : 0), 0);
      const exemplaires = lignes.reduce((t, l) => t + (Number.isFinite(l.quantite) ? l.quantite : 0), 0);
      remplacer(zoneTotal, lignes.length
        ? h('dl', { class: 'g-definitions g-ticket-totaux' },
          h('dt', {}, 'Exemplaires reçus'), h('dd', {}, String(exemplaires)),
          h('dt', { class: 'g-total' }, 'Total de la facture'), h('dd', { class: 'g-total' }, prix(total)))
        : null);
    }

    function dessinerLignes(focusId) {
      if (!lignes.length) {
        remplacer(zoneLignes, h('p', { class: 'g-secondaire g-panier-vide' }, 'Cherchez chaque livre reçu ci-dessus, puis indiquez la quantité et le prix payé par exemplaire.'));
        majTotal();
        return;
      }
      remplacer(zoneLignes, lignes.map((ligne) => {
        const entreeQte = h('input', {
          type: 'number', class: 'g-entree', min: 1, max: 9999, inputmode: 'numeric', name: `quantite_${ligne.livre.id}`, 'aria-label': `Quantité reçue de ${titreAvecSerie(ligne.livre)}`, placeholder: '0',
        });
        entreeQte.value = ligne.quantite ?? '';
        entreeQte.addEventListener('input', () => {
          const n = Number.parseInt(entreeQte.value, 10);
          ligne.quantite = Number.isFinite(n) ? n : null;
          majTotal();
        });
        const entreeCout = h('input', {
          type: 'text', class: 'g-entree g-entree-montant', inputmode: 'decimal', name: `cout_${ligne.livre.id}`, 'aria-label': `Coût par exemplaire de ${titreAvecSerie(ligne.livre)}`, placeholder: '0,00', autocomplete: 'off',
        });
        entreeCout.value = Number.isFinite(ligne.cout) ? montantSaisie(ligne.cout) : '';
        entreeCout.addEventListener('input', () => {
          ligne.cout = lireChampMontant(entreeCout);
          majTotal();
        });
        const bloc = h('div', { class: 'g-reception-ligne' },
          couvertureMini(ligne.livre.couverture, ligne.livre.titre),
          h('div', { class: 'g-panier-ligne-textes' },
            h('p', { class: 'g-livre-cellule-titre' }, titreAvecSerie(ligne.livre)),
            ligne.livre.en_attente ? h('p', { class: 'g-secondaire' }, ligne.livre.en_attente > 1
              ? `${ligne.livre.en_attente} exemplaires en précommande seront servis en premier.`
              : '1 exemplaire en précommande sera servi en premier.') : null),
          h('div', { class: 'g-champ g-champ-compact' }, h('span', { class: 'g-champ-libelle', 'aria-hidden': 'true' }, 'Quantité'), entreeQte, h('p', { class: 'g-champ-erreur' })),
          h('div', { class: 'g-champ g-champ-compact' }, h('span', { class: 'g-champ-libelle', 'aria-hidden': 'true' }, 'Coût unitaire'), h('div', { class: 'g-entree-groupe' }, entreeCout, h('span', { class: 'g-entree-suffixe' }, '$')), h('p', { class: 'g-champ-erreur' })),
          bouton('', {
            type: 'fantome', petit: true, icone: 'corbeille', titre: 'Retirer cette ligne',
            onClick: () => {
              lignes = lignes.filter((l) => l !== ligne);
              dessinerLignes();
            },
          }));
        if (focusId === ligne.livre.id) setTimeout(() => entreeQte.focus(), 0);
        return bloc;
      }));
      majTotal();
    }

    const zoneDepense = h('div', { class: 'g-form' },
      champ({
        libelle: 'Payée par', nom: 'mode_paiement', type: 'select', valeur: 'interac',
        options: Object.entries(MODE_PAIEMENT).map(([valeur, texte]) => ({ valeur, texte })),
      }));

    const boutonOk = bouton('Enregistrer la réception', { type: 'primaire', soumettre: true, icone: 'coche' });
    const formulaire = h('form', { class: 'g-form', novalidate: true },
      zoneMessage(),
      h('div', { class: 'g-colonnes' },
        carte({ titre: 'Livres reçus', corps: [recherche.element, zoneResultats, zoneLignes, zoneTotal] }),
        h('div', { class: 'g-pile' },
          carte({
            titre: 'Facture',
            corps: h('div', { class: 'g-form' },
              h('div', { class: 'g-champ-avec-ajout' },
                h('div', { class: 'g-champ' }, h('label', { class: 'g-champ-libelle', for: 'g-rec-fournisseur' }, 'Fournisseur'), selectFournisseur),
                bouton('Nouveau', { type: 'fantome', petit: true, icone: 'plus', onClick: () => nouveauFournisseur(selectFournisseur) })),
              rangee(
                champ({ libelle: 'Date de réception', nom: 'date', type: 'date', requis: true, valeur: jour, max: jour, min: decalerJour(jour, -365) }),
                champ({ libelle: 'Numéro de facture', nom: 'reference_facture', longueurMax: 80 }),
              ),
              champ({ libelle: 'Note', nom: 'note', type: 'textarea', rangees: 2, longueurMax: 500 })),
          }),
          carte({
            titre: 'Comptabilité',
            corps: h('div', { class: 'g-form' },
              caseACocher({
                libelle: 'Enregistrer aussi la dépense', nom: 'creer_depense', coche: true,
                aide: 'Le total de la facture est ajouté aux dépenses (achat de livres). Décochez si la facture est déjà saisie, ou si les livres sont un don.',
                attrs: { onChange: (e) => { zoneDepense.hidden = !e.target.checked; } },
              }),
              zoneDepense),
          }),
          h('div', { class: 'g-barre-envoi' }, boutonOk))));

    formulaire.addEventListener('input', () => { modifie = true; });
    formulaire.addEventListener('submit', async (e) => {
      e.preventDefault();
      effacerErreurs(formulaire);
      const el = formulaire.elements;
      if (!lignes.length) {
        messageFormulaire(formulaire, 'Ajoutez au moins un livre reçu.');
        recherche.entree.focus();
        return;
      }
      let invalide = false;
      for (const ligne of lignes) {
        if (!Number.isFinite(ligne.quantite) || ligne.quantite <= 0) {
          erreurChamp(formulaire, `quantite_${ligne.livre.id}`, 'Indiquez la quantité reçue.');
          invalide = true;
        }
        if (!Number.isFinite(ligne.cout) || ligne.cout < 0) {
          erreurChamp(formulaire, `cout_${ligne.livre.id}`, "Indiquez le coût à l'unité.");
          invalide = true;
        }
      }
      if (!el.date.value) {
        erreurChamp(formulaire, 'date', 'La date est obligatoire.');
        invalide = true;
      }
      if (invalide) {
        messageFormulaire(formulaire, 'Il manque une quantité ou un coût. Le coût est le prix payé pour un exemplaire (0 pour un don).');
        formulaire.querySelector('[aria-invalid="true"]')?.focus();
        return;
      }
      await pendant(boutonOk, async () => {
        try {
          const corps = {
            fournisseur_id: selectFournisseur.value ? Number(selectFournisseur.value) : null,
            date: el.date.value,
            reference_facture: el.reference_facture.value.trim() || null,
            note: el.note.value.trim() || null,
            lignes: lignes.map((l) => ({ livre_id: l.livre.id, quantite: l.quantite, cout_unitaire_cents: l.cout })),
            creer_depense: el.creer_depense.checked,
          };
          if (corps.creer_depense) corps.mode_paiement = el.mode_paiement.value;
          const reponse = await operation.poster('receptions/enregistrer', corps);
          modifie = false;
          poulsMaintenant();
          resultat(reponse, lignes.reduce((t, l) => t + l.quantite, 0));
        } catch (erreur) {
          figer(operation.aReessayer);
          traiterErreur(erreur, { formulaire, operation });
        }
      });
    });

    /**
     * Envoi resté sans réponse : « Réessayer » renvoie la réception déjà
     * envoyée, telle quelle. Les champs restent figés jusqu'à la réponse ou
     * jusqu'à « Abandonner », pour que l'écran montre ce qui part vraiment.
     */
    const zoneSuspens = h('div');
    formulaire.prepend(zoneSuspens);
    function figer(fige) {
      for (const champFormulaire of formulaire.elements) {
        if (champFormulaire !== boutonOk) champFormulaire.disabled = fige;
      }
      remplacer(boutonOk, icone(fige ? 'actualiser' : 'coche', { taille: 18 }), h('span', {}, fige ? "Réessayer l'envoi" : 'Enregistrer la réception'));
      if (!fige) {
        remplacer(zoneSuspens);
        return;
      }
      remplacer(zoneSuspens, bandeau("La connexion a coupé pendant l'envoi. La réception est peut-être déjà enregistrée. Appuyez sur « Réessayer » : le stock ne sera jamais compté deux fois.", {
        type: 'attention',
        action: bouton('Abandonner', {
          petit: true,
          onClick: async () => {
            const ok = await confirmer({
              titre: 'Abandonner cet envoi ?',
              message: "Si la réception a été enregistrée, elle apparaît dans l'historique du stock. Vérifiez avant de l'enregistrer de nouveau.",
              ok: 'Abandonner',
              danger: true,
            });
            if (!ok) return;
            operation.terminer();
            figer(false);
          },
        }),
      }));
    }

    remplacer(zone,
      entetePage('Recevoir des livres', {
        sousTitre: 'Les exemplaires reçus servent d\'abord les précommandes, dans l\'ordre où elles ont été passées. Les commandes complétées passent à « à préparer ».',
        retour: { href: '#/stock', texte: 'Stock' },
      }),
      formulaire);
    dessinerLignes();
    recherche.entree.focus();
  }

  function nouveauFournisseur(select) {
    modaleFormulaire({
      titre: 'Nouveau fournisseur',
      taille: 'petite',
      ok: 'Ajouter',
      champs: [champ({ libelle: 'Nom', nom: 'nom', requis: true, longueurMax: 160 })],
      soumettre: async (formulaire) => {
        const nom = formulaire.elements.nom.value.trim();
        if (!nom) {
          erreurChamp(formulaire, 'nom', 'Le nom est obligatoire.');
          return false;
        }
        const reponse = await poster('fournisseurs/enregistrer', { nom });
        fournisseurs.push(reponse.fournisseur);
        select.append(h('option', { value: String(reponse.fournisseur.id) }, reponse.fournisseur.nom));
        select.value = String(reponse.fournisseur.id);
        succes('Fournisseur ajouté');
        return true;
      },
    });
  }

  function resultat(reponse, exemplaires) {
    // Complètes : marquées prêtes toutes seules (client déjà prévenu) ou à préparer.
    const pretes = reponse.commandes_pretes || [];
    const completees = (reponse.commandes_completees || []).filter((r) => !pretes.includes(r));
    const modale = ouvrirModale({
      titre: 'Réception enregistrée',
      taille: 'petite',
      classe: 'g-modale-succes',
      fermable: true,
      corps: [
        h('p', { class: 'g-modale-texte' }, `${pluriel(exemplaires, 'exemplaire ajouté', 'exemplaires ajoutés')} au stock.`),
        pretes.length
          ? bandeau([`${pluriel(pretes.length, 'commande est', 'commandes sont')} maintenant complète${pretes.length > 1 ? 's' : ''} et marquée${pretes.length > 1 ? 's' : ''} prête${pretes.length > 1 ? 's' : ''} : `, pretes.join(', '), '. Le client est prévenu, il reste à mettre ses livres de côté.'], { type: 'succes' })
          : null,
        completees.length
          ? bandeau([`${pluriel(completees.length, 'commande est', 'commandes sont')} maintenant complète${completees.length > 1 ? 's' : ''} et à préparer : `, completees.join(', '), '.'], { type: 'succes' })
          : null,
        reponse.alertes_en_file
          ? aide(`${pluriel(reponse.alertes_en_file, 'personne en liste d\'attente sera prévenue', 'personnes en liste d\'attente seront prévenues')} par courriel.`)
          : null,
      ],
      pied: [
        completees.length || pretes.length ? lienBouton(completees.length ? 'Commandes à préparer' : 'Commandes prêtes', completees.length ? '#/commandes?statut=recue' : '#/commandes?statut=prete', { attrs: { onClick: () => modale.fermer() } }) : null,
        bouton('Nouvelle réception', { onClick: () => { modale.fermer(); naviguer('/stock/reception', { n: Date.now() }, { remplacer: true }); } }),
        bouton('Retour au stock', { type: 'primaire', onClick: () => { modale.fermer(); naviguer('/stock'); } }),
      ],
    });
  }

  return {
    peutQuitter: () => !modifie,
    surParams() {
      // Nouvelle réception demandée depuis la fenêtre de résultat : formulaire vierge.
      lignes = [];
      modifie = false;
      dessiner();
    },
  };
}
