// Saisie du paiement à la caisse : un mode (avec monnaie à rendre pour le
// comptant) ou plusieurs modes pour un paiement mixte. Partagé par la vente
// directe et le retrait d'une commande.

import { h, remplacer } from '../../librairie/commun/dom.js';
import { icone } from '../../librairie/commun/icones.js';
import { prix, montantSaisie, lireMontant } from '../../librairie/commun/format.js';
import { MODE_PAIEMENT } from '../../librairie/commun/libelles.js';
import { bilanPaiements } from '../calculs.js';

const MODES = ['comptant', 'carte', 'interac', 'cheque', 'autre'];
const ICONES = { comptant: 'argent', carte: 'carte', interac: 'courriel', cheque: 'journal', autre: 'plus' };

let numero = 0;

/** Billets ronds proposés pour le montant reçu, au-dessus du total. */
function billetsProposes(total) {
  const propositions = new Set();
  for (const billet of [500, 1000, 2000, 5000, 10000]) {
    const arrondi = Math.ceil(total / billet) * billet;
    if (arrondi > total) propositions.add(arrondi);
  }
  return [...propositions].sort((a, b) => a - b).slice(0, 3);
}

function entreeMontant({ etiquette, valeur, surSaisie, placeholder = '0,00', cle }) {
  const entree = h('input', {
    type: 'text',
    inputmode: 'decimal',
    autocomplete: 'off',
    class: 'g-entree g-entree-montant',
    'aria-label': etiquette,
    placeholder,
    dataset: { cle },
  });
  entree.value = Number.isFinite(valeur) ? montantSaisie(valeur) : '';
  // null : champ vide ; NaN : saisie illisible (signalée sous le paiement).
  entree.addEventListener('input', () => {
    const texte = entree.value.trim();
    surSaisie(texte === '' ? null : (lireMontant(texte) ?? Number.NaN));
  });
  return h('div', { class: 'g-entree-groupe' }, entree, h('span', { class: 'g-entree-suffixe', 'aria-hidden': 'true' }, '$'));
}

/**
 * composantPaiement({ total, partiel, surChange })
 * partiel : true pour un retrait (le client peut payer moins, ou rien).
 * Renvoie { element, lire(), definirTotal(total), reinitialiser(), verrouiller(bool) }.
 */
export function composantPaiement({ total: totalDepart = 0, partiel = false, surChange } = {}) {
  const id = `g-pay-${++numero}`;
  let total = totalDepart;
  let mixte = false;
  let verrouille = false;
  // Mode simple
  let mode = 'comptant';
  let montantSimple = null; // retrait seulement (sinon = total)
  let recu = null;
  // Mode mixte
  let lignes = [];

  const element = h('div', { class: 'g-paiement' });
  // Éléments vivants du mode simple, mis à jour sur place quand le total change :
  // le champ en cours de saisie n'est jamais recréé sous les doigts.
  let refs = {};

  function lignesApi() {
    if (!mixte) {
      const montant = partiel ? (montantSimple ?? total) : total;
      if (!montant || montant <= 0) return [];
      const ligne = { mode, montant_cents: montant };
      if (mode === 'comptant' && Number.isFinite(recu)) ligne.recu_cents = recu;
      return [ligne];
    }
    return lignes
      .filter((l) => Number.isFinite(l.montant) && l.montant > 0)
      .map((l) => {
        const ligne = { mode: l.mode, montant_cents: l.montant };
        if (l.mode === 'comptant' && Number.isFinite(l.recu)) ligne.recu_cents = l.recu;
        return ligne;
      });
  }

  /** État lu par l'écran : paiements à envoyer, monnaie, et une erreur éventuelle. */
  function lire() {
    const paiements = lignesApi();
    const bilan = bilanPaiements(paiements, total);
    let erreur = null;
    const saisies = mixte ? lignes.flatMap((l) => [l.montant, l.recu]) : [montantSimple, recu];
    const recuInsuffisant = paiements.some((p) => p.mode === 'comptant' && Number.isFinite(p.recu_cents) && p.recu_cents < p.montant_cents);
    if (saisies.some((n) => Number.isNaN(n))) erreur = 'Un montant n\'est pas lisible. Écrivez-le comme ceci : 12,50';
    else if (recuInsuffisant) erreur = 'Le montant reçu en comptant est plus petit que la somme à payer.';
    else if (!partiel && total > 0 && bilan.applique !== total) {
      erreur = bilan.applique < total
        ? `Il manque ${prix(total - bilan.applique)} pour couvrir le total.`
        : `La répartition dépasse le total de ${prix(bilan.applique - total)}.`;
    } else if (partiel && bilan.applique > total) {
      erreur = `Le paiement dépasse le reste à payer de ${prix(bilan.applique - total)}.`;
    }
    return { paiements, ...bilan, erreur };
  }

  function notifier() {
    dessinerResume();
    surChange?.(lire());
  }

  const zoneResume = h('div', { class: 'g-paiement-resume', 'aria-live': 'polite' });

  function dessinerResume() {
    const etat = lire();
    const morceaux = [];
    if (etat.monnaie > 0) {
      morceaux.push(h('div', { class: 'g-monnaie' }, h('span', {}, 'Monnaie à rendre'), h('strong', {}, prix(etat.monnaie))));
    }
    if (partiel && etat.applique < total && !etat.erreur) {
      morceaux.push(h('p', { class: 'g-paiement-reste' }, etat.applique === 0
        ? `Rien n'est encaissé : la commande restera due de ${prix(total)}.`
        : `La commande restera due de ${prix(total - etat.applique)}.`));
    }
    if (mixte && !partiel) {
      morceaux.push(h('p', { class: 'g-paiement-reste' }, etat.reste > 0 ? `Reste à répartir : ${prix(etat.reste)}` : etat.surplus > 0 ? `Trop réparti : ${prix(etat.surplus)}` : 'Le total est couvert.'));
    }
    if (etat.erreur) morceaux.push(h('p', { class: 'g-champ-erreur' }, etat.erreur));
    remplacer(zoneResume, morceaux);
  }

  function choisirMode(m) {
    if (m === mode) return;
    mode = m;
    if (m !== 'comptant') recu = null;
    dessiner();
    notifier();
  }

  /** Flèches dans le groupe de modes, comme pour des boutons radio. */
  function surToucheMode(e) {
    const pas = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!pas && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    let index = MODES.indexOf(mode);
    if (e.key === 'Home') index = 0;
    else if (e.key === 'End') index = MODES.length - 1;
    else index = (index + pas + MODES.length) % MODES.length;
    choisirMode(MODES[index]);
    element.querySelector(`[data-cle="mode-${MODES[index]}"]`)?.focus();
  }

  function aPayerSimple() {
    return partiel ? (montantSimple ?? total) : total;
  }

  function boutonsBillets(aPayer) {
    if (!(aPayer > 0)) return [];
    const choisir = (montant) => {
      recu = montant;
      if (refs.entreeRecu) refs.entreeRecu.value = montantSaisie(montant);
      notifier();
    };
    return [
      h('button', {
        type: 'button', class: 'g-billet', disabled: verrouille, dataset: { cle: 'billet-exact' }, onClick: () => choisir(aPayerSimple()),
      }, 'Montant exact'),
      billetsProposes(aPayer).map((b, i) => h('button', {
        type: 'button', class: 'g-billet', disabled: verrouille, dataset: { cle: `billet-${i}` }, onClick: () => choisir(b),
      }, prix(b).replace(/,00\s?\$/, ' $'))),
    ];
  }

  /** Total ou montant changé : seuls l'indication et les billets proposés bougent. */
  function majBillets() {
    if (!refs.billets) return;
    const aPayer = aPayerSimple();
    refs.entreeRecu.placeholder = montantSaisie(aPayer);
    const actif = refs.billets.contains(document.activeElement) ? document.activeElement.dataset.cle : null;
    remplacer(refs.billets, boutonsBillets(aPayer));
    if (actif) refs.billets.querySelector(`[data-cle="${actif}"]`)?.focus();
  }

  function dessinerSimple() {
    refs = {};
    const boutonsModes = h('div', {
      class: 'g-modes', role: 'radiogroup', 'aria-label': 'Mode de paiement', onKeydown: surToucheMode,
    },
    MODES.map((m) => h('button', {
      type: 'button',
      role: 'radio',
      'aria-checked': m === mode ? 'true' : 'false',
      tabindex: m === mode ? '0' : '-1',
      class: ['g-mode', m === mode && 'est-choisi'],
      disabled: verrouille,
      dataset: { cle: `mode-${m}` },
      onClick: () => choisirMode(m),
    }, icone(ICONES[m], { taille: 20 }), h('span', {}, MODE_PAIEMENT[m]))));

    const blocs = [boutonsModes];

    if (partiel) {
      const groupe = entreeMontant({
        etiquette: 'Montant encaissé maintenant',
        valeur: montantSimple ?? total,
        cle: 'montant',
        surSaisie: (v) => {
          montantSimple = v === null ? 0 : v;
          majBillets();
          notifier();
        },
      });
      refs.entreeMontant = groupe.querySelector('input');
      refs.entreeMontant.id = `${id}-montant`;
      refs.entreeMontant.disabled = verrouille;
      blocs.push(h('div', { class: 'g-champ' },
        h('label', { class: 'g-champ-libelle', for: `${id}-montant` }, 'Montant encaissé maintenant'),
        groupe));
    }

    if (mode === 'comptant') {
      const aPayer = aPayerSimple();
      const groupe = entreeMontant({
        etiquette: 'Montant reçu du client',
        valeur: recu,
        placeholder: montantSaisie(aPayer),
        cle: 'recu',
        surSaisie: (v) => {
          recu = v;
          notifier();
        },
      });
      refs.entreeRecu = groupe.querySelector('input');
      refs.entreeRecu.id = `${id}-recu`;
      refs.entreeRecu.disabled = verrouille;
      refs.billets = h('div', { class: 'g-billets' }, boutonsBillets(aPayer));
      blocs.push(h('div', { class: 'g-champ' },
        h('label', { class: 'g-champ-libelle', for: `${id}-recu` }, 'Reçu du client', h('span', { class: 'g-facultatif' }, ' (pour calculer la monnaie)')),
        groupe,
        refs.billets));
    }

    blocs.push(h('button', {
      type: 'button',
      class: 'g-lien-bouton g-paiement-bascule',
      disabled: verrouille,
      dataset: { cle: 'bascule' },
      onClick: () => {
        mixte = true;
        const base = partiel ? (montantSimple ?? total) : total;
        lignes = [{ mode, montant: base, recu: null }, { mode: mode === 'carte' ? 'comptant' : 'carte', montant: null, recu: null }];
        dessiner();
        notifier();
      },
    }, 'Payer avec plusieurs modes'));
    return blocs;
  }

  function dessinerMixte() {
    refs = {};
    const rangees = lignes.map((ligne, index) => {
      const select = h('select', {
        class: 'g-entree',
        'aria-label': `Mode ${index + 1}`,
        disabled: verrouille,
        dataset: { cle: `ligne-${index}-mode` },
        onChange: () => {
          ligne.mode = select.value;
          if (ligne.mode !== 'comptant') ligne.recu = null;
          dessiner();
          notifier();
        },
      }, MODES.map((m) => h('option', { value: m }, MODE_PAIEMENT[m])));
      select.value = ligne.mode;
      const montant = entreeMontant({
        etiquette: `Montant ${index + 1}`, valeur: ligne.montant, cle: `ligne-${index}-montant`, surSaisie: (v) => { ligne.montant = v; notifier(); },
      });
      montant.querySelector('input').disabled = verrouille;
      const recuChamp = ligne.mode === 'comptant'
        ? entreeMontant({
          etiquette: `Reçu en comptant ${index + 1}`, valeur: ligne.recu, placeholder: 'reçu', cle: `ligne-${index}-recu`, surSaisie: (v) => { ligne.recu = v; notifier(); },
        })
        : null;
      if (recuChamp) recuChamp.querySelector('input').disabled = verrouille;
      return h('div', { class: 'g-paiement-ligne' },
        select,
        montant,
        recuChamp ?? h('span'),
        h('button', {
          type: 'button',
          class: 'g-btn g-btn-fantome g-btn-icone g-btn-petit',
          'aria-label': 'Retirer ce mode',
          disabled: verrouille || lignes.length <= 1,
          onClick: () => {
            lignes.splice(index, 1);
            dessiner();
            notifier();
          },
        }, icone('corbeille', { taille: 16 })));
    });
    return [
      h('div', { class: 'g-paiement-lignes' },
        h('div', { class: 'g-paiement-ligne g-paiement-entete', 'aria-hidden': 'true' }, h('span', {}, 'Mode'), h('span', {}, 'Montant'), h('span', {}, 'Reçu (comptant)'), h('span')),
        rangees),
      h('div', { class: 'g-paiement-liens' },
        h('button', {
          type: 'button',
          class: 'g-lien-bouton',
          disabled: verrouille,
          onClick: () => {
            const { reste } = lire();
            lignes.push({ mode: 'comptant', montant: reste || null, recu: null });
            dessiner();
            notifier();
          },
        }, 'Ajouter un mode'),
        h('button', {
          type: 'button',
          class: 'g-lien-bouton',
          disabled: verrouille,
          onClick: () => {
            mixte = false;
            mode = lignes[0]?.mode || 'comptant';
            recu = null;
            dessiner();
            notifier();
          },
        }, 'Revenir à un seul mode')),
    ];
  }

  /** Redessine en rendant le focus (et le curseur) à l'élément de même clé. */
  function dessiner() {
    const actif = element.contains(document.activeElement) ? document.activeElement : null;
    const cle = actif?.dataset?.cle;
    let selection = null;
    try {
      if (cle && typeof actif.selectionStart === 'number') selection = [actif.selectionStart, actif.selectionEnd];
    } catch {
      selection = null;
    }
    remplacer(element, mixte ? dessinerMixte() : dessinerSimple(), zoneResume);
    dessinerResume();
    if (!cle) return;
    const remplacant = element.querySelector(`[data-cle="${cle}"]`);
    if (!remplacant || remplacant.disabled) return;
    remplacant.focus({ preventScroll: true });
    if (selection) {
      try {
        remplacant.setSelectionRange(...selection);
      } catch {
        // Champ sans curseur (select) : rien à rendre.
      }
    }
  }

  dessiner();

  return {
    element,
    lire,
    /** Ne touche à rien si le total ne change pas ; sinon, met à jour sans recréer les champs. */
    definirTotal(nouveau) {
      if (nouveau === total) return;
      total = nouveau;
      if (partiel) {
        montantSimple = null;
        if (refs.entreeMontant) refs.entreeMontant.value = montantSaisie(total);
      }
      majBillets();
      notifier();
    },
    reinitialiser(nouveauTotal = 0) {
      total = nouveauTotal;
      mixte = false;
      mode = 'comptant';
      montantSimple = null;
      recu = null;
      lignes = [];
      dessiner();
    },
    verrouiller(fige) {
      verrouille = fige;
      dessiner();
    },
  };
}
