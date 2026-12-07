// Fiche d'un livre : couverture, informations, disponibilité en direct, ajout au
// panier, partage, « Prévenez-moi », description et livres semblables.

import { h, remplacer, differer } from './commun/dom.js';
import { lire, adresse } from './commun/http.js';
import { demarrerPouls } from './commun/pouls.js';
import { icone } from './commun/icones.js';
import { date, paragraphes } from './commun/format.js';
import { couverture } from './couverture.js';
import { lienLivre, prixLivre, phraseDispo } from './livre-infos.js';
import { selecteurQuantite } from './panier-vue.js';
import { formulaireAlerte } from './alerte-livre.js';
import { majListe } from './listes.js';
import { lireApercu } from './apercu.js';
import { panier } from './panier.js';
import { LIMITE_DEFAUT } from './panier-etat.js';
import { initialiserPage, ajouterAuPanier, toast, annoncer } from './page-commune.js';

const $ = (cle) => document.querySelector(`[data-lib="${cle}"]`);
const SLUG = /^[a-z0-9-]{1,190}$/;
const LANGUES = { fr: 'Français', en: 'Anglais', es: 'Espagnol' };

let livre = null;
let boutiqueOuverte = true;
let signatureAchat = '';
let jour = null;

function slugDemande() {
  const depuisServeur = document.body.dataset.slug;
  const depuisAdresse = new URLSearchParams(window.location.search).get('livre');
  const depuisChemin = /^\/librairie\/([a-z0-9-]{1,190})\/?$/.exec(window.location.pathname)?.[1];
  const slug = depuisServeur || depuisAdresse || depuisChemin || '';
  return SLUG.test(slug) ? slug : '';
}

/* ---------- Haut de fiche ---------- */

function filAriane() {
  const morceaux = [h('li', {}, h('a', { href: '/librairie.html', text: 'Librairie' }))];
  if (livre.collection) {
    morceaux.push(h('li', {}, h('a', { href: `/librairie.html?collection=${encodeURIComponent(livre.collection)}#catalogue`, text: livre.collection })));
  } else if (livre.categorie?.slug) {
    morceaux.push(h('li', {}, h('a', { href: `/librairie.html?categorie=${encodeURIComponent(livre.categorie.slug)}#catalogue`, text: livre.categorie.nom })));
  }
  return h('nav', { class: 'lib-ariane', 'aria-label': 'Vous êtes ici' }, h('ol', {}, morceaux));
}

function afficherHaut({ apercu = false } = {}) {
  remplacer($('fiche-visuel'),
    couverture(livre, {
      taille: 'grande',
      sizes: '(max-width: 760px) 70vw, 420px',
      alt: `Couverture du livre « ${livre.titre} »`,
      prioritaire: true,
    }));

  const surtitre = livre.collection
    ? (livre.tome ? `${livre.collection}, tome ${livre.tome}` : `Collection ${livre.collection}`)
    : (livre.categorie?.nom ?? '');

  remplacer($('fiche-infos'),
    filAriane(),
    surtitre ? h('p', { class: 'lib-surtitre', text: surtitre }) : null,
    h('h1', { class: 'lib-fiche-titre', id: 'lib-fiche-titre', text: livre.titre }),
    livre.sous_titre ? h('p', { class: 'lib-fiche-sous-titre', text: livre.sous_titre }) : null,
    livre.auteur?.nom
      ? h('p', { class: 'lib-fiche-auteur' },
        h('a', {
          href: `/librairie.html?auteur=${encodeURIComponent(livre.auteur.slug)}#catalogue`,
          'aria-label': `${livre.auteur.nom}, voir ses livres`,
          text: livre.auteur.nom,
        }))
      : null,
    h('div', { class: 'lib-achat', 'data-lib': 'achat' }),
    h('div', { 'data-lib': 'alerte-zone' }));

  $('fiche').removeAttribute('aria-busy');
  signatureAchat = '';
  afficherAchat({ apercu });
}

/* ---------- Bloc d'achat (mis à jour en direct) ---------- */

function signature() {
  return JSON.stringify([livre.prix_cents, livre.prix_barre_cents, livre.disponibilite, livre.restants,
    livre.reservable, livre.limite_par_commande, boutiqueOuverte, livre.date_sortie]);
}

function dejaAuPanier() {
  if (!livre) return 0;
  return panier.lignes().find((l) => l.livre_id === livre.id)?.quantite ?? 0;
}

/**
 * @param {boolean} apercu  vrai pendant l'aperçu gardé par la vitrine : la
 *   disponibilité n'est pas encore confirmée par le serveur, l'ajout attend.
 */
function afficherAchat({ apercu = false } = {}) {
  const zone = $('achat');
  if (!zone) return;
  const nouvelle = signature() + (apercu ? '-apercu' : '');
  if (nouvelle === signatureAchat) return;
  const avait = signatureAchat !== '' && !signatureAchat.endsWith('-apercu');
  signatureAchat = nouvelle;
  // Le livre de ce rendu : les clics s'en servent même si la variable globale change.
  const courant = livre;

  const ancienneQuantite = Number(zone.querySelector('.lib-qte-champ')?.value) || 1;
  const reservable = courant.reservable && boutiqueOuverte;
  const max = Math.max(1, courant.limite_par_commande || LIMITE_DEFAUT);
  const quantite = selecteurQuantite({ valeur: Math.min(ancienneQuantite, max), max, titre: courant.titre });

  const actif = zone.contains(document.activeElement) ? document.activeElement.dataset.role : '';
  const bouton = h('button', { type: 'submit', class: 'btn btn-primary lib-btn-ajout', disabled: apercu, dataset: { role: 'ajouter' } },
    icone('panier', { taille: 20 }),
    h('span', { class: 'lib-bouton-texte', text: apercu ? 'Vérification de la disponibilité' : 'Ajouter au panier' }));
  const formulaire = h('form', { class: 'lib-achat-form', novalidate: true },
    h('div', { class: 'lib-achat-quantite' }, h('span', { class: 'lib-achat-etiquette', 'aria-hidden': 'true', text: 'Quantité' }), quantite.element),
    bouton);
  formulaire.addEventListener('submit', (evenement) => {
    evenement.preventDefault();
    if (bouton.disabled) return;
    ajouterAuPanier(courant, { quantite: quantite.valeur(), bouton, limite: max });
  });

  const phrase = phraseDispo(courant, boutiqueOuverte);
  remplacer(zone,
    prixLivre(courant, { classe: 'lib-prix--grand' }),
    h('p', { class: ['lib-dispo', `lib-dispo--${courant.disponibilite}`] }, phrase),
    reservable ? formulaire : null,
    reservable ? h('p', { class: 'lib-achat-panier', 'data-lib': 'deja' }) : null,
    reservable
      ? h('p', { class: 'lib-achat-note' }, icone('info', { taille: 16 }), 'Rien à payer sur le site : vous choisirez comment régler en réservant.')
      : null,
    h('div', { class: 'lib-achat-secondaire', 'data-lib': 'partage' },
      h('button', { type: 'button', class: 'lib-lien-bouton', dataset: { role: 'partager' }, onClick: () => partager(courant) }, icone('partager', { taille: 16 }), 'Partager ce livre')));
  majDejaAuPanier();
  // Mise à jour en direct pendant qu'on s'en sert au clavier : le focus reste sur le même contrôle.
  if (actif) {
    const cible = zone.querySelector(`[data-role="${actif}"]`);
    if (cible && !cible.disabled) cible.focus({ preventScroll: true });
  }
  // Disponibilité changée en direct : annoncée par la région commune, qui
  // existe depuis le chargement (une région créée avec son texte reste muette).
  if (avait) annoncer(phrase);

  const zoneAlerte = $('alerte-zone');
  const alerte = ['epuise', 'a_paraitre'].includes(courant.disponibilite)
    ? formulaireAlerte(courant, { replie: courant.reservable })
    : null;
  // Le formulaire d'alerte n'est recréé que si la situation change vraiment.
  const cleAlerte = alerte ? `${courant.disponibilite}-${courant.reservable}` : '';
  if (zoneAlerte.dataset.cle !== cleAlerte) {
    zoneAlerte.dataset.cle = cleAlerte;
    remplacer(zoneAlerte, alerte);
  }
}

function majDejaAuPanier() {
  const zone = $('deja');
  if (!zone) return;
  const n = dejaAuPanier();
  zone.textContent = n ? `Vous en avez déjà ${n} dans votre panier.` : '';
  zone.hidden = !n;
}

async function partager(courant) {
  const adresseFiche = new URL(lienLivre(courant.slug), window.location.origin).href;
  const titre = courant.auteur?.nom ? `${courant.titre} (${courant.auteur.nom})` : courant.titre;
  if (navigator.share) {
    try {
      await navigator.share({ title: titre, text: `${titre}, à la librairie de l'Église Vases d'Honneur Chicoutimi`, url: adresseFiche });
      return;
    } catch (erreur) {
      if (erreur?.name === 'AbortError') return;
    }
  }
  try {
    await navigator.clipboard.writeText(adresseFiche);
    toast('Le lien du livre est copié. Il ne reste qu\'à le coller dans un message.');
  } catch {
    montrerLien(adresseFiche);
  }
}

/** Sans presse-papiers : le lien dans un champ déjà sélectionné, à copier soi-même. */
function montrerLien(adresseFiche) {
  const zone = $('partage');
  if (!zone) return;
  let champ = zone.querySelector('.lib-partage-champ');
  if (!champ) {
    champ = h('input', {
      id: 'lib-partage-lien',
      class: 'lib-partage-champ',
      type: 'text',
      readonly: true,
      value: adresseFiche,
      'aria-describedby': 'lib-partage-aide',
    });
    zone.append(h('div', { class: 'lib-champ lib-partage-repli' },
      h('label', { for: 'lib-partage-lien', text: 'Lien du livre' }),
      h('p', { class: 'lib-champ-aide', id: 'lib-partage-aide', text: 'Copiez-le (Ctrl+C, ou appui long sur un téléphone) pour le partager.' }),
      champ));
  }
  champ.focus();
  champ.select();
}

/* ---------- Description et détails ---------- */

function afficherDetails() {
  const textes = paragraphes(livre.description);
  const faits = [
    ['Auteur', livre.auteur?.nom],
    ['Collection', livre.collection ? (livre.tome ? `${livre.collection}, tome ${livre.tome}` : livre.collection) : null],
    ['Catégorie', livre.categorie?.nom],
    ['Éditeur', livre.editeur],
    ['Date de sortie', livre.date_sortie ? date(livre.date_sortie) : null],
    ['Pages', Number.isInteger(livre.pages) && livre.pages > 0 ? String(livre.pages) : null],
    ['Format', livre.format],
    ['Langue', livre.langue ? (LANGUES[livre.langue] ?? livre.langue.toUpperCase()) : null],
    ['ISBN', livre.isbn],
  ].filter(([, valeur]) => valeur);

  remplacer($('details-contenu'),
    textes.length ? h('div', { class: 'lib-fiche-description' },
      h('h2', { class: 'lib-section-titre lib-section-titre--petit', id: 'lib-details-titre', text: 'À propos de ce livre' }),
      textes.map((texte) => h('p', { text: texte }))) : null,
    faits.length ? h('div', { class: ['lib-fiche-faits', 'lib-carte-verre', !textes.length && 'lib-fiche-faits--seul'] },
      h(textes.length ? 'h3' : 'h2', { class: 'lib-carte-titre', id: textes.length ? null : 'lib-details-titre', text: 'Détails' }),
      h('dl', {}, faits.map(([nom, valeur]) => h('div', {}, h('dt', { text: nom }), h('dd', { text: valeur }))))) : null);
  $('details').hidden = !textes.length && !faits.length;
}

/* ---------- Livres semblables ---------- */

function afficherSemblables() {
  const semblables = (livre.similaires ?? []).filter((s) => s.id !== livre.id);
  const groupes = [];
  const pris = new Set();
  const prendre = (titre, test) => {
    const liste = semblables.filter((s) => !pris.has(s.id) && test(s));
    liste.forEach((s) => pris.add(s.id));
    if (liste.length) groupes.push([titre, liste]);
  };
  if (livre.collection) prendre(`Dans la collection ${livre.collection}`, (s) => s.collection === livre.collection);
  if (livre.auteur?.id) prendre('Du même auteur', (s) => s.auteur?.id === livre.auteur.id);
  prendre('Dans la même veine', () => true);

  const zone = $('semblables-contenu');
  const options = {
    boutiqueOuverte,
    surAjouter: (l, bouton) => ajouterAuPanier(l, { bouton }),
    sizes: '(max-width: 560px) 42vw, 220px',
  };
  const anciens = new Map([...zone.querySelectorAll('[data-groupe]')].map((g) => [g.dataset.groupe, g]));
  const blocs = groupes.map(([titre, liste]) => {
    const bloc = anciens.get(titre) ?? h('div', { class: 'lib-rang', dataset: { groupe: titre } },
      h('h2', { class: 'lib-rang-titre', text: titre }),
      h('div', { class: 'lib-defile' }));
    majListe(bloc.querySelector('.lib-defile'), liste, options);
    return bloc;
  });
  remplacer(zone, blocs);
  $('semblables').hidden = !blocs.length;
}

/* ---------- Chargement ---------- */

function afficherTout() {
  afficherHaut();
  afficherDetails();
  afficherSemblables();
  if (!document.body.dataset.slug) document.title = `${livre.titre} | Librairie Vases d'Honneur Chicoutimi`;
  if (window.location.hash === '#alerte') {
    const alerte = document.getElementById('alerte');
    if (alerte && !alerte.hidden) {
      alerte.scrollIntoView({ block: 'center' });
      alerte.querySelector('input[type="email"]')?.focus({ preventScroll: true });
    }
  }
}

function afficherEtat(titre, texte, action) {
  $('fiche').hidden = true;
  const zone = $('etat');
  remplacer(zone,
    icone('livre', { taille: 40, classe: 'lib-etat-icone' }),
    h('h1', { class: 'lib-etat-titre', text: titre }),
    h('p', { text: texte }),
    action);
  zone.hidden = false;
}

async function charger({ silencieux = false } = {}) {
  const slug = slugDemande();
  if (!slug) {
    afficherEtat('Ce livre est introuvable', 'L\'adresse semble incomplète. Vous trouverez tous nos livres dans le catalogue.',
      h('a', { class: 'btn btn-primary', href: '/librairie.html#catalogue', text: 'Voir le catalogue' }));
    return;
  }
  let reponse;
  try {
    reponse = await lire('public', 'livre', { slug }, { cache: 'no-cache' });
  } catch (erreur) {
    if (silencieux && livre) return;
    if (erreur.statut === 404) {
      afficherEtat('Ce livre est introuvable', 'Il a peut-être été retiré du catalogue. Les autres livres vous attendent dans la vitrine.',
        h('a', { class: 'btn btn-primary', href: '/librairie.html#catalogue', text: 'Voir le catalogue' }));
    } else {
      afficherEtat('La fiche ne s\'affiche pas pour le moment', erreur.message,
        h('button', {
          type: 'button',
          class: 'btn btn-ghost',
          onClick: () => {
            $('etat').hidden = true;
            $('fiche').hidden = false;
            charger();
          },
        }, icone('actualiser', { taille: 18 }), 'Réessayer'));
    }
    return;
  }

  const premiere = !livre;
  livre = reponse.livre;
  // « reservable » tient déjà compte de la boutique : un livre en stock qui n'est
  // pas réservable veut dire que les réservations sont en pause.
  const reservableParNature = ['en_stock', 'stock_limite', 'disponible', 'precommande'].includes(livre.disponibilite);
  boutiqueOuverte = !(reservableParNature && !livre.reservable);
  $('fiche').hidden = false;
  $('etat').hidden = true;
  if (premiere || !$('achat')) {
    afficherTout();
  } else {
    // Mise à jour en direct : seuls le prix, la disponibilité et les semblables bougent.
    afficherAchat();
    afficherSemblables();
  }
}

/** Aperçu gardé par la vitrine : la fiche s'affiche avant même la réponse du serveur. */
function afficherApercu() {
  const apercu = lireApercu(slugDemande());
  if (!apercu) return;
  livre = apercu;
  afficherHaut({ apercu: true });
  $('fiche').setAttribute('aria-busy', 'true');
  livre = null;
}

initialiserPage();
afficherApercu();
panier.ecouter(majDejaAuPanier);

const rechargerBientot = differer(() => charger({ silencieux: true }), 300);
// Le premier battement du pouls sert de référence ; la fiche est lue juste
// après (voir la vitrine). S'il tarde, la fiche part quand même.
const pouls = demarrerPouls({
  url: adresse('public', 'pouls'),
  visible: 15000,
  cache: null,
  surChangement: rechargerBientot,
  surDonnees: (donnees) => {
    if (jour && donnees.jour && donnees.jour !== jour) rechargerBientot();
    jour = donnees.jour ?? jour;
  },
});
Promise.race([pouls.pret, new Promise((r) => { setTimeout(r, 1200); })]).then(() => charger());
