// Inventaire physique : on compte les exemplaires sur les tablettes, l'écran
// montre les écarts avec ce que le système croit avoir, puis on valide.
// Les comptes sont gardés sur cet appareil jusqu'à l'envoi, avec le stock du
// système au moment du compte et la date : un comptage commencé samedi et
// validé dimanche signale les livres vendus ou reçus entre-temps.

import { h, remplacer } from '../../librairie/commun/dom.js';
import { icone } from '../../librairie/commun/icones.js';
import {
  normaliser, pluriel, date, aujourdhui,
} from '../../librairie/commun/format.js';
import { obtenir, poster, ErreurApi } from '../api.js';
import { poulsMaintenant } from '../etat.js';
import { naviguer } from '../routeur.js';
import {
  entetePage, bouton, carte, chargement, erreurChargement, aide, bandeau, pendant, vide,
} from '../ui/elements.js';
import { champ, zoneMessage, messageFormulaire, effacerErreurs, erreurChamp } from '../ui/champs.js';
import { confirmer, ouvrirModale } from '../ui/modale.js';
import { toast } from '../ui/toasts.js';
import { traiterErreur } from '../ui/erreurs.js';
import { ecartInventaire, normaliserComptes, stockABouge } from '../calculs.js';
import { CLE_INVENTAIRE, lireJson, ecrireJson } from '../stockage.js';
import { champRecherche, titreAvecSerie } from './partage.js';

const lireComptes = () => normaliserComptes(lireJson('local', CLE_INVENTAIRE));

function sauverComptes(comptes) {
  ecrireJson('local', CLE_INVENTAIRE, Object.keys(comptes).length ? comptes : null);
}

/** Jour d'un compte, pour dire « compté le 4 décembre » quand ce n'est pas aujourd'hui. */
const jourDe = (iso) => (iso ? date(iso) : null);

export function monter(conteneur) {
  let livres = [];
  let parId = new Map();
  let comptes = lireComptes();
  let filtre = '';
  let seulementEcarts = false;
  let rafraichir = null;

  const enTete = (sousTitre) => entetePage('Compter le stock', { sousTitre, retour: { href: '#/stock', texte: 'Stock' } });
  const zone = h('div', { class: 'g-page' }, enTete(), chargement('Chargement du stock'));
  conteneur.append(zone);

  const recevoir = (reponse) => {
    livres = (reponse.livres || []).filter((l) => l.suivi_stock);
    parId = new Map(livres.map((l) => [String(l.livre_id), l]));
  };

  obtenir('stock')
    .then((reponse) => {
      recevoir(reponse);
      dessiner();
    })
    .catch((erreur) => remplacer(zone, enTete(), erreurChargement(erreur.message)));

  const compteDe = (id) => comptes[id]?.compte;
  const ecartDe = (l) => ecartInventaire(compteDe(l.livre_id), l.stock_physique);
  const aBouge = (l) => stockABouge(comptes[l.livre_id], l.stock_physique);

  function dessiner() {
    const zoneTableau = h('div', { class: 'g-inventaire' });
    const zoneProgres = h('p', { class: 'g-secondaire', 'aria-live': 'polite' });
    const zoneAnciens = h('div');
    const majLignes = new Map();
    const recherche = champRecherche({
      placeholder: 'Titre ou auteur', etiquette: 'Chercher un livre à compter', delai: 100,
      surSaisie: (q) => { filtre = q; dessinerTableau(); },
    });
    const entreeEcarts = h('input', { type: 'checkbox', onChange: (e) => { seulementEcarts = e.target.checked; dessinerTableau(); } });
    const caseEcarts = h('label', { class: 'g-case g-case-filtre' },
      entreeEcarts,
      h('span', { class: 'g-case-marque', 'aria-hidden': 'true' }, icone('coche', { taille: 14 })),
      h('span', { class: 'g-case-texte' }, 'Seulement les écarts'));

    function majProgres() {
      const nbComptes = livres.filter((l) => compteDe(l.livre_id) !== undefined).length;
      const ecarts = livres.filter((l) => {
        const e = ecartDe(l);
        return e !== null && e !== 0;
      }).length;
      const bouges = livres.filter(aBouge).length;
      zoneProgres.textContent = `${nbComptes} sur ${pluriel(livres.length, 'livre')} compté${nbComptes > 1 ? 's' : ''}, ${pluriel(ecarts, 'écart')}.`
        + (bouges ? ` ${pluriel(bouges, 'livre')} à recompter : le stock a changé depuis le compte.` : '');

      // Comptes d'un autre jour : on le dit une fois, en haut.
      const jour = date(aujourdhui());
      const anciens = [...new Set(Object.values(comptes).map((c) => jourDe(c.date)).filter((j) => j && j !== jour))];
      remplacer(zoneAnciens, anciens.length
        ? bandeau(`Une partie des comptes date du ${anciens.join(', du ')}. Les livres vendus ou reçus depuis sont signalés : recomptez-les avant de valider.`, { type: 'attention' })
        : null);
    }

    function ligne(l) {
      const id = String(l.livre_id);
      const actuel = () => parId.get(id) ?? l;
      const zoneSysteme = h('p', { class: 'g-livre-cellule-auteur' });
      const zoneBouge = h('p', { class: 'g-inventaire-bouge', role: 'note', hidden: true });
      const zoneEcart = h('span', { class: 'g-inventaire-ecart' });
      const entree = h('input', {
        type: 'number', class: 'g-entree', min: 0, max: 99999, inputmode: 'numeric', 'aria-label': `Exemplaires comptés de ${titreAvecSerie(l)}`, placeholder: '?',
      });
      entree.value = compteDe(id) ?? '';

      const maj = () => {
        const livre = actuel();
        const reserve = livre.stock_reserve || 0;
        zoneSysteme.textContent = `Le système en compte ${livre.stock_physique}${reserve ? `, dont ${reserve} réservé${reserve > 1 ? 's' : ''}` : ''}`;
        const e = ecartDe(livre);
        zoneEcart.className = ['g-inventaire-ecart', e === null ? '' : e === 0 ? 'est-juste' : e < 0 ? 'est-manque' : 'est-surplus'].join(' ');
        zoneEcart.textContent = e === null ? '' : e === 0 ? 'Juste' : `${e > 0 ? '+' : ''}${e}`;
        const entreeCompte = comptes[id];
        const bouge = stockABouge(entreeCompte, livre.stock_physique);
        zoneBouge.hidden = !bouge;
        zoneBouge.textContent = bouge
          ? `Le stock a changé depuis votre compte${jourDe(entreeCompte.date) ? ` du ${jourDe(entreeCompte.date)}` : ''} : ${entreeCompte.physique} alors, ${livre.stock_physique} maintenant. Recomptez ce livre.`
          : '';
        entree.setAttribute('aria-invalid', bouge ? 'true' : 'false');
      };

      entree.addEventListener('input', () => {
        const texte = entree.value.trim();
        if (texte === '') delete comptes[id];
        else comptes[id] = { compte: texte, physique: actuel().stock_physique || 0, date: new Date().toISOString() };
        sauverComptes(comptes);
        maj();
        majProgres();
      });
      entree.addEventListener('keydown', (e) => {
        // Entrée passe au livre suivant : on compte sans lâcher le clavier.
        if (e.key === 'Enter') {
          e.preventDefault();
          const toutes = [...zoneTableau.querySelectorAll('input')];
          toutes[toutes.indexOf(entree) + 1]?.focus();
        }
      });
      maj();
      majLignes.set(id, maj);
      return h('div', { class: 'g-inventaire-ligne', dataset: { id } },
        h('div', { class: 'g-inventaire-textes' },
          h('p', { class: 'g-livre-cellule-titre' }, titreAvecSerie(l)),
          zoneSysteme,
          zoneBouge),
        entree,
        zoneEcart);
    }

    function dessinerTableau() {
      majLignes.clear();
      const cle = normaliser(filtre);
      const visibles = livres.filter((l) => {
        if (cle && !normaliser(`${titreAvecSerie(l)} ${l.auteur || ''}`).includes(cle)) return false;
        if (seulementEcarts) {
          const e = ecartDe(l);
          return (e !== null && e !== 0) || aBouge(l);
        }
        return true;
      });
      if (!visibles.length) {
        remplacer(zoneTableau, vide(seulementEcarts ? 'Aucun écart' : 'Aucun livre', seulementEcarts ? 'Les comptes saisis correspondent au système.' : 'Aucun livre suivi ne correspond.'));
        return;
      }
      remplacer(zoneTableau, visibles.map(ligne));
    }

    // Le pouls a rapporté un changement de stock : les lignes se mettent à jour
    // sur place (la saisie en cours et le focus restent), sauf si la liste des
    // livres suivis elle-même a changé.
    rafraichir = (anciensIds) => {
      const memeListe = anciensIds.length === livres.length && livres.every((l, i) => String(l.livre_id) === anciensIds[i]);
      if (!memeListe) {
        const actif = document.activeElement;
        const idActif = zoneTableau.contains(actif) ? actif.closest('[data-id]')?.dataset.id : null;
        dessinerTableau();
        if (idActif) zoneTableau.querySelector(`[data-id="${CSS.escape(idActif)}"] input`)?.focus();
      } else {
        majLignes.forEach((maj) => maj());
      }
      majProgres();
    };

    const boutonOk = bouton('Valider l\'inventaire', { type: 'primaire', soumettre: true, icone: 'coche' });
    const formulaire = h('form', { class: 'g-form', novalidate: true },
      zoneMessage(),
      zoneAnciens,
      carte({
        titre: 'Livres suivis',
        aide: 'Saisissez le nombre d\'exemplaires que vous voyez. Laissez vide un livre que vous n\'avez pas compté : il ne changera pas.',
        actions: [bouton('Effacer les comptes', {
          type: 'fantome',
          petit: true,
          onClick: async () => {
            const ok = await confirmer({ titre: 'Effacer tous les comptes ?', message: 'Les nombres saisis sur cet appareil seront perdus.', ok: 'Effacer', danger: true });
            if (!ok) return;
            comptes = {};
            sauverComptes(comptes);
            dessinerTableau();
            majProgres();
          },
        })],
        corps: [h('div', { class: 'g-outils' }, recherche.element, caseEcarts), zoneProgres, zoneTableau],
      }),
      carte({
        titre: 'Validation',
        corps: h('div', { class: 'g-form' },
          champ({ libelle: 'Motif', nom: 'note', requis: true, longueurMax: 500, placeholder: 'Inventaire de fin d\'année, vérification après le salon...' }),
          aide('Les écarts deviennent des mouvements de stock « inventaire ». Un surplus sert d\'abord les commandes en attente.'),
          h('div', { class: 'g-barre-envoi' }, boutonOk)),
      }));

    /** Montre les livres à recompter : on retire les filtres qui les cachent, puis on va au premier. */
    function montrerBouges(bouges) {
      filtre = '';
      recherche.entree.value = '';
      seulementEcarts = true;
      entreeEcarts.checked = true;
      dessinerTableau();
      const premier = zoneTableau.querySelector(`[data-id="${CSS.escape(String(bouges[0].livre_id))}"] input`);
      premier?.scrollIntoView({ block: 'center' });
      premier?.focus({ preventScroll: true });
    }

    async function envoyer(desallouer = false, malgreMouvements = false) {
      effacerErreurs(formulaire);
      const note = formulaire.elements.note.value.trim();
      const comptes_ = livres.filter((l) => ecartDe(l) !== null);
      if (!comptes_.length) {
        messageFormulaire(formulaire, 'Aucun livre compté pour le moment.');
        return;
      }
      if (!note) {
        erreurChamp(formulaire, 'note', 'Le motif est obligatoire.');
        formulaire.elements.note.focus();
        return;
      }
      const bouges = comptes_.filter(aBouge);
      if (bouges.length && !malgreMouvements) {
        const titres = bouges.slice(0, 4).map((l) => `« ${titreAvecSerie(l)} »`).join(', ');
        const ok = await confirmer({
          titre: bouges.length > 1 ? 'Des livres ont bougé depuis votre compte' : 'Un livre a bougé depuis votre compte',
          message: `${titres}${bouges.length > 4 ? ` et ${bouges.length - 4} autre${bouges.length - 4 > 1 ? 's' : ''}` : ''} : des ventes ou des réceptions ont eu lieu après le compte. Le valider tel quel créerait de faux écarts. Recomptez ${bouges.length > 1 ? 'ces livres' : 'ce livre'} d'abord.`,
          ok: 'Valider quand même',
          annuler: bouges.length > 1 ? 'Recompter ces livres' : 'Recompter ce livre',
          danger: true,
        });
        if (!ok) {
          montrerBouges(bouges);
          return;
        }
      }
      const lignes = comptes_.map((l) => ({ livre_id: l.livre_id, compte: Number(compteDe(l.livre_id)) }));
      await pendant(boutonOk, async () => {
        try {
          const reponse = await poster('stock/inventaire', { lignes, note, desallouer });
          comptes = {};
          sauverComptes(comptes);
          poulsMaintenant();
          resultat(reponse);
        } catch (erreur) {
          if (erreur instanceof ErreurApi && erreur.statut === 409 && erreur.code === 'sous_reserve' && !desallouer) {
            const ok = await confirmer({
              titre: 'Certains livres manquent pour des commandes',
              message: `${erreur.message} Si vous confirmez, les réservations des commandes les plus récentes seront retirées : elles repasseront « en attente du livre ».`,
              ok: 'Confirmer et retirer les réservations',
              danger: true,
            });
            if (ok) await envoyer(true, true);
            return;
          }
          traiterErreur(erreur, { formulaire });
        }
      });
    }

    formulaire.addEventListener('submit', (e) => {
      e.preventDefault();
      envoyer();
    });

    function resultat(reponse) {
      const ecarts = (reponse.ecarts || []).filter((e) => e.avant !== e.apres);
      const titres = new Map(livres.map((l) => [l.livre_id, titreAvecSerie(l)]));
      const modale = ouvrirModale({
        titre: 'Inventaire validé',
        taille: 'petite',
        classe: 'g-modale-succes',
        corps: [
          ecarts.length
            ? h('ul', { class: 'g-liste' }, ecarts.map((e) => h('li', { class: 'g-liste-item' },
              h('span', { class: 'g-liste-item-textes' }, h('span', { class: 'g-liste-item-titre' }, titres.get(e.livre_id) || `Livre n° ${e.livre_id}`)),
              h('span', { class: 'g-liste-item-valeur' }, `${e.avant} devient ${e.apres}`))))
            : h('p', {}, 'Aucun écart : le stock était juste.'),
          reponse.commandes_completees?.length ? bandeau(`Commandes maintenant complètes : ${reponse.commandes_completees.join(', ')}.`, { type: 'succes' }) : null,
        ],
        pied: [bouton('Retour au stock', { type: 'primaire', onClick: () => { modale.fermer(); naviguer('/stock'); } })],
      });
      toast('Inventaire enregistré', { type: 'succes' });
    }

    remplacer(zone,
      enTete('Comptez les livres sur les tablettes. Vos comptes restent sur cet appareil jusqu\'à la validation, même si vous fermez la page. La déconnexion les efface.'),
      livres.length ? formulaire : vide('Aucun livre à compter', 'Aucun livre n\'a de stock suivi.'));
    dessinerTableau();
    majProgres();
  }

  let rechargement = null;
  return {
    surPouls(cles) {
      if (!rafraichir || rechargement || !cles.some((c) => ['stock', 'catalogue', 'commandes'].includes(c))) return;
      const anciensIds = livres.map((l) => String(l.livre_id));
      rechargement = obtenir('stock')
        .then((reponse) => {
          if (!zone.isConnected) return;
          recevoir(reponse);
          // L'écran était vide (aucun livre suivi) : on le bâtit en entier.
          if (!anciensIds.length) dessiner();
          else rafraichir(anciensIds);
        })
        .catch(() => {
          // Réseau coupé : on garde l'écran tel quel, le prochain pouls réessaiera.
        })
        .finally(() => { rechargement = null; });
    },
  };
}
