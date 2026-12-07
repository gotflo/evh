// Coquille de l'application : barre latérale teal (menu selon les
// permissions), en-tête collant, zone de contenu, menu hors écran sur mobile.

import { h, remplacer } from '../librairie/commun/dom.js';
import { icone } from '../librairie/commun/icones.js';
import { etat, ecouter, peut } from './etat.js';
import { avatar, compteur } from './ui/elements.js';

/** Menu : groupes, puis entrées (chemin, libellé, icône, permission). */
export const MENU = [
  {
    titre: 'Au quotidien',
    entrees: [
      { chemin: '/', texte: 'Tableau de bord', icone: 'tableau', perm: ['tableau.voir'] },
      { chemin: '/commandes', texte: 'Commandes', icone: 'commandes', perm: ['commandes.voir'], compteur: 'a_preparer' },
      { chemin: '/caisse', texte: 'Caisse', icone: 'caisse', perm: ['caisse.utiliser'] },
      { chemin: '/messages', texte: 'Messages', icone: 'courriel', perm: ['commandes.voir'], compteur: 'messages_non_lus' },
    ],
  },
  {
    titre: 'Livres',
    entrees: [
      { chemin: '/catalogue', texte: 'Catalogue', icone: 'livres', perm: ['catalogue.voir'] },
      { chemin: '/stock', texte: 'Stock', icone: 'stock', perm: ['catalogue.voir'] },
      { chemin: '/attente', texte: "Listes d'attente", icone: 'cloche', perm: ['alertes.gerer'] },
      { chemin: '/referentiels', texte: 'Auteurs et catégories', icone: 'filtres', perm: ['catalogue.voir'] },
    ],
  },
  {
    titre: 'Personnes et argent',
    entrees: [
      { chemin: '/clients', texte: 'Clients', icone: 'clients', perm: ['clients.voir'] },
      { chemin: '/compta', texte: 'Comptabilité', icone: 'compta', perm: ['compta.voir'] },
    ],
  },
  {
    titre: 'Administration',
    entrees: [
      { chemin: '/reglages', texte: 'Réglages', icone: 'reglages', perm: ['reglages.gerer'] },
      { chemin: '/equipe', texte: 'Équipe', icone: 'equipe', perm: ['equipe.gerer'] },
      { chemin: '/journal', texte: "Journal d'activité", icone: 'journal', perm: ['journal.voir'] },
    ],
  },
];

const MOBILE = '(max-width: 859.98px)';

/**
 * Construit la coquille dans `racine`. Renvoie { contenu, activer(chemin, titre), detruire() }.
 * surDeconnexion : appelé par le bouton « Se déconnecter ».
 */
/** Hors ligne : Internet coupé, ou serveur de la librairie qui ne répond plus. */
function texteHorsLigne() {
  return etat.internet
    ? "Le serveur de la librairie ne répond pas. Vos changements ne partiront pas tant qu'il ne répond pas de nouveau."
    : 'Connexion Internet coupée. Vos changements ne partiront pas tant que la connexion ne revient pas.';
}

export function construireCoquille(racine, { surDeconnexion }) {
  const compteurs = new Map();
  const liens = [];
  const nettoyages = [];

  const nav = h('nav', { class: 'g-nav', 'aria-label': 'Menu de la gestion' },
    MENU.map((groupe) => {
      const entrees = groupe.entrees.filter((e) => peut(...e.perm));
      if (!entrees.length) return null;
      return h('div', { class: 'g-nav-groupe' },
        h('p', { class: 'g-nav-titre' }, groupe.titre),
        h('ul', {}, entrees.map((e) => {
          const badge = e.compteur ? compteur(etat.compteurs[e.compteur] ?? 0, { teinte: 'or' }) : null;
          if (badge) compteurs.set(e.compteur, badge);
          const lien = h('a', { class: 'g-nav-lien', href: `#${e.chemin}`, dataset: { chemin: e.chemin } },
            icone(e.icone, { taille: 20 }), h('span', { class: 'g-nav-texte' }, e.texte), badge);
          liens.push(lien);
          return h('li', {}, lien);
        })));
    }));

  const utilisateur = etat.utilisateur;
  const boutonFermerMenu = h('button', {
    type: 'button', class: 'g-btn g-btn-fantome g-btn-icone g-lateral-fermer', 'aria-label': 'Fermer le menu', onClick: () => { fermerMenu(); burger.focus(); },
  }, icone('fermer', { taille: 22 }));
  const lateral = h('aside', { class: 'g-lateral', id: 'g-lateral', 'aria-label': 'Navigation' },
    boutonFermerMenu,
    h('a', { class: 'g-marque', href: '#/' },
      h('span', { class: 'g-marque-logo' }, h('img', { src: '/img/logo/cropped-Sans-titre-3-1-300x300.png', alt: '', width: 40, height: 40 })),
      h('span', { class: 'g-marque-textes' }, h('strong', {}, 'Librairie'), h('span', {}, "Vases d'Honneur"))),
    nav,
    h('div', { class: 'g-lateral-pied' },
      h('a', { class: 'g-nav-lien g-nav-lien-discret', href: '/librairie.html', target: '_blank', rel: 'noopener' },
        icone('oeil', { taille: 20 }), h('span', { class: 'g-nav-texte' }, 'Voir la librairie en ligne')),
      h('a', { class: 'g-nav-lien', href: '#/compte', dataset: { chemin: '/compte' } },
        avatar(utilisateur?.nom, { taille: 30 }),
        h('span', { class: 'g-nav-personne' }, h('span', { class: 'g-nav-texte' }, utilisateur?.nom ?? ''), h('span', { class: 'g-nav-role' }, utilisateur?.role_libelle ?? '')))));
  liens.push(lateral.querySelector('[data-chemin="/compte"]'));

  const voile = h('div', { class: 'g-voile', hidden: true, onClick: () => fermerMenu() });

  const titreEntete = h('p', { class: 'g-entete-titre' });
  const etatReseau = h('span', { class: 'g-reseau', role: 'status' });
  const majReseau = () => {
    remplacer(etatReseau, h('span', { class: 'g-reseau-point', 'aria-hidden': 'true' }), etat.enLigne ? 'En direct' : 'Hors ligne');
    etatReseau.classList.toggle('est-hors-ligne', !etat.enLigne);
    etatReseau.title = etat.enLigne
      ? 'Les nouvelles commandes et les messages apparaissent tout seuls.'
      : texteHorsLigne();
  };
  majReseau();

  const burger = h('button', {
    type: 'button', class: 'g-burger g-btn g-btn-fantome g-btn-icone', 'aria-label': 'Ouvrir le menu', 'aria-controls': 'g-lateral', 'aria-expanded': 'false', onClick: () => basculerMenu(),
  }, icone('menu', { taille: 22 }));

  // Menu de la personne connectée.
  // Simple liste qui s'ouvre et se ferme (Tab pour s'y déplacer, Échap pour la fermer) :
  // pas de rôle « menu », qui promettrait des flèches.
  const menuPersonne = h('div', { class: 'g-menu-deroulant', hidden: true, id: 'g-menu-personne' },
    h('p', { class: 'g-menu-entete' }, h('strong', {}, utilisateur?.nom ?? ''), h('span', {}, utilisateur?.courriel ?? '')),
    h('a', { href: '#/compte', class: 'g-menu-item', onClick: () => fermerMenuPersonne() }, icone('personne', { taille: 18 }), 'Mon compte'),
    h('button', {
      type: 'button', class: 'g-menu-item', onClick: () => { fermerMenuPersonne(); surDeconnexion(); },
    }, icone('sortie', { taille: 18 }), 'Se déconnecter'));
  const boutonPersonne = h('button', {
    type: 'button', class: 'g-personne', 'aria-controls': 'g-menu-personne', 'aria-expanded': 'false', 'aria-label': `Menu de ${utilisateur?.nom ?? 'votre compte'}`, onClick: () => basculerMenuPersonne(),
  }, avatar(utilisateur?.nom, { taille: 34 }), icone('chevronBas', { taille: 16 }));

  function fermerMenuPersonne() {
    menuPersonne.hidden = true;
    boutonPersonne.setAttribute('aria-expanded', 'false');
  }
  function basculerMenuPersonne() {
    const ouvrir = menuPersonne.hidden;
    menuPersonne.hidden = !ouvrir;
    boutonPersonne.setAttribute('aria-expanded', String(ouvrir));
    if (ouvrir) menuPersonne.querySelector('.g-menu-item')?.focus();
  }
  const clicDehors = (evenement) => {
    if (!menuPersonne.hidden && !evenement.target.closest('.g-personne-zone')) fermerMenuPersonne();
  };
  document.addEventListener('click', clicDehors);
  nettoyages.push(() => document.removeEventListener('click', clicDehors));

  const raccourciCaisse = peut('caisse.utiliser')
    ? h('a', { class: 'g-btn g-btn-secondaire g-btn-petit g-raccourci-caisse', href: '#/caisse', 'aria-label': 'Caisse' }, icone('caisse', { taille: 16 }), h('span', {}, 'Caisse'))
    : null;

  const entete = h('header', { class: 'g-entete' },
    burger,
    titreEntete,
    h('div', { class: 'g-entete-droite' },
      etatReseau,
      raccourciCaisse,
      h('div', { class: 'g-personne-zone' }, boutonPersonne, menuPersonne)));

  const contenu = h('main', { class: 'g-contenu', id: 'g-contenu', tabindex: '-1' });
  const texteBandeau = h('span', {}, texteHorsLigne());
  const bandeauHorsLigne = h('div', { class: 'g-hors-ligne', role: 'alert', hidden: etat.enLigne },
    icone('attention', { taille: 18 }), texteBandeau);

  const principal = h('div', { class: 'g-principal' }, entete, bandeauHorsLigne, contenu);
  const evitement = h('a', { class: 'g-evitement', href: '#g-contenu', onClick: (e) => { e.preventDefault(); contenu.focus(); } }, 'Aller au contenu');
  const coquille = h('div', { class: 'g-coquille' },
    evitement,
    lateral,
    voile,
    principal);

  remplacer(racine, coquille);

  /* ----- Menu mobile ----- */
  const requeteMobile = window.matchMedia(MOBILE);
  let menuOuvert = false;

  function appliquerMobile() {
    const mobile = requeteMobile.matches;
    if (mobile && !menuOuvert) lateral.setAttribute('inert', '');
    else lateral.removeAttribute('inert');
    if (!mobile) fermerMenu();
  }
  function ouvrirMenu() {
    menuOuvert = true;
    lateral.classList.add('est-ouvert');
    lateral.removeAttribute('inert');
    voile.hidden = false;
    // Menu ouvert par-dessus la page : Tab reste dans le menu.
    principal.setAttribute('inert', '');
    evitement.setAttribute('inert', '');
    document.body.classList.add('g-menu-ouvert');
    burger.setAttribute('aria-expanded', 'true');
    lateral.querySelector('.g-nav-lien.est-actif, .g-nav-lien')?.focus();
  }
  function fermerMenu() {
    if (!menuOuvert) return;
    menuOuvert = false;
    lateral.classList.remove('est-ouvert');
    voile.hidden = true;
    principal.removeAttribute('inert');
    evitement.removeAttribute('inert');
    document.body.classList.remove('g-menu-ouvert');
    burger.setAttribute('aria-expanded', 'false');
    if (requeteMobile.matches) lateral.setAttribute('inert', '');
  }
  function basculerMenu() {
    if (menuOuvert) fermerMenu();
    else ouvrirMenu();
  }
  const surTouche = (evenement) => {
    if (evenement.key !== 'Escape') return;
    if (menuOuvert) {
      fermerMenu();
      burger.focus();
    }
    if (!menuPersonne.hidden) {
      fermerMenuPersonne();
      boutonPersonne.focus();
    }
  };
  document.addEventListener('keydown', surTouche);
  requeteMobile.addEventListener('change', appliquerMobile);
  nettoyages.push(() => {
    document.removeEventListener('keydown', surTouche);
    requeteMobile.removeEventListener('change', appliquerMobile);
    document.body.classList.remove('g-menu-ouvert');
  });
  appliquerMobile();

  /* ----- Compteurs et réseau en direct ----- */
  nettoyages.push(ecouter('compteurs', (valeurs) => {
    for (const [cle, badge] of compteurs) {
      const n = valeurs[cle] ?? 0;
      badge.textContent = n > 99 ? '99+' : String(n);
      badge.hidden = !n;
    }
    majTitre();
  }));
  nettoyages.push(ecouter('reseau', () => {
    majReseau();
    texteBandeau.textContent = texteHorsLigne();
    bandeauHorsLigne.hidden = etat.enLigne;
  }));

  let titreCourant = '';
  function majTitre() {
    const n = (etat.compteurs.non_vues || 0) + (peut('commandes.voir') ? etat.compteurs.messages_non_lus || 0 : 0);
    document.title = `${n ? `(${n}) ` : ''}${titreCourant ? `${titreCourant} | ` : ''}Gestion de la librairie`;
  }

  return {
    contenu,
    /** Met en évidence l'entrée du menu et met à jour les titres. */
    activer(chemin, titre) {
      titreCourant = titre;
      titreEntete.textContent = titre;
      const racineChemin = `/${chemin.split('/')[1] ?? ''}`;
      for (const lien of liens) {
        const cible = lien.dataset.chemin;
        const actif = cible === '/' ? chemin === '/' : racineChemin === cible;
        lien.classList.toggle('est-actif', actif);
        if (actif) lien.setAttribute('aria-current', 'page');
        else lien.removeAttribute('aria-current');
      }
      fermerMenu();
      majTitre();
    },
    detruire() {
      nettoyages.forEach((n) => n());
    },
  };
}
