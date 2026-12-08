// Petits éléments d'interface réutilisés par tous les écrans de la gestion.

import { h } from '../../librairie/commun/dom.js';
import { icone } from '../../librairie/commun/icones.js';
import {
  STATUT_COMMANDE, STATUT_PAIEMENT, DISPONIBILITE, STATUT_LIVRE, CANAL, libelle,
} from '../../librairie/commun/libelles.js';
import { prix } from '../../librairie/commun/format.js';
import { initiales, texteSigne } from '../calculs.js';

/**
 * Bouton. type : primaire, or, secondaire, fantome, danger.
 * options : icone, onClick, petit, bloc, soumettre, titre (infobulle et nom accessible), attrs.
 */
export function bouton(texte, {
  type = 'secondaire', icone: nomIcone, onClick, petit = false, bloc = false, grand = false, soumettre = false, titre, attrs = {}, desactive = false,
} = {}) {
  const seulementIcone = !texte && nomIcone;
  return h('button', {
    type: soumettre ? 'submit' : 'button',
    class: ['g-btn', `g-btn-${type}`, petit && 'g-btn-petit', bloc && 'g-btn-bloc', grand && 'g-btn-grand', seulementIcone && 'g-btn-icone'],
    onClick,
    title: titre,
    'aria-label': seulementIcone ? titre : null,
    disabled: desactive,
    ...attrs,
  }, nomIcone ? icone(nomIcone, { taille: petit ? 16 : grand ? 20 : 18 }) : null, texte ? h('span', {}, texte) : null);
}

/** Lien qui a l'allure d'un bouton (navigation interne ou téléchargement). */
export function lienBouton(texte, href, { type = 'secondaire', icone: nomIcone, petit = false, attrs = {} } = {}) {
  return h('a', {
    href,
    class: ['g-btn', `g-btn-${type}`, petit && 'g-btn-petit'],
    ...attrs,
  }, nomIcone ? icone(nomIcone, { taille: petit ? 16 : 18 }) : null, h('span', {}, texte));
}

/** Met un bouton en attente pendant une requête et le rétablit ensuite. */
export async function pendant(boutonEl, travail) {
  if (!boutonEl) return travail();
  const etaitDesactive = boutonEl.disabled;
  boutonEl.disabled = true;
  boutonEl.classList.add('est-occupe');
  boutonEl.setAttribute('aria-busy', 'true');
  try {
    return await travail();
  } finally {
    boutonEl.disabled = etaitDesactive;
    boutonEl.classList.remove('est-occupe');
    boutonEl.removeAttribute('aria-busy');
  }
}

/* ---------- Menu « Plus d'actions » ---------- */

let ecouteMenus = false;

/**
 * Petit menu déroulant (details/summary : utilisable au clavier).
 * elements : [{ texte, icone, fn, danger }]
 */
export function menuPlus(elements, { texte = 'Plus d\'actions', petit = false, seulementIcone = false } = {}) {
  if (!ecouteMenus) {
    ecouteMenus = true;
    document.addEventListener('click', (evenement) => {
      document.querySelectorAll('details.g-plus[open]').forEach((d) => {
        if (!d.contains(evenement.target)) d.open = false;
      });
    });
  }
  const details = h('details', { class: 'g-plus' });
  const fermer = () => { details.open = false; };
  details.append(
    h('summary', {
      class: ['g-btn', 'g-btn-secondaire', petit && 'g-btn-petit', seulementIcone && 'g-btn-icone'],
      'aria-label': seulementIcone ? texte : null,
      title: seulementIcone ? texte : null,
    }, seulementIcone ? icone('menu', { taille: 18 }) : [h('span', {}, texte), icone('chevronBas', { taille: 16 })]),
    // Liste de boutons qui s'ouvre et se ferme : Tab s'y déplace, Échap la referme.
    h('div', { class: 'g-plus-menu' }, elements.filter(Boolean).map((el) => h('button', {
      type: 'button',
      class: ['g-menu-item', el.danger && 'g-menu-danger'],
      dataset: { cle: el.cle ?? el.texte },
      onClick: () => {
        fermer();
        el.fn();
      },
    }, el.icone ? icone(el.icone, { taille: 18 }) : null, el.texte))),
  );
  // Le menu s'aligne sur le bord droit du bouton ; s'il déborde à gauche
  // (bouton au début d'un volet ou d'une carte), il s'ouvre vers la droite.
  details.addEventListener('toggle', () => {
    details.classList.remove('g-plus-droite');
    const menu = details.querySelector('.g-plus-menu');
    if (!details.open || !menu) return;
    if (menu.getBoundingClientRect().left < bordGaucheVisible(details) + 4) details.classList.add('g-plus-droite');
  });
  details.addEventListener('keydown', (evenement) => {
    if (evenement.key === 'Escape' && details.open) {
      evenement.stopPropagation();
      evenement.preventDefault();
      fermer();
      details.querySelector('summary').focus();
    }
  });
  return details;
}

/** Bord gauche de la zone où un élément reste visible (premier parent qui coupe ce qui dépasse). */
function bordGaucheVisible(element) {
  for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
    const style = getComputedStyle(parent);
    if (style.overflowX !== 'visible' || style.overflowY !== 'visible') return parent.getBoundingClientRect().left;
  }
  return 0;
}

/* ---------- Pastilles d'état ---------- */

const TEINTES_COMMANDE = {
  recue: 'or', en_attente_stock: 'orange', prete: 'teal', remise: 'vert', annulee: 'gris',
};
const TEINTES_PAIEMENT = {
  non_payee: 'rouge', partielle: 'orange', payee: 'vert', remboursee: 'bleu',
};
const TEINTES_DISPO = {
  en_stock: 'vert', disponible: 'vert', stock_limite: 'orange', precommande: 'bleu', a_paraitre: 'violet', epuise: 'rouge',
};
const TEINTES_LIVRE = { brouillon: 'gris', publie: 'vert', archive: 'gris' };

export function pastille(texte, teinte = 'gris', { point = true, titre } = {}) {
  return h('span', { class: ['g-pastille', `g-p-${teinte}`], title: titre }, point ? h('span', { class: 'g-pastille-point', 'aria-hidden': 'true' }) : null, texte);
}

export function pastilleCommande(statut, { partiePrete = false } = {}) {
  if (statut === 'en_attente_stock' && partiePrete) {
    return pastille('Prête en partie', 'teal', { titre: 'Une partie est prête, le reste attend un livre' });
  }
  return pastille(libelle(STATUT_COMMANDE, statut), TEINTES_COMMANDE[statut] ?? 'gris');
}

/** annulee : une commande annulée sans paiement n'a plus rien à payer, ce n'est pas une alerte. */
export function pastillePaiement(statut, { annulee = false } = {}) {
  if (annulee && statut === 'non_payee') return pastille('Rien à payer', 'gris');
  return pastille(libelle(STATUT_PAIEMENT, statut), annulee ? 'gris' : TEINTES_PAIEMENT[statut] ?? 'gris');
}

export function pastilleDispo(dispo, restants) {
  const texte = dispo === 'stock_limite' && restants ? `Plus que ${restants}` : libelle(DISPONIBILITE, dispo);
  return pastille(texte, TEINTES_DISPO[dispo] ?? 'gris');
}

export function pastilleStatutLivre(statut) {
  return pastille(libelle(STATUT_LIVRE, statut), TEINTES_LIVRE[statut] ?? 'gris');
}

export function pastilleCanal(canal) {
  return h('span', { class: 'g-canal' }, libelle(CANAL, canal));
}

/** Compteur rond (menu, onglets). */
export function compteur(n, { teinte = 'or', titre } = {}) {
  return h('span', { class: ['g-compteur', `g-compteur-${teinte}`], hidden: !n, title: titre }, n > 99 ? '99+' : String(n || 0));
}

/* ---------- Structure des pages ---------- */

/** En-tête d'écran : titre en Cormorant, phrase d'aide, actions à droite. */
export function entetePage(titre, { sousTitre, actions = [], retour } = {}) {
  return h('header', { class: 'g-page-entete' },
    h('div', { class: 'g-page-titres' },
      retour ? h('a', { class: 'g-retour', href: retour.href }, icone('chevronGauche', { taille: 16 }), retour.texte) : null,
      h('h1', { class: 'g-page-titre' }, titre),
      sousTitre ? h('p', { class: 'g-page-sous-titre' }, sousTitre) : null),
    actions.length ? h('div', { class: 'g-page-actions' }, actions) : null);
}

/** Carte blanche avec un titre facultatif et des actions dans son en-tête. */
export function carte({ titre, aide, actions = [], classe = '', corps = [], id } = {}) {
  return h('section', { class: ['g-carte', classe], id },
    titre || actions.length
      ? h('div', { class: 'g-carte-entete' },
        h('div', {}, titre ? h('h2', { class: 'g-carte-titre' }, titre) : null, aide ? h('p', { class: 'g-carte-aide' }, aide) : null),
        actions.length ? h('div', { class: 'g-carte-actions' }, actions) : null)
      : null,
    corps);
}

/** Courte explication pour les bénévoles (icône info + texte). */
export function aide(texte) {
  return h('p', { class: 'g-aide' }, icone('info', { taille: 16 }), h('span', {}, texte));
}

/** Montant avec son signe, en rouge quand l'argent sort. */
export function montantSigne(cents) {
  const valeur = Number(cents) || 0;
  return h('span', { class: ['g-nombre', valeur < 0 && 'g-rouge'] }, texteSigne(valeur, prix));
}

/** Bandeau d'information, d'attention ou d'erreur. */
export function bandeau(texte, { type = 'info', action } = {}) {
  const nom = type === 'erreur' || type === 'attention' ? 'attention' : 'info';
  return h('div', { class: ['g-bandeau', `g-bandeau-${type}`], role: type === 'erreur' ? 'alert' : 'status' },
    icone(nom, { taille: 18 }),
    h('div', { class: 'g-bandeau-texte' }, texte),
    action ?? null);
}

/**
 * Onglets simples (liens vers des routes ou boutons). Ce sont des liens et des
 * boutons ordinaires, sans rôle « tab » (qui demanderait les flèches et un
 * panneau) : l'onglet actif est annoncé par aria-current ou aria-pressed.
 */
export function onglets(elements, actif, { surChoix, etiquette = 'Sections' } = {}) {
  return h('div', { class: 'g-onglets', role: 'group', 'aria-label': etiquette },
    elements.map((el) => {
      const estActif = el.cle === actif;
      const contenu = [el.texte, el.compteur !== undefined ? compteur(el.compteur, { teinte: estActif ? 'teal' : 'gris' }) : null];
      if (el.href) {
        return h('a', {
          class: ['g-onglet', estActif && 'est-actif'], href: el.href, 'aria-current': estActif ? 'page' : null, dataset: { cle: el.cle },
        }, contenu);
      }
      return h('button', {
        type: 'button',
        class: ['g-onglet', estActif && 'est-actif'],
        'aria-pressed': estActif ? 'true' : 'false',
        dataset: { cle: el.cle },
        onClick: () => surChoix?.(el.cle),
      }, contenu);
    }));
}

/* ---------- États : chargement, vide, erreur ---------- */

export function squelette(lignes = 5, { hauteur = 18 } = {}) {
  return h('div', { class: 'g-squelette', 'aria-hidden': 'true' },
    Array.from({ length: lignes }, (_, i) => h('span', {
      class: 'g-squelette-ligne',
      style: { height: `${hauteur}px`, width: `${92 - ((i * 17) % 38)}%` },
    })));
}

export function squeletteCartes(n = 4) {
  return h('div', { class: 'g-grille g-grille-kpi', 'aria-hidden': 'true' },
    Array.from({ length: n }, () => h('div', { class: 'g-carte g-kpi g-squelette-carte' },
      h('span', { class: 'g-squelette-ligne', style: { width: '45%' } }),
      h('span', { class: 'g-squelette-ligne g-squelette-grand', style: { width: '70%' } }))));
}

/** Zone de chargement annoncée aux lecteurs d'écran. */
export function chargement(texte = 'Chargement en cours') {
  return h('div', { class: 'g-chargement', role: 'status' },
    h('span', { class: 'g-visuel-cache' }, texte),
    squelette(6));
}

export function vide(titre, texte, action) {
  return h('div', { class: 'g-vide' },
    h('div', { class: 'g-vide-icone' }, icone('livre', { taille: 28 })),
    h('p', { class: 'g-vide-titre' }, titre),
    texte ? h('p', { class: 'g-vide-texte' }, texte) : null,
    action ?? null);
}

export function erreurChargement(message, reessayer) {
  return h('div', { class: 'g-vide g-vide-erreur', role: 'alert' },
    h('div', { class: 'g-vide-icone' }, icone('attention', { taille: 28 })),
    h('p', { class: 'g-vide-titre' }, 'Impossible de charger cette page'),
    h('p', { class: 'g-vide-texte' }, message),
    reessayer ? bouton('Réessayer', { type: 'secondaire', icone: 'actualiser', onClick: reessayer }) : null);
}

/* ---------- Visuels ---------- */

/** Pastille ronde avec les initiales d'une personne. */
export function avatar(nom, { taille = 36 } = {}) {
  return h('span', {
    class: 'g-avatar', 'aria-hidden': 'true', style: { width: `${taille}px`, height: `${taille}px`, fontSize: `${Math.round(taille * 0.38)}px` },
  }, initiales(nom));
}

/**
 * Petite couverture : l'image publiée si elle existe, sinon une couverture
 * typographique (titre sur fond teal), jamais un carré gris.
 */
export function couvertureMini(couverture, titre, { taille = 'petite' } = {}) {
  const classe = ['g-couv', `g-couv-${taille}`];
  if (couverture?.petite) {
    return h('span', { class: classe, style: { '--g-couv-fond': couverture.couleur || '#0a4a44' } },
      h('img', { src: couverture.petite, alt: '', loading: 'lazy', decoding: 'async' }));
  }
  return h('span', { class: [...classe, 'g-couv-typo'], 'aria-hidden': 'true' },
    h('span', {}, String(titre ?? '').slice(0, 42)));
}

export function texteSecondaire(texte) {
  return h('span', { class: 'g-secondaire' }, texte);
}

/** Valeur ou un tiret discret quand l'information manque. */
export function ouVide(valeur, rendu = (v) => v) {
  return valeur === null || valeur === undefined || valeur === '' ? h('span', { class: 'g-manque' }, 'non renseigné') : rendu(valeur);
}
