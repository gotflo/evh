// Morceaux d'affichage du panier, partagés par le tiroir et la page panier :
// sélecteur de quantité, ligne de panier, totaux.

import { h } from './commun/dom.js';
import { icone } from './commun/icones.js';
import { prix, prixOuConfirmer, pluriel } from './commun/format.js';
import { couverture } from './couverture.js';
import { lienLivre, etatLigne } from './livre-infos.js';
import { LIMITE_DEFAUT } from './panier-etat.js';

let compteur = 0;

/** Boutons moins et plus autour d'un champ numérique. */
export function selecteurQuantite({ valeur = 1, max = LIMITE_DEFAUT, titre = '', surChanger, compact = false }) {
  compteur += 1;
  const id = `lib-qte-${compteur}`;
  const champ = h('input', {
    id,
    class: 'lib-qte-champ',
    type: 'number',
    inputmode: 'numeric',
    min: 1,
    max,
    step: 1,
    value: valeur,
    'aria-label': titre ? `Quantité pour « ${titre} »` : 'Quantité',
    dataset: { role: 'quantite' },
  });
  // Chaque bouton dit de quel livre il s'agit : dans la liste des boutons d'un
  // lecteur d'écran, dix « Un de plus » identiques ne voudraient rien dire.
  const moins = h('button', {
    type: 'button',
    class: 'lib-qte-bouton',
    'aria-label': titre ? `Retirer un exemplaire de « ${titre} »` : 'Un de moins',
    'aria-controls': id,
    dataset: { role: 'moins' },
    disabled: valeur <= 1,
  }, icone('moins', { taille: 16 }));
  const plus = h('button', {
    type: 'button',
    class: 'lib-qte-bouton',
    'aria-label': titre ? `Ajouter un exemplaire de « ${titre} »` : 'Un de plus',
    'aria-controls': id,
    dataset: { role: 'plus' },
    disabled: valeur >= max,
  }, icone('plus', { taille: 16 }));

  const borner = (n) => Math.min(max, Math.max(1, Number.isFinite(n) ? Math.round(n) : 1));
  const fixer = (n, annoncer = true) => {
    const q = borner(n);
    champ.value = String(q);
    moins.disabled = q <= 1;
    plus.disabled = q >= max;
    // Un bouton désactivé alors qu'il a le focus le perdrait : le champ le prend.
    if ((moins.disabled && document.activeElement === moins) || (plus.disabled && document.activeElement === plus)) {
      champ.focus();
    }
    if (annoncer) surChanger?.(q);
  };

  moins.addEventListener('click', () => fixer(Number(champ.value) - 1));
  plus.addEventListener('click', () => fixer(Number(champ.value) + 1));
  champ.addEventListener('change', () => fixer(Number(champ.value)));
  champ.addEventListener('keydown', (evenement) => {
    if (evenement.key === 'Enter') {
      evenement.preventDefault();
      fixer(Number(champ.value));
    }
  });

  const element = h('div', { class: ['lib-qte', compact && 'lib-qte--compact'] }, moins, champ, plus);
  return { element, valeur: () => borner(Number(champ.value)), fixer: (n) => fixer(n, false) };
}

/**
 * Une ligne du panier.
 * @param {object} ligne         ligne locale { livre_id, quantite, apercu }
 * @param {object|null} serveur  ligne vérifiée par le serveur (ou null)
 */
export function lignePanier(ligne, serveur, { surQuantite, surRetirer, compact = false }) {
  const { apercu } = ligne;
  const lien = apercu.slug ? lienLivre(apercu.slug) : null;
  const total = Number.isInteger(serveur?.total_cents)
    ? serveur.total_cents
    : (Number.isInteger(apercu.prix_cents) ? apercu.prix_cents * ligne.quantite : null);
  const quantite = selecteurQuantite({
    valeur: ligne.quantite,
    max: apercu.limite || LIMITE_DEFAUT,
    titre: apercu.titre,
    compact,
    surChanger: (q) => surQuantite?.(ligne.livre_id, q),
  });
  const etat = etatLigne(serveur);

  return h('li', { class: ['lib-ligne', compact && 'lib-ligne--compacte'], dataset: { id: ligne.livre_id } },
    h(lien ? 'a' : 'div', { class: 'lib-ligne-couv', href: lien, tabindex: lien ? '-1' : null, 'aria-hidden': 'true' },
      couverture({ id: ligne.livre_id, titre: apercu.titre, auteur: apercu.auteur, couverture: apercu.couverture }, { sizes: '72px' })),
    h('div', { class: 'lib-ligne-texte' },
      lien
        ? h('a', { class: 'lib-ligne-titre', href: lien, text: apercu.titre })
        : h('p', { class: 'lib-ligne-titre', text: apercu.titre }),
      apercu.serie ? h('p', { class: 'lib-ligne-auteur', text: apercu.serie }) : null,
      apercu.auteur ? h('p', { class: 'lib-ligne-auteur', text: apercu.auteur }) : null,
      etat ? h('p', { class: ['lib-ligne-etat', serveur?.en_attente > 0 && 'lib-ligne-etat--attente'], text: etat }) : null,
      Number.isInteger(apercu.prix_cents) && ligne.quantite > 1
        ? h('p', { class: 'lib-ligne-unite', text: `${prix(apercu.prix_cents)} l'unité` })
        : null),
    h('div', { class: 'lib-ligne-actions' },
      quantite.element,
      h('p', { class: ['lib-ligne-total', total === null && 'lib-ligne-total--attente'], text: prixOuConfirmer(total) }),
      h('button', {
        type: 'button',
        class: 'lib-ligne-retirer',
        'aria-label': `Retirer « ${apercu.titre} » du panier`,
        dataset: { role: 'retirer' },
        onClick: () => surRetirer?.(ligne.livre_id),
      }, icone('corbeille', { taille: 18 }), h('span', { class: 'lib-ligne-retirer-texte', text: 'Retirer' }))));
}

/**
 * Garde la place du clavier pendant qu'une liste de lignes (tiroir, page
 * panier) est redessinée. À appeler avant le redessin ; la fonction rendue
 * s'appelle après. Le focus revient au même contrôle de la même ligne ; si la
 * ligne a disparu (« Retirer »), au même contrôle de la ligne suivante (ou
 * précédente) ; s'il n'en reste aucune, sur le titre donné.
 * @param {HTMLElement} conteneur  élément qui contient les lignes [data-id]
 * @param {() => HTMLElement|null} titre  repli quand le panier est vide
 */
export function garderFocus(conteneur, titre) {
  const actif = document.activeElement;
  const ligne = actif && conteneur.contains(actif) ? actif.closest('[data-id]') : null;
  const role = actif?.dataset?.role;
  if (!ligne || !role) return () => {};
  const ordre = [...conteneur.querySelectorAll('[data-id]')].map((l) => l.dataset.id);
  const rang = ordre.indexOf(ligne.dataset.id);
  return () => {
    if (document.activeElement && document.activeElement !== document.body && document.activeElement !== actif
      && conteneur.contains(document.activeElement)) return;
    const trouver = (id) => (id ? conteneur.querySelector(`[data-id="${CSS.escape(id)}"]`) : null);
    let cible = trouver(ligne.dataset.id);
    if (!cible) {
      const restantes = ordre.filter((id) => trouver(id));
      const voisines = [...ordre.slice(rang + 1), ...ordre.slice(0, rang).reverse()];
      cible = trouver(voisines.find((id) => restantes.includes(id)));
    }
    if (!cible) {
      titre?.()?.focus({ preventScroll: true });
      return;
    }
    const controle = cible.querySelector(`[data-role="${role}"]`);
    const repli = cible.querySelector('[data-role="quantite"]');
    (controle && !controle.disabled ? controle : repli)?.focus({ preventScroll: true });
  };
}

/** Messages laissés par la vérification du panier. */
export function boiteMessages(messages, { titre = 'Votre panier a changé' } = {}) {
  if (!messages?.length) return null;
  return h('div', { class: 'lib-avis lib-avis--attention', role: 'status' },
    icone('info', { taille: 20, classe: 'lib-avis-icone' }),
    h('div', {},
      h('p', { class: 'lib-avis-titre', text: titre }),
      h('ul', { class: 'lib-avis-liste' }, messages.map((m) => h('li', { text: m })))));
}

/**
 * Totaux. reponse : réponse de la route « panier » (ou null pour une estimation
 * à partir des prix connus). La librairie ne perçoit aucune taxe : le champ
 * `taxes` éventuel est ignoré et le total vaut sous-total moins rabais.
 */
export function blocTotaux(lignes, reponse) {
  const articles = lignes.reduce((n, l) => n + l.quantite, 0);
  const estime = lignes.reduce((n, l) => n + (l.apercu.prix_cents ?? 0) * l.quantite, 0);
  const sousTotal = reponse?.sous_total_cents ?? estime;
  const rabais = reponse?.rabais_cents > 0 ? reponse.rabais_cents : 0;
  const total = reponse?.total_cents ?? sousTotal - rabais;

  // Un prix pas encore fixé : le total ne se devine pas, on montre seulement ce qui est connu.
  const sansPrix = reponse?.prix_a_confirmer ?? lignes.some((l) => !Number.isInteger(l.apercu.prix_cents));

  if (sansPrix) {
    return h('div', { class: ['lib-totaux', !reponse && 'lib-totaux--estime'] },
      h('dl', {},
        sousTotal > 0 ? h('div', { class: 'lib-totaux-ligne' },
          h('dt', { text: 'Prix déjà connus' }), h('dd', { text: prix(sousTotal) })) : null,
        h('div', { class: 'lib-totaux-ligne lib-totaux-ligne--total' },
          h('dt', { text: `Total (${pluriel(articles, 'livre')})` }), h('dd', { text: 'À confirmer' }))),
      h('p', { class: 'lib-pied-note', text: 'Vous pouvez réserver dès maintenant : le montant apparaîtra dans le suivi de votre commande dès qu\'il sera fixé.' }));
  }

  const lignesTotaux = [
    h('div', { class: 'lib-totaux-ligne' },
      h('dt', { text: `Sous-total (${pluriel(articles, 'livre')})` }),
      h('dd', { text: prix(sousTotal) })),
  ];
  if (rabais) {
    lignesTotaux.push(h('div', { class: 'lib-totaux-ligne' },
      h('dt', { text: 'Rabais' }), h('dd', { text: prix(-rabais) })));
  }
  lignesTotaux.push(h('div', { class: 'lib-totaux-ligne lib-totaux-ligne--total' },
    h('dt', { text: 'Total' }), h('dd', { text: prix(total) })));

  return h('div', { class: ['lib-totaux', !reponse && 'lib-totaux--estime'] },
    h('dl', {}, lignesTotaux));
}

/** Explication d'un panier qui mélange livres disponibles et livres attendus. */
export function noteMixte() {
  return h('p', { class: 'lib-note-mixte' },
    icone('horloge', { taille: 18 }),
    h('span', { text: 'Certains livres sont disponibles tout de suite, d\'autres arriveront plus tard. Vous pourrez récupérer les premiers dès que votre commande sera prête, et les autres à leur arrivée.' }));
}
