// Fil de messages entre une personne et la librairie, au sujet d'une commande.
// Les textes restent du texte brut : chaque message devient un nœud texte.
// Une mise à jour n'ajoute que les messages nouveaux (repérés par leur id) et
// annonce seulement ceux de la librairie : le fil n'est jamais relu en entier.

import { h, vider } from './commun/dom.js';
import { icone } from './commun/icones.js';
import { dateHeure, relatif } from './commun/format.js';
import { erreurChamp, occuper, messageFormulaire } from './formulaires.js';
import { annoncer } from './page-commune.js';

const MAX = 2000;
let compteur = 0;

/**
 * @param {object} options
 *   surEnvoyer(texte) : Promise, rejetée avec une ErreurApi en cas d'échec
 *   ferme             : true si la commande n'accepte plus de messages
 */
export function creerFil({ surEnvoyer }) {
  compteur += 1;
  const id = `lib-message-${compteur}`;
  const liste = h('ol', { class: 'lib-fil-liste', 'aria-label': 'Messages' });
  const champ = h('textarea', {
    id,
    name: 'texte',
    rows: 3,
    maxlength: MAX,
    required: true,
    'aria-describedby': `${id}-aide ${id}-erreur`,
  });
  const restant = h('span', { class: 'lib-fil-compte', text: `0 / ${MAX}` });
  const bouton = h('button', { type: 'submit', class: 'btn btn-primary lib-fil-envoyer' },
    icone('courriel', { taille: 18 }), h('span', { class: 'lib-bouton-texte', text: 'Envoyer' }));
  const general = h('p', { class: 'lib-message-form', role: 'alert', hidden: true });
  const formulaire = h('form', { class: 'lib-fil-form', novalidate: true },
    h('div', { class: 'lib-champ' },
      h('label', { for: id, text: 'Écrire à la librairie' }),
      champ,
      h('p', { class: 'lib-champ-aide', id: `${id}-aide` },
        h('span', { text: 'Une question, un changement ? L\'équipe vous répond ici et par courriel.' }),
        restant),
      h('p', { class: 'lib-champ-erreur', id: `${id}-erreur` })),
    general,
    h('div', { class: 'lib-fil-actions' }, bouton));

  const element = h('div', { class: 'lib-fil' }, liste, formulaire);
  let defilerApresEnvoi = false;
  // id du message => élément ; null tant que le fil n'a jamais été affiché.
  let affiches = null;

  champ.addEventListener('input', () => {
    restant.textContent = `${champ.value.length} / ${MAX}`;
    if (champ.getAttribute('aria-invalid')) erreurChamp(champ, '');
  });
  // Ctrl ou Cmd + Entrée envoie, comme dans la plupart des messageries.
  champ.addEventListener('keydown', (evenement) => {
    if (evenement.key === 'Enter' && (evenement.ctrlKey || evenement.metaKey)) {
      evenement.preventDefault();
      formulaire.requestSubmit();
    }
  });

  formulaire.addEventListener('submit', async (evenement) => {
    evenement.preventDefault();
    const texte = champ.value.trim();
    messageFormulaire(general, '');
    if (!texte) {
      erreurChamp(champ, 'Écrivez votre message avant de l\'envoyer.');
      champ.focus();
      return;
    }
    occuper(bouton, true, 'Envoi');
    try {
      defilerApresEnvoi = true;
      await surEnvoyer(texte);
      champ.value = '';
      restant.textContent = `0 / ${MAX}`;
    } catch (erreur) {
      const detail = erreur?.erreurs?.texte;
      if (detail) erreurChamp(champ, detail);
      else messageFormulaire(general, erreur?.message || 'Le message n\'est pas parti. Réessayez dans un instant.');
    } finally {
      defilerApresEnvoi = false;
      occuper(bouton, false);
    }
  });

  function message(m) {
    const equipe = m.auteur === 'equipe';
    return h('li', { class: ['lib-message', equipe ? 'lib-message--equipe' : 'lib-message--client'] },
      h('p', { class: 'lib-message-tete' },
        h('span', { class: 'lib-message-auteur', text: equipe ? (m.nom || 'La librairie') : 'Vous' }),
        h('time', { datetime: m.date, title: dateHeure(m.date), text: relatif(m.date) })),
      h('p', { class: 'lib-message-texte', text: m.texte }));
  }

  function afficher(messages = [], { ferme = false } = {}) {
    const premier = affiches === null;
    // Un autre fil (autre commande) : on repart de zéro.
    const ids = new Set(messages.map((m) => String(m.id)));
    if (premier || [...affiches.keys()].some((id) => !ids.has(id))) {
      affiches = new Map();
      vider(liste);
    }
    let nouveauxEquipe = 0;
    for (const m of messages) {
      const id = String(m.id);
      if (affiches.has(id)) continue;
      const item = message(m);
      affiches.set(id, item);
      liste.append(item);
      if (!premier && m.auteur === 'equipe') nouveauxEquipe += 1;
    }
    liste.querySelector('.lib-fil-vide')?.remove();
    if (!affiches.size) liste.append(h('li', { class: 'lib-fil-vide', text: 'Aucun message pour l\'instant.' }));
    // Les dates relatives (« il y a 5 minutes ») sont remises à l'heure.
    for (const temps of liste.querySelectorAll('time[datetime]')) temps.textContent = relatif(temps.getAttribute('datetime'));
    formulaire.hidden = ferme;
    if (nouveauxEquipe) annoncer(nouveauxEquipe > 1 ? 'Nouveaux messages de la librairie.' : 'Nouveau message de la librairie.');
    // Après un envoi seulement : une mise à jour en direct ne fait jamais bouger la page.
    if (defilerApresEnvoi) liste.lastElementChild?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  /** Oublie le fil affiché et le brouillon (changement de commande ou de compte). */
  function reinitialiser() {
    affiches = null;
    vider(liste);
    champ.value = '';
    restant.textContent = `0 / ${MAX}`;
    erreurChamp(champ, '');
    messageFormulaire(general, '');
  }

  return { element, afficher, reinitialiser };
}
