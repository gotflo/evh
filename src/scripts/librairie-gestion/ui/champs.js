// Champs de formulaire (texte, montant, date, liste, case, interrupteur),
// lecture des valeurs et affichage des erreurs renvoyées par le serveur (422).

import { h, vider } from '../../librairie/commun/dom.js';
import { icone } from '../../librairie/commun/icones.js';
import { montantSaisie, lireMontant } from '../../librairie/commun/format.js';
import { brancherTelephone } from '../../librairie/commun/telephone.js';

let compteurId = 0;
const nouvelId = (prefixe = 'g-champ') => `${prefixe}-${++compteurId}`;

/**
 * Champ complet : libellé, contrôle, aide et zone d'erreur.
 * type : text, email, tel, number, date, password, textarea, select, montant.
 */
export function champ({
  libelle, nom, type = 'text', valeur, requis = false, aide, attrs = {}, options = [], rangees = 4,
  placeholder, suffixe, classe = '', autocomplete, inputmode, desactive = false, min, max, pas, longueurMax,
} = {}) {
  const id = nouvelId();
  const idAide = aide ? `${id}-aide` : null;
  const idErreur = `${id}-erreur`;
  const decrit = [idAide, idErreur].filter(Boolean).join(' ');
  let controle;

  if (type === 'textarea') {
    controle = h('textarea', {
      id, name: nom, rows: rangees, required: requis, placeholder, maxlength: longueurMax, disabled: desactive, 'aria-describedby': decrit, class: 'g-entree', ...attrs,
    });
    controle.value = valeur ?? '';
  } else if (type === 'select') {
    controle = h('select', { id, name: nom, required: requis, disabled: desactive, 'aria-describedby': decrit, class: 'g-entree', ...attrs },
      options.map((o) => h('option', { value: o.valeur ?? '', disabled: o.desactive }, o.texte)));
    controle.value = valeur === null || valeur === undefined ? '' : String(valeur);
  } else if (type === 'montant') {
    controle = h('input', {
      id,
      name: nom,
      type: 'text',
      inputmode: 'decimal',
      autocomplete: 'off',
      required: requis,
      disabled: desactive,
      placeholder: placeholder ?? '0,00',
      'aria-describedby': decrit,
      class: 'g-entree g-entree-montant',
      'data-montant': 'oui',
      ...attrs,
    });
    controle.value = Number.isFinite(valeur) ? montantSaisie(valeur) : '';
    suffixe = suffixe ?? '$';
  } else {
    controle = h('input', {
      id,
      name: nom,
      type,
      required: requis,
      disabled: desactive,
      placeholder,
      autocomplete,
      inputmode,
      min,
      max,
      step: pas,
      maxlength: longueurMax,
      'aria-describedby': decrit,
      class: 'g-entree',
      'data-entier': type === 'number' && !pas ? 'oui' : null,
      ...attrs,
    });
    controle.value = valeur === null || valeur === undefined ? '' : String(valeur);
    // Téléphone : chiffres seulement, mis en forme pendant la frappe.
    if (type === 'tel') brancherTelephone(controle);
  }

  return h('div', { class: ['g-champ', classe] },
    libelle ? h('label', { class: 'g-champ-libelle', for: id }, libelle, requis ? null : h('span', { class: 'g-facultatif' }, ' (facultatif)')) : null,
    suffixe ? h('div', { class: 'g-entree-groupe' }, controle, h('span', { class: 'g-entree-suffixe', 'aria-hidden': 'true' }, suffixe)) : controle,
    aide ? h('p', { class: 'g-champ-aide', id: idAide }, aide) : null,
    h('p', { class: 'g-champ-erreur', id: idErreur, 'aria-live': 'polite' }));
}

/** Case à cocher avec son texte à droite (et une aide en dessous). */
export function caseACocher({ libelle, nom, coche = false, aide, desactive = false, attrs = {} } = {}) {
  const id = nouvelId('g-case');
  const entree = h('input', { id, type: 'checkbox', name: nom, checked: coche, disabled: desactive, ...attrs });
  return h('div', { class: 'g-champ g-champ-case' },
    h('label', { class: 'g-case', for: id }, entree, h('span', { class: 'g-case-marque', 'aria-hidden': 'true' }, icone('coche', { taille: 14 })), h('span', { class: 'g-case-texte' }, libelle)),
    aide ? h('p', { class: 'g-champ-aide' }, aide) : null,
    h('p', { class: 'g-champ-erreur', 'aria-live': 'polite' }));
}

/** Interrupteur (case à cocher présentée comme un bouton glissant). */
export function interrupteur({ libelle, nom, coche = false, aide, desactive = false, attrs = {} } = {}) {
  const id = nouvelId('g-inter');
  const entree = h('input', { id, type: 'checkbox', role: 'switch', name: nom, checked: coche, disabled: desactive, ...attrs });
  return h('div', { class: 'g-champ g-champ-inter' },
    h('label', { class: 'g-inter', for: id }, h('span', { class: 'g-inter-textes' }, h('span', { class: 'g-inter-libelle' }, libelle), aide ? h('span', { class: 'g-champ-aide' }, aide) : null), entree, h('span', { class: 'g-inter-glissiere', 'aria-hidden': 'true' })),
    h('p', { class: 'g-champ-erreur', 'aria-live': 'polite' }));
}

/** Choix exclusif présenté en boutons côte à côte (segments). */
export function segments({
  libelle, nom, options, valeur, surChange, desactive = false,
} = {}) {
  const id = nouvelId('g-seg');
  return h('fieldset', { class: 'g-champ g-segments-champ' },
    libelle ? h('legend', { class: 'g-champ-libelle' }, libelle) : null,
    h('div', { class: 'g-segments' },
      options.map((o, i) => {
        const idOption = `${id}-${i}`;
        return h('label', { class: 'g-segment', for: idOption },
          h('input', {
            type: 'radio', id: idOption, name: nom, value: o.valeur, checked: String(o.valeur) === String(valeur), disabled: desactive, onChange: () => surChange?.(o.valeur),
          }),
          h('span', {}, o.icone ? icone(o.icone, { taille: 16 }) : null, o.texte));
      })),
    h('p', { class: 'g-champ-erreur', 'aria-live': 'polite' }));
}

/** Rangée de champs côte à côte (passe en colonne sur petit écran). */
export function rangee(...champs) {
  return h('div', { class: 'g-rangee' }, champs);
}

/** Zone en tête de formulaire pour un message d'erreur général. */
export function zoneMessage() {
  return h('div', { class: 'g-form-message', 'aria-live': 'assertive' });
}

/* ---------- Lecture ---------- */

/** Montant (en cents) d'un champ, null si vide ou illisible. */
export function lireChampMontant(element) {
  if (!element || element.value.trim() === '') return null;
  return lireMontant(element.value);
}

/**
 * Valeurs d'un formulaire : chaînes nettoyées, cases en booléens, montants
 * en cents, nombres entiers en Number. Les champs vides deviennent null.
 */
export function valeurs(formulaire) {
  const resultat = {};
  for (const el of formulaire.elements) {
    if (!el.name || el.disabled && !el.dataset.lire) continue;
    if (el.type === 'checkbox') {
      resultat[el.name] = el.checked;
    } else if (el.type === 'radio') {
      if (el.checked) resultat[el.name] = el.value;
    } else if (el.type === 'file') {
      resultat[el.name] = el.files?.[0] ?? null;
    } else if (el.dataset.montant) {
      resultat[el.name] = lireChampMontant(el);
    } else if (el.dataset.entier) {
      const texte = el.value.trim();
      resultat[el.name] = texte === '' ? null : Number.parseInt(texte, 10);
    } else {
      const texte = el.value.trim();
      resultat[el.name] = texte === '' ? null : texte;
    }
  }
  return resultat;
}

/* ---------- Erreurs ---------- */

function trouverChamp(formulaire, cle) {
  const essais = [cle, cle.replace(/\./g, '_'), cle.split('.').pop()];
  for (const nom of essais) {
    const el = formulaire.querySelector(`[name="${CSS.escape(nom)}"]`);
    if (el) return el;
  }
  return null;
}

export function effacerErreurs(formulaire) {
  if (!formulaire) return;
  formulaire.querySelectorAll('.g-champ-erreur').forEach((p) => vider(p));
  formulaire.querySelectorAll('[aria-invalid="true"]').forEach((el) => el.removeAttribute('aria-invalid'));
  formulaire.querySelectorAll('.g-champ.a-erreur').forEach((el) => el.classList.remove('a-erreur'));
  const zone = formulaire.querySelector('.g-form-message');
  if (zone) vider(zone);
}

/** Message général en tête du formulaire. */
export function messageFormulaire(formulaire, texte, type = 'erreur') {
  const zone = formulaire?.querySelector('.g-form-message');
  if (!zone) return false;
  vider(zone);
  if (texte) {
    zone.append(h('div', { class: ['g-bandeau', `g-bandeau-${type}`], role: type === 'erreur' ? 'alert' : 'status' },
      icone(type === 'erreur' ? 'attention' : 'info', { taille: 18 }), h('div', { class: 'g-bandeau-texte' }, texte)));
  }
  return true;
}

/** Erreur sur un champ précis (validation locale ou serveur). */
export function erreurChamp(formulaire, nom, texte) {
  const el = trouverChamp(formulaire, nom);
  if (!el) return false;
  const bloc = el.closest('.g-champ');
  const zone = bloc?.querySelector('.g-champ-erreur');
  if (!zone) return false;
  zone.textContent = texte;
  bloc.classList.add('a-erreur');
  el.setAttribute('aria-invalid', 'true');
  return true;
}

/**
 * Affiche les erreurs d'un 422 ({ champ: message }) sous les champs, et les
 * erreurs sans champ correspondant dans la zone de message. Place le focus
 * sur le premier champ en erreur.
 */
export function afficherErreurs(formulaire, erreurs, message) {
  effacerErreurs(formulaire);
  const orphelines = [];
  let premier = null;
  for (const [cle, texte] of Object.entries(erreurs || {})) {
    if (erreurChamp(formulaire, cle, String(texte))) {
      premier = premier ?? trouverChamp(formulaire, cle);
    } else {
      orphelines.push(String(texte));
    }
  }
  const general = [message, ...orphelines].filter(Boolean);
  if (general.length) messageFormulaire(formulaire, [...new Set(general)].join(' '));
  premier?.focus();
}
