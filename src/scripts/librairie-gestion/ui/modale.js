// Fenêtres modales (élément <dialog> : focus gardé à l'intérieur, Échap pour
// fermer, arrière-plan inerte), confirmation et formulaire en fenêtre.

import { h, remplacer } from '../../librairie/commun/dom.js';
import { icone } from '../../librairie/commun/icones.js';
import { bouton, pendant } from './elements.js';
import { zoneMessage, effacerErreurs } from './champs.js';
import { traiterErreur } from './erreurs.js';

let compteur = 0;

/**
 * ouvrirModale({ titre, sousTitre, corps, pied, taille: 'petite'|'moyenne'|'grande', surFermer })
 * fondFerme : fonction appelée quand on touche le fond ; false garde la
 * fenêtre ouverte (formulaire déjà rempli).
 * Renvoie { element, corps, pied, fermer, definirPied }.
 */
export function ouvrirModale({
  titre, sousTitre, corps = [], pied = [], taille = 'moyenne', surFermer, fermable = true, classe = '', fondFerme = () => true,
} = {}) {
  const idTitre = `g-modale-titre-${++compteur}`;
  const precedent = document.activeElement;
  const zoneCorps = h('div', { class: 'g-modale-corps' }, corps);
  const zonePied = h('div', { class: 'g-modale-pied' }, pied);
  let fermee = false;

  const dialogue = h('dialog', { class: ['g-modale', `g-modale-${taille}`, classe], 'aria-labelledby': idTitre },
    h('div', { class: 'g-modale-boite' },
      h('div', { class: 'g-modale-entete' },
        h('div', {},
          h('h2', { class: 'g-modale-titre', id: idTitre }, titre),
          sousTitre ? h('p', { class: 'g-modale-sous-titre' }, sousTitre) : null),
        fermable ? h('button', {
          type: 'button', class: 'g-btn g-btn-fantome g-btn-icone', 'aria-label': 'Fermer', onClick: () => fermer(),
        }, icone('fermer', { taille: 20 })) : null),
      zoneCorps,
      zonePied));

  function fermer(resultat) {
    if (fermee) return;
    fermee = true;
    dialogue.classList.add('est-sortant');
    const finir = () => {
      if (dialogue.open) dialogue.close();
      dialogue.remove();
      if (precedent && document.contains(precedent)) precedent.focus?.();
      surFermer?.(resultat);
    };
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) finir();
    else setTimeout(finir, 160);
  }

  dialogue.addEventListener('cancel', (evenement) => {
    evenement.preventDefault();
    if (fermable) fermer();
  });
  // Appui sur le voile (en dehors de la boîte) : fermeture, sauf si une saisie serait perdue.
  dialogue.addEventListener('mousedown', (evenement) => {
    if (evenement.target === dialogue && fermable && fondFerme()) fermer();
  });

  document.body.append(dialogue);
  dialogue.showModal();
  let cible = zoneCorps.querySelector('[autofocus], input:not([type=hidden]):not([disabled]), select, textarea');
  // Groupe de choix (segments) : le focus va au choix coché, comme au clavier.
  if (cible?.type === 'radio' && cible.name) {
    cible = zoneCorps.querySelector(`input[type=radio][name="${CSS.escape(cible.name)}"]:checked`) || cible;
  }
  if (cible) cible.focus();

  return {
    element: dialogue,
    corps: zoneCorps,
    pied: zonePied,
    fermer,
    definirPied: (...enfants) => remplacer(zonePied, ...enfants),
    definirCorps: (...enfants) => remplacer(zoneCorps, ...enfants),
  };
}

/** Demande une confirmation. Renvoie une promesse : true si la personne confirme. */
export function confirmer({ titre, message, ok = 'Confirmer', annuler = 'Annuler', danger = false, details } = {}) {
  return new Promise((resoudre) => {
    let choix = false;
    const modale = ouvrirModale({
      titre,
      taille: 'petite',
      corps: [
        message ? h('p', { class: 'g-modale-texte' }, message) : null,
        details ?? null,
      ],
      pied: [
        bouton(annuler, { type: 'fantome', onClick: () => modale.fermer() }),
        bouton(ok, {
          type: danger ? 'danger' : 'primaire',
          onClick: () => {
            choix = true;
            modale.fermer();
          },
        }),
      ],
      surFermer: () => resoudre(choix),
    });
    // Action dangereuse : le focus va sur « Annuler », pour qu'un appui sur Entrée ne détruise rien.
    (danger ? modale.pied.firstElementChild : modale.pied.lastElementChild)?.focus();
  });
}

/**
 * Formulaire dans une fenêtre. `soumettre(formulaire, modale)` peut lancer
 * une ErreurApi : les erreurs de champs s'affichent sous les champs.
 * Si `soumettre` renvoie autre chose que false, la fenêtre se ferme.
 */
export function modaleFormulaire({
  titre, sousTitre, champs = [], ok = 'Enregistrer', danger = false, taille = 'moyenne', soumettre, surFermer, contexte, pied: piedEnPlus = [],
} = {}) {
  const boutonOk = bouton(ok, { type: danger ? 'danger' : 'primaire', soumettre: true });
  const formulaire = h('form', { class: 'g-form', novalidate: true },
    zoneMessage(),
    champs);
  const idForm = `g-form-${++compteur}`;
  formulaire.id = idForm;
  boutonOk.setAttribute('form', idForm);

  // Dès qu'un champ est touché, un appui à côté de la fenêtre ne la ferme plus.
  let modifie = false;
  formulaire.addEventListener('input', () => { modifie = true; });
  formulaire.addEventListener('change', () => { modifie = true; });

  const modale = ouvrirModale({
    titre,
    sousTitre,
    taille,
    corps: [formulaire],
    pied: [...piedEnPlus, bouton('Annuler', { type: 'fantome', onClick: () => modale.fermer() }), boutonOk],
    surFermer,
    fondFerme: () => !modifie,
  });

  formulaire.addEventListener('submit', async (evenement) => {
    evenement.preventDefault();
    effacerErreurs(formulaire);
    await pendant(boutonOk, async () => {
      try {
        const resultat = await soumettre(formulaire, modale);
        if (resultat !== false) modale.fermer(resultat);
      } catch (erreur) {
        traiterErreur(erreur, { formulaire, ...contexte });
      }
    });
  });

  return { ...modale, formulaire, boutonOk };
}
