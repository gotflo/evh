// Équipe (administrateur) : inviter une personne, changer son rôle ou son
// nom, renvoyer une invitation, fermer ses sessions, désactiver un compte.
// Le serveur refuse de retirer le dernier administrateur actif.

import { h, remplacer } from '../../librairie/commun/dom.js';
import { relatif, dateHeure, date, pluriel } from '../../librairie/commun/format.js';
import { ROLE, libelle } from '../../librairie/commun/libelles.js';
import { obtenir, poster, ErreurApi } from '../api.js';
import { etat as etatGlobal } from '../etat.js';
import {
  entetePage, bouton, carte, chargement, vide, erreurChargement, pastille, avatar, menuPlus, aide, bandeau,
} from '../ui/elements.js';
import { champ, erreurChamp } from '../ui/champs.js';
import { modaleFormulaire, confirmer } from '../ui/modale.js';
import { succes, toast } from '../ui/toasts.js';
import { traiterErreur } from '../ui/erreurs.js';
import { tableau } from '../ui/tableau.js';
import { chargeurUnique, estAnnulation, cellule } from './partage.js';

const COURRIEL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const ROLES = [
  { valeur: 'vendeur', texte: 'Vendeur', description: 'Commandes, caisse et messages. Voit le catalogue et le stock sans les modifier. Rabais limité à la caisse.' },
  { valeur: 'gestionnaire', texte: 'Gestionnaire', description: 'Tout le travail de la librairie : commandes, caisse, catalogue, stock, clients. Voit la comptabilité sans saisir de dépenses.' },
  { valeur: 'comptable', texte: 'Comptable', description: 'Comptabilité complète : paiements, remboursements, dépenses et exports. Voit les commandes, le catalogue et les clients.' },
  { valeur: 'administrateur', texte: 'Administrateur', description: 'Tout, y compris les réglages, l\'équipe et le journal d\'activité. À réserver à une ou deux personnes.' },
];
const TEINTES_ROLE = {
  administrateur: 'violet', gestionnaire: 'teal', vendeur: 'bleu', comptable: 'or',
};

/**
 * Refus « dernier administrateur » : si un autre administrateur n'a pas encore
 * accepté son invitation, on le dit, sinon le refus paraît incompréhensible.
 */
function expliquerDernierAdmin(erreur, utilisateurs) {
  if (!(erreur instanceof ErreurApi) || erreur.code !== 'dernier_admin') return erreur;
  const enAttente = utilisateurs.filter((x) => x.role === 'administrateur' && x.invitation_en_attente).map((x) => x.nom);
  if (enAttente.length) {
    const qui = enAttente.join(', ');
    erreur.message = `${erreur.message} ${qui} ${enAttente.length > 1 ? "n'ont" : "n'a"} pas encore accepté l'invitation reçue. Un administrateur ne compte qu'une fois son compte activé.`;
  }
  return erreur;
}

function choixRole(valeur) {
  return h('fieldset', { class: 'g-champ g-roles' },
    h('legend', { class: 'g-champ-libelle' }, 'Rôle'),
    ROLES.map((r) => {
      const id = `g-role-${r.valeur}-${Math.random().toString(36).slice(2, 7)}`;
      return h('label', { class: 'g-role-choix', for: id },
        h('input', {
          type: 'radio', id, name: 'role', value: r.valeur, checked: r.valeur === valeur,
        }),
        h('span', { class: 'g-role-textes' },
          h('span', { class: 'g-role-nom' }, r.texte),
          h('span', { class: 'g-role-description' }, r.description)));
    }),
    h('p', { class: 'g-champ-erreur', 'aria-live': 'polite' }));
}

export function monter(conteneur) {
  let donnees = null;
  const charger = chargeurUnique();
  const zoneListe = h('div', { class: 'g-carte g-carte-plate' }, chargement('Chargement de l\'équipe'));
  const moi = () => etatGlobal.utilisateur?.id;

  conteneur.append(h('div', { class: 'g-page' },
    entetePage('Équipe', {
      sousTitre: 'Les personnes qui ont accès à la gestion de la librairie, et ce que chacune peut faire.',
      actions: [bouton('Inviter une personne', { type: 'primaire', icone: 'plus', onClick: inviter })],
    }),
    zoneListe,
    carte({
      titre: 'Les rôles',
      aide: 'Chaque personne a un seul rôle. Changer le rôle d\'une personne ferme ses sessions : elle se reconnecte avec ses nouveaux accès.',
      corps: h('dl', { class: 'g-roles-liste' }, ROLES.map((r) => [
        h('dt', {}, pastille(r.texte, TEINTES_ROLE[r.valeur], { point: false })),
        h('dd', {}, r.description),
      ])),
    })));

  function etatCompte(u) {
    if (!u.actif) return pastille('Désactivé', 'gris');
    if (u.invitation_en_attente) return pastille('Invitation envoyée', 'orange', { titre: 'La personne n\'a pas encore choisi son mot de passe.' });
    return pastille('Actif', 'vert');
  }

  function actionsPour(u) {
    const estMoi = u.id === moi();
    const elements = [
      { texte: 'Modifier le nom ou le rôle', icone: 'crayon', fn: () => modifier(u) },
      u.actif ? {
        texte: u.invitation_en_attente ? 'Renvoyer l\'invitation' : 'Envoyer un lien de nouveau mot de passe', icone: 'courriel', fn: () => renvoyer(u),
      } : null,
      u.sessions_actives > 0 && !estMoi ? { texte: 'Fermer ses sessions', icone: 'sortie', fn: () => fermerSessions(u) } : null,
      !estMoi ? (u.actif
        ? { texte: 'Désactiver le compte', icone: 'cadenas', danger: true, fn: () => changerActivite(u, false) }
        : { texte: 'Réactiver le compte', icone: 'actualiser', fn: () => changerActivite(u, true) })
        : null,
    ].filter(Boolean);
    return menuPlus(elements, { seulementIcone: true, petit: true, texte: `Actions pour ${u.nom}` });
  }

  function dessiner() {
    const utilisateurs = [...(donnees?.utilisateurs ?? [])].sort((a, b) => Number(b.actif) - Number(a.actif) || a.nom.localeCompare(b.nom, 'fr'));
    const admins = utilisateurs.filter((u) => u.actif && u.role === 'administrateur').length;
    remplacer(zoneListe,
      admins === 1 ? h('div', { class: 'g-carte-entete-plate' }, aide('Un seul administrateur actif : pensez à en nommer un deuxième, au cas où cette personne perdrait l\'accès à son courriel.')) : null,
      tableau({
        legende: 'Membres de l\'équipe',
        colonnes: [
          {
            cle: 'nom',
            titre: 'Personne',
            principale: true,
            rendu: (u) => h('span', { class: 'g-cellule-avec-avatar' },
              avatar(u.nom, { taille: 36 }),
              cellule([u.nom, u.id === moi() ? h('span', { class: 'g-vous' }, 'vous') : null], u.courriel)),
          },
          { cle: 'role', titre: 'Rôle', rendu: (u) => pastille(libelle(ROLE, u.role), TEINTES_ROLE[u.role] ?? 'gris', { point: false }) },
          { cle: 'etat', titre: 'État', rendu: etatCompte },
          {
            cle: 'connexion',
            titre: 'Dernière connexion',
            rendu: (u) => (u.derniere_connexion_le
              ? h('span', { title: dateHeure(u.derniere_connexion_le) }, relatif(u.derniere_connexion_le))
              : h('span', { class: 'g-manque' }, 'jamais')),
          },
          {
            cle: 'sessions', titre: 'Appareils connectés', mobile: false, droite: true, rendu: (u) => h('span', { class: 'g-nombre' }, String(u.sessions_actives ?? 0)),
          },
          {
            cle: 'cree', titre: 'Depuis le', mobile: false, rendu: (u) => (u.cree_le ? date(u.cree_le) : ''),
          },
          { cle: 'actions', titre: '', classe: 'g-col-actions', rendu: actionsPour },
        ],
        lignes: utilisateurs,
        classeLigne: (u) => (u.actif ? '' : 'est-attenue'),
        vide: vide('Personne pour le moment', 'Invitez les membres de l\'équipe : ils recevront un courriel pour choisir leur mot de passe.'),
      }));
  }

  async function recharger({ silencieux = false } = {}) {
    if (!silencieux) remplacer(zoneListe, chargement('Chargement de l\'équipe'));
    try {
      donnees = await charger((signal) => obtenir('equipe', {}, { signal }));
      dessiner();
    } catch (erreur) {
      if (estAnnulation(erreur) || (silencieux && donnees)) return;
      remplacer(zoneListe, erreurChargement(erreur.message, () => recharger()));
    }
  }

  function inviter() {
    modaleFormulaire({
      titre: 'Inviter une personne',
      sousTitre: 'Elle recevra un courriel pour choisir son mot de passe (lien valable 48 heures).',
      ok: 'Envoyer l\'invitation',
      champs: [
        champ({ libelle: 'Nom', nom: 'nom', requis: true, longueurMax: 120, autocomplete: 'off', placeholder: 'Prénom et nom' }),
        champ({ libelle: 'Courriel', nom: 'courriel', type: 'email', inputmode: 'email', requis: true, longueurMax: 254, autocomplete: 'off' }),
        choixRole('vendeur'),
      ],
      soumettre: async (formulaire) => {
        const el = formulaire.elements;
        const nom = el.nom.value.trim();
        const courriel = el.courriel.value.trim();
        let ok = true;
        if (!nom) { erreurChamp(formulaire, 'nom', 'Le nom est obligatoire.'); ok = false; }
        if (!COURRIEL.test(courriel)) { erreurChamp(formulaire, 'courriel', 'Cette adresse de courriel n\'est pas valide.'); ok = false; }
        if (!ok) return false;
        const reponse = await poster('equipe/inviter', { nom, courriel, role: el.role.value });
        if (reponse?.avertissement) {
          // Le compte est créé, mais le courriel n'est pas parti : on le dit, avec de quoi le relancer.
          const invite = reponse.utilisateur;
          toast('Compte créé, courriel non envoyé', {
            type: 'attention',
            texte: reponse.avertissement,
            duree: 20000,
            action: invite?.id ? { texte: 'Renvoyer', fn: () => renvoyer({ ...invite, nom: invite.nom ?? nom, courriel: invite.courriel ?? courriel, invitation_en_attente: true }) } : null,
          });
        } else {
          succes('Invitation envoyée', { texte: `${nom} va recevoir un courriel à ${courriel}.` });
        }
        recharger({ silencieux: true });
        return true;
      },
    });
  }

  function modifier(u) {
    const estMoi = u.id === moi();
    modaleFormulaire({
      titre: 'Modifier',
      sousTitre: u.courriel,
      champs: [
        champ({ libelle: 'Nom', nom: 'nom', requis: true, longueurMax: 120, valeur: u.nom }),
        choixRole(u.role),
        estMoi
          ? bandeau('Si vous changez votre propre rôle, vous serez déconnecté et devrez vous reconnecter.', { type: 'attention' })
          : aide('Un changement de rôle ferme les sessions de cette personne.'),
      ],
      soumettre: async (formulaire) => {
        const el = formulaire.elements;
        const nom = el.nom.value.trim();
        if (!nom) {
          erreurChamp(formulaire, 'nom', 'Le nom est obligatoire.');
          return false;
        }
        const corps = { id: u.id };
        if (nom !== u.nom) corps.nom = nom;
        if (el.role.value !== u.role) corps.role = el.role.value;
        if (Object.keys(corps).length === 1) return true;
        try {
          await poster('equipe/modifier', corps);
        } catch (erreur) {
          throw expliquerDernierAdmin(erreur, donnees?.utilisateurs ?? []);
        }
        succes('Modification enregistrée', { texte: corps.role ? `${nom} est maintenant ${libelle(ROLE, corps.role).toLowerCase()}.` : null });
        recharger({ silencieux: true });
        return true;
      },
    });
  }

  async function renvoyer(u) {
    const invitation = u.invitation_en_attente;
    const ok = await confirmer({
      titre: invitation ? 'Renvoyer l\'invitation' : 'Envoyer un lien de mot de passe',
      message: invitation
        ? `${u.nom} va recevoir une nouvelle invitation à ${u.courriel}. L'ancien lien ne fonctionnera plus.`
        : `${u.nom} va recevoir un lien pour choisir un nouveau mot de passe, à ${u.courriel}. Son mot de passe actuel reste valable tant qu'il n'est pas changé.`,
      ok: 'Envoyer',
    });
    if (!ok) return;
    try {
      await poster('equipe/renvoyer', { id: u.id });
      succes('Courriel envoyé', { texte: u.courriel });
    } catch (erreur) {
      traiterErreur(erreur);
    }
  }

  async function fermerSessions(u) {
    const ok = await confirmer({
      titre: 'Fermer ses sessions',
      message: `${u.nom} sera déconnecté sur ${pluriel(u.sessions_actives, 'appareil')}. Utile après la perte d'un téléphone ou sur un ordinateur partagé.`,
      ok: 'Fermer les sessions',
      danger: true,
    });
    if (!ok) return;
    try {
      await poster('equipe/sessions/fermer', { id: u.id });
      succes('Sessions fermées');
      recharger({ silencieux: true });
    } catch (erreur) {
      traiterErreur(erreur);
    }
  }

  async function changerActivite(u, actif) {
    const ok = await confirmer({
      titre: actif ? 'Réactiver le compte' : 'Désactiver le compte',
      message: actif
        ? `${u.nom} pourra de nouveau se connecter avec son mot de passe.`
        : `${u.nom} ne pourra plus se connecter et ses sessions seront fermées. Son nom reste dans l'historique. Vous pourrez réactiver le compte plus tard.`,
      ok: actif ? 'Réactiver' : 'Désactiver',
      danger: !actif,
    });
    if (!ok) return;
    try {
      await poster('equipe/modifier', { id: u.id, actif });
      toast(actif ? 'Compte réactivé' : 'Compte désactivé', { type: 'succes', texte: u.nom });
      recharger({ silencieux: true });
    } catch (erreur) {
      traiterErreur(expliquerDernierAdmin(erreur, donnees?.utilisateurs ?? []));
    }
  }

  recharger();

  return {
    surPouls(cles) {
      if (cles.includes('equipe')) recharger({ silencieux: true });
    },
  };
}
