// Vitrine de la librairie : livre du moment, nouveautés, à paraître et catalogue
// complet avec recherche instantanée, filtres et tri (état gardé dans l'adresse).
// Le catalogue arrive en un seul appel ; le pouls signale les changements.

import { h, remplacer, differer } from './commun/dom.js';
import { lire, envoyer, adresse } from './commun/http.js';
import { demarrerPouls } from './commun/pouls.js';
import { icone } from './commun/icones.js';
import { pluriel } from './commun/format.js';
import {
  TRIS, trisPossibles, DISPOS, lireEtat, ecrireEtat, etatVide, appliquer, nombreFiltres, rechercheActive, nouveautes, aParaitre,
} from './catalogue-filtres.js';
import { majListe } from './listes.js';
import { couverture } from './couverture.js';
import { lienLivre, prixLivre, phraseDispo } from './livre-infos.js';
import { memoriserApercu } from './apercu.js';
import { initialiserPage, ajouterAuPanier, annoncer } from './page-commune.js';

const $ = (cle) => document.querySelector(`[data-lib="${cle}"]`);

const formulaire = $('outils');
const champQ = document.getElementById('lib-q');
const selects = {
  categorie: document.getElementById('lib-categorie'),
  auteur: document.getElementById('lib-auteur'),
  collection: document.getElementById('lib-collection'),
  dispo: document.getElementById('lib-dispo'),
  tri: document.getElementById('lib-tri'),
};

let catalogue = null;
let etat = lireEtat(window.location.search);
let jour = null;

const options = () => ({
  boutiqueOuverte: catalogue?.reglages?.boutique_ouverte !== false,
  surAjouter: (livre, bouton) => ajouterAuPanier(livre, { bouton }),
  sizes: '(max-width: 560px) 46vw, (max-width: 1024px) 30vw, 230px',
});

/* ---------- Outils de recherche ---------- */

function remplirOptions(select, valeurs, toutes) {
  const choisie = select.value;
  remplacer(select,
    h('option', { value: '', text: toutes }),
    valeurs.map(([valeur, texte]) => h('option', { value: valeur, text: texte })));
  select.value = valeurs.some(([v]) => v === choisie) ? choisie : '';
}

/** Le tri par prix n'est proposé que si des prix sont affichés. */
function remplirTris(livres) {
  const tris = trisPossibles(livres);
  remplacer(selects.tri, tris.map(([valeur, texte]) => h('option', { value: valeur, text: texte })));
  if (!tris.some(([valeur]) => valeur === etat.tri)) etat = { ...etat, tri: etatVide().tri };
  selects.tri.value = etat.tri;
}

// Texte indicatif de la recherche : la version longue serait coupée sur un téléphone.
function texteIndicatif() {
  const etroit = window.matchMedia('(max-width: 479px)');
  const appliquer = () => {
    champQ.placeholder = etroit.matches ? 'Titre, auteur, ISBN' : 'Titre, auteur, collection, ISBN';
  };
  appliquer();
  etroit.addEventListener?.('change', appliquer);
}

function preparerOutils() {
  texteIndicatif();
  remplirOptions(selects.dispo, Object.entries(DISPOS), 'Toutes');
  remplacer(selects.tri, Object.entries(TRIS).map(([valeur, texte]) => h('option', { value: valeur, text: texte })));
  ecrireOutils();

  champQ.addEventListener('input', differer(() => changer({ q: champQ.value }), 120));
  champQ.addEventListener('search', () => changer({ q: champQ.value }));
  for (const [cle, select] of Object.entries(selects)) {
    select.addEventListener('change', () => changer({ [cle]: select.value }));
  }
  formulaire.addEventListener('submit', (evenement) => {
    evenement.preventDefault();
    champQ.blur();
    changer({ q: champQ.value });
  });
  $('effacer-q').addEventListener('click', () => {
    changer({ q: '' });
    champQ.focus();
  });

  const bouton = $('filtres-bouton');
  bouton.addEventListener('click', () => {
    const ouvert = bouton.getAttribute('aria-expanded') !== 'true';
    bouton.setAttribute('aria-expanded', String(ouvert));
    $('filtres').toggleAttribute('data-ouvert', ouvert);
  });
  if (nombreFiltres(etat) > 0) bouton.click();
}

/** Remet les champs en accord avec l'état (au chargement et après un effacement). */
function ecrireOutils() {
  if (champQ.value !== etat.q) champQ.value = etat.q;
  for (const [cle, select] of Object.entries(selects)) {
    if (select.value !== etat[cle]) select.value = etat[cle];
  }
  $('effacer-q').hidden = !etat.q;
  const n = nombreFiltres(etat);
  const pastille = $('filtres-nombre');
  pastille.textContent = String(n);
  pastille.hidden = n === 0;
}

function changer(modifications) {
  etat = { ...etat, ...modifications };
  if (typeof etat.q === 'string') etat.q = etat.q.slice(0, 100);
  ecrireOutils();
  const adresseNouvelle = `${window.location.pathname}${ecrireEtat(etat)}${window.location.hash}`;
  window.history.replaceState(window.history.state, '', adresseNouvelle);
  if (catalogue) afficherCatalogue();
}

function filtresActifs() {
  const zone = $('filtres-actifs');
  const morceaux = [];
  const nom = (liste, slug) => liste?.find((x) => x.slug === slug)?.nom ?? slug;
  if (etat.categorie) morceaux.push(['categorie', `Catégorie : ${nom(catalogue.categories, etat.categorie)}`]);
  if (etat.auteur) morceaux.push(['auteur', `Auteur : ${nom(catalogue.auteurs, etat.auteur)}`]);
  if (etat.collection) morceaux.push(['collection', `Collection : ${etat.collection}`]);
  if (etat.dispo) morceaux.push(['dispo', DISPOS[etat.dispo]]);

  remplacer(zone,
    morceaux.map(([cle, texte]) => h('button', {
      type: 'button',
      class: 'lib-filtre-actif',
      'aria-label': `Retirer le filtre ${texte}`,
      onClick: () => changer({ [cle]: '' }),
    }, h('span', { text: texte }), icone('fermer', { taille: 14 }))),
    morceaux.length > 1 ? h('button', {
      type: 'button',
      class: 'lib-lien-bouton',
      text: 'Tout effacer',
      onClick: () => changer({ ...etatVide(), tri: etat.tri, q: etat.q }),
    }) : null);
  zone.hidden = morceaux.length === 0;
}

/* ---------- Affichage ---------- */

function afficherVedette() {
  const zone = $('vedette');
  zone.removeAttribute('aria-busy');
  const livre = catalogue.vedette;
  $('accueil').classList.toggle('lib-accueil--seul', !livre);
  if (!livre) {
    zone.hidden = true;
    return;
  }
  zone.hidden = false;
  const lien = lienLivre(livre.slug);
  const ouverte = catalogue.reglages?.boutique_ouverte !== false;
  remplacer(zone, h('div', { class: 'lib-vedette-carte' },
    h('a', { class: 'lib-vedette-couv', href: lien, tabindex: '-1', 'aria-hidden': 'true', onClick: () => memoriserApercu(livre) },
      couverture(livre, { taille: 'grande', sizes: '(max-width: 900px) 60vw, 320px', prioritaire: true })),
    h('div', { class: 'lib-vedette-texte' },
      h('p', { class: 'lib-surtitre', id: 'lib-vedette-titre', text: 'Livre du moment' }),
      h('h2', { class: 'lib-vedette-nom' }, h('a', { href: lien, text: livre.titre, onClick: () => memoriserApercu(livre) })),
      livre.sous_titre ? h('p', { class: 'lib-vedette-sous-titre', text: livre.sous_titre }) : null,
      livre.auteur?.nom ? h('p', { class: 'lib-vedette-auteur', text: livre.auteur.nom }) : null,
      prixLivre(livre, { classe: 'lib-prix--grand' }),
      h('p', { class: ['lib-dispo', `lib-dispo--${livre.disponibilite}`], text: phraseDispo(livre, ouverte) }),
      h('div', { class: 'lib-vedette-actions' },
        livre.reservable && ouverte
          ? h('button', {
            type: 'button',
            class: 'lib-ajout lib-ajout--grand',
            onClick: (e) => ajouterAuPanier(livre, { bouton: e.currentTarget }),
          }, icone('plus', { taille: 18 }), h('span', { class: 'lib-ajout-texte', text: 'Ajouter au panier' }))
          : null,
        h('a', { class: 'lib-lien-fleche', href: lien, onClick: () => memoriserApercu(livre) }, 'Voir le livre', icone('chevronDroite', { taille: 16 }))))));
}

function afficherRang(cle, livres) {
  const rang = $(`rang-${cle}`);
  rang.hidden = !livres.length;
  if (livres.length) majListe($(`liste-${cle}`), livres, { ...options(), sizes: '(max-width: 560px) 42vw, 220px' });
}

function afficherCatalogue() {
  const livres = catalogue.livres ?? [];
  const actif = rechercheActive(etat);
  const resultats = appliquer(livres, etat);

  afficherRang('nouveautes', actif ? [] : nouveautes(livres));
  afficherRang('a-paraitre', actif ? [] : aParaitre(livres));
  filtresActifs();

  $('titre-tous').textContent = actif ? 'Résultats' : 'Tous les livres';
  $('total').textContent = actif
    ? `${pluriel(resultats.length, 'livre trouvé', 'livres trouvés')} sur ${livres.length}`
    : pluriel(livres.length, 'livre', 'livres');

  const grille = $('grille');
  grille.removeAttribute('aria-busy');
  majListe(grille, resultats, options());

  const zoneEtat = $('etat');
  if (!livres.length) {
    afficherEtat(zoneEtat, 'livres', 'Aucun livre en vitrine pour le moment.', 'Les premiers titres arrivent bientôt. Revenez nous voir.');
  } else if (!resultats.length) {
    afficherEtat(zoneEtat, 'recherche', 'Aucun livre ne correspond à votre recherche.', 'Essayez un autre mot, ou retirez un filtre.',
      h('button', { type: 'button', class: 'btn btn-ghost', text: 'Effacer la recherche', onClick: () => changer({ ...etatVide(), tri: etat.tri }) }));
  } else {
    zoneEtat.hidden = true;
  }
}

function afficherEtat(zone, nomIcone, titre, texte, action = null) {
  remplacer(zone,
    icone(nomIcone, { taille: 36, classe: 'lib-etat-icone' }),
    h('p', { class: 'lib-etat-titre', text: titre }),
    texte ? h('p', { text: texte }) : null,
    action);
  zone.hidden = false;
}

function afficherReglages() {
  const reglages = catalogue.reglages ?? {};
  const bandeau = $('fermee');
  bandeau.hidden = reglages.boutique_ouverte !== false;
  if (reglages.message) $('fermee-texte').textContent = reglages.message;
}

function remplirFiltres() {
  const avecLivres = (liste) => (liste ?? []).filter((x) => x.nb > 0);
  const categories = avecLivres(catalogue.categories);
  const auteurs = avecLivres(catalogue.auteurs);
  const collections = avecLivres(catalogue.collections);
  remplirOptions(selects.categorie, categories.map((c) => [c.slug, c.nom]), 'Toutes');
  remplirOptions(selects.auteur, auteurs.map((a) => [a.slug, a.nom]), 'Tous');
  remplirOptions(selects.collection, collections.map((c) => [c.nom, c.nom]), 'Toutes');
  $('groupe-categorie').hidden = !categories.length;
  $('groupe-auteur').hidden = auteurs.length < 2;
  $('groupe-collection').hidden = !collections.length;
  remplirTris(catalogue.livres ?? []);
  ecrireOutils();
}

/* ---------- Chargement ---------- */

async function charger({ silencieux = false } = {}) {
  try {
    catalogue = await lire('public', 'catalogue', {}, { cache: 'no-cache' });
  } catch (erreur) {
    if (silencieux && catalogue) return;
    afficherErreur(erreur);
    return;
  }
  afficherReglages();
  remplirFiltres();
  afficherVedette();
  afficherCatalogue();
}

function afficherErreur(erreur) {
  $('vedette').hidden = true;
  $('accueil').classList.add('lib-accueil--seul');
  const grille = $('grille');
  grille.removeAttribute('aria-busy');
  remplacer(grille);
  afficherEtat($('etat'), 'attention', 'Le catalogue ne répond pas pour le moment.', erreur?.message,
    h('button', {
      type: 'button',
      class: 'btn btn-ghost',
      onClick: () => {
        $('etat').hidden = true;
        charger();
      },
    }, icone('actualiser', { taille: 18 }), 'Réessayer'));
}

/* ---------- Liens des courriels d'alerte : confirmation et désinscription ---------- */

const JETON = /^[A-Za-z0-9_-]{16,200}$/;

function avisAlerte(titre, texte) {
  $('avis-alerte-titre').textContent = titre;
  $('avis-alerte-texte').textContent = texte;
  $('avis-alerte').hidden = false;
  // Le bandeau apparaît avec son texte : la région d'annonces commune le lit.
  annoncer(`${titre}. ${texte}`);
}

/**
 * #alerte-confirmer=<jeton> (premier courriel) ou #alerte-retirer=<jeton>
 * (courriel d'alerte, en-tête List-Unsubscribe).
 */
async function lienAlerte() {
  const params = new URLSearchParams(window.location.hash.slice(1));
  const confirmer = params.get('alerte-confirmer');
  const retirer = params.get('alerte-retirer');
  if (confirmer === null && retirer === null) return;
  // Le jeton ne reste pas dans l'adresse (historique, partage d'écran), et
  // sans recharger la page.
  window.history.replaceState(window.history.state, '', `${window.location.pathname}${window.location.search}`);
  if (confirmer !== null) await confirmerAlerte(confirmer.trim());
  else await retirerAlerte(retirer.trim());
}

async function confirmerAlerte(jeton) {
  const perime = 'Il a peut-être expiré (il est valable 7 jours) ou déjà servi : si vous avez déjà cliqué dessus, votre alerte est bien en place. Sinon, refaites la demande avec « Prévenez-moi » sur la fiche du livre.';
  if (!JETON.test(jeton)) {
    avisAlerte('Ce lien ne fonctionne plus', perime);
    return;
  }
  try {
    const reponse = await envoyer('public', 'alerte/confirmer', { jeton });
    avisAlerte('Alerte confirmée', reponse.livre?.titre
      ? `Nous vous écrirons une seule fois, dès que « ${reponse.livre.titre} » pourra être réservé. Chaque courriel contient un lien pour vous désinscrire.`
      : 'Nous vous écrirons une seule fois, dès que le livre pourra être réservé. Chaque courriel contient un lien pour vous désinscrire.');
  } catch (erreur) {
    if (erreur.statut === 404) avisAlerte('Ce lien ne fonctionne plus', perime);
    else avisAlerte('L\'alerte n\'a pas pu être confirmée', `${erreur.message} Vous pouvez rouvrir le lien du courriel un peu plus tard.`);
  }
}

async function retirerAlerte(jeton) {
  try {
    if (!JETON.test(jeton)) throw Object.assign(new Error(''), { statut: 404 });
    const reponse = await envoyer('public', 'alerte/retirer', { jeton });
    avisAlerte('Alerte retirée', reponse.livre?.titre
      ? `Vous ne recevrez plus de courriel au sujet de « ${reponse.livre.titre} ».`
      : 'Vous ne recevrez plus de courriel pour ce livre.');
  } catch (erreur) {
    if (erreur.statut === 404) {
      avisAlerte('Ce lien ne fonctionne plus', 'L\'alerte a sans doute déjà été retirée. Vous ne recevrez plus de courriel à son sujet.');
    } else {
      // Trop de demandes, service indisponible ou hors ligne : le lien reste bon.
      avisAlerte('L\'alerte n\'a pas pu être retirée', `${erreur.message} Vous pouvez rouvrir le lien du courriel un peu plus tard.`);
    }
  }
}

/* ---------- Démarrage ---------- */

initialiserPage();
preparerOutils();
lienAlerte();

const rechargerBientot = differer(() => charger({ silencieux: true }), 300);
// Le premier battement du pouls sert de référence : le catalogue est lu juste
// après lui, pour qu'un changement tombé entre les deux ne soit jamais manqué.
// Le pouls est minuscule ; s'il tarde, le catalogue part quand même.
const pouls = demarrerPouls({
  url: adresse('public', 'pouls'),
  visible: 15000,
  cache: null,
  surChangement: rechargerBientot,
  surDonnees: (donnees) => {
    // a_paraitre et nouveau changent à minuit, sans aucune écriture.
    if (jour && donnees.jour && donnees.jour !== jour) rechargerBientot();
    jour = donnees.jour ?? jour;
  },
});
Promise.race([pouls.pret, new Promise((r) => { setTimeout(r, 1200); })]).then(() => charger());
