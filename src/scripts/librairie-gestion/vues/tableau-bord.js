// Tableau de bord : ce qui demande de l'attention aujourd'hui (commandes à
// préparer, messages, stock faible), les ventes de la période, la courbe des
// 30 derniers jours, les meilleurs titres et l'activité récente, en direct.

import { h, remplacer } from '../../librairie/commun/dom.js';
import { icone } from '../../librairie/commun/icones.js';
import {
  prix, date, jourMois, relatif, pluriel, nombre, aujourdhui,
} from '../../librairie/commun/format.js';
import { obtenir } from '../api.js';
import { etat as etatGlobal, peut } from '../etat.js';
import { majParams } from '../routeur.js';
import {
  lienBouton, carte, squeletteCartes, squelette, erreurChargement, aide, onglets,
} from '../ui/elements.js';
import { barres } from '../ui/graphique.js';
import { chargeurUnique, estAnnulation, titreAvecSerie } from './partage.js';

const PERIODES = [
  { cle: 'jour', texte: 'Aujourd\'hui', precedente: 'hier' },
  { cle: 'semaine', texte: 'Cette semaine', precedente: 'la semaine dernière' },
  { cle: 'mois', texte: 'Ce mois', precedente: 'le mois dernier' },
  { cle: 'annee', texte: 'Cette année', precedente: 'l\'an dernier' },
];

function salutation() {
  const heure = Number(new Intl.DateTimeFormat('fr-CA', { hour: 'numeric', hourCycle: 'h23', timeZone: 'America/Toronto' }).format(new Date()));
  return heure >= 18 || heure < 4 ? 'Bonsoir' : 'Bonjour';
}

export function monter(conteneur, { params }) {
  let periode = PERIODES.some((p) => p.cle === params.periode) ? params.periode : 'jour';
  let donnees = null;
  const charger = chargeurUnique();

  const zoneOnglets = h('div');
  const zoneChiffres = h('div', {}, squeletteCartes(4));
  const zoneCorps = h('div', { class: 'g-colonnes' },
    h('div', { class: 'g-carte' }, squelette(6)),
    h('div', { class: 'g-carte' }, squelette(6)));

  const prenom = (etatGlobal.utilisateur?.nom || '').split(' ')[0];
  const actions = [
    peut('caisse.utiliser') ? lienBouton('Caisse', '#/caisse', { type: 'or', icone: 'caisse' }) : null,
    peut('commandes.gerer') ? lienBouton('Commande par téléphone', '#/commandes/nouvelle', { icone: 'telephone' }) : null,
    peut('stock.gerer') ? lienBouton('Recevoir des livres', '#/stock/reception', { icone: 'stock' }) : null,
  ].filter(Boolean);

  conteneur.append(h('div', { class: 'g-page' },
    h('header', { class: 'g-page-entete' },
      h('div', { class: 'g-page-titres' },
        h('h1', { class: 'g-page-titre' }, `${salutation()}${prenom ? ` ${prenom}` : ''}`),
        h('p', { class: 'g-page-sous-titre' }, `Aujourd'hui, ${date(aujourdhui())}`)),
      actions.length ? h('div', { class: 'g-page-actions' }, actions) : null),
    zoneOnglets,
    zoneChiffres,
    zoneCorps));

  function dessinerOnglets() {
    remplacer(zoneOnglets, onglets(PERIODES, periode, {
      etiquette: 'Période',
      surChoix: (cle) => majParams({ periode: cle === 'jour' ? null : cle }, { remplacer: true }),
    }));
  }

  function kpi({ libelle, valeur, note, icone: nomIcone, href, accent = false, alerte = false, tendance = null }) {
    const contenu = [
      h('span', { class: 'g-kpi-libelle' }, nomIcone ? icone(nomIcone, { taille: 18 }) : null, libelle),
      h('span', { class: 'g-kpi-valeur' }, valeur),
      tendance,
      note ? h('span', { class: 'g-kpi-note' }, note) : null,
    ];
    const classe = ['g-carte', 'g-kpi', accent && 'g-kpi-accent', alerte && 'g-kpi-alerte'];
    return href ? h('a', { class: classe, href }, contenu) : h('div', { class: classe }, contenu);
  }

  function tendance(actuel, precedent) {
    if (!Number.isFinite(actuel) || !Number.isFinite(precedent)) return null;
    const infoPeriode = PERIODES.find((p) => p.cle === periode);
    if (precedent === 0) {
      return actuel > 0 ? h('span', { class: 'g-kpi-tendance est-hausse' }, icone('croissance', { taille: 14 }), `rien ${infoPeriode.precedente}`) : null;
    }
    const ecart = Math.round(((actuel - precedent) / precedent) * 100);
    if (ecart === 0) return h('span', { class: 'g-kpi-tendance' }, `comme ${infoPeriode.precedente}`);
    return h('span', { class: ['g-kpi-tendance', ecart > 0 ? 'est-hausse' : 'est-baisse'] },
      icone(ecart > 0 ? 'croissance' : 'baisse', { taille: 14 }),
      `${ecart > 0 ? '+' : ''}${ecart} % par rapport à ${infoPeriode.precedente}`);
  }

  function dessinerChiffres() {
    const c = donnees.chiffres || {};
    const libellePeriode = PERIODES.find((p) => p.cle === periode).texte.toLowerCase();
    const cartes = [
      c.ventes_cents !== null && c.ventes_cents !== undefined ? kpi({
        libelle: `Ventes, ${libellePeriode}`,
        valeur: prix(c.ventes_cents),
        icone: 'argent',
        accent: true,
        tendance: tendance(c.ventes_cents, c.ventes_precedente_cents),
        note: Number.isFinite(c.nb_ventes) ? pluriel(c.nb_ventes, 'vente') : null,
      }) : null,
      (c.ventes_cents === null || c.ventes_cents === undefined) && Number.isFinite(c.nb_ventes) ? kpi({
        libelle: `Ventes, ${libellePeriode}`,
        valeur: nombre(c.nb_ventes),
        icone: 'argent',
        accent: true,
        note: 'Montant non visible pour votre rôle',
      }) : null,
      c.encaisse_cents !== null && c.encaisse_cents !== undefined
        ? kpi({ libelle: 'Argent reçu', valeur: prix(c.encaisse_cents), icone: 'caisse', note: 'Tous modes, remboursements déduits' })
        : null,
      kpi({
        libelle: 'À préparer', valeur: nombre(c.commandes_a_preparer ?? 0), icone: 'commandes', href: '#/commandes?statut=recue',
        alerte: (c.commandes_a_preparer ?? 0) > 0, note: 'Livres réservés, à rassembler',
      }),
      kpi({ libelle: 'Prêtes à récupérer', valeur: nombre(c.commandes_pretes ?? 0), icone: 'cadeau', href: '#/commandes?statut=prete', note: 'Attendent leur client' }),
      kpi({ libelle: 'En attente d\'un livre', valeur: nombre(c.commandes_en_attente_stock ?? 0), icone: 'horloge', href: '#/commandes?statut=en_attente_stock', note: 'Servies à la prochaine réception' }),
      kpi({
        libelle: 'Messages non lus', valeur: nombre(c.messages_non_lus ?? etatGlobal.compteurs.messages_non_lus ?? 0), icone: 'courriel', href: '#/messages?non_lus=1',
        alerte: (c.messages_non_lus ?? 0) > 0,
      }),
      c.a_recevoir_cents !== null && c.a_recevoir_cents !== undefined
        ? kpi({ libelle: 'À recevoir', valeur: prix(c.a_recevoir_cents), icone: 'compta', note: 'Livres remis, pas encore payés' })
        : null,
      kpi({ libelle: 'Stock faible', valeur: nombre(c.livres_stock_faible ?? 0), icone: 'stock', href: '#/stock?faible=1', alerte: (c.livres_stock_faible ?? 0) > 0, note: 'Livres sous leur seuil' }),
      c.valeur_stock_cents !== null && c.valeur_stock_cents !== undefined
        ? kpi({ libelle: 'Valeur du stock', valeur: prix(c.valeur_stock_cents), icone: 'livres', note: 'Au prix coûtant' })
        : null,
    ].filter(Boolean);
    remplacer(zoneChiffres, h('div', { class: 'g-grille g-grille-kpi' }, cartes));
  }

  function dessinerCorps() {
    const serie = donnees.serie || [];
    const serieVisible = serie.length && serie.some((p) => p.ventes_cents !== null && p.ventes_cents !== undefined);
    const meilleurs = donnees.meilleurs || [];
    const faibles = donnees.stock_faible || [];
    const aParaitre = donnees.a_paraitre || [];
    const activite = donnees.activite || [];

    remplacer(zoneCorps,
      h('div', { class: 'g-pile' },
        serieVisible ? carte({
          titre: 'Ventes des 30 derniers jours',
          aide: 'Montant des livres remis chaque jour, rabais déduits.',
          corps: barres(serie),
        }) : null,
        carte({
          titre: 'Meilleurs titres',
          aide: `Livres les plus remis, ${PERIODES.find((p) => p.cle === periode).texte.toLowerCase()}.`,
          corps: meilleurs.length
            ? h('ol', { class: 'g-liste g-classement' }, meilleurs.map((m, i) => h('li', {},
              h('a', { class: 'g-liste-item', href: `#/catalogue/${m.livre_id}` },
                h('span', { class: 'g-rang' }, String(i + 1)),
                h('span', { class: 'g-liste-item-textes' }, h('span', { class: 'g-liste-item-titre' }, titreAvecSerie(m)), h('span', { class: 'g-liste-item-sous' }, pluriel(m.quantite, 'exemplaire'))),
                m.ventes_cents !== null && m.ventes_cents !== undefined ? h('span', { class: 'g-liste-item-valeur' }, prix(m.ventes_cents)) : null))))
            : h('p', { class: 'g-secondaire' }, 'Aucune vente sur cette période pour le moment.'),
        })),
      h('div', { class: 'g-pile' },
        carte({
          titre: 'Activité récente',
          classe: 'g-carte-activite',
          corps: activite.length
            ? h('ol', { class: 'g-chronologie' }, activite.slice(0, 12).map((a) => h('li', {},
              h('p', { class: 'g-chronologie-texte' }, a.texte),
              h('p', { class: 'g-chronologie-meta' }, [relatif(a.date), a.utilisateur].filter(Boolean).join(', ')))))
            : h('p', { class: 'g-secondaire' }, 'Rien de neuf pour le moment.'),
        }),
        faibles.length ? carte({
          titre: 'Stock faible',
          actions: [lienBouton('Voir le stock', '#/stock?faible=1', { type: 'fantome', petit: true })],
          corps: h('ul', { class: 'g-liste' }, faibles.slice(0, 6).map((l) => h('li', {},
            h('a', { class: 'g-liste-item', href: `#/catalogue/${l.livre_id}` },
              h('span', { class: 'g-liste-item-textes' }, h('span', { class: 'g-liste-item-titre' }, titreAvecSerie(l)), h('span', { class: 'g-liste-item-sous' }, `Seuil : ${l.seuil}`)),
              h('span', { class: ['g-liste-item-valeur', l.disponible <= 0 ? 'g-rouge' : 'g-orange-texte'] }, l.disponible <= 0 ? 'Épuisé' : `${l.disponible} en stock`))))),
        }) : null,
        aParaitre.length ? carte({
          titre: 'À paraître',
          corps: h('ul', { class: 'g-liste' }, aParaitre.slice(0, 6).map((l) => h('li', {},
            h('a', { class: 'g-liste-item', href: `#/catalogue/${l.livre_id}` },
              h('span', { class: 'g-liste-item-textes' }, h('span', { class: 'g-liste-item-titre' }, titreAvecSerie(l)), h('span', { class: 'g-liste-item-sous' }, l.date_sortie ? `Sortie le ${jourMois(l.date_sortie)}` : 'Date à venir')),
              h('span', { class: 'g-liste-item-valeur' }, pluriel(l.reservations || 0, 'réservation')))))),
        }) : null,
        !peut('compta.voir') ? aide('Les montants détaillés (argent reçu, valeur du stock) sont visibles par les personnes qui ont accès à la comptabilité.') : null));
  }

  async function recharger({ silencieux = false } = {}) {
    if (!silencieux) {
      remplacer(zoneChiffres, squeletteCartes(4));
    }
    try {
      donnees = await charger((signal) => obtenir('tableau', { periode }, { signal }));
      dessinerChiffres();
      dessinerCorps();
    } catch (erreur) {
      if (estAnnulation(erreur) || (silencieux && donnees)) return;
      remplacer(zoneChiffres, h('div', { class: 'g-carte' }, erreurChargement(erreur.message, () => recharger())));
      remplacer(zoneCorps);
    }
  }

  dessinerOnglets();
  recharger();

  return {
    surParams(nouveaux) {
      periode = PERIODES.some((p) => p.cle === nouveaux.periode) ? nouveaux.periode : 'jour';
      dessinerOnglets();
      recharger();
    },
    surPouls(cles) {
      if (cles.some((c) => ['commandes', 'stock', 'compta', 'messages', 'catalogue', 'messages_non_lus'].includes(c))) recharger({ silencieux: true });
    },
  };
}
