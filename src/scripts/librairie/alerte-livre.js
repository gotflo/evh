// « Prévenez-moi » : inscription à la liste d'attente d'un livre épuisé ou à
// paraître. Un seul courriel part quand le livre redevient réservable.
// Double confirmation : sauf pour une personne connectée à « Mes commandes »
// avec la même adresse, l'alerte ne compte qu'après le lien reçu par courriel
// (traité par la vitrine, #alerte-confirmer=<jeton>).

import { h, remplacer } from './commun/dom.js';
import { envoyer } from './commun/http.js';
import { icone } from './commun/icones.js';
import { verifier, verifierChamps, erreurChamp, effacerEnTapant, occuper, messageFormulaire } from './formulaires.js';
import { lireCoordonnees } from './coordonnees.js';

function champ({ id, libelle, type = 'text', autocomplete, inputmode, aide, valeur = '', requis = false, max }) {
  const input = h('input', {
    id,
    name: id,
    type,
    autocomplete,
    inputmode,
    value: valeur,
    required: requis,
    maxlength: max,
    'aria-describedby': `${id}-erreur`,
  });
  return {
    input,
    element: h('div', { class: 'lib-champ' },
      h('label', { for: id }, libelle, requis ? null : h('span', { class: 'lib-facultatif', text: ' (facultatif)' })),
      aide ? h('p', { class: 'lib-champ-aide', text: aide }) : null,
      input,
      h('p', { class: 'lib-champ-erreur', id: `${id}-erreur` })),
  };
}

/**
 * @param {object} livre LivreFiche
 * @param {object} options  replie : n'affiche d'abord qu'un lien qui ouvre le formulaire
 */
export function formulaireAlerte(livre, { replie = false } = {}) {
  const memo = lireCoordonnees();
  const courriel = champ({
    id: 'lib-alerte-courriel',
    libelle: 'Adresse courriel',
    type: 'email',
    autocomplete: 'email',
    inputmode: 'email',
    valeur: memo?.courriel ?? '',
    requis: true,
    max: 254,
  });
  const piege = h('div', { class: 'lib-piege', 'aria-hidden': 'true' },
    h('label', { for: 'lib-alerte-site', text: 'Laissez ce champ vide' }),
    h('input', { id: 'lib-alerte-site', name: 'site_web', type: 'text', tabindex: '-1', autocomplete: 'off' }));
  const bouton = h('button', { type: 'submit', class: 'btn btn-ghost lib-btn-bloc' },
    icone('cloche', { taille: 18 }), h('span', { class: 'lib-bouton-texte', text: 'Me prévenir' }));
  const general = h('p', { class: 'lib-message-form', role: 'alert', hidden: true });

  const mention = h('p', { class: 'lib-confidentialite lib-confidentialite--alerte' },
    icone('cadenas', { taille: 16 }),
    h('span', {},
      'Votre adresse sert seulement à vous envoyer cet avis. Un premier courriel vous demande de confirmer, et vous pouvez vous désinscrire à tout moment. ',
      h('a', { href: '/confidentialite.html', text: 'Politique de confidentialité' }),
      '.'));

  const formulaire = h('form', { class: 'lib-alerte-form', novalidate: true },
    h('div', { class: 'lib-alerte-champs' }, courriel.element),
    piege, mention, general, bouton);

  const intro = livre.disponibilite === 'a_paraitre'
    ? 'Laissez votre adresse : nous vous écrirons une seule fois, à sa sortie.'
    : 'Laissez votre adresse : nous vous écrirons une seule fois, dès qu\'il pourra être réservé.';

  const bloc = h('section', { class: ['lib-alerte', replie && 'lib-alerte--repliee'], id: 'alerte', 'aria-labelledby': 'lib-alerte-titre' },
    h('h2', { class: 'lib-alerte-titre', id: 'lib-alerte-titre' }, icone('cloche', { taille: 20 }), 'Prévenez-moi quand il sera disponible'),
    h('p', { class: 'lib-alerte-intro', text: intro }),
    formulaire);

  effacerEnTapant(formulaire);
  formulaire.addEventListener('submit', async (evenement) => {
    evenement.preventDefault();
    messageFormulaire(general, '');
    if (!verifierChamps([{ champ: courriel.input, regle: verifier.courriel }])) return;
    const adresse = courriel.input.value.trim();
    occuper(bouton, true, 'Inscription');
    try {
      const reponse = await envoyer('public', 'alerte', {
        livre_id: livre.id,
        courriel: adresse,
        site_web: piege.querySelector('input').value,
      });
      // Le serveur répond la même chose que l'adresse soit nouvelle ou déjà
      // inscrite : on ne dit donc jamais « déjà inscrit ».
      if (reponse.confirmation === true) {
        remplacer(bloc,
          h('p', { class: 'lib-alerte-titre' }, icone('courriel', { taille: 20 }), 'Vérifiez vos courriels'),
          h('p', { class: 'lib-alerte-intro', text: `Un courriel vient de partir à ${adresse}. Cliquez sur le lien qu'il contient pour confirmer votre alerte. Le lien est valable 7 jours.` }),
          h('p', { class: 'lib-alerte-intro', text: 'Sans confirmation, nous ne vous écrirons pas. Pensez à regarder dans les courriels indésirables.' }));
      } else {
        remplacer(bloc,
          h('p', { class: 'lib-alerte-titre' }, icone('coche', { taille: 20 }), 'C\'est noté'),
          h('p', { class: 'lib-alerte-intro', text: `Nous vous écrirons à ${adresse} dès que « ${livre.titre} » sera disponible. Un lien dans ce courriel permet de vous désinscrire.` }));
      }
      bloc.setAttribute('tabindex', '-1');
      bloc.focus();
    } catch (erreur) {
      const erreurs = erreur?.erreurs ?? {};
      if (erreurs.courriel) erreurChamp(courriel.input, erreurs.courriel);
      else messageFormulaire(general, erreur.message);
      occuper(bouton, false);
    }
  });

  if (!replie) return bloc;

  // Version repliée (livre à paraître qu'on peut déjà réserver) : un simple lien d'abord.
  const ouvrir = h('button', { type: 'button', class: 'lib-lien-bouton' }, icone('cloche', { taille: 16 }), 'Me prévenir à sa sortie');
  bloc.hidden = true;
  ouvrir.addEventListener('click', () => {
    ouvrir.remove();
    bloc.hidden = false;
    courriel.input.focus();
  });
  return h('div', { class: 'lib-alerte-zone' }, ouvrir, bloc);
}
