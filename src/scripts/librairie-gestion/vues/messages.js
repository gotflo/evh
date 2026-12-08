// Messages des clients, regroupés par commande. Ouvrir un fil affiche la
// commande dans le tiroir, où l'on répond ; les messages y sont marqués lus.

import { h, remplacer } from '../../librairie/commun/dom.js';
import { relatif, dateHeure } from '../../librairie/commun/format.js';
import { obtenir } from '../api.js';
import { etat as etatGlobal, peut } from '../etat.js';
import { majParams, ouvrirCommande } from '../routeur.js';
import {
  entetePage, onglets, chargement, vide, erreurChargement, avatar, compteur, aide,
} from '../ui/elements.js';
import { chargeurUnique, estAnnulation } from './partage.js';

// Le fil donne déjà le nom complet dans `nom` (« prénom nom », ou le courriel) :
// `prenom` n'y est ajouté que pour préfixer le dernier message, il ne faut pas
// le recoller devant.
function nomClient(client) {
  if (!client) return 'Client';
  if (typeof client === 'string') return client;
  return client.nom || client.prenom || 'Client';
}

/**
 * Prénom du client pour préfixer son dernier message. Le fil ne donne que
 * le nom complet (« prénom nom ») : on prend le premier mot, sauf pour une
 * adresse courriel ou un client anonymisé, gardés entiers.
 */
function prenomClient(client) {
  if (client && typeof client === 'object' && client.prenom) return client.prenom;
  const complet = nomClient(client);
  if (complet.includes('@') || complet === 'Client anonymisé' || complet === 'Client') return complet;
  return complet.split(/\s+/)[0] || complet;
}

export function monter(conteneur, { params }) {
  let nonLus = params.non_lus === '1';
  let donnees = null;
  const charger = chargeurUnique();

  const zoneOnglets = h('div');
  const zoneListe = h('div', { class: 'g-carte' }, chargement('Chargement des messages'));

  conteneur.append(h('div', { class: 'g-page g-page-etroite' },
    entetePage('Messages', {
      sousTitre: 'Les questions et réponses échangées avec les clients, commande par commande.',
    }),
    zoneOnglets,
    zoneListe,
    peut('commandes.gerer')
      ? aide("Ouvrez un fil pour lire toute la conversation et répondre. Votre réponse s'affiche sur la page de suivi du client. Elle lui est aussi envoyée par courriel s'il en a laissé un.")
      : aide('Votre rôle permet de lire les messages. Pour répondre, demandez à un vendeur ou à un gestionnaire.')));

  function dessinerOnglets() {
    remplacer(zoneOnglets, onglets([
      { cle: 'non_lus', texte: 'Non lus', compteur: etatGlobal.compteurs?.messages_non_lus ?? 0 },
      { cle: 'tous', texte: 'Tous les fils' },
    ], nonLus ? 'non_lus' : 'tous', {
      etiquette: 'Filtre des messages',
      surChoix: (cle) => majParams({ non_lus: cle === 'non_lus' ? '1' : null }, { remplacer: true }),
    }));
  }

  function dessiner() {
    const fils = donnees?.fils ?? [];
    if (!fils.length) {
      remplacer(zoneListe, vide(
        nonLus ? 'Aucun message non lu' : 'Aucun message pour le moment',
        nonLus ? 'Tout est lu. Les nouveaux messages des clients apparaîtront ici tout seuls.' : 'Quand un client écrit depuis sa page de suivi, son message apparaît ici.',
      ));
      return;
    }
    remplacer(zoneListe, h('ul', { class: 'g-liste' }, fils.map((fil) => {
      const nom = nomClient(fil.commande?.client);
      const deClient = fil.dernier?.auteur === 'client';
      // Auteur du dernier message : le membre de l'équipe (ou « La librairie »),
      // ou le prénom du client quand le serveur ne donne pas de nom.
      const auteur = fil.dernier?.nom || (deClient ? prenomClient(fil.commande?.client) : 'La librairie');
      return h('li', {},
        h('button', {
          type: 'button',
          class: ['g-liste-item', 'g-liste-bouton', 'g-fil-item', fil.non_lus > 0 && 'est-non-lu'],
          onClick: () => ouvrirCommande(fil.commande.id),
        },
        avatar(nom, { taille: 40 }),
        h('span', { class: 'g-liste-item-textes' },
          h('span', { class: 'g-liste-item-titre' }, nom, ' ', h('span', { class: 'g-ref g-secondaire' }, fil.commande?.reference || '')),
          h('span', { class: 'g-fil-extrait' }, `${auteur ? `${auteur} : ` : ''}${fil.dernier?.texte || ''}`)),
        h('span', { class: 'g-fil-meta' },
          fil.dernier?.date ? h('span', { title: dateHeure(fil.dernier.date) }, relatif(fil.dernier.date)) : null,
          fil.non_lus > 0 ? compteur(fil.non_lus, { teinte: 'or', titre: 'Messages non lus' }) : null)));
    })));
  }

  async function recharger({ silencieux = false } = {}) {
    if (!silencieux) remplacer(zoneListe, chargement('Chargement des messages'));
    try {
      donnees = await charger((signal) => obtenir('messages', { non_lus: nonLus ? 1 : null }, { signal }));
      dessiner();
    } catch (erreur) {
      if (estAnnulation(erreur) || (silencieux && donnees)) return;
      remplacer(zoneListe, erreurChargement(erreur.message, () => recharger()));
    }
  }

  dessinerOnglets();
  recharger();

  return {
    surParams(nouveaux) {
      nonLus = nouveaux.non_lus === '1';
      dessinerOnglets();
      recharger();
    },
    surPouls(cles) {
      if (cles.some((c) => ['messages', 'messages_non_lus', 'commandes'].includes(c))) {
        dessinerOnglets();
        recharger({ silencieux: true });
      }
    },
  };
}
