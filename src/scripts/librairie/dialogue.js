// Fenêtre de confirmation (élément <dialog> natif : focus gardé dans la
// fenêtre, Échap pour annuler).

import { h } from './commun/dom.js';

/**
 * Pose une question et attend la réponse.
 * @returns {Promise<boolean>} true si la personne confirme
 */
export function confirmer({ titre, texte, oui = 'Confirmer', non = 'Annuler', danger = false }) {
  return new Promise((resoudre) => {
    const idTitre = `lib-dialogue-${Date.now()}`;
    const boutonNon = h('button', { type: 'button', class: 'btn btn-ghost', text: non });
    const boutonOui = h('button', { type: 'button', class: ['btn', danger ? 'lib-btn-danger' : 'btn-primary'], text: oui });
    const dialogue = h('dialog', { class: 'lib-dialogue', 'aria-labelledby': idTitre },
      h('h2', { id: idTitre, class: 'lib-dialogue-titre', text: titre }),
      texte ? h('p', { class: 'lib-dialogue-texte', text: texte }) : null,
      h('div', { class: 'lib-dialogue-boutons' }, boutonNon, boutonOui));

    let reponse = false;
    boutonNon.addEventListener('click', () => dialogue.close());
    boutonOui.addEventListener('click', () => {
      reponse = true;
      dialogue.close();
    });
    dialogue.addEventListener('close', () => {
      dialogue.remove();
      resoudre(reponse);
    });

    document.body.append(dialogue);
    if (typeof dialogue.showModal === 'function') {
      dialogue.showModal();
      boutonNon.focus();
    } else {
      // Très vieux navigateur : la question native fait l'affaire.
      dialogue.remove();
      resoudre(window.confirm(`${titre}\n\n${texte || ''}`));
    }
  });
}
