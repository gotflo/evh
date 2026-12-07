// Mon compte : qui je suis, changer mon mot de passe, voir et fermer mes
// sessions, et les préférences de cet appareil (son et notification à
// l'arrivée d'une commande ou d'un message).

import { h, remplacer } from '../../librairie/commun/dom.js';
import { relatif, dateHeure } from '../../librairie/commun/format.js';
import { obtenir, poster } from '../api.js';
import {
  etat as etatGlobal, preferences, enregistrerPreferences, jouerSon,
} from '../etat.js';
import {
  entetePage, carte, bouton, chargement, erreurChargement, pastille, avatar, aide, bandeau, pendant,
} from '../ui/elements.js';
import {
  interrupteur, zoneMessage, effacerErreurs, erreurChamp, messageFormulaire,
} from '../ui/champs.js';
import { confirmer } from '../ui/modale.js';
import { succes } from '../ui/toasts.js';
import { traiterErreur } from '../ui/erreurs.js';
import { champMotDePasse } from './connexion.js';

export function monter(conteneur) {
  const u = etatGlobal.utilisateur || {};
  const zoneSessions = h('div', {}, chargement('Chargement des sessions'));

  conteneur.append(h('div', { class: 'g-page g-page-etroite' },
    entetePage('Mon compte', { sousTitre: 'Votre accès à la gestion de la librairie.' }),
    carte({
      corps: h('div', { class: 'g-client-entete' },
        avatar(u.nom, { taille: 56 }),
        h('div', { class: 'g-client-entete-textes' },
          h('p', { class: 'g-client-nom' }, u.nom || ''),
          h('p', { class: 'g-secondaire' }, u.courriel || ''),
          h('div', { class: 'g-pastilles' }, pastille(u.role_libelle || u.role || '', 'teal', { point: false })))),
    }),
    cartePreferences(),
    carteMotDePasse(),
    carte({
      titre: 'Appareils connectés',
      aide: 'Les navigateurs où vous êtes connecté. Fermez ceux que vous ne reconnaissez pas, ou ceux d\'un ordinateur partagé.',
      corps: zoneSessions,
    })));

  /* ---------- Préférences de cet appareil ---------- */

  function cartePreferences() {
    const prefs = preferences();
    const notificationsPossibles = 'Notification' in window;
    const zoneEtat = h('div');
    const caseSon = interrupteur({ libelle: 'Son à l\'arrivée d\'une commande ou d\'un message', nom: 'son', coche: prefs.son });
    const caseNotif = interrupteur({
      libelle: 'Notification du navigateur', nom: 'notifications', coche: prefs.notifications && notificationsPossible(), desactive: !notificationsPossibles, aide: 'S\'affiche quand l\'onglet de la gestion n\'est pas devant vous.',
    });
    const entreeSon = caseSon.querySelector('input');
    const entreeNotif = caseNotif.querySelector('input');

    function notificationsPossible() {
      return notificationsPossibles && Notification.permission === 'granted';
    }

    function majEtat() {
      if (!notificationsPossibles) {
        remplacer(zoneEtat, aide('Ce navigateur ne permet pas les notifications. Le son reste possible.'));
      } else if (Notification.permission === 'denied') {
        remplacer(zoneEtat, bandeau('Les notifications sont bloquées pour ce site dans les réglages du navigateur. Autorisez-les là, puis revenez ici.', { type: 'attention' }));
      } else {
        remplacer(zoneEtat);
      }
    }

    entreeSon.addEventListener('change', () => {
      enregistrerPreferences({ son: entreeSon.checked });
      if (entreeSon.checked) jouerSon();
    });
    entreeNotif.addEventListener('change', async () => {
      if (!entreeNotif.checked) {
        enregistrerPreferences({ notifications: false });
        return;
      }
      let permission = Notification.permission;
      if (permission === 'default') {
        try {
          permission = await Notification.requestPermission();
        } catch {
          permission = 'denied';
        }
      }
      entreeNotif.checked = permission === 'granted';
      enregistrerPreferences({ notifications: permission === 'granted' });
      majEtat();
      if (permission === 'granted') succes('Notifications activées sur cet appareil');
    });
    majEtat();

    return carte({
      titre: 'Sur cet appareil',
      aide: 'Ces choix valent seulement pour ce navigateur. Pratique sur la tablette de la librairie ou l\'ordinateur du bureau.',
      corps: [
        caseSon,
        h('div', { class: 'g-actions-debut' }, bouton('Écouter le son', { type: 'fantome', petit: true, icone: 'cloche', onClick: () => jouerSon() })),
        caseNotif,
        zoneEtat,
      ],
    });
  }

  /* ---------- Mot de passe ---------- */

  function carteMotDePasse() {
    const boutonOk = bouton('Changer le mot de passe', { type: 'primaire', soumettre: true });
    const formulaire = h('form', { class: 'g-form', novalidate: true },
      zoneMessage(),
      champMotDePasse({ libelle: 'Mot de passe actuel', nom: 'actuel', requis: true, autocomplete: 'current-password' }),
      champMotDePasse({
        libelle: 'Nouveau mot de passe', nom: 'nouveau', requis: true, autocomplete: 'new-password', aide: 'Au moins 10 caractères. Une courte phrase de quelques mots se retient bien et se devine mal.',
      }),
      champMotDePasse({ libelle: 'Le nouveau, une seconde fois', nom: 'confirmation', requis: true, autocomplete: 'new-password' }),
      h('div', { class: 'g-actions-debut' }, boutonOk));

    formulaire.addEventListener('submit', async (evenement) => {
      evenement.preventDefault();
      effacerErreurs(formulaire);
      const el = formulaire.elements;
      const actuel = el.actuel.value;
      const nouveau = el.nouveau.value;
      if (!actuel) {
        erreurChamp(formulaire, 'actuel', 'Entrez votre mot de passe actuel.');
        el.actuel.focus();
        return;
      }
      if (nouveau.length < 10) {
        erreurChamp(formulaire, 'nouveau', 'Il faut au moins 10 caractères.');
        el.nouveau.focus();
        return;
      }
      if (nouveau.length > 200) {
        erreurChamp(formulaire, 'nouveau', 'Il faut au plus 200 caractères.');
        return;
      }
      if (nouveau === actuel) {
        erreurChamp(formulaire, 'nouveau', 'Choisissez un mot de passe différent de l\'actuel.');
        return;
      }
      if (nouveau !== el.confirmation.value) {
        erreurChamp(formulaire, 'confirmation', 'Les deux saisies ne sont pas identiques.');
        el.confirmation.focus();
        return;
      }
      await pendant(boutonOk, async () => {
        try {
          await poster('auth/mot-de-passe', { actuel, nouveau });
          formulaire.reset();
          messageFormulaire(formulaire, 'Mot de passe changé. Vos autres sessions et les appareils mémorisés ont été déconnectés.', 'info');
          succes('Mot de passe changé');
          chargerSessions();
        } catch (erreur) {
          traiterErreur(erreur, { formulaire });
        }
      });
    });

    return carte({
      titre: 'Mot de passe',
      aide: 'Après le changement, vos autres sessions sont fermées et le code par courriel sera redemandé sur les autres appareils.',
      corps: formulaire,
    });
  }

  /* ---------- Sessions ---------- */

  async function chargerSessions() {
    try {
      const reponse = await obtenir('auth/sessions');
      dessinerSessions(reponse.sessions || []);
    } catch (erreur) {
      remplacer(zoneSessions, erreurChargement(erreur.message, chargerSessions));
    }
  }

  function dessinerSessions(sessions) {
    const autres = sessions.filter((s) => !s.courante);
    remplacer(zoneSessions,
      h('ul', { class: 'g-liste' }, sessions.map((s) => h('li', {},
        h('div', { class: 'g-liste-item' },
          h('span', { class: 'g-liste-item-textes' },
            h('span', { class: 'g-liste-item-titre' }, s.appareil || 'Appareil inconnu', s.courante ? [' ', pastille('Cet appareil', 'vert')] : null),
            h('span', { class: 'g-liste-item-sous', title: dateHeure(s.vu_le) }, `Vu ${relatif(s.vu_le)}, connecté le ${dateHeure(s.cree_le)}`)),
          s.courante ? null : bouton('Fermer', { type: 'secondaire', petit: true, icone: 'sortie', onClick: (e) => fermer(s, e.currentTarget) }))))),
      autres.length > 1
        ? h('div', { class: 'g-actions-debut' }, bouton('Fermer toutes les autres', { type: 'danger-doux', petit: true, onClick: (e) => fermerAutres(autres.length, e.currentTarget) }))
        : null);
  }

  async function fermer(session, boutonEl) {
    await pendant(boutonEl, async () => {
      try {
        await poster('auth/sessions/fermer', { id: session.id });
        succes('Session fermée');
        chargerSessions();
      } catch (erreur) {
        traiterErreur(erreur);
      }
    });
  }

  async function fermerAutres(nombre, boutonEl) {
    const ok = await confirmer({
      titre: 'Fermer les autres sessions',
      message: `Vous serez déconnecté de ${nombre} autres appareils. Celui-ci reste connecté.`,
      ok: 'Fermer les sessions',
      danger: true,
    });
    if (!ok) return;
    await pendant(boutonEl, async () => {
      try {
        await poster('auth/sessions/fermer', { toutes_sauf_courante: true });
        succes('Autres sessions fermées');
        chargerSessions();
      } catch (erreur) {
        traiterErreur(erreur);
      }
    });
  }

  chargerSessions();
  return {};
}
