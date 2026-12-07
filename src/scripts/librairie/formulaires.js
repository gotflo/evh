// Aide aux formulaires de la librairie : vérifications (les mêmes que le
// serveur, pour répondre tout de suite), erreurs sous les champs, boutons occupés.

export const NOM_MAX = 60;

// Lettres de toutes les langues (accents compris), espaces, trait d'union,
// apostrophe droite et point : la règle du serveur pour les prénoms et noms.
const CARACTERES_NOM = /^[\p{L}\p{M} '.-]+$/u;
const UNE_LETTRE = /\p{L}/u;

/**
 * Prénom ou nom tel qu'il part au serveur : apostrophe courbe (ponctuation
 * automatique des téléphones) remplacée par l'apostrophe droite, espaces
 * superflus retirés.
 */
export function normaliserNom(valeur) {
  return String(valeur ?? '')
    .replace(/[\u2018\u2019\u02bc]/g, '\'')
    .replace(/\s+/g, ' ')
    .trim();
}

function regleNom(valeur, vide, trop) {
  const propre = normaliserNom(valeur);
  if (!propre) return vide;
  if ([...propre].length > NOM_MAX) return trop;
  if (!CARACTERES_NOM.test(propre) || !UNE_LETTRE.test(propre)) {
    return 'Utilisez seulement des lettres, des espaces, le trait d\'union, l\'apostrophe et le point.';
  }
  return '';
}

export const verifier = {
  prenom: (v) => regleNom(v, 'Indiquez votre prénom.', `Le prénom est trop long (${NOM_MAX} caractères au plus).`),
  nom: (v) => regleNom(v, 'Indiquez votre nom.', `Le nom est trop long (${NOM_MAX} caractères au plus).`),
  courriel(v) {
    const propre = v.trim();
    if (!propre) return 'Indiquez votre adresse courriel.';
    if (propre.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(propre)) {
      return 'Cette adresse courriel ne semble pas complète (exemple : marie@exemple.com).';
    }
    return '';
  },
  telephone(v) {
    const propre = v.trim();
    if (!propre) return 'Indiquez un numéro de téléphone.';
    const chiffres = propre.replace(/\D/g, '');
    if (!/^[0-9 +().-]{10,20}$/.test(propre) || chiffres.length < 10) {
      return 'Ce numéro ne semble pas complet (exemple : 418 555-0123).';
    }
    return '';
  },
  code: (v) => (/^\d{6}$/.test(v.replace(/\s/g, '')) ? '' : 'Le code compte 6 chiffres.'),
};

/** Affiche ou efface le message d'erreur d'un champ (attendu : #<id>-erreur). */
export function erreurChamp(champ, message) {
  if (!champ) return;
  const bloc = champ.closest('.lib-champ, .lib-choix-groupe');
  const zone = document.getElementById(`${champ.id || champ.dataset.erreur}-erreur`)
    || bloc?.querySelector('.lib-champ-erreur');
  bloc?.classList.toggle('est-erreur', Boolean(message));
  if (message) champ.setAttribute('aria-invalid', 'true');
  else champ.removeAttribute('aria-invalid');
  if (zone) zone.textContent = message || '';
}

/** Efface toutes les erreurs d'un formulaire. */
export function effacerErreurs(formulaire) {
  for (const champ of formulaire.querySelectorAll('[aria-invalid]')) erreurChamp(champ, '');
  for (const zone of formulaire.querySelectorAll('.lib-champ-erreur')) zone.textContent = '';
  for (const bloc of formulaire.querySelectorAll('.est-erreur')) bloc.classList.remove('est-erreur');
}

/**
 * Vérifie une liste de champs { champ, regle, normaliser? } et place le focus
 * sur le premier en erreur. normaliser(valeur) réécrit d'abord le champ (par
 * exemple normaliserNom). Renvoie true si tout est bon.
 */
export function verifierChamps(liste) {
  let premier = null;
  for (const { champ, regle, normaliser } of liste) {
    if (normaliser) {
      const propre = normaliser(champ.value);
      if (propre !== champ.value) champ.value = propre;
    }
    const message = regle(champ.value);
    erreurChamp(champ, message);
    if (message && !premier) premier = champ;
  }
  premier?.focus();
  return !premier;
}

/** Efface l'erreur d'un champ dès que la personne le corrige. */
export function effacerEnTapant(formulaire) {
  formulaire.addEventListener('input', (evenement) => {
    const champ = evenement.target;
    if (champ.getAttribute?.('aria-invalid') === 'true') erreurChamp(champ, '');
  });
}

/** Bouton occupé pendant un envoi (texte conservé, roue qui tourne). */
export function occuper(bouton, occupe, texteOccupe) {
  if (!bouton) return;
  const texte = bouton.querySelector('.lib-bouton-texte');
  if (occupe) {
    bouton.disabled = true;
    bouton.classList.add('est-occupe');
    bouton.setAttribute('aria-busy', 'true');
    if (texte && texteOccupe) {
      bouton.dataset.texte = texte.textContent;
      texte.textContent = texteOccupe;
    }
  } else {
    bouton.disabled = false;
    bouton.classList.remove('est-occupe');
    bouton.removeAttribute('aria-busy');
    if (texte && bouton.dataset.texte) {
      texte.textContent = bouton.dataset.texte;
      delete bouton.dataset.texte;
    }
  }
}

/** Message général d'un formulaire (au-dessus du bouton). */
export function messageFormulaire(zone, texte, type = 'erreur') {
  if (!zone) return;
  zone.textContent = texte || '';
  zone.hidden = !texte;
  zone.className = `lib-message-form lib-message-form--${type}`;
}
