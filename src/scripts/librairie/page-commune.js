// Ce que toutes les pages de la librairie partagent : compteur et tiroir du
// panier, messages éphémères, bandeau hors ligne, hauteur de la barre du site.

import { h, remplacer, differer } from './commun/dom.js';
import { icone } from './commun/icones.js';
import { pluriel } from './commun/format.js';
import { panier } from './panier.js';
import { lignePanier, blocTotaux, boiteMessages, noteMixte, garderFocus } from './panier-vue.js';

const PAGE_PANIER = '/librairie-panier.html';
const DUREE_ANIMATION = 320;

let regionAnnonces = null;
let zoneToasts = null;

/* ---------- Annonces et messages éphémères ---------- */

/** Lit une phrase aux lecteurs d'écran, sans rien afficher. */
export function annoncer(texte) {
  if (!regionAnnonces) return;
  regionAnnonces.textContent = '';
  // Un court délai garantit que le même texte est relu s'il revient.
  setTimeout(() => { regionAnnonces.textContent = texte; }, 60);
}

/**
 * Petit message en bas de l'écran, qui s'efface seul.
 * action : { libelle, surClic } pour un bouton dans le message.
 */
export function toast(texte, { action = null, type = 'info' } = {}) {
  if (!zoneToasts) return;
  while (zoneToasts.children.length >= 2) zoneToasts.firstElementChild.remove();
  const element = h('div', { class: ['lib-toast', `lib-toast--${type}`] },
    icone(type === 'erreur' ? 'attention' : 'coche', { taille: 18, classe: 'lib-toast-icone' }),
    h('p', { text: texte }),
    action ? h('button', {
      type: 'button',
      class: 'lib-toast-action',
      text: action.libelle,
      onClick: () => {
        fermer();
        action.surClic();
      },
    }) : null);
  zoneToasts.append(element);
  requestAnimationFrame(() => element.classList.add('est-visible'));

  let minuterie = setTimeout(fermer, action ? 7000 : 4500);
  function fermer() {
    clearTimeout(minuterie);
    element.classList.remove('est-visible');
    setTimeout(() => element.remove(), DUREE_ANIMATION);
  }
  // Pause au survol comme au clavier (bouton du message atteint par Tab).
  element.addEventListener('pointerenter', () => clearTimeout(minuterie));
  element.addEventListener('pointerleave', () => { minuterie = setTimeout(fermer, 2500); });
  element.addEventListener('focusin', () => clearTimeout(minuterie));
  element.addEventListener('focusout', () => { minuterie = setTimeout(fermer, 2500); });
}

/* ---------- Ajout au panier depuis n'importe quelle page ---------- */

/**
 * Met un livre au panier et le dit clairement : bouton qui confirme, message
 * avec accès au panier, annonce pour les lecteurs d'écran.
 */
export function ajouterAuPanier(livre, { quantite = 1, bouton = null, limite } = {}) {
  const resultat = panier.ajouter(livre, quantite, limite ?? livre.limite_par_commande);
  if (resultat.refus === 'plein') {
    toast('Votre panier compte déjà 20 titres différents, le maximum pour une réservation.', { type: 'erreur' });
    return resultat;
  }
  if (resultat.ajoutee === 0) {
    toast(`Vous avez déjà la quantité maximale de « ${livre.titre} » dans votre panier.`, { type: 'erreur' });
    return resultat;
  }
  if (bouton) confirmerBouton(bouton);
  const texte = resultat.ajoutee > 1
    ? `${resultat.ajoutee} exemplaires de « ${livre.titre} » ajoutés au panier.`
    : `« ${livre.titre} » est dans votre panier.`;
  toast(texte, { action: tiroir ? { libelle: 'Voir le panier', surClic: ouvrirTiroir } : null });
  return resultat;
}

/** « Commander à nouveau » : remet les livres d'une commande passée dans le panier. */
export function remettreAuPanier(commande) {
  let ajoutes = 0;
  for (const ligne of commande.lignes ?? []) {
    if (!ligne.livre_id) continue;
    const quantite = Math.max(1, (ligne.quantite ?? 1) - (ligne.quantite_annulee ?? 0));
    const resultat = panier.ajouter({
      id: ligne.livre_id,
      apercu: {
        slug: ligne.slug ?? '',
        titre: ligne.titre ?? '',
        auteur: ligne.auteur ?? '',
        prix_cents: ligne.prix_unitaire_cents ?? null,
        couverture: ligne.couverture ?? null,
        limite: null,
      },
    }, quantite);
    ajoutes += resultat.ajoutee;
  }
  if (!ajoutes) {
    toast('Ces livres sont déjà dans votre panier.');
    return;
  }
  annoncer(`${pluriel(ajoutes, 'livre ajouté', 'livres ajoutés')} au panier.`);
  ouvrirTiroir();
}

function confirmerBouton(bouton) {
  const texte = bouton.querySelector('.lib-ajout-texte, .lib-bouton-texte');
  if (!texte || bouton.dataset.confirme) return;
  const avant = texte.textContent;
  bouton.dataset.confirme = '1';
  bouton.classList.add('est-ajoute');
  texte.textContent = 'Ajouté';
  setTimeout(() => {
    texte.textContent = avant;
    bouton.classList.remove('est-ajoute');
    delete bouton.dataset.confirme;
  }, 1800);
}

/* ---------- Compteur du panier ---------- */

function majCompteurs() {
  const n = panier.nombre();
  for (const pastille of document.querySelectorAll('[data-lib-compte]')) {
    pastille.textContent = String(n);
    pastille.hidden = n === 0;
  }
  for (const lien of document.querySelectorAll('[data-lib-ouvrir-panier]')) {
    lien.setAttribute('aria-label', n ? `Panier, ${pluriel(n, 'livre')}` : 'Panier, vide');
  }
  majFlottant();
}

/* ---------- Bouton flottant : visible quand le panier n'est pas vide et que
   le bouton du haut de page est sorti de l'écran ---------- */

let flottant = null;
let boutonHautVisible = true;

function majFlottant() {
  if (!flottant) return;
  const montrer = panier.nombre() > 0 && !boutonHautVisible && !tiroirOuvert();
  flottant.classList.toggle('est-visible', montrer);
  flottant.toggleAttribute('inert', !montrer);
}

function surveillerBoutonHaut() {
  flottant = document.querySelector('[data-lib="panier-flottant"]');
  const haut = document.querySelector('.lib-nav [data-lib-ouvrir-panier]');
  if (!flottant) return;
  if (!haut || !('IntersectionObserver' in window)) {
    boutonHautVisible = false;
    majFlottant();
    return;
  }
  new IntersectionObserver(([entree]) => {
    boutonHautVisible = entree.isIntersecting;
    majFlottant();
  }).observe(haut);
}

/* ---------- Tiroir du panier ---------- */

let tiroir = null;
let corpsTiroir = null;
let piedTiroir = null;
let derniersMessages = [];
let verificationEnCours = false;
let erreurVerification = false;

const tiroirOuvert = () => Boolean(tiroir?.open);

export function ouvrirTiroir() {
  if (!tiroir) {
    window.location.href = PAGE_PANIER;
    return;
  }
  if (tiroir.open) return;
  dessinerTiroir();
  tiroir.showModal();
  document.body.classList.add('lib-sans-defilement');
  requestAnimationFrame(() => tiroir.classList.add('est-ouvert'));
  majFlottant();
  verifierPanier();
}

function fermerTiroir() {
  if (!tiroir?.open) return;
  tiroir.classList.remove('est-ouvert');
  setTimeout(() => {
    tiroir.close();
    document.body.classList.remove('lib-sans-defilement');
    majFlottant();
  }, DUREE_ANIMATION);
}

async function verifierPanier() {
  if (!panier.lignes().length) return;
  verificationEnCours = true;
  erreurVerification = false;
  dessinerPied();
  try {
    const { messages } = await panier.revalider();
    if (messages.length) derniersMessages = messages;
  } catch {
    erreurVerification = true;
  } finally {
    verificationEnCours = false;
    if (tiroirOuvert()) dessinerTiroir();
  }
}

const verifierPlusTard = differer(verifierPanier, 500);

function dessinerTiroir() {
  if (!corpsTiroir) return;
  const rendreFocus = garderFocus(corpsTiroir, () => tiroir.querySelector('#lib-tiroir-titre'));
  dessinerCorpsTiroir();
  rendreFocus();
}

function dessinerCorpsTiroir() {
  const lignes = panier.lignes();
  const reponse = panier.reponseServeur();
  const parId = new Map((reponse?.lignes ?? []).map((l) => [l.livre_id, l]));

  if (!lignes.length) {
    remplacer(corpsTiroir,
      boiteMessages(derniersMessages),
      h('div', { class: 'lib-vide' },
        icone('livres', { taille: 40, classe: 'lib-vide-icone' }),
        h('p', { class: 'lib-vide-titre', text: 'Votre panier est vide.' }),
        h('p', { text: 'Ajoutez un livre depuis le catalogue : il vous attendra ici.' }),
        h('a', { class: 'btn btn-ghost', href: '/librairie.html#catalogue', text: 'Parcourir les livres' })));
    remplacer(piedTiroir);
    piedTiroir.hidden = true;
    return;
  }

  remplacer(corpsTiroir,
    boiteMessages(derniersMessages),
    h('ul', { class: 'lib-lignes', 'aria-label': 'Livres du panier' },
      lignes.map((ligne) => lignePanier(ligne, parId.get(ligne.livre_id) ?? null, {
        compact: true,
        surQuantite: (id, q) => {
          derniersMessages = [];
          panier.fixerQuantite(id, q);
        },
        surRetirer: (id) => {
          derniersMessages = [];
          const titre = ligne.apercu.titre;
          panier.retirer(id);
          annoncer(`« ${titre} » retiré du panier.`);
        },
      }))));
  piedTiroir.hidden = false;
  dessinerPied();
}

function dessinerPied() {
  if (!piedTiroir || !panier.lignes().length) return;
  const reponse = panier.reponseServeur();
  const fermee = reponse && reponse.boutique_ouverte === false;
  remplacer(piedTiroir,
    blocTotaux(panier.lignes(), reponse),
    reponse?.mixte ? noteMixte() : null,
    erreurVerification
      ? h('p', { class: 'lib-pied-note', text: 'Impossible de vérifier les prix pour le moment. Ils le seront avant la réservation.' })
      : null,
    fermee
      ? h('p', { class: 'lib-pied-note lib-pied-note--alerte', text: 'Les réservations sont en pause pour le moment. Votre panier reste enregistré sur cet appareil.' })
      : null,
    h('div', { class: 'lib-tiroir-boutons' },
      fermee
        ? h('span', { class: 'btn btn-primary lib-btn-bloc est-inactif', 'aria-disabled': 'true', text: 'Réserver ces livres' })
        : h('a', { class: 'btn btn-primary lib-btn-bloc', href: PAGE_PANIER }, 'Réserver ces livres'),
      h('button', { type: 'button', class: 'lib-lien-bouton', text: 'Continuer mes achats', onClick: fermerTiroir })));
  piedTiroir.classList.toggle('est-en-verification', verificationEnCours);
}

function preparerTiroir() {
  tiroir = document.querySelector('[data-lib="tiroir"]');
  if (!tiroir || typeof tiroir.showModal !== 'function') {
    tiroir = null;
    return;
  }
  corpsTiroir = tiroir.querySelector('[data-lib="tiroir-corps"]');
  piedTiroir = tiroir.querySelector('[data-lib="tiroir-pied"]');

  tiroir.querySelector('[data-lib="fermer-tiroir"]')?.addEventListener('click', fermerTiroir);
  // Échap : on garde l'animation de sortie.
  tiroir.addEventListener('cancel', (evenement) => {
    evenement.preventDefault();
    fermerTiroir();
  });
  // Un clic sur le fond assombri ferme le tiroir.
  tiroir.addEventListener('click', (evenement) => {
    if (evenement.target === tiroir) fermerTiroir();
  });

  panier.ecouter((lignes, { source }) => {
    if (!tiroirOuvert()) return;
    dessinerTiroir();
    if (source === 'local' && lignes.length) verifierPlusTard();
  });
}

/* ---------- Bandeau hors ligne ---------- */

function surveillerConnexion() {
  const bandeau = document.querySelector('[data-lib="hors-ligne"]');
  if (!bandeau) return;
  const maj = () => { bandeau.hidden = navigator.onLine !== false; };
  window.addEventListener('online', maj);
  window.addEventListener('offline', maj);
  maj();
}

/* ---------- Hauteur de la barre de navigation du site (fixe) ---------- */

function suivreHauteurNav() {
  const nav = document.querySelector('.nav');
  if (!nav) return;
  const fixer = () => document.documentElement.style.setProperty('--lib-nav-h', `${Math.round(nav.getBoundingClientRect().height)}px`);
  fixer();
  if ('ResizeObserver' in window) new ResizeObserver(fixer).observe(nav);
}

/* ---------- Démarrage ---------- */

/**
 * À appeler une fois par page.
 * options.tiroir : false sur la page panier (le panier y est déjà affiché).
 */
export function initialiserPage({ tiroir: avecTiroir = true } = {}) {
  regionAnnonces = document.querySelector('[data-lib="annonces"]');
  zoneToasts = document.querySelector('[data-lib="toasts"]');
  suivreHauteurNav();
  surveillerConnexion();
  if (avecTiroir) preparerTiroir();
  surveillerBoutonHaut();

  for (const lien of document.querySelectorAll('[data-lib-ouvrir-panier]')) {
    lien.addEventListener('click', (evenement) => {
      if (!tiroir) return;
      evenement.preventDefault();
      ouvrirTiroir();
    });
  }

  panier.ecouter(majCompteurs);
  majCompteurs();
}
