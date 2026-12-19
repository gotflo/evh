// Caisse de la table du dimanche : ouverture avec fond de caisse, vente
// directe (recherche ou lecteur de code-barres), retrait d'une commande prête,
// clôture avec comptage du comptant. Pensée pour une tablette.

import { h, remplacer } from '../../librairie/commun/dom.js';
import { icone } from '../../librairie/commun/icones.js';
import {
  prix, prixOuConfirmer, totalOuConfirmer, heure, dateHeure, normaliser, pluriel, montantSaisie, lireMontant,
} from '../../librairie/commun/format.js';
import { MODE_PAIEMENT, STATUT_COMMANDE, libelle } from '../../librairie/commun/libelles.js';
import { obtenir, poster, Operation } from '../api.js';
import { peut, estVendeur, reglagesPublics, poulsMaintenant } from '../etat.js';
import {
  CLE_PANIER_CAISSE, lireJson, ecrireJson, operationPour,
} from '../stockage.js';
import { ouvrirCommande } from '../routeur.js';
import {
  entetePage, bouton, carte, chargement, erreurChargement, couvertureMini, bandeau, aide, onglets, pendant, vide,
  pastilleCommande,
} from '../ui/elements.js';
import {
  champ, caseACocher, zoneMessage, effacerErreurs, erreurChamp, lireChampMontant, segments,
} from '../ui/champs.js';
import { modaleFormulaire, ouvrirModale, confirmer } from '../ui/modale.js';
import { toast, succes } from '../ui/toasts.js';
import { traiterErreur, texteAttente } from '../ui/erreurs.js';
import { imprimer, recu, listePretes } from '../ui/impression.js';
import { pagination } from '../ui/pagination.js';
import { tableau } from '../ui/tableau.js';
import {
  sousTotal, totauxVente, rabaisMaximal, ecartCaisse, estIsbn, normaliserIsbn, minusculeInitiale,
} from '../calculs.js';
import { composantPaiement } from './caisse-paiement.js';
import { quantiteur } from './commande-nouvelle.js';
import {
  champRecherche, nomComplet, nomLibrairie, contactLibrairie, chargeurUnique, estAnnulation, titreAvecSerie,
} from './partage.js';

/**
 * Panier de la vente en cours, gardé pour cet onglet seulement. Si un
 * encaissement attend une réponse, sa clé et son corps sont gardés avec lui :
 * après un rechargement, « Réessayer » renvoie la même vente, jamais une deuxième.
 */
function lirePanierSauve() {
  const brut = lireJson('session', CLE_PANIER_CAISSE);
  return brut && Array.isArray(brut.lignes) ? brut : null;
}

function sauverPanier(panier, operation) {
  const enSuspens = operation?.exporter() ?? null;
  ecrireJson('session', CLE_PANIER_CAISSE, panier.lignes.length || enSuspens ? { ...panier, operation: enSuspens } : null);
}

export function monter(conteneur, { params }) {
  let donnees = null;
  let rabaisMaxPct = 10;
  let onglet = params.onglet || 'vente';
  const charger = chargeurUnique();
  const nettoyages = [];

  const zone = h('div', { class: 'g-page g-caisse' },
    entetePage('Caisse'),
    chargement('Ouverture de la caisse'));
  conteneur.append(zone);

  /* ---------- Panier de vente (survit à un rechargement de l'onglet) ---------- */
  const sauve = lirePanierSauve();
  const panier = {
    lignes: sauve?.lignes ?? [], // { livre_id, quantite, prix_unitaire_cents (si modifié) }
    rabais: sauve?.rabais ?? { type: 'montant', valeur: 0 },
    client: sauve?.client ?? null,
  };
  // Un seul état « vente en suspens », relu par la vue à chaque montage : il
  // vient de l'opération elle-même, jamais d'un drapeau à part.
  let operationVente = new Operation(sauve?.operation ?? null);
  const venteEnSuspens = () => operationVente.aReessayer;
  const garderPanier = () => sauverPanier(panier, operationVente);

  async function recharger({ silencieux = false } = {}) {
    try {
      const [reponse, reglages] = await charger(async (signal) => Promise.all([
        obtenir('caisse', {}, { signal }),
        reglagesPublics().catch(() => null),
      ]));
      donnees = reponse;
      if (Number.isFinite(reglages?.rabais_max_vendeur_pct)) rabaisMaxPct = reglages.rabais_max_vendeur_pct;
      if (silencieux && vue) vue.majDonnees();
      else dessiner();
    } catch (erreur) {
      if (estAnnulation(erreur) || (silencieux && donnees)) return;
      remplacer(zone, entetePage('Caisse'), erreurChargement(erreur.message, () => recharger()));
    }
  }

  let vue = null;

  function dessiner() {
    vue?.detruire?.();
    vue = null;
    if (!donnees.session) {
      dessinerFermee();
      return;
    }
    dessinerOuverte();
  }

  /* ---------- Caisse fermée ---------- */

  function dessinerFermee() {
    const boutonOk = bouton('Ouvrir la caisse', { type: 'primaire', soumettre: true, icone: 'caisse' });
    const formulaire = h('form', { class: 'g-form', novalidate: true },
      zoneMessage(),
      champ({
        libelle: 'Fond de caisse', nom: 'fond', type: 'montant', requis: true, valeur: 0,
        aide: 'L\'argent comptant déjà dans la boîte avant la première vente, pour rendre la monnaie. Comptez-le maintenant.',
      }),
      boutonOk);
    formulaire.addEventListener('submit', async (e) => {
      e.preventDefault();
      effacerErreurs(formulaire);
      const fond = lireChampMontant(formulaire.elements.fond);
      if (fond === null || fond < 0) {
        erreurChamp(formulaire, 'fond', 'Entrez le montant compté, même 0.');
        formulaire.elements.fond.focus();
        return;
      }
      await pendant(boutonOk, async () => {
        try {
          await poster('caisse/ouvrir', { fond_initial_cents: fond });
          succes('Caisse ouverte', { texte: `Fond de caisse : ${prix(fond)}` });
          poulsMaintenant();
          await recharger();
        } catch (erreur) {
          traiterErreur(erreur, { formulaire });
          if (erreur.statut === 409) recharger({ silencieux: true });
        }
      });
    });

    remplacer(zone,
      entetePage('Caisse', { sousTitre: 'Pour vendre à la table de la librairie et remettre les commandes, le dimanche ou en semaine.' }),
      h('div', { class: 'g-colonnes' },
        carte({
          titre: 'La caisse est fermée',
          aide: 'Une seule caisse est ouverte à la fois pour l\'église. Plusieurs personnes peuvent y vendre en même temps.',
          corps: formulaire,
        }),
        h('div', { class: 'g-pile' },
          carteListePretes(),
          carteSessions())));
    formulaire.elements.fond.select();
  }

  function carteListePretes() {
    const n = donnees?.pretes?.length ?? 0;
    return carte({
      titre: 'Commandes prêtes',
      aide: n ? `${pluriel(n, 'commande attend', 'commandes attendent')} son client. Imprimez la liste en secours si le réseau tombe.` : 'Aucune commande n\'attend son client pour le moment.',
      corps: bouton('Imprimer la liste papier', {
        icone: 'imprimer',
        desactive: !n,
        onClick: async (e) => {
          await pendant(e.currentTarget, async () => {
            try {
              const [reponse, nom] = await Promise.all([obtenir('commandes/impression', { statut: 'prete' }), nomLibrairie()]);
              imprimer(listePretes(reponse.commandes || [], nom));
            } catch (erreur) {
              traiterErreur(erreur);
            }
          });
        },
      }),
    });
  }

  function carteSessions() {
    const corps = h('div', {}, chargement('Chargement des clôtures'));
    const chargerPage = async (page = 1) => {
      try {
        const reponse = await obtenir('caisse/sessions', { page });
        const sessions = (reponse.sessions || []).filter((s) => s.fermee_le);
        remplacer(corps, sessions.length
          ? [
            h('ul', { class: 'g-liste' }, sessions.map((s) => h('li', { class: 'g-liste-item' },
              h('span', { class: 'g-liste-item-textes' },
                h('span', { class: 'g-liste-item-titre' }, dateHeure(s.fermee_le)),
                h('span', { class: 'g-liste-item-sous' }, `${pluriel(s.nb_ventes || 0, 'vente')}, ${prix(s.ventes_cents || 0)}, fermée par ${s.fermee_par || 'inconnu'}`)),
              h('span', { class: ['g-liste-item-valeur', s.ecart_cents < 0 && 'g-rouge', s.ecart_cents > 0 && 'g-orange-texte'] }, s.ecart_cents === 0 ? 'Compte juste' : `Écart ${prix(s.ecart_cents)}`)))),
            pagination(reponse.pagination, chargerPage, { unite: 'clôture' }),
          ]
          : h('p', { class: 'g-secondaire' }, 'Aucune clôture pour le moment.'));
      } catch (erreur) {
        remplacer(corps, h('p', { class: 'g-secondaire' }, erreur.message));
      }
    };
    chargerPage();
    return carte({ titre: 'Clôtures précédentes', corps });
  }

  /* ---------- Caisse ouverte ---------- */

  function dessinerOuverte() {
    const s = donnees.session;
    const zoneOnglets = h('div');
    const zoneContenu = h('div');
    const resume = h('p', { class: 'g-page-sous-titre' });

    const majResume = () => {
      const se = donnees.session;
      remplacer(resume,
        h('span', { class: 'g-caisse-etat' }, h('span', { class: 'g-reseau-point', 'aria-hidden': 'true' }), 'Ouverte'),
        ` depuis ${heure(se.ouverte_le)} par ${se.ouverte_par || 'un membre de l\'équipe'}. `,
        `${pluriel(se.nb_ventes || 0, 'vente')}, ${prix(se.ventes_cents || 0)}.`);
    };

    let signatureOnglets = '';
    const dessinerOnglets = () => {
      // Le pouls ne recrée les onglets que si le nombre de commandes prêtes change.
      const signature = `${onglet}:${donnees.pretes?.length ?? 0}`;
      if (signature === signatureOnglets) return;
      signatureOnglets = signature;
      remplacer(zoneOnglets, onglets([
        { cle: 'vente', texte: 'Vente' },
        { cle: 'retrait', texte: 'Retrait d\'une commande', compteur: donnees.pretes?.length ?? 0 },
        { cle: 'cloture', texte: 'Clôture' },
      ], onglet, {
        etiquette: 'Caisse',
        surChoix: (cle) => {
          onglet = cle;
          dessinerOnglets();
          monterOnglet();
        },
      }));
    };

    let sousVue = null;
    const monterOnglet = () => {
      sousVue?.detruire?.();
      remplacer(zoneContenu);
      if (onglet === 'retrait') sousVue = vueRetrait(zoneContenu);
      else if (onglet === 'cloture') sousVue = vueCloture(zoneContenu);
      else sousVue = vueVente(zoneContenu);
    };

    remplacer(zone,
      h('header', { class: 'g-page-entete' },
        h('div', { class: 'g-page-titres' }, h('h1', { class: 'g-page-titre' }, 'Caisse'), resume)),
      zoneOnglets,
      zoneContenu);
    majResume();
    dessinerOnglets();
    monterOnglet();

    vue = {
      majDonnees() {
        if (!donnees.session) {
          dessiner();
          return;
        }
        if (donnees.session.id !== s.id) {
          dessiner();
          return;
        }
        majResume();
        dessinerOnglets();
        sousVue?.majDonnees?.();
      },
      detruire() {
        sousVue?.detruire?.();
      },
    };
  }

  /* ---------- Vente directe ---------- */

  function livreParId(id) {
    return (donnees.livres || []).find((l) => l.id === id);
  }

  function maximum(livre) {
    if (!livre) return 0;
    return livre.suivi_stock ? Math.max(0, livre.disponible ?? 0) : 99;
  }

  /** Écran assez grand, avec souris : le focus peut aller sur la recherche sans ouvrir un clavier à l'écran. */
  function grandEcran() {
    return window.matchMedia('(min-width: 900px) and (hover: hover) and (pointer: fine)').matches;
  }

  /** Monnaie rendue pour des paiements déjà envoyés (vente reprise après un rechargement). */
  function monnaieDe(paiements = []) {
    return paiements.reduce((t, p) => t + (p.mode === 'comptant' && Number.isFinite(p.recu_cents) ? Math.max(0, p.recu_cents - p.montant_cents) : 0), 0);
  }

  function vueVente(conteneurVente) {
    const peutPrix = peut('catalogue.gerer');
    const zoneLivres = h('div', { class: 'g-caisse-livres' });
    const zoneTicket = h('div', { class: 'g-caisse-ticket-lignes' });
    const zoneTotaux = h('div');
    const zoneBloque = h('div');
    const zoneMessageVente = zoneMessage();
    let filtre = '';
    // Mise à jour reçue du pouls pendant que la personne agit dans le ticket :
    // appliquée quand le focus en sort, pour ne jamais effacer une saisie.
    let majEnAttente = false;
    let signatureTicket = '';
    let paiementVerrouille = false;

    const paiement = composantPaiement({ total: 0, surChange: () => majBoutonEncaisser() });
    const blocPaiement = h('div', { class: 'g-ticket-paiement' }, h('h3', { class: 'g-groupe-titre' }, 'Paiement'), paiement.element);
    const resumeEnvoi = h('div', { class: 'g-ticket-paiement', hidden: true });

    const recherche = champRecherche({
      placeholder: 'Titre, auteur, ou passez le code-barres',
      etiquette: 'Chercher un livre ou lire un code-barres',
      delai: 80,
      surSaisie: (q) => {
        filtre = q;
        dessinerLivres();
      },
    });
    recherche.entree.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      const valeur = recherche.entree.value.trim();
      if (estIsbn(valeur)) {
        ajouterParIsbn(valeur);
        recherche.entree.value = '';
        filtre = '';
        dessinerLivres();
        return;
      }
      const trouves = livresFiltres();
      if (trouves.length === 1) {
        ajouter(trouves[0]);
        recherche.entree.value = '';
        filtre = '';
        dessinerLivres();
      }
    });

    // Lecteur de code-barres hors du champ de recherche : il « tape » très vite puis Entrée.
    let tampon = '';
    let dernierCaractere = 0;
    const surTouche = (e) => {
      const cible = e.target;
      if (document.querySelector('dialog[open]')) return;
      if (cible instanceof HTMLElement && cible.closest('input, textarea, select, [contenteditable]')) return;
      const maintenant = Date.now();
      if (maintenant - dernierCaractere > 60) tampon = '';
      dernierCaractere = maintenant;
      if (e.key === 'Enter') {
        if (tampon.length >= 10 && estIsbn(tampon)) {
          e.preventDefault();
          ajouterParIsbn(tampon);
        }
        tampon = '';
        return;
      }
      if (e.key.length === 1 && /[0-9Xx-]/.test(e.key)) tampon += e.key;
    };
    document.addEventListener('keydown', surTouche);

    function livresFiltres() {
      const livres = donnees.livres || [];
      const cle = normaliser(filtre);
      if (!cle) return livres;
      const isbn = normaliserIsbn(filtre);
      return livres.filter((l) => normaliser(`${titreAvecSerie(l)} ${l.auteur || ''}`).includes(cle) || (isbn.length >= 4 && normaliserIsbn(l.isbn).includes(isbn)));
    }

    function ajouterParIsbn(code) {
      const cherche = normaliserIsbn(code);
      const livre = (donnees.livres || []).find((l) => l.isbn && normaliserIsbn(l.isbn) === cherche);
      if (!livre) {
        toast('Code-barres inconnu', { type: 'attention', texte: `Aucun livre avec le code ${cherche}. Cherchez-le par son titre.` });
        return;
      }
      ajouter(livre);
    }

    function ajouter(livre) {
      if (venteEnSuspens()) return;
      const ligne = panier.lignes.find((l) => l.livre_id === livre.id);
      const dejaPris = ligne?.quantite ?? 0;
      if (dejaPris + 1 > maximum(livre)) {
        toast('Plus d\'exemplaire disponible', { type: 'attention', texte: `« ${titreAvecSerie(livre)} » : ${maximum(livre)} au total.` });
        return;
      }
      if (ligne) ligne.quantite += 1;
      else panier.lignes.push({ livre_id: livre.id, quantite: 1, prix_unitaire_cents: null });
      changement();
      const tuile = tuiles.get(livre.id);
      tuile?.classList.remove('vient-d-etre-ajoute');
      void tuile?.offsetWidth;
      tuile?.classList.add('vient-d-etre-ajoute');
    }

    function prixLigne(ligne) {
      const livre = livreParId(ligne.livre_id);
      return Number.isFinite(ligne.prix_unitaire_cents) ? ligne.prix_unitaire_cents : (livre?.prix_cents ?? null);
    }

    /** Un livre du ticket n'a pas de prix : la vente attend qu'on l'entre. */
    function ticketSansPrix() {
      return panier.lignes.some((l) => livreParId(l.livre_id) && prixLigne(l) === null);
    }

    function calculs() {
      const brut = sousTotal(panier.lignes.map((l) => ({ prix_unitaire_cents: prixLigne(l), quantite: l.quantite })));
      return totauxVente(brut, panier.rabais, estVendeur() ? rabaisMaxPct : null);
    }

    function changement() {
      garderPanier();
      dessinerTicket();
      dessinerLivres();
    }

    /* Tuiles : chaque bouton est gardé et mis à jour sur place. Un livre touché
       pendant une mise à jour du stock n'est donc jamais perdu. */
    const tuiles = new Map();

    function tuile(l) {
      let element = tuiles.get(l.id);
      if (!element) {
        const { id } = l;
        element = h('button', {
          type: 'button',
          class: 'g-tuile',
          dataset: { id },
          onClick: () => {
            const livre = livreParId(id);
            if (livre) ajouter(livre);
          },
        });
        tuiles.set(id, element);
      }
      const pris = panier.lignes.find((p) => p.livre_id === l.id)?.quantite ?? 0;
      const restant = maximum(l) - pris;
      const epuise = Boolean(l.suivi_stock) && restant <= 0;
      const bloque = venteEnSuspens();
      const signature = JSON.stringify([titreAvecSerie(l), l.auteur, l.prix_cents, l.couverture, l.suivi_stock, restant, pris, bloque]);
      if (element.dataset.signature === signature) return element;
      element.dataset.signature = signature;
      element.className = ['g-tuile', epuise && 'est-epuise', pris && 'est-dans-panier'].filter(Boolean).join(' ');
      element.disabled = epuise || bloque;
      const stock = l.suivi_stock ? (epuise ? 'épuisé' : `${restant} en stock`) : null;
      element.setAttribute('aria-label', [titreAvecSerie(l), prixOuConfirmer(l.prix_cents), stock, pris ? `${pris} dans le panier` : null].filter(Boolean).join(', '));
      remplacer(element,
        couvertureMini(l.couverture, l.titre, { taille: 'moyenne' }),
        h('span', { class: 'g-tuile-textes' },
          h('span', { class: 'g-tuile-titre' }, titreAvecSerie(l)),
          h('span', { class: 'g-tuile-auteur' }, l.auteur || ''),
          h('span', { class: 'g-tuile-bas' },
            h('strong', { class: 'g-nombre' }, prixOuConfirmer(l.prix_cents, 'Sans prix')),
            h('span', { class: ['g-tuile-dispo', epuise && 'g-rouge'] }, l.suivi_stock ? (epuise ? 'Épuisé' : `${restant} en stock`) : ''))),
        pris ? h('span', { class: 'g-tuile-compte', 'aria-hidden': 'true' }, String(pris)) : null);
      return element;
    }

    function dessinerLivres() {
      const livres = livresFiltres();
      const ids = new Set((donnees.livres || []).map((l) => l.id));
      for (const id of tuiles.keys()) if (!ids.has(id)) tuiles.delete(id);
      if (!livres.length) {
        remplacer(zoneLivres, vide('Aucun livre trouvé', filtre ? 'Vérifiez l\'orthographe, ou cherchez par auteur.' : 'Le catalogue de la caisse est vide.'));
        return;
      }
      const noeuds = livres.map(tuile);
      const actuels = [...zoneLivres.children];
      // On ne déplace les tuiles que si la liste elle-même a changé (recherche, livre ajouté ou retiré).
      if (actuels.length !== noeuds.length || actuels.some((n, i) => n !== noeuds[i])) remplacer(zoneLivres, noeuds);
    }

    /** Ce que le ticket affiche : s'il ne change pas, le ticket n'est pas redessiné. */
    function signature() {
      return JSON.stringify([
        panier.lignes, panier.rabais, venteEnSuspens(), rabaisMaxPct,
        panier.lignes.map((l) => {
          const livre = livreParId(l.livre_id);
          return livre ? [livre.titre, livre.prix_cents, livre.couverture, maximum(livre)] : null;
        }),
      ]);
    }

    function dessinerTicket() {
      const c = calculs();
      const bloque = venteEnSuspens();
      signatureTicket = signature();
      majEnAttente = false;
      if (!panier.lignes.length) {
        remplacer(zoneTicket, h('div', { class: 'g-ticket-vide' }, icone('panier', { taille: 28 }), h('p', {}, 'Touchez un livre ou passez son code-barres pour commencer.')));
      } else {
        remplacer(zoneTicket, panier.lignes.map((ligne) => {
          const livre = livreParId(ligne.livre_id);
          if (!livre) {
            return h('div', { class: 'g-panier-ligne a-erreur' },
              h('span'),
              h('p', { class: 'g-champ-erreur' }, 'Ce livre n\'est plus en vente.'),
              bloque ? h('span') : bouton('', { type: 'fantome', petit: true, icone: 'corbeille', titre: 'Retirer', onClick: () => { panier.lignes = panier.lignes.filter((l) => l !== ligne); changement(); } }),
              h('span'));
          }
          const pu = prixLigne(ligne);
          const modifie = Number.isFinite(ligne.prix_unitaire_cents) && ligne.prix_unitaire_cents !== livre.prix_cents;
          return h('div', { class: 'g-panier-ligne' },
            couvertureMini(livre.couverture, livre.titre),
            h('div', { class: 'g-panier-ligne-textes' },
              h('p', { class: 'g-livre-cellule-titre' }, titreAvecSerie(livre)),
              h('p', { class: 'g-livre-cellule-auteur' },
                pu === null ? h('span', { class: 'g-rouge' }, 'Prix à entrer') : `${prix(pu)} l'unité`,
                modifie ? h('span', { class: 'g-pastille g-p-or g-marge-g' }, 'prix changé') : null,
                peutPrix && !bloque ? h('button', { type: 'button', class: 'g-lien-bouton g-marge-g', onClick: () => changerPrix(ligne, livre) }, pu === null ? 'Entrer le prix' : 'Changer le prix') : null)),
            bloque
              ? h('span', { class: 'g-fort' }, `x ${ligne.quantite}`)
              : quantiteur(ligne.quantite, maximum(livre), (n) => {
                if (n <= 0) panier.lignes = panier.lignes.filter((l) => l !== ligne);
                else ligne.quantite = n;
                changement();
              }, titreAvecSerie(livre)),
            h('span', { class: 'g-fort g-nombre g-panier-ligne-total' }, pu === null ? '' : prix(pu * ligne.quantite)));
        }));
      }

      remplacer(zoneTotaux,
        h('dl', { class: 'g-definitions g-ticket-totaux' },
          h('dt', {}, 'Sous-total'), h('dd', {}, prix(c.brut)),
          c.rabais ? [h('dt', {}, 'Rabais'), h('dd', {}, `- ${prix(c.rabais)}`)] : null,
          h('dt', { class: 'g-total g-ticket-total' }, 'Total'), h('dd', { class: 'g-total g-ticket-total' }, prix(c.total))),
        panier.lignes.length && !bloque
          ? h('div', { class: 'g-ticket-liens' },
            h('button', { type: 'button', class: 'g-lien-bouton', onClick: changerRabais }, c.rabais ? 'Modifier le rabais' : 'Ajouter un rabais'),
            h('button', { type: 'button', class: 'g-lien-bouton g-lien-danger', onClick: viderPanier }, 'Vider le panier'))
          : null,
        ticketSansPrix() && !bloque
          ? bandeau(peutPrix ? 'Un livre n\'a pas encore de prix. Entrez-le ci-dessus pour cette vente, ou dans la fiche du livre.' : 'Un livre n\'a pas encore de prix. Demandez à un responsable de l\'entrer dans la fiche du livre.', { type: 'attention' })
          : null,
        c.plafonne ? bandeau(`Votre rôle permet un rabais d'au plus ${rabaisMaxPct} % (${prix(c.plafond)}). Le rabais a été ajusté.`, { type: 'attention' }) : null);

      paiement.definirTotal(c.total);
      majBoutonEncaisser();
      majBarreMobile();
    }

    /** Applique la mise à jour mise de côté, si le ticket a vraiment changé. */
    function appliquerMajTicket() {
      majEnAttente = false;
      if (signature() !== signatureTicket) dessinerTicket();
      else majBoutonEncaisser();
    }

    function changerPrix(ligne, livre) {
      modaleFormulaire({
        titre: prixLigne(ligne) === null ? 'Entrer le prix pour cette vente' : 'Changer le prix pour cette vente',
        sousTitre: Number.isFinite(livre.prix_cents) ? `${titreAvecSerie(livre)}, prix habituel ${prix(livre.prix_cents)}` : `${titreAvecSerie(livre)}, prix pas encore fixé`,
        ok: 'Appliquer',
        taille: 'petite',
        champs: [
          champ({ libelle: 'Prix à l\'unité', nom: 'prix', type: 'montant', requis: true, valeur: prixLigne(ligne) }),
          aide('Le prix du catalogue ne change pas. Ce prix est noté au journal.'),
        ],
        soumettre: async (formulaire) => {
          const valeur = lireChampMontant(formulaire.elements.prix);
          if (valeur === null || valeur < 0) {
            erreurChamp(formulaire, 'prix', 'Entrez un prix valide.');
            return false;
          }
          ligne.prix_unitaire_cents = valeur === livre.prix_cents ? null : valeur;
          changement();
          return true;
        },
      });
    }

    function changerRabais() {
      const c = calculs();
      let type = panier.rabais.type;
      modaleFormulaire({
        titre: 'Rabais sur la vente',
        ok: 'Appliquer',
        taille: 'petite',
        champs: [
          segments({
            libelle: 'Type de rabais', nom: 'type', valeur: type,
            options: [{ valeur: 'montant', texte: 'En dollars' }, { valeur: 'pourcent', texte: 'En pourcentage' }],
            surChange: (v) => { type = v; },
          }),
          champ({
            libelle: 'Rabais', nom: 'valeur', requis: true, inputmode: 'decimal',
            valeur: panier.rabais.type === 'pourcent' ? String(panier.rabais.valeur || '') : (panier.rabais.valeur ? montantSaisie(panier.rabais.valeur) : ''),
            aide: estVendeur() ? `Votre rôle permet au plus ${rabaisMaxPct} % du sous-total, soit ${prix(rabaisMaximal(c.brut, rabaisMaxPct))}.` : 'Mettez 0 pour retirer le rabais.',
          }),
        ],
        soumettre: async (formulaire) => {
          const texte = formulaire.elements.valeur.value.trim();
          let valeur;
          if (type === 'pourcent') {
            valeur = Number.parseFloat(texte.replace(',', '.').replace('%', ''));
            if (!Number.isFinite(valeur) || valeur < 0 || valeur > 100) {
              erreurChamp(formulaire, 'valeur', 'Entre 0 et 100.');
              return false;
            }
            if (estVendeur() && valeur > rabaisMaxPct) {
              erreurChamp(formulaire, 'valeur', `Au plus ${rabaisMaxPct} % pour votre rôle.`);
              return false;
            }
          } else {
            valeur = lireMontant(texte || '0');
            if (valeur === null || valeur < 0) {
              erreurChamp(formulaire, 'valeur', 'Entrez un montant, par exemple 5,00.');
              return false;
            }
            if (valeur > c.brut) {
              erreurChamp(formulaire, 'valeur', 'Le rabais ne peut pas dépasser le sous-total.');
              return false;
            }
            if (estVendeur() && valeur > rabaisMaximal(c.brut, rabaisMaxPct)) {
              erreurChamp(formulaire, 'valeur', `Au plus ${prix(rabaisMaximal(c.brut, rabaisMaxPct))} pour votre rôle.`);
              return false;
            }
          }
          panier.rabais = { type, valeur };
          changement();
          return true;
        },
      });
    }

    async function viderPanier() {
      const ok = await confirmer({
        titre: 'Vider le panier ?', message: 'Tous les livres de la vente en cours seront retirés.', ok: 'Vider', danger: true,
      });
      if (!ok) return;
      reinitialiserVente();
    }

    function reinitialiserVente() {
      panier.lignes = [];
      panier.rabais = { type: 'montant', valeur: 0 };
      panier.client = null;
      operationVente = new Operation();
      garderPanier();
      paiement.reinitialiser(0);
      formulaireClient.reset();
      detailsClient.open = false;
      remplacer(zoneMessageVente);
      majSuspens();
      dessinerTicket();
      dessinerLivres();
      if (grandEcran()) recherche.entree.focus();
    }

    /* Client facultatif (reçu par courriel, fiche client) */
    const formulaireClient = h('form', { class: 'g-form', novalidate: true, onSubmit: (e) => e.preventDefault() },
      h('div', { class: 'g-rangee' },
        champ({ libelle: 'Prénom', nom: 'prenom', autocomplete: 'off', longueurMax: 80, valeur: panier.client?.prenom }),
        champ({ libelle: 'Nom', nom: 'nom', autocomplete: 'off', longueurMax: 80, valeur: panier.client?.nom })),
      champ({ libelle: 'Courriel', nom: 'courriel', type: 'email', inputmode: 'email', autocomplete: 'off', longueurMax: 254, valeur: panier.client?.courriel }),
      champ({ libelle: 'Téléphone', nom: 'telephone', type: 'tel', inputmode: 'tel', autocomplete: 'off', longueurMax: 30, valeur: panier.client?.telephone }),
      caseACocher({ libelle: 'Envoyer le reçu par courriel', nom: 'envoyer_recu', coche: Boolean(panier.client?.courriel) }));
    formulaireClient.addEventListener('input', () => {
      const el = formulaireClient.elements;
      panier.client = {
        prenom: el.prenom.value.trim(), nom: el.nom.value.trim(), courriel: el.courriel.value.trim(), telephone: el.telephone.value.trim(),
      };
      if (!panier.client.courriel) el.envoyer_recu.checked = false;
      garderPanier();
    });
    const detailsClient = h('details', { class: 'g-details' },
      h('summary', {}, icone('personne', { taille: 18 }), h('span', {}, 'Client (facultatif)'), icone('chevronBas', { taille: 16 })),
      h('div', { class: 'g-details-corps' },
        aide('Utile pour envoyer le reçu par courriel, ou si le client veut retrouver son achat dans « Mes commandes ».'),
        formulaireClient));

    const boutonEncaisser = bouton('Encaisser', { type: 'or', icone: 'argent', bloc: true, grand: true });
    boutonEncaisser.addEventListener('click', () => encaisser());

    /** Total réellement envoyé au serveur (vente en suspens). */
    function totalEnvoye() {
      return (operationVente.enSuspens?.corps?.paiements || []).reduce((t, p) => t + (p.montant_cents || 0), 0);
    }

    function majBoutonEncaisser() {
      const c = calculs();
      const enSuspens = venteEnSuspens();
      const etatPaiement = paiement.lire();
      remplacer(boutonEncaisser,
        icone(enSuspens ? 'actualiser' : 'argent', { taille: 20 }),
        h('span', {}, enSuspens ? `Réessayer l'encaissement (${prix(totalEnvoye())})` : `Encaisser ${prix(c.total)}`));
      boutonEncaisser.disabled = !enSuspens && (!panier.lignes.length || ticketSansPrix() || Boolean(etatPaiement.erreur));
    }

    /**
     * Vente en suspens : le paiement envoyé remplace la saisie, le panier et le
     * client sont figés, et le bandeau propose de réessayer ou d'abandonner.
     * Appelé au montage de la vue et après chaque essai.
     */
    function majSuspens() {
      const enSuspens = venteEnSuspens();
      if (paiementVerrouille !== enSuspens) {
        paiementVerrouille = enSuspens;
        paiement.verrouiller(enSuspens);
      }
      blocPaiement.hidden = enSuspens;
      resumeEnvoi.hidden = !enSuspens;
      for (const el of formulaireClient.elements) el.disabled = enSuspens;
      if (!enSuspens) {
        remplacer(zoneBloque);
        remplacer(resumeEnvoi);
        return;
      }
      const envoyes = operationVente.enSuspens.corps?.paiements || [];
      remplacer(resumeEnvoi,
        h('h3', { class: 'g-groupe-titre' }, 'Paiement envoyé'),
        envoyes.length
          ? h('dl', { class: 'g-definitions' }, envoyes.map((p) => [h('dt', {}, libelle(MODE_PAIEMENT, p.mode)), h('dd', {}, prix(p.montant_cents))]))
          : h('p', { class: 'g-secondaire' }, 'Aucun montant à encaisser.'));
      remplacer(zoneBloque, bandeau(`La connexion a coupé pendant l'encaissement de ${prix(totalEnvoye())}. La vente est peut-être déjà enregistrée. Appuyez sur « Réessayer » : elle ne sera jamais comptée deux fois.`, {
        type: 'attention',
        action: bouton('Abandonner', {
          petit: true,
          onClick: async () => {
            const ok = await confirmer({
              titre: 'Abandonner cette vente ?',
              message: 'Si elle était déjà enregistrée, elle apparaît dans les commandes au comptoir. Vérifiez avant d\'encaisser de nouveau.',
              ok: 'Abandonner',
              danger: true,
            });
            if (ok) reinitialiserVente();
          },
        }),
      }));
    }

    async function encaisser() {
      const c = calculs();
      const etatPaiement = paiement.lire();
      const reprise = venteEnSuspens();
      remplacer(zoneMessageVente);
      if (!panier.lignes.length && !reprise) return;
      if (etatPaiement.erreur && !reprise) {
        remplacer(zoneMessageVente, bandeau(etatPaiement.erreur, { type: 'erreur' }));
        return;
      }
      const el = formulaireClient.elements;
      const client = panier.client && (panier.client.prenom || panier.client.nom || panier.client.courriel || panier.client.telephone)
        ? {
          prenom: panier.client.prenom || null, nom: panier.client.nom || null, courriel: panier.client.courriel || null, telephone: panier.client.telephone || null,
        }
        : undefined;
      const corps = {
        lignes: panier.lignes.map((l) => {
          const ligne = { livre_id: l.livre_id, quantite: l.quantite };
          if (Number.isFinite(l.prix_unitaire_cents) && peutPrix) ligne.prix_unitaire_cents = l.prix_unitaire_cents;
          return ligne;
        }),
        rabais_cents: c.rabais,
        paiements: etatPaiement.paiements,
        envoyer_recu: Boolean(client?.courriel && el.envoyer_recu.checked),
      };
      if (client) corps.client = client;
      // En reprise, c'est le corps déjà envoyé qui repart, tel quel.
      const monnaiePrevue = reprise ? monnaieDe(operationVente.enSuspens.corps?.paiements) : etatPaiement.monnaie;

      await pendant(boutonEncaisser, async () => {
        try {
          const reponse = await operationVente.poster('caisse/vente', corps);
          const monnaie = reponse.monnaie_cents ?? monnaiePrevue;
          reinitialiserVente();
          venteTerminee(reponse.commande, monnaie);
          poulsMaintenant();
          recharger({ silencieux: true });
        } catch (erreur) {
          // Après une réponse claire du serveur, la clé est neuve et tout se déverrouille ;
          // sans réponse, la vente reste figée avec sa clé, même après un rechargement.
          garderPanier();
          majSuspens();
          dessinerTicket();
          dessinerLivres();
          if (!operationVente.aReessayer) {
            // 429 et 503 : rien n'a été vendu, il suffit de patienter puis de réessayer.
            const patienter = erreur.statut === 429 || erreur.statut === 503;
            remplacer(zoneMessageVente, bandeau(patienter ? texteAttente(erreur) : erreur.message, { type: patienter ? 'attention' : 'erreur' }));
            if (erreur.statut === 409) recharger({ silencieux: true });
            if (![403, 409, 422, 429, 503].includes(erreur.statut)) traiterErreur(erreur);
          }
        }
      });
      majBoutonEncaisser();
    }

    /* Barre collante sur tablette en portrait et téléphone */
    const barreMobile = h('div', { class: 'g-caisse-barre' });
    function majBarreMobile() {
      const c = calculs();
      const n = panier.lignes.reduce((t, l) => t + l.quantite, 0);
      barreMobile.hidden = !n;
      remplacer(barreMobile,
        h('span', { class: 'g-caisse-barre-texte' }, h('strong', {}, prix(c.total)), h('span', {}, pluriel(n, 'livre'))),
        bouton('Payer', { type: 'or', onClick: () => ticket.scrollIntoView({ behavior: 'smooth', block: 'start' }) }));
    }

    const ticket = h('section', { class: 'g-carte g-caisse-ticket', 'aria-label': 'Vente en cours' },
      h('div', { class: 'g-carte-entete' }, h('h2', { class: 'g-carte-titre' }, 'Vente en cours')),
      zoneBloque,
      zoneTicket,
      zoneTotaux,
      blocPaiement,
      resumeEnvoi,
      detailsClient,
      zoneMessageVente,
      boutonEncaisser);

    ticket.addEventListener('focusout', () => {
      if (!majEnAttente) return;
      setTimeout(() => {
        if (majEnAttente && !ticket.contains(document.activeElement)) appliquerMajTicket();
      }, 0);
    });

    remplacer(conteneurVente, h('div', { class: 'g-caisse-grille' },
      h('section', { class: 'g-carte g-caisse-catalogue', 'aria-label': 'Livres en vente' },
        h('div', { class: 'g-caisse-recherche' }, recherche.element, h('span', { class: 'g-caisse-scan', title: 'Le lecteur de code-barres fonctionne partout sur cet écran' }, icone('codeBarres', { taille: 18 }), 'Lecteur prêt')),
        zoneLivres),
      ticket),
    barreMobile);

    majSuspens();
    dessinerTicket();
    dessinerLivres();
    if (grandEcran()) recherche.entree.focus();

    return {
      /** Données du pouls : stock des tuiles sur place ; ticket plus tard si quelqu'un y travaille. */
      majDonnees() {
        dessinerLivres();
        if (ticket.contains(document.activeElement)) {
          majEnAttente = true;
          return;
        }
        appliquerMajTicket();
      },
      detruire() {
        document.removeEventListener('keydown', surTouche);
      },
    };
  }

  function venteTerminee(commande, monnaie) {
    const modale = ouvrirModale({
      titre: 'Vente enregistrée',
      sousTitre: commande?.reference,
      taille: 'petite',
      classe: 'g-modale-succes',
      corps: [
        monnaie > 0
          ? h('div', { class: 'g-monnaie g-monnaie-grande' }, h('span', {}, 'Monnaie à rendre'), h('strong', {}, prix(monnaie)))
          : h('p', { class: 'g-modale-texte' }, 'Paiement reçu. Merci.'),
        commande ? h('dl', { class: 'g-definitions' },
          h('dt', {}, 'Total'), h('dd', {}, prix(commande.total_cents)),
          (commande.paiements || []).filter((p) => !p.annule).map((p) => [h('dt', {}, libelle(MODE_PAIEMENT, p.mode)), h('dd', {}, prix(p.montant_cents))])) : null,
      ],
      pied: [
        commande ? bouton('Imprimer le reçu', { icone: 'imprimer', onClick: async () => imprimer(recu(commande, { monnaie, nomLibrairie: await nomLibrairie(), contact: await contactLibrairie() })) }) : null,
        bouton('Nouvelle vente', { type: 'primaire', onClick: () => modale.fermer() }),
      ],
    });
    modale.pied.lastElementChild?.focus();
  }

  /* ---------- Retrait d'une commande ---------- */

  function vueRetrait(conteneurRetrait) {
    let filtre = '';
    let choisie = null;
    let resultatsServeur = null;
    const zoneListe = h('div');
    const zoneDetail = h('div');

    const recherche = champRecherche({
      placeholder: 'Référence ou nom du client',
      etiquette: 'Chercher une commande à remettre',
      delai: 150,
      surSaisie: (q) => {
        filtre = q;
        resultatsServeur = null;
        dessinerListe();
      },
    });

    function pretesFiltrees() {
      const cle = normaliser(filtre);
      const pretes = donnees.pretes || [];
      if (!cle) return pretes;
      // Un numéro se retrouve quelle que soit sa forme (4185550123 ou 418 555-0123).
      const chiffres = /^[\d\s().+-]+$/.test(filtre.trim()) ? filtre.replace(/\D/g, '') : '';
      return pretes.filter((c) => normaliser(`${c.reference} ${nomComplet(c.client)} ${c.client?.telephone || ''} ${c.client?.courriel || ''}`).includes(cle)
        || (chiffres.length >= 3 && (c.client?.telephone || '').replace(/\D/g, '').includes(chiffres)));
    }

    async function chercherPartout(boutonEl) {
      await pendant(boutonEl, async () => {
        try {
          const reponse = await obtenir('commandes', { q: filtre, par_page: 20 });
          resultatsServeur = (reponse.commandes || []).filter((c) => !['remise', 'annulee'].includes(c.statut));
          dessinerListe();
        } catch (erreur) {
          traiterErreur(erreur);
        }
      });
    }

    let signatureListe = '';

    function dessinerListe() {
      const liste = resultatsServeur ?? pretesFiltrees();
      // Pouls sans changement pour cette liste : on ne touche à rien (focus et défilement gardés).
      const signature = JSON.stringify([liste, choisie?.id ?? null, filtre, Boolean(resultatsServeur)]);
      if (signature === signatureListe) return;
      signatureListe = signature;
      const colonnes = [
        {
          cle: 'reference', titre: 'Commande', principale: true,
          rendu: (c) => h('span', { class: 'g-cellule' }, h('span', { class: 'g-ref' }, c.reference), h('span', { class: 'g-cellule-sous' }, nomComplet(c.client))),
        },
        { cle: 'livres', titre: 'Livres', rendu: (c) => pluriel(c.nb_articles || 0, 'livre') },
        { cle: 'reste', titre: 'Reste à payer', droite: true, rendu: (c) => (c.prix_a_confirmer ? h('span', { class: 'g-secondaire' }, 'À confirmer') : c.reste_cents > 0 ? h('strong', { class: 'g-nombre' }, prix(c.reste_cents)) : h('span', { class: 'g-vert' }, 'Payée')) },
        { cle: 'statut', titre: 'Étape', rendu: (c) => pastilleCommande(c.statut, { partiePrete: c.partie_prete }) },
      ];
      remplacer(zoneListe,
        tableau({
          legende: 'Commandes à remettre',
          colonnes,
          lignes: liste,
          surClic: (c) => choisir(c.id),
          classeLigne: (c) => (choisie?.id === c.id ? 'est-choisie' : ''),
          vide: vide(
            filtre ? 'Aucune commande prête ne correspond' : 'Aucune commande prête',
            filtre ? 'La commande n\'est peut-être pas encore marquée prête.' : 'Les commandes marquées prêtes apparaissent ici.',
            filtre && !resultatsServeur ? bouton('Chercher dans toutes les commandes', { icone: 'recherche', onClick: (e) => chercherPartout(e.currentTarget) }) : null,
          ),
        }),
        filtre && !resultatsServeur && pretesFiltrees().length
          ? h('p', { class: 'g-secondaire g-marge-haut' }, 'Pas trouvée ? ', h('button', { type: 'button', class: 'g-lien-bouton', onClick: (e) => chercherPartout(e.currentTarget) }, 'Chercher dans toutes les commandes'))
          : null);
    }

    async function choisir(id) {
      remplacer(zoneDetail, h('div', { class: 'g-carte' }, chargement('Chargement de la commande')));
      try {
        const reponse = await obtenir('commandes/detail', { id });
        choisie = reponse.commande;
        dessinerListe();
        dessinerDetail();
        zoneDetail.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } catch (erreur) {
        remplacer(zoneDetail, h('div', { class: 'g-carte' }, erreurChargement(erreur.message, () => choisir(id))));
      }
    }

    function dessinerDetail() {
      const c = choisie;
      if (!c) {
        remplacer(zoneDetail);
        return;
      }
      const aRemettre = (c.lignes || []).filter((l) => (l.quantite_allouee ?? l.pretes ?? 0) > 0);
      const enAttente = (c.lignes || []).filter((l) => (l.en_attente || 0) > 0);
      // Gardée par commande : fermer le détail ou recharger l'onglet ne fait jamais perdre la clé.
      const operation = operationPour(`commande-${c.id}:retrait`);
      const paiement = composantPaiement({ total: Math.max(0, c.reste_cents || 0), partiel: true });
      const zoneMsg = zoneMessage();
      const boutonOk = bouton(c.reste_cents > 0 ? 'Encaisser et remettre' : 'Remettre les livres', { type: 'or', icone: 'cadeau', bloc: true, grand: true });
      const caseRecu = c.client?.courriel ? caseACocher({ libelle: `Envoyer le reçu à ${c.client.courriel}`, nom: 'envoyer_recu', coche: true }) : null;

      const montrerEnvoiEnSuspens = () => {
        paiement.verrouiller(true);
        if (caseRecu) caseRecu.querySelector('input').disabled = true;
        remplacer(boutonOk, icone('actualiser', { taille: 20 }), h('span', {}, 'Réessayer'));
        remplacer(zoneMsg, bandeau(`${operation.libelle || 'Le retrait'} : la connexion a coupé avant la réponse du serveur. Il est peut-être déjà enregistré. Appuyez sur « Réessayer » : il ne sera jamais compté deux fois.`, {
          type: 'attention',
          action: bouton('Abandonner', {
            petit: true,
            onClick: async () => {
              const ok = await confirmer({
                titre: 'Abandonner ce retrait ?',
                message: "S'il était déjà enregistré, la commande apparaît comme remise. Vérifiez-la avant de recommencer.",
                ok: 'Abandonner',
                danger: true,
              });
              if (!ok) return;
              operation.terminer();
              choisir(c.id);
            },
          }),
        }));
      };

      boutonOk.addEventListener('click', async () => {
        remplacer(zoneMsg);
        const etatPaiement = paiement.lire();
        const reprise = operation.aReessayer;
        if (etatPaiement.erreur && !reprise) {
          remplacer(zoneMsg, bandeau(etatPaiement.erreur, { type: 'erreur' }));
          return;
        }
        const monnaiePrevue = reprise ? monnaieDe(operation.enSuspens.corps?.paiements) : etatPaiement.monnaie;
        if (!reprise) {
          const encaisse = etatPaiement.paiements.reduce((t, p) => t + p.montant_cents, 0);
          operation.libelle = `Retrait de la commande ${c.reference}${encaisse ? `, avec un encaissement de ${prix(encaisse)}` : ''}`;
        }
        await pendant(boutonOk, async () => {
          try {
            const reponse = await operation.poster('caisse/retrait', {
              commande_id: c.id,
              version: c.version,
              paiements: etatPaiement.paiements,
              envoyer_recu: caseRecu ? caseRecu.querySelector('input').checked : false,
            });
            const monnaie = reponse.monnaie_cents ?? monnaiePrevue;
            retraitTermine(reponse.commande, monnaie);
            choisie = null;
            filtre = '';
            recherche.entree.value = '';
            resultatsServeur = null;
            dessinerDetail();
            poulsMaintenant();
            await recharger({ silencieux: true });
          } catch (erreur) {
            if (operation.aReessayer) {
              montrerEnvoiEnSuspens();
            } else if (erreur.statut === 409 && erreur.code === 'version') {
              traiterErreur(erreur, { recharger: () => choisir(c.id) });
            } else {
              const patienter = erreur.statut === 429 || erreur.statut === 503;
              remplacer(zoneMsg, bandeau(patienter ? texteAttente(erreur) : erreur.message, { type: patienter ? 'attention' : 'erreur' }));
            }
          }
        });
      });

      remplacer(zoneDetail, h('section', { class: 'g-carte g-retrait', 'aria-label': `Retrait de la commande ${c.reference}` },
        h('div', { class: 'g-carte-entete' },
          h('div', {},
            h('h2', { class: 'g-carte-titre' }, `${c.reference}, ${nomComplet(c.client)}`),
            h('p', { class: 'g-carte-aide' }, libelle(STATUT_COMMANDE, c.statut))),
          h('div', { class: 'g-carte-actions' },
            bouton('Voir le détail', { type: 'fantome', petit: true, onClick: () => ouvrirCommande(c.id) }),
            bouton('', { type: 'fantome', petit: true, icone: 'fermer', titre: 'Fermer', onClick: () => { choisie = null; dessinerDetail(); dessinerListe(); } }))),
        aRemettre.length
          ? [
            h('p', { class: 'g-groupe-titre' }, 'À remettre maintenant'),
            h('ul', { class: 'g-lignes-commande' }, aRemettre.map((l) => h('li', { class: 'g-ligne-commande' },
              couvertureMini(l.couverture, l.titre),
              h('div', { class: 'g-ligne-commande-textes' }, h('p', { class: 'g-livre-cellule-titre' }, titreAvecSerie(l)), h('p', { class: 'g-livre-cellule-auteur' }, l.auteur || '')),
              h('span', { class: 'g-fort' }, `x ${l.quantite_allouee ?? l.pretes}`)))),
            enAttente.length ? bandeau(`${pluriel(enAttente.reduce((t, l) => t + l.en_attente, 0), 'livre reste', 'livres restent')} en attente : ${enAttente.map((l) => titreAvecSerie(l)).join(', ')}. Ils seront remis plus tard.`, { type: 'info' }) : null,
            h('dl', { class: 'g-definitions g-ticket-totaux' },
              h('dt', {}, 'Total de la commande'), h('dd', {}, totalOuConfirmer(c)),
              h('dt', {}, 'Déjà payé'), h('dd', {}, prix(c.paye_cents)),
              h('dt', { class: 'g-total g-ticket-total' }, 'Reste à payer'), h('dd', { class: 'g-total g-ticket-total' }, totalOuConfirmer(c, c.reste_cents))),
            c.prix_a_confirmer ? bandeau('Un livre de cette commande n\'a pas encore de prix. Entrez-le dans la fiche du livre, puis revenez remettre la commande.', { type: 'attention' }) : null,
            c.reste_cents > 0 ? h('div', { class: 'g-ticket-paiement' }, h('h3', { class: 'g-groupe-titre' }, 'Paiement'), paiement.element) : null,
            caseRecu,
            zoneMsg,
            boutonOk,
          ]
          : bandeau('Rien n\'est réservé pour cette commande : aucun livre ne peut être remis pour l\'instant.', { type: 'attention' })));
      if (operation.aReessayer) montrerEnvoiEnSuspens();
    }

    function retraitTermine(commande, monnaie) {
      const modale = ouvrirModale({
        titre: 'Livres remis',
        sousTitre: commande?.reference,
        taille: 'petite',
        classe: 'g-modale-succes',
        corps: [
          monnaie > 0 ? h('div', { class: 'g-monnaie g-monnaie-grande' }, h('span', {}, 'Monnaie à rendre'), h('strong', {}, prix(monnaie))) : null,
          commande?.reste_cents > 0
            ? bandeau(`La commande reste due de ${prix(commande.reste_cents)}.`, { type: 'attention' })
            : h('p', { class: 'g-modale-texte' }, 'Tout est réglé. Bonne lecture à votre client.'),
        ],
        pied: [
          commande ? bouton('Imprimer le reçu', { icone: 'imprimer', onClick: async () => imprimer(recu(commande, { monnaie, nomLibrairie: await nomLibrairie(), contact: await contactLibrairie() })) }) : null,
          bouton('Terminer', { type: 'primaire', onClick: () => modale.fermer() }),
        ],
      });
    }

    remplacer(conteneurRetrait, h('div', { class: 'g-caisse-retrait' },
      h('section', { class: 'g-carte' },
        h('div', { class: 'g-carte-entete' },
          h('div', {}, h('h2', { class: 'g-carte-titre' }, 'Commandes prêtes'), h('p', { class: 'g-carte-aide' }, 'Choisissez la commande du client pour encaisser le reste et lui remettre ses livres, en une seule fois.'))),
        recherche.element,
        h('div', { class: 'g-marge-haut' }, zoneListe)),
      zoneDetail));
    dessinerListe();
    if (grandEcran()) recherche.entree.focus();

    return {
      majDonnees() {
        if (!resultatsServeur) dessinerListe();
      },
    };
  }

  /* ---------- Clôture ---------- */

  function vueCloture(conteneurCloture) {
    const zoneSession = h('div');
    const zoneEcart = h('div', { class: 'g-ecart', 'aria-live': 'polite' });

    function dessinerSession() {
      const s = donnees.session;
      const enc = s.encaisse || {};
      remplacer(zoneSession, carte({
        titre: 'Bilan de la session',
        aide: `Ouverte le ${dateHeure(s.ouverte_le)} par ${s.ouverte_par || 'un membre de l\'équipe'}.`,
        corps: [
          h('dl', { class: 'g-definitions' },
            h('dt', {}, 'Ventes'), h('dd', {}, `${prix(s.ventes_cents || 0)} (${pluriel(s.nb_ventes || 0, 'vente')})`),
            Object.keys(MODE_PAIEMENT).map((m) => (enc[m] ? [h('dt', {}, `Encaissé, ${minusculeInitiale(MODE_PAIEMENT[m])}`), h('dd', {}, prix(enc[m]))] : null)),
            h('dt', { class: 'g-total' }, 'Comptant attendu dans la boîte'), h('dd', { class: 'g-total' }, prix(s.comptant_attendu_cents || 0))),
          h('p', { class: 'g-aide-calcul' },
            `Fond de caisse ${prix(s.fond_initial_cents || 0)} + comptant encaissé ${prix(enc.comptant || 0)}${s.rembourse_comptant_cents ? ` - comptant remboursé ${prix(s.rembourse_comptant_cents)}` : ''}.`),
        ],
      }));
    }

    const boutonOk = bouton('Fermer la caisse', { type: 'primaire', soumettre: true, icone: 'cadenas' });
    const formulaire = h('form', { class: 'g-form', novalidate: true },
      zoneMessage(),
      champ({ libelle: 'Comptant compté dans la boîte', nom: 'compte', type: 'montant', requis: true, aide: 'Comptez tous les billets et pièces, fond de caisse compris.' }),
      zoneEcart,
      champ({ libelle: 'Note', nom: 'note', type: 'textarea', rangees: 2, longueurMax: 500, placeholder: 'Explication d\'un écart, dépôt prévu...' }),
      boutonOk);

    const majEcart = () => {
      const compte = lireChampMontant(formulaire.elements.compte);
      if (compte === null) {
        remplacer(zoneEcart);
        return;
      }
      const ecart = ecartCaisse(compte, donnees.session.comptant_attendu_cents || 0);
      remplacer(zoneEcart, ecart === 0
        ? bandeau('Le compte est juste.', { type: 'succes' })
        : bandeau(ecart < 0 ? `Il manque ${prix(-ecart)} par rapport au montant attendu.` : `Il y a ${prix(ecart)} de plus que le montant attendu.`, { type: 'attention' }));
    };
    formulaire.elements.compte.addEventListener('input', majEcart);

    formulaire.addEventListener('submit', async (e) => {
      e.preventDefault();
      effacerErreurs(formulaire);
      const compte = lireChampMontant(formulaire.elements.compte);
      if (compte === null || compte < 0) {
        erreurChamp(formulaire, 'compte', 'Entrez le montant compté.');
        formulaire.elements.compte.focus();
        return;
      }
      const ecart = ecartCaisse(compte, donnees.session.comptant_attendu_cents || 0);
      const note = formulaire.elements.note.value.trim();
      if (ecart !== 0 && !note) {
        erreurChamp(formulaire, 'note', 'Il y a un écart : ajoutez un mot pour l\'expliquer, même « inconnu ».');
        formulaire.elements.note.focus();
        return;
      }
      const ok = await confirmer({
        titre: 'Fermer la caisse ?',
        message: `Comptant compté : ${prix(compte)}. ${ecart === 0 ? 'Le compte est juste.' : `Écart : ${prix(ecart)}.`} Une clôture ne peut plus être modifiée.`,
        ok: 'Fermer la caisse',
      });
      if (!ok) return;
      await pendant(boutonOk, async () => {
        try {
          const reponse = await poster('caisse/fermer', { comptant_compte_cents: compte, note: note || null });
          poulsMaintenant();
          clotureTerminee(reponse.session);
          await recharger();
        } catch (erreur) {
          traiterErreur(erreur, { formulaire });
        }
      });
    });

    function clotureTerminee(session) {
      const modale = ouvrirModale({
        titre: 'Caisse fermée',
        taille: 'petite',
        corps: session ? h('dl', { class: 'g-definitions' },
          h('dt', {}, 'Comptant attendu'), h('dd', {}, prix(session.comptant_attendu_cents)),
          h('dt', {}, 'Comptant compté'), h('dd', {}, prix(session.comptant_compte_cents)),
          h('dt', { class: 'g-total' }, 'Écart'), h('dd', { class: 'g-total' }, prix(session.ecart_cents))) : h('p', {}, 'La session est close.'),
        pied: [bouton('Fermer', { type: 'primaire', onClick: () => modale.fermer() })],
      });
    }

    remplacer(conteneurCloture, h('div', { class: 'g-colonnes' },
      h('div', { class: 'g-pile' }, zoneSession),
      carte({
        titre: 'Fermer la caisse',
        aide: 'Toute personne qui a accès à la caisse peut la fermer. Faites-le à la fin de la journée, après la dernière vente.',
        corps: formulaire,
      })));
    dessinerSession();

    return {
      majDonnees() {
        dessinerSession();
        majEcart();
      },
    };
  }

  recharger();

  nettoyages.push(() => vue?.detruire?.());

  return {
    surPouls(cles) {
      if (cles.some((c) => ['commandes', 'stock', 'catalogue', 'compta'].includes(c))) recharger({ silencieux: true });
    },
    demonter() {
      nettoyages.forEach((n) => n());
    },
    surParams(nouveaux) {
      if (nouveaux.onglet && nouveaux.onglet !== onglet && donnees?.session) {
        onglet = nouveaux.onglet;
        dessiner();
      }
    },
  };
}

