// Fiche d'un client dans un tiroir latéral : coordonnées, chiffres, note
// interne, commandes, listes d'attente et anonymisation (administrateur).
// Ouverte par le paramètre « client » de l'adresse, depuis n'importe quel écran.

import { h, remplacer } from '../../librairie/commun/dom.js';
import { prix, totalOuConfirmer, date, dateHeure, relatif, nombre, pluriel } from '../../librairie/commun/format.js';
import { obtenir, poster, ErreurApi } from '../api.js';
import { peut } from '../etat.js';
import { fermerTiroirs, ouvrirCommande } from '../routeur.js';
import { creerTiroir } from '../ui/tiroir.js';
import {
  bouton, carte, bandeau, squelette, erreurChargement, pastille, pastilleCommande, pastillePaiement, avatar, aide, pendant,
} from '../ui/elements.js';
import { champ, erreurChamp } from '../ui/champs.js';
import { modaleFormulaire } from '../ui/modale.js';
import { succes } from '../ui/toasts.js';
import { traiterErreur } from '../ui/erreurs.js';
import { nomComplet, lienCourriel, lienTelephone } from './partage.js';

let tiroir = null;
let idOuvert = null;
let fiche = null;
let numeroChargement = 0;
let brouillonNote = null;
const zones = {};

function creer() {
  tiroir = creerTiroir({ etiquette: 'Fiche du client', surFermer: () => fermerTiroirs() });
  zones.alerte = h('div', { class: 'g-tiroir-zone' });
  zones.identite = h('div');
  zones.note = h('div');
  zones.commandes = h('div');
  zones.alertes = h('div');
  zones.danger = h('div');
  tiroir.definirCorps(zones.alerte, zones.identite, zones.note, zones.commandes, zones.alertes, zones.danger);
}

export const tiroirClient = {
  synchroniser(id) {
    if (!id) {
      if (tiroir?.estOuvert) tiroir.fermer();
      idOuvert = null;
      return;
    }
    if (!tiroir) creer();
    if (id !== idOuvert) {
      idOuvert = id;
      fiche = null;
      brouillonNote = null;
      montrerChargement();
      charger();
    }
    tiroir.ouvrir();
  },
  surPouls(cles) {
    if (idOuvert && tiroir?.estOuvert && cles.includes('commandes')) charger({ silencieux: true });
  },
};

function montrerChargement() {
  tiroir.definirTitre(h('h2', {}, 'Client'));
  tiroir.definirOutils();
  Object.values(zones).forEach((z) => remplacer(z));
  remplacer(zones.alerte, h('div', { class: 'g-carte' }, squelette(4)), h('div', { class: 'g-carte' }, squelette(5)));
}

async function charger({ silencieux = false } = {}) {
  const id = idOuvert;
  const numero = ++numeroChargement;
  try {
    const reponse = await obtenir('clients/detail', { id });
    if (numero !== numeroChargement || id !== idOuvert) return;
    const avant = fiche;
    fiche = reponse;
    if (silencieux && avant) {
      // Pouls : seules les parties qui ont changé sont redessinées. La note en
      // cours de frappe garde son focus et son curseur.
      if (JSON.stringify(avant) === JSON.stringify(reponse)) return;
      dessinerIdentite();
      dessinerCommandes();
      dessinerAlertes();
      if (JSON.stringify(avant.client) !== JSON.stringify(reponse.client) && !zones.note.contains(document.activeElement)) dessinerNote();
      return;
    }
    dessiner();
  } catch (erreur) {
    if (numero !== numeroChargement || silencieux) return;
    Object.values(zones).forEach((z) => remplacer(z));
    const message = erreur instanceof ErreurApi && erreur.statut === 404
      ? 'Ce client est introuvable. Le lien est peut-être incomplet.'
      : erreur.message;
    remplacer(zones.alerte, h('div', { class: 'g-carte' }, erreurChargement(message, erreur.statut === 404 ? null : () => charger())));
  }
}

/* ---------- Dessin ---------- */

function dessiner() {
  const c = fiche.client;
  tiroir.definirTitre(
    h('h2', {}, c.anonymise ? 'Client anonymisé' : (nomComplet(c) || 'Client')),
    c.anonymise ? h('span', { class: 'g-pastilles' }, pastille('Anonymisé', 'gris')) : null,
  );
  remplacer(zones.alerte, c.anonymise
    ? bandeau('Les coordonnées de cette personne ont été effacées. Les commandes et les montants restent pour la comptabilité.', { type: 'info' })
    : null);
  dessinerIdentite();
  dessinerNote();
  dessinerCommandes();
  dessinerAlertes();
  dessinerDanger();
}

function info(libelleTexte, valeur) {
  return h('div', { class: 'g-info' },
    h('span', { class: 'g-info-libelle' }, libelleTexte),
    h('span', { class: 'g-info-valeur' }, valeur ?? h('span', { class: 'g-manque' }, 'non renseigné')));
}

function dessinerIdentite() {
  const c = fiche.client;
  const commandes = fiche.commandes || [];
  const actives = commandes.filter((cmd) => cmd.statut !== 'annulee');
  const total = c.total_cents ?? actives.reduce((t, cmd) => t + (cmd.total_cents || 0), 0);
  const reste = actives.reduce((t, cmd) => t + Math.max(0, cmd.reste_cents || 0), 0);
  const derniere = c.derniere_commande_le ?? commandes[0]?.cree_le ?? null;

  remplacer(zones.identite, carte({
    titre: 'Coordonnées',
    corps: [
      h('div', { class: 'g-client-entete' },
        avatar(c.anonymise ? '?' : nomComplet(c), { taille: 48 }),
        h('div', { class: 'g-client-entete-textes' },
          h('p', { class: 'g-client-nom' }, c.anonymise ? 'Client anonymisé' : (nomComplet(c) || 'Sans nom')),
          c.cree_le ? h('p', { class: 'g-secondaire' }, `Client depuis le ${date(c.cree_le)}`) : null)),
      c.anonymise ? null : h('div', { class: 'g-contacts' }, lienCourriel(c.courriel), lienTelephone(c.telephone),
        !c.courriel && !c.telephone ? h('span', { class: 'g-manque' }, 'Aucune coordonnée') : null),
      h('div', { class: 'g-chiffres' },
        h('div', { class: 'g-chiffre' }, h('span', { class: 'g-chiffre-valeur' }, nombre(c.nb_commandes ?? commandes.length)), h('span', { class: 'g-chiffre-libelle' }, 'Commandes')),
        h('div', { class: 'g-chiffre' }, h('span', { class: 'g-chiffre-valeur' }, prix(total)), h('span', { class: 'g-chiffre-libelle' }, 'Total acheté')),
        reste > 0 ? h('div', { class: 'g-chiffre g-chiffre-alerte' }, h('span', { class: 'g-chiffre-valeur' }, prix(reste)), h('span', { class: 'g-chiffre-libelle' }, 'Reste à payer')) : null,
        derniere ? h('div', { class: 'g-chiffre' }, h('span', { class: 'g-chiffre-valeur g-chiffre-texte' }, relatif(derniere)), h('span', { class: 'g-chiffre-libelle' }, 'Dernière commande')) : null),
    ],
  }));
}

function dessinerNote() {
  const c = fiche.client;
  if (!peut('clients.gerer')) {
    remplacer(zones.note, c.note_interne
      ? carte({ titre: 'Note interne', corps: h('p', { class: 'g-pre' }, c.note_interne) })
      : null);
    return;
  }
  if (c.anonymise) {
    remplacer(zones.note);
    return;
  }
  const zoneTexte = h('textarea', {
    class: 'g-entree', name: 'note_interne', rows: 3, maxlength: 2000, 'aria-label': 'Note interne sur ce client', placeholder: 'Préférences, façon de le joindre, à savoir pour la prochaine fois',
  });
  zoneTexte.value = brouillonNote ?? c.note_interne ?? '';
  const boutonEnregistrer = bouton('Enregistrer la note', { type: 'secondaire', petit: true, desactive: true });
  const maj = () => {
    brouillonNote = zoneTexte.value;
    boutonEnregistrer.disabled = zoneTexte.value.trim() === (c.note_interne ?? '').trim();
  };
  zoneTexte.addEventListener('input', maj);
  maj();
  boutonEnregistrer.addEventListener('click', () => pendant(boutonEnregistrer, async () => {
    const note = zoneTexte.value.trim();
    try {
      await poster('clients/note', { id: c.id, note_interne: note || null });
      c.note_interne = note || null;
      brouillonNote = null;
      maj();
      succes('Note enregistrée');
    } catch (erreur) {
      traiterErreur(erreur);
    }
  }));
  remplacer(zones.note, carte({
    titre: 'Note interne',
    aide: 'Visible seulement par l\'équipe, jamais par le client.',
    corps: [zoneTexte, h('div', { class: 'g-actions-fin' }, boutonEnregistrer)],
  }));
}

function dessinerCommandes() {
  const commandes = fiche.commandes || [];
  remplacer(zones.commandes, carte({
    titre: commandes.length ? pluriel(commandes.length, 'commande') : 'Commandes',
    corps: commandes.length
      ? h('ul', { class: 'g-liste' }, commandes.map((cmd) => h('li', {},
        h('button', { type: 'button', class: 'g-liste-item g-liste-bouton', onClick: () => ouvrirCommande(cmd.id) },
          h('span', { class: 'g-liste-item-textes' },
            h('span', { class: 'g-liste-item-titre' }, h('span', { class: 'g-ref' }, cmd.reference)),
            h('span', { class: 'g-liste-item-sous', title: dateHeure(cmd.cree_le) }, `${date(cmd.cree_le)}, ${pluriel(cmd.nb_articles || 0, 'livre')}`),
            h('span', { class: 'g-pastilles' }, pastilleCommande(cmd.statut, { partiePrete: cmd.partie_prete }), pastillePaiement(cmd.statut_paiement, { annulee: cmd.statut === 'annulee' }))),
          h('span', { class: 'g-liste-item-valeur' }, totalOuConfirmer(cmd))))))
      : h('p', { class: 'g-secondaire' }, 'Aucune commande pour le moment.'),
  }));
}

function dessinerAlertes() {
  const alertes = fiche.alertes || [];
  if (!alertes.length) {
    remplacer(zones.alertes);
    return;
  }
  remplacer(zones.alertes, carte({
    titre: 'Listes d\'attente',
    aide: 'Livres pour lesquels cette personne a demandé à être prévenue.',
    corps: h('ul', { class: 'g-liste' }, alertes.map((a) => h('li', {},
      h('div', { class: 'g-liste-item' },
        h('span', { class: 'g-liste-item-textes' },
          h('span', { class: 'g-liste-item-titre' }, a.titre),
          h('span', { class: 'g-liste-item-sous' }, `Inscription le ${date(a.cree_le)}`)),
        a.notifiee_le ? pastille(`Avis envoyé le ${date(a.notifiee_le)}`, 'vert') : pastille('En attente', 'orange'))))),
  }));
}

function dessinerDanger() {
  const c = fiche.client;
  if (!peut('clients.anonymiser') || c.anonymise) {
    remplacer(zones.danger);
    return;
  }
  remplacer(zones.danger, carte({
    titre: 'Effacer les coordonnées',
    classe: 'g-carte-danger',
    corps: [
      h('p', { class: 'g-secondaire' }, 'À faire quand une personne demande qu\'on efface ses renseignements. Son nom, son courriel, son téléphone et la note sont effacés pour de bon. Les commandes et les montants restent, sans nom, pour la comptabilité.'),
      h('div', { class: 'g-actions-fin' }, bouton('Anonymiser ce client', { type: 'danger-doux', icone: 'corbeille', onClick: anonymiser })),
    ],
  }));
}

function anonymiser() {
  const c = fiche.client;
  modaleFormulaire({
    titre: 'Anonymiser ce client',
    sousTitre: nomComplet(c),
    ok: 'Anonymiser',
    danger: true,
    taille: 'petite',
    champs: [
      bandeau('Cette action ne peut pas être annulée.', { type: 'attention' }),
      h('p', {}, 'Le nom, le courriel, le téléphone et la note seront effacés. Impossible si une commande de cette personne est encore en cours.'),
      champ({
        libelle: 'Pour confirmer, tapez ANONYMISER', nom: 'confirmation', requis: true, autocomplete: 'off', attrs: { autocapitalize: 'characters', spellcheck: 'false' },
      }),
      aide('En majuscules, comme écrit ci-dessus.'),
    ],
    soumettre: async (formulaire) => {
      const confirmation = formulaire.elements.confirmation.value.trim();
      if (confirmation !== 'ANONYMISER') {
        erreurChamp(formulaire, 'confirmation', 'Tapez exactement ANONYMISER, en majuscules.');
        formulaire.elements.confirmation.focus();
        return false;
      }
      await poster('clients/anonymiser', { id: c.id, confirmation });
      succes('Client anonymisé', { texte: 'Les coordonnées ont été effacées.' });
      brouillonNote = null;
      charger({ silencieux: true });
      return true;
    },
  });
}
