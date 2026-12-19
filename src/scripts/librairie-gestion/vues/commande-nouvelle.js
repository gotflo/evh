// Saisie d'une commande prise au téléphone ou en personne (canal
// « téléphone ») : elle suit ensuite le même parcours qu'une commande en ligne.

import { h, remplacer } from '../../librairie/commun/dom.js';
import { icone } from '../../librairie/commun/icones.js';
import { prix, prixOuConfirmer, normaliser, pluriel } from '../../librairie/commun/format.js';
import { PAIEMENT_PREVU } from '../../librairie/commun/libelles.js';
import { obtenir, Operation } from '../api.js';
import { peut, reglagesPublics, poulsMaintenant } from '../etat.js';
import { naviguer } from '../routeur.js';
import {
  entetePage, bouton, carte, chargement, erreurChargement, couvertureMini, pastilleDispo, bandeau, pendant,
} from '../ui/elements.js';
import {
  champ, caseACocher, segments, rangee, zoneMessage, effacerErreurs, erreurChamp, messageFormulaire,
} from '../ui/champs.js';
import { succes } from '../ui/toasts.js';
import { confirmer } from '../ui/modale.js';
import { traiterErreur } from '../ui/erreurs.js';
import { sousTotal, estIsbn, normaliserIsbn } from '../calculs.js';
import { champRecherche, nomComplet, titreAvecSerie } from './partage.js';

export function monter(conteneur) {
  const operation = new Operation();
  const lignes = new Map();
  let livres = [];
  let reglages = null;
  let modifie = false;
  let paiementPrevu = 'sur_place';

  const zone = h('div', { class: 'g-page' },
    entetePage('Nouvelle commande', {
      sousTitre: 'Pour une commande prise au téléphone ou en personne. Le client reçoit la même confirmation et le même suivi qu\'en ligne.',
      retour: { href: '#/commandes', texte: 'Commandes' },
    }),
    chargement('Préparation du formulaire'));
  conteneur.append(zone);

  Promise.all([obtenir('livres', { statut: 'publie' }), reglagesPublics()])
    .then(([reponseLivres, reponseReglages]) => {
      livres = (reponseLivres.livres || []).filter((l) => l.statut === 'publie');
      reglages = reponseReglages.reglages;
      dessiner();
    })
    .catch((erreur) => {
      remplacer(zone, entetePage('Nouvelle commande', { retour: { href: '#/commandes', texte: 'Commandes' } }), erreurChargement(erreur.message, () => naviguer('/commandes/nouvelle', {}, { remplacer: true })));
    });

  function dessiner() {
    const zoneLignes = h('div', { class: 'g-panier-lignes' });
    const zoneTotal = h('div', { class: 'g-panier-total' });
    const zoneResultats = h('div', { class: 'g-resultats', 'aria-label': 'Livres trouvés' });
    const zoneSuspens = h('div');
    const zoneClientsTrouves = h('div', { class: 'g-resultats' });

    const recherche = champRecherche({
      placeholder: 'Titre, auteur ou ISBN',
      etiquette: 'Chercher un livre à ajouter',
      delai: 120,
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
      return cle ? livres.filter((l) => normaliser(`${l.titre} ${l.sous_titre || ''} ${l.auteur?.nom || ''} ${l.isbn || ''} ${l.collection || ''}`).includes(cle)).slice(0, 8) : [];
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
        h('span', { class: 'g-livre-cellule-textes' }, h('span', { class: 'g-livre-cellule-titre' }, titreAvecSerie(l)), h('span', { class: 'g-livre-cellule-auteur' }, l.auteur?.nom || '')),
        pastilleDispo(l.disponibilite, l.restants),
        h('span', { class: 'g-fort g-nombre' }, prixOuConfirmer(l.prix_cents, 'À confirmer')),
        icone('plus', { taille: 18 })))
        : h('p', { class: 'g-secondaire g-resultats-vide' }, 'Aucun livre publié ne correspond.'));
    }

    function ajouter(livre) {
      modifie = true;
      const existante = lignes.get(livre.id);
      if (existante) existante.quantite = Math.min(existante.quantite + 1, limite(livre));
      else lignes.set(livre.id, { livre, quantite: 1 });
      dessinerLignes();
    }

    function limite(livre) {
      return livre.limite_par_commande || reglages?.limite_par_livre || 10;
    }

    function repartition(livre, quantite) {
      if (!livre.suivi_stock) return { tout_de_suite: quantite, attente: 0 };
      const dispo = Math.max(0, livre.disponible ?? 0);
      const tout = Math.min(quantite, dispo);
      return { tout_de_suite: tout, attente: quantite - tout };
    }

    function dessinerLignes() {
      if (!lignes.size) {
        remplacer(zoneLignes, h('p', { class: 'g-secondaire g-panier-vide' }, 'Cherchez un livre ci-dessus pour l\'ajouter à la commande.'));
        remplacer(zoneTotal);
        return;
      }
      remplacer(zoneLignes, [...lignes.values()].map((ligne) => {
        const { livre } = ligne;
        const max = limite(livre);
        const { tout_de_suite: tout, attente } = repartition(livre, ligne.quantite);
        const refusee = attente > 0 && !livre.precommande_ouverte;
        return h('div', { class: ['g-panier-ligne', refusee && 'a-erreur'] },
          couvertureMini(livre.couverture, livre.titre),
          h('div', { class: 'g-panier-ligne-textes' },
            h('p', { class: 'g-livre-cellule-titre' }, titreAvecSerie(livre)),
            h('p', { class: 'g-livre-cellule-auteur' }, Number.isFinite(livre.prix_cents) ? `${prix(livre.prix_cents)} l'unité` : 'Prix à confirmer'),
            attente > 0
              ? h('p', { class: refusee ? 'g-champ-erreur' : 'g-secondaire' }, refusee
                ? `Il ne reste que ${tout} exemplaire${tout > 1 ? 's' : ''}, et ce livre n'accepte pas les précommandes.`
                : `${tout} tout de suite, ${attente} en précommande (servi${attente > 1 ? 's' : ''} à la prochaine réception).`)
              : null),
          quantiteur(ligne.quantite, max, (n) => {
            modifie = true;
            if (n <= 0) lignes.delete(livre.id);
            else ligne.quantite = n;
            dessinerLignes();
          }, livre.titre),
          h('span', { class: 'g-fort g-nombre g-panier-ligne-total' }, Number.isFinite(livre.prix_cents) ? prix(livre.prix_cents * ligne.quantite) : ''));
      }));
      const brut = sousTotal([...lignes.values()].map((l) => ({ prix_unitaire_cents: l.livre.prix_cents, quantite: l.quantite })));
      remplacer(zoneTotal,
        h('dl', { class: 'g-definitions' },
          h('dt', { class: 'g-total' }, `Total (${pluriel([...lignes.values()].reduce((t, l) => t + l.quantite, 0), 'livre')})`),
          h('dd', { class: 'g-total' }, [...lignes.values()].some((l) => !Number.isFinite(l.livre.prix_cents)) ? 'À confirmer' : prix(brut))));
    }

    /* Client déjà connu : recherche dans les fiches pour remplir les champs. */
    const rechercheClient = peut('clients.voir') ? champRecherche({
      placeholder: 'Nom, courriel ou téléphone d\'un client connu',
      etiquette: 'Chercher un client existant',
      surSaisie: async (q) => {
        if (q.length < 2) {
          remplacer(zoneClientsTrouves);
          return;
        }
        try {
          const reponse = await obtenir('clients', { q, page: 1 });
          const trouves = (reponse.clients || []).filter((c) => !c.anonymise).slice(0, 6);
          remplacer(zoneClientsTrouves, trouves.length
            ? trouves.map((c) => h('button', {
              type: 'button',
              class: 'g-resultat',
              onClick: () => {
                formulaire.elements.prenom.value = c.prenom || '';
                formulaire.elements.nom.value = c.nom || '';
                formulaire.elements.courriel.value = c.courriel || '';
                formulaire.elements.telephone.value = c.telephone || '';
                modifie = true;
                majNotifier();
                remplacer(zoneClientsTrouves);
                rechercheClient.entree.value = '';
              },
            },
            icone('personne', { taille: 18 }),
            h('span', { class: 'g-livre-cellule-textes' }, h('span', { class: 'g-livre-cellule-titre' }, nomComplet(c)), h('span', { class: 'g-livre-cellule-auteur' }, [c.courriel, c.telephone].filter(Boolean).join(', '))),
            h('span', { class: 'g-secondaire' }, pluriel(c.nb_commandes || 0, 'commande'))))
            : h('p', { class: 'g-secondaire g-resultats-vide' }, 'Aucun client trouvé : remplissez les champs ci-dessous.'));
        } catch {
          remplacer(zoneClientsTrouves);
        }
      },
    }) : null;

    const modesRetrait = (reglages?.modes_retrait || []).filter((m) => m.actif !== false);
    const interacActif = Boolean(reglages?.paiement?.interac?.actif);
    const optionsPaiement = [{ valeur: 'sur_place', texte: PAIEMENT_PREVU.sur_place }];
    if (interacActif) optionsPaiement.push({ valeur: 'interac', texte: PAIEMENT_PREVU.interac });

    const boutonOk = bouton('Enregistrer la commande', { type: 'primaire', soumettre: true, icone: 'coche' });
    const formulaire = h('form', { class: 'g-form', novalidate: true },
      zoneMessage(),
      h('div', { class: 'g-colonnes' },
        h('div', { class: 'g-pile' },
          carte({
            titre: 'Livres',
            corps: [recherche.element, zoneResultats, zoneLignes, zoneTotal],
          }),
          carte({
            titre: 'Retrait et paiement',
            corps: h('div', { class: 'g-form' },
              champ({
                libelle: 'Où le client récupère ses livres', nom: 'retrait', type: 'select', requis: true,
                options: modesRetrait.map((m) => ({ valeur: m.cle, texte: m.libelle })), valeur: modesRetrait[0]?.cle,
              }),
              segments({
                libelle: 'Paiement prévu', nom: 'paiement_prevu', options: optionsPaiement, valeur: paiementPrevu, surChange: (v) => { paiementPrevu = v; },
              }),
              champ({ libelle: 'Note interne', nom: 'note_interne', type: 'textarea', rangees: 2, longueurMax: 500, placeholder: 'Visible seulement par l\'équipe' })),
          })),
        h('div', { class: 'g-pile' },
          carte({
            titre: 'Client',
            corps: h('div', { class: 'g-form' },
              rechercheClient ? [rechercheClient.element, zoneClientsTrouves] : null,
              rangee(
                champ({ libelle: 'Prénom', nom: 'prenom', requis: true, autocomplete: 'off', longueurMax: 80 }),
                champ({ libelle: 'Nom', nom: 'nom', requis: true, autocomplete: 'off', longueurMax: 80 }),
              ),
              champ({ libelle: 'Courriel', nom: 'courriel', type: 'email', inputmode: 'email', autocomplete: 'off', longueurMax: 254, aide: 'Pour la confirmation et le suivi. Fortement conseillé.' }),
              champ({ libelle: 'Téléphone', nom: 'telephone', type: 'tel', inputmode: 'tel', autocomplete: 'off', longueurMax: 30 }),
              caseACocher({ libelle: 'Envoyer la confirmation par courriel', nom: 'notifier', coche: true })),
          }),
          h('div', { class: 'g-barre-envoi' }, boutonOk))));

    const majNotifier = () => {
      const aCourriel = formulaire.elements.courriel.value.trim() !== '';
      formulaire.elements.notifier.disabled = !aCourriel;
      if (!aCourriel) formulaire.elements.notifier.checked = false;
    };
    formulaire.elements.courriel.addEventListener('input', () => {
      if (formulaire.elements.notifier.disabled && formulaire.elements.courriel.value.trim()) formulaire.elements.notifier.checked = true;
      majNotifier();
    });
    formulaire.addEventListener('input', () => { modifie = true; });
    majNotifier();

    if (!modesRetrait.length) {
      formulaire.prepend(bandeau('Aucun mode de retrait n\'est actif. Un administrateur doit en ajouter un dans les Réglages.', { type: 'attention' }));
    }

    formulaire.addEventListener('submit', async (evenement) => {
      evenement.preventDefault();
      effacerErreurs(formulaire);
      const el = formulaire.elements;
      let erreur = false;
      if (!lignes.size) {
        messageFormulaire(formulaire, 'Ajoutez au moins un livre à la commande.');
        recherche.entree.focus();
        return;
      }
      if (!el.prenom.value.trim()) erreur = erreurChamp(formulaire, 'prenom', 'Le prénom est obligatoire.');
      if (!el.nom.value.trim()) erreur = erreurChamp(formulaire, 'nom', 'Le nom est obligatoire.') || erreur;
      if (!el.courriel.value.trim() && !el.telephone.value.trim()) {
        erreur = erreurChamp(formulaire, 'telephone', 'Il faut au moins un courriel ou un téléphone pour joindre le client.') || erreur;
      }
      if (erreur) {
        formulaire.querySelector('[aria-invalid="true"]')?.focus();
        return;
      }
      await pendant(boutonOk, async () => {
        try {
          const reponse = await operation.poster('commandes/creer', {
            client: {
              prenom: el.prenom.value.trim(), nom: el.nom.value.trim(), courriel: el.courriel.value.trim() || null, telephone: el.telephone.value.trim() || null,
            },
            lignes: [...lignes.values()].map((l) => ({ livre_id: l.livre.id, quantite: l.quantite })),
            retrait: el.retrait.value,
            paiement_prevu: paiementPrevu,
            note_interne: el.note_interne.value.trim() || null,
            notifier: el.notifier.checked,
          });
          modifie = false;
          poulsMaintenant();
          succes(`Commande ${reponse.commande?.reference ?? ''} enregistrée`);
          naviguer('/commandes', { commande: reponse.commande?.id }, { remplacer: true });
        } catch (erreurApi) {
          figer(operation.aReessayer);
          traiterErreur(erreurApi, { formulaire, operation });
          if (erreurApi.code === 'stock' && Array.isArray(erreurApi.donnees?.lignes)) {
            messageFormulaire(formulaire, erreurApi.donnees.lignes.map((l) => l.message).filter(Boolean).join(' ') || erreurApi.message);
          }
        }
      });
    });

    /**
     * Envoi resté sans réponse : « Réessayer » renvoie exactement la commande
     * déjà envoyée. Les champs sont donc figés, pour que l'écran montre bien ce
     * qui part, jusqu'à la réponse ou jusqu'à « Abandonner ».
     */
    function figer(fige) {
      for (const champFormulaire of formulaire.elements) {
        if (champFormulaire !== boutonOk) champFormulaire.disabled = fige;
      }
      if (rechercheClient) rechercheClient.entree.disabled = fige;
      remplacer(boutonOk, icone(fige ? 'actualiser' : 'coche', { taille: 18 }), h('span', {}, fige ? "Réessayer l'envoi" : 'Enregistrer la commande'));
      if (!fige) {
        majNotifier();
        remplacer(zoneSuspens);
        return;
      }
      remplacer(zoneSuspens, bandeau("La connexion a coupé pendant l'envoi. La commande est peut-être déjà enregistrée. Appuyez sur « Réessayer » : elle ne sera jamais créée deux fois.", {
        type: 'attention',
        action: bouton('Abandonner', {
          petit: true,
          onClick: async () => {
            const ok = await confirmer({
              titre: 'Abandonner cet envoi ?',
              message: "Si la commande a été enregistrée, elle apparaît dans la liste des commandes. Vérifiez avant de l'enregistrer de nouveau.",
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

    formulaire.prepend(zoneSuspens);

    remplacer(zone,
      entetePage('Nouvelle commande', {
        sousTitre: 'Pour une commande prise au téléphone ou en personne. Le client reçoit la même confirmation et le même suivi qu\'en ligne.',
        retour: { href: '#/commandes', texte: 'Commandes' },
      }),
      formulaire);
    dessinerLignes();
    recherche.entree.focus();
  }

  return {
    peutQuitter: () => !modifie,
  };
}

/** Sélecteur de quantité : moins, nombre, plus (cibles de 44 px). */
export function quantiteur(valeur, max, surChange, etiquette = '') {
  const entree = h('input', {
    type: 'number',
    class: 'g-entree g-quantiteur-nombre',
    min: 0,
    max,
    inputmode: 'numeric',
    'aria-label': `Quantité${etiquette ? ` pour ${etiquette}` : ''}`,
  });
  entree.value = String(valeur);
  entree.addEventListener('change', () => {
    const n = Number.parseInt(entree.value, 10);
    surChange(Number.isFinite(n) ? Math.max(0, Math.min(max, n)) : valeur);
  });
  return h('div', { class: 'g-quantiteur' },
    h('button', {
      type: 'button', class: 'g-quantiteur-btn', 'aria-label': valeur <= 1 ? 'Retirer' : 'Un de moins', onClick: () => surChange(valeur - 1),
    }, icone(valeur <= 1 ? 'corbeille' : 'moins', { taille: 16 })),
    entree,
    h('button', {
      type: 'button', class: 'g-quantiteur-btn', 'aria-label': 'Un de plus', disabled: valeur >= max, onClick: () => surChange(valeur + 1),
    }, icone('plus', { taille: 16 })));
}
