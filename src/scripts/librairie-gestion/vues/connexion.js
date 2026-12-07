// Écrans d'accès : connexion en deux étapes (mot de passe puis code reçu par
// courriel), mot de passe oublié, lien d'invitation ou de réinitialisation.

import { h, remplacer } from '../../librairie/commun/dom.js';
import { icone } from '../../librairie/commun/icones.js';
import { definirJetonCsrf } from '../../librairie/commun/http.js';
import { poster, ErreurApi } from '../api.js';
import { messageAttente } from '../calculs.js';
import { bouton, pendant, bandeau } from '../ui/elements.js';
import {
  champ, caseACocher, zoneMessage, effacerErreurs, messageFormulaire, afficherErreurs, erreurChamp,
} from '../ui/champs.js';

const PHRASE = "L'espace de l'équipe pour préparer les commandes, tenir la caisse du dimanche et suivre les livres.";

/** Cadre commun : panneau teal avec le logo, carte blanche à droite. */
function cadre(racine, ...contenu) {
  remplacer(racine, h('div', { class: 'g-auth' },
    h('div', { class: 'g-auth-panneau' },
      h('div', { class: 'g-auth-marque' },
        h('span', { class: 'g-marque-logo g-auth-logo' }, h('img', { src: '/img/logo/cropped-Sans-titre-3-1-300x300.png', alt: '', width: 64, height: 64 })),
        h('p', { class: 'g-auth-surtitre' }, "Église Vases d'Honneur Chicoutimi"),
        h('p', { class: 'g-auth-nom' }, 'Gestion de la librairie'),
        h('p', { class: 'g-auth-phrase' }, PHRASE))),
    h('main', { class: 'g-auth-zone' }, h('div', { class: 'g-auth-carte' }, contenu))));
  racine.querySelector('input:not([type=hidden])')?.focus();
}

/** Bouton pour afficher ou masquer un mot de passe. */
function revelateur(entree) {
  const b = h('button', {
    type: 'button',
    class: 'g-btn g-btn-fantome g-btn-icone g-revelateur',
    'aria-label': 'Afficher le mot de passe',
    'aria-pressed': 'false',
    onClick: () => {
      const visible = entree.type === 'text';
      entree.type = visible ? 'password' : 'text';
      b.setAttribute('aria-pressed', String(!visible));
      b.setAttribute('aria-label', visible ? 'Afficher le mot de passe' : 'Masquer le mot de passe');
    },
  }, icone('oeil', { taille: 18 }));
  return b;
}

export function champMotDePasse(options) {
  const bloc = champ({ type: 'password', ...options });
  const entree = bloc.querySelector('input');
  const enveloppe = h('div', { class: 'g-secret' });
  entree.replaceWith(enveloppe);
  enveloppe.append(entree, revelateur(entree));
  return bloc;
}

/* ---------- Connexion ---------- */

/**
 * montrerConnexion(racine, { surConnecte(utilisateur, csrf), message })
 */
export function montrerConnexion(racine, { surConnecte, message } = {}) {
  let courrielSaisi = '';

  function etapeMotDePasse(texteInfo) {
    const boutonOk = bouton('Continuer', { type: 'primaire', soumettre: true, bloc: true });
    const formulaire = h('form', { class: 'g-form', novalidate: true },
      zoneMessage(),
      champ({
        libelle: 'Adresse courriel', nom: 'courriel', type: 'email', requis: true, autocomplete: 'username', inputmode: 'email', valeur: courrielSaisi,
      }),
      champMotDePasse({ libelle: 'Mot de passe', nom: 'mot_de_passe', requis: true, autocomplete: 'current-password' }),
      boutonOk,
      h('p', { class: 'g-auth-lien' }, h('a', { href: '#/oubli' }, 'Mot de passe oublié ?')));

    cadre(racine,
      h('h1', { class: 'g-auth-titre' }, 'Se connecter'),
      h('p', { class: 'g-auth-texte' }, 'Entrez votre adresse et votre mot de passe. Un code vous sera ensuite envoyé par courriel.'),
      texteInfo ? bandeau(texteInfo, { type: 'info' }) : null,
      formulaire);

    formulaire.addEventListener('submit', async (evenement) => {
      evenement.preventDefault();
      effacerErreurs(formulaire);
      const courriel = formulaire.elements.courriel.value.trim();
      const motDePasse = formulaire.elements.mot_de_passe.value;
      courrielSaisi = courriel;
      if (!courriel) erreurChamp(formulaire, 'courriel', 'Entrez votre adresse courriel.');
      if (!motDePasse) erreurChamp(formulaire, 'mot_de_passe', 'Entrez votre mot de passe.');
      if (!courriel || !motDePasse) return;

      await pendant(boutonOk, async () => {
        try {
          const reponse = await poster('auth/connexion', { courriel, mot_de_passe: motDePasse });
          if (reponse.utilisateur) {
            surConnecte(reponse.utilisateur, reponse.csrf);
          } else {
            // La pré-session a son propre jeton : auth/code et le renvoi du code l'exigent.
            definirJetonCsrf(reponse.csrf || '');
            etapeCode(reponse.courriel_masque);
          }
        } catch (erreur) {
          signaler(formulaire, erreur);
          formulaire.elements.mot_de_passe.value = '';
          formulaire.elements.mot_de_passe.focus();
        }
      });
    });
  }

  function etapeCode(courrielMasque) {
    let dernierEnvoi = Date.now();
    let minuterie = 0;
    const boutonOk = bouton('Se connecter', { type: 'primaire', soumettre: true, bloc: true });
    const boutonRenvoyer = h('button', { type: 'button', class: 'g-lien-bouton', disabled: true }, 'Renvoyer le code');
    const champCode = champ({
      libelle: 'Code à 6 chiffres',
      nom: 'code',
      requis: true,
      autocomplete: 'one-time-code',
      inputmode: 'numeric',
      longueurMax: 6,
      classe: 'g-champ-code',
      attrs: { pattern: '[0-9]{6}', spellcheck: 'false' },
    });
    const formulaire = h('form', { class: 'g-form', novalidate: true },
      zoneMessage(),
      champCode,
      caseACocher({
        libelle: 'Se souvenir de cet appareil pendant 30 jours',
        nom: 'se_souvenir',
        aide: "Plus besoin de code sur cet appareil. À cocher seulement sur un appareil de l'église ou personnel, jamais sur un ordinateur partagé.",
      }),
      boutonOk,
      h('p', { class: 'g-auth-lien g-auth-liens' },
        boutonRenvoyer,
        h('button', { type: 'button', class: 'g-lien-bouton', onClick: () => recommencer() }, "Changer d'adresse")));

    cadre(racine,
      h('h1', { class: 'g-auth-titre' }, 'Vérifier que c\'est bien vous'),
      h('p', { class: 'g-auth-texte' },
        'Un code vient d\'être envoyé à ', h('strong', {}, courrielMasque || 'votre adresse'), '. Il reste valable 10 minutes.'),
      formulaire);

    const entree = formulaire.elements.code;

    /** Retour au mot de passe : la pré-session et son jeton ne servent plus. */
    function recommencer(texteInfo) {
      clearInterval(minuterie);
      definirJetonCsrf('');
      etapeMotDePasse(texteInfo);
    }

    /** Délai dépassé (401) ou connexion recommencée dans un autre onglet (403 csrf). */
    function preSessionPerdue(erreur) {
      if (!(erreur instanceof ErreurApi)) return false;
      if (erreur.statut === 401) {
        recommencer('Le délai de 10 minutes est dépassé. Entrez de nouveau votre mot de passe.');
        return true;
      }
      if (erreur.statut === 403 && erreur.code === 'csrf') {
        recommencer('Cette connexion a été recommencée ailleurs, dans un autre onglet par exemple. Entrez de nouveau votre mot de passe.');
        return true;
      }
      return false;
    }

    const majRenvoi = () => {
      const reste = Math.max(0, 60 - Math.floor((Date.now() - dernierEnvoi) / 1000));
      boutonRenvoyer.disabled = reste > 0;
      boutonRenvoyer.textContent = reste > 0 ? `Renvoyer le code (dans ${reste} s)` : 'Renvoyer le code';
      if (!racine.contains(boutonRenvoyer)) clearInterval(minuterie);
    };
    majRenvoi();
    minuterie = setInterval(majRenvoi, 1000);

    boutonRenvoyer.addEventListener('click', async () => {
      effacerErreurs(formulaire);
      try {
        await poster('auth/code/renvoyer', {});
        dernierEnvoi = Date.now();
        majRenvoi();
        messageFormulaire(formulaire, 'Un nouveau code vient de partir. Le précédent ne fonctionne plus.', 'info');
      } catch (erreur) {
        if (preSessionPerdue(erreur)) return;
        signaler(formulaire, erreur);
      }
    });

    // Le code se valide tout seul quand les 6 chiffres sont là (saisie ou collage).
    let dernierEssai = '';
    entree.addEventListener('input', () => {
      entree.value = entree.value.replace(/\D/g, '').slice(0, 6);
      if (entree.value.length === 6 && entree.value !== dernierEssai) formulaire.requestSubmit();
    });

    formulaire.addEventListener('submit', async (evenement) => {
      evenement.preventDefault();
      effacerErreurs(formulaire);
      const code = entree.value.trim();
      if (!/^\d{6}$/.test(code)) {
        erreurChamp(formulaire, 'code', 'Le code compte 6 chiffres.');
        entree.focus();
        return;
      }
      dernierEssai = code;
      await pendant(boutonOk, async () => {
        try {
          const reponse = await poster('auth/code', { code, se_souvenir: formulaire.elements.se_souvenir.checked });
          clearInterval(minuterie);
          surConnecte(reponse.utilisateur, reponse.csrf);
        } catch (erreur) {
          if (preSessionPerdue(erreur)) return;
          signaler(formulaire, erreur);
          entree.select();
        }
      });
    });
  }

  etapeMotDePasse(message);
}

function signaler(formulaire, erreur) {
  // Le serveur ne dit pas lequel du courriel ou du mot de passe est faux (il ne
  // le doit pas) : quand le détail répète le message, une seule phrase en bandeau,
  // sans désigner de champ (E10).
  const repete = erreur instanceof ErreurApi && erreur.erreurs
    && Object.values(erreur.erreurs).every((texte) => texte === erreur.message);
  if (erreur instanceof ErreurApi && erreur.statut === 422 && erreur.erreurs && !repete) {
    afficherErreurs(formulaire, erreur.erreurs, erreur.message);
  } else if (erreur instanceof ErreurApi && (erreur.statut === 429 || erreur.statut === 503)) {
    // Trop de connexions en même temps, ou service momentanément indisponible :
    // rien n'est perdu, le message du serveur dit combien de temps patienter.
    messageFormulaire(formulaire, messageAttente(erreur.message, erreur.reessayerDans), 'attention');
  } else {
    messageFormulaire(formulaire, erreur instanceof ErreurApi ? erreur.message : 'Une erreur est survenue. Réessayez.');
  }
}

/* ---------- Mot de passe oublié ---------- */

export function montrerOubli(racine) {
  const boutonOk = bouton('Recevoir un lien', { type: 'primaire', soumettre: true, bloc: true });
  const formulaire = h('form', { class: 'g-form', novalidate: true },
    zoneMessage(),
    champ({ libelle: 'Adresse courriel', nom: 'courriel', type: 'email', requis: true, autocomplete: 'username', inputmode: 'email' }),
    boutonOk,
    h('p', { class: 'g-auth-lien' }, h('a', { href: '#/' }, 'Retour à la connexion')));

  cadre(racine,
    h('h1', { class: 'g-auth-titre' }, 'Mot de passe oublié'),
    h('p', { class: 'g-auth-texte' }, 'Entrez l\'adresse de votre compte. Vous recevrez un lien pour choisir un nouveau mot de passe.'),
    formulaire);

  formulaire.addEventListener('submit', async (evenement) => {
    evenement.preventDefault();
    effacerErreurs(formulaire);
    const courriel = formulaire.elements.courriel.value.trim();
    if (!courriel) {
      erreurChamp(formulaire, 'courriel', 'Entrez votre adresse courriel.');
      return;
    }
    await pendant(boutonOk, async () => {
      try {
        await poster('auth/oubli', { courriel });
        cadre(racine,
          h('h1', { class: 'g-auth-titre' }, 'Vérifiez vos courriels'),
          h('p', { class: 'g-auth-texte' }, 'Si un compte existe pour cette adresse, un lien vient d\'y être envoyé. Il reste valable 48 heures et ne sert qu\'une fois.'),
          h('p', { class: 'g-auth-texte g-secondaire' }, 'Rien reçu après quelques minutes ? Regardez dans les indésirables, ou demandez à un administrateur de vous renvoyer un lien.'),
          h('p', { class: 'g-auth-lien' }, h('a', { href: '#/' }, 'Retour à la connexion')));
      } catch (erreur) {
        signaler(formulaire, erreur);
      }
    });
  });
}

/* ---------- Lien d'invitation ou de réinitialisation ---------- */

export async function montrerJeton(racine, jeton) {
  // Le jeton ne reste pas affiché dans la barre d'adresse.
  window.history.replaceState(null, '', '#/nouveau-mot-de-passe');

  cadre(racine, h('h1', { class: 'g-auth-titre' }, 'Un instant'), h('p', { class: 'g-auth-texte' }, 'Vérification du lien en cours.'));

  let infos;
  try {
    infos = await poster('auth/jeton', { jeton });
  } catch (erreur) {
    const perime = erreur instanceof ErreurApi && erreur.statut === 404;
    cadre(racine,
      h('h1', { class: 'g-auth-titre' }, perime ? 'Ce lien ne fonctionne plus' : 'Vérification impossible'),
      h('p', { class: 'g-auth-texte' }, perime
        ? 'Il a peut-être déjà servi, ou les 48 heures sont passées. Demandez un nouveau lien : c\'est rapide.'
        : (erreur.message || 'Réessayez dans un instant.')),
      h('p', { class: 'g-auth-lien g-auth-liens' }, h('a', { href: '#/oubli' }, 'Recevoir un nouveau lien'), h('a', { href: '#/' }, 'Retour à la connexion')));
    return;
  }

  const invitation = infos.type === 'invitation';
  const boutonOk = bouton(invitation ? 'Activer mon compte' : 'Enregistrer le mot de passe', { type: 'primaire', soumettre: true, bloc: true });
  const formulaire = h('form', { class: 'g-form', novalidate: true },
    zoneMessage(),
    champMotDePasse({
      libelle: 'Nouveau mot de passe',
      nom: 'mot_de_passe',
      requis: true,
      autocomplete: 'new-password',
      aide: 'Au moins 10 caractères. Une courte phrase de quelques mots se retient bien et se devine mal.',
    }),
    champMotDePasse({ libelle: 'Le même, une seconde fois', nom: 'confirmation', requis: true, autocomplete: 'new-password' }),
    boutonOk);

  cadre(racine,
    h('h1', { class: 'g-auth-titre' }, invitation ? 'Bienvenue dans l\'équipe' : 'Choisir un nouveau mot de passe'),
    h('p', { class: 'g-auth-texte' },
      invitation ? `${infos.nom ? `Bonjour ${infos.nom}, choisissez` : 'Choisissez'} votre mot de passe pour activer votre compte ` : 'Compte ',
      h('strong', {}, infos.courriel_masque || ''),
      '.'),
    formulaire);

  formulaire.addEventListener('submit', async (evenement) => {
    evenement.preventDefault();
    effacerErreurs(formulaire);
    const motDePasse = formulaire.elements.mot_de_passe.value;
    const confirmation = formulaire.elements.confirmation.value;
    if (motDePasse.length < 10) {
      erreurChamp(formulaire, 'mot_de_passe', 'Il faut au moins 10 caractères.');
      formulaire.elements.mot_de_passe.focus();
      return;
    }
    if (motDePasse.length > 200) {
      erreurChamp(formulaire, 'mot_de_passe', 'Il faut au plus 200 caractères.');
      return;
    }
    if (motDePasse !== confirmation) {
      erreurChamp(formulaire, 'confirmation', 'Les deux saisies ne sont pas identiques.');
      formulaire.elements.confirmation.focus();
      return;
    }
    await pendant(boutonOk, async () => {
      try {
        await poster('auth/nouveau-mot-de-passe', { jeton, mot_de_passe: motDePasse });
        cadre(racine,
          h('h1', { class: 'g-auth-titre' }, 'C\'est fait'),
          h('p', { class: 'g-auth-texte' }, invitation
            ? 'Votre compte est actif. Connectez-vous avec votre adresse et ce mot de passe.'
            : 'Votre nouveau mot de passe est enregistré. Par sécurité, vos autres sessions ont été fermées.'),
          h('a', { class: 'g-btn g-btn-primaire g-btn-bloc', href: '#/' }, 'Se connecter'));
      } catch (erreur) {
        signaler(formulaire, erreur);
      }
    });
  });
}
