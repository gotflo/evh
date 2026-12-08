// Réglages de la librairie (administrateur) : boutique ouverte ou fermée,
// coordonnées, modes de retrait, paiement, règles des commandes, caisse,
// membres qui reçoivent les courriels et ce que la librairie fait toute
// seule. Aucune taxe : la librairie n'en perçoit pas.

import { h, remplacer } from '../../librairie/commun/dom.js';
import { dateHeure, normaliser } from '../../librairie/commun/format.js';
import { MODE_PAIEMENT } from '../../librairie/commun/libelles.js';
import { obtenir, poster, ErreurApi } from '../api.js';
import { reglagesPublics, poulsMaintenant } from '../etat.js';
import {
  entetePage, carte, bouton, chargement, erreurChargement, bandeau, aide, pendant,
} from '../ui/elements.js';
import {
  champ, caseACocher, interrupteur, rangee, zoneMessage, effacerErreurs, erreurChamp, afficherErreurs, messageFormulaire,
} from '../ui/champs.js';
import { confirmer } from '../ui/modale.js';
import { succes } from '../ui/toasts.js';
import { traiterErreur } from '../ui/erreurs.js';

const COURRIEL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function copie(objet) {
  return JSON.parse(JSON.stringify(objet ?? {}));
}

/** Clé technique d'un nouveau mode de retrait, tirée de son libellé. */
function cleDepuis(texte, prises) {
  const base = normaliser(texte).replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30) || 'retrait';
  let cle = base;
  let n = 2;
  while (prises.has(cle)) cle = `${base}_${n++}`;
  return cle;
}

const AUTOMATISMES = {
  prete_auto: true, annulation_oubli: true, resume_matin: true, bilan_mensuel: true, interac_auto: true,
};

export function monter(conteneur) {
  let original = null;
  let membres = [];
  let boite = { active: false, adresse: null };
  let modes = [];
  let modifie = false;
  let changeAilleurs = false;

  const zone = h('div', { class: 'g-page g-page-etroite' },
    entetePage('Réglages', { sousTitre: 'Comment la librairie fonctionne pour les clients et pour l\'équipe.' }),
    h('div', { class: 'g-carte' }, chargement('Chargement des réglages')));
  conteneur.append(zone);

  async function charger() {
    try {
      const reponse = await obtenir('reglages');
      original = copie(reponse.reglages);
      membres = reponse.membres || [];
      boite = reponse.boite || boite;
      modifie = false;
      changeAilleurs = false;
      dessiner();
    } catch (erreur) {
      remplacer(zone, entetePage('Réglages'), h('div', { class: 'g-carte' }, erreurChargement(erreur.message, charger)));
    }
  }

  function dessiner() {
    const r = original;
    modes = (r.modes_retrait || []).map((m) => ({ ...m, actif: m.actif !== false, nouveau: false }));
    const surPlace = r.paiement?.sur_place || {};
    const interac = r.paiement?.interac || {};
    const modesSurPlace = new Set(surPlace.modes || []);
    const avertis = new Set(r.membres_avertis || []);
    const bilan = new Set(r.bilan_membres || []);
    const auto = { ...AUTOMATISMES, ...(r.automatismes || {}) };
    const delai = r.delai_retrait_jours ?? 21;
    const membreTexte = (m) => `${m.nom} (${m.courriel}), ${m.role_libelle.toLowerCase()}${m.invitation ? ', invitation pas encore acceptée' : ''}`;

    const zoneModes = h('div', { class: 'g-modes-retrait' });
    const zoneAlerte = h('div');
    const boutonEnregistrer = bouton('Enregistrer', { type: 'primaire', soumettre: true, icone: 'coche' });
    const boutonAnnuler = bouton('Annuler les changements', { type: 'fantome', onClick: annulerChangements });
    const etatBarre = h('p', { class: 'g-secondaire' }, r.modifie_le ? `Enregistré le ${dateHeure(r.modifie_le)}` : '');

    const formulaire = h('form', { class: 'g-form g-pile g-reglages', novalidate: true },
      zoneMessage(),
      zoneAlerte,

      carte({
        titre: 'Boutique en ligne',
        corps: [
          interrupteur({
            libelle: 'Boutique ouverte', nom: 'boutique_ouverte', coche: r.boutique_ouverte !== false, aide: 'Fermée, le catalogue reste visible mais personne ne peut commander en ligne.',
          }),
          champ({
            libelle: 'Message en haut de la librairie', nom: 'message', type: 'textarea', rangees: 2, longueurMax: 300, valeur: r.message, aide: 'Par exemple : pas de retrait le 25 décembre. Laissez vide pour ne rien afficher.',
          }),
          champ({ libelle: 'Nom de la librairie', nom: 'nom', requis: true, longueurMax: 120, valeur: r.nom, aide: 'Affiché sur le site, les courriels et les reçus.' }),
        ],
      }),

      carte({
        titre: 'Coordonnées',
        corps: [
          rangee(
            champ({ libelle: 'Courriel de contact', nom: 'contact_courriel', type: 'email', inputmode: 'email', longueurMax: 254, valeur: r.contact?.courriel }),
            champ({ libelle: 'Téléphone de contact', nom: 'contact_telephone', type: 'tel', inputmode: 'tel', longueurMax: 40, valeur: r.contact?.telephone })),
          champ({
            libelle: 'Adresse de réponse des courriels', nom: 'courriel_reponse', type: 'email', inputmode: 'email', longueurMax: 254, valeur: r.courriel_reponse,
            aide: boite.active
              ? `Les réponses aux courriels des commandes arrivent dans la boîte de la librairie (${boite.adresse}), qui les range toute seule. Cette adresse sert aux autres courriels.`
              : 'Quand un client répond à un courriel de la librairie, sa réponse arrive à cette adresse.',
          }),
        ],
      }),

      carte({
        titre: 'Retrait des commandes',
        aide: 'Où et quand les clients viennent chercher leurs livres. Un mode désactivé n\'est plus proposé, mais les commandes passées le gardent.',
        corps: [
          zoneModes,
          h('div', { class: 'g-actions-debut' }, bouton('Ajouter un mode de retrait', { type: 'secondaire', petit: true, icone: 'plus', onClick: ajouterMode })),
          champ({
            libelle: 'Jours pour venir chercher une commande prête', nom: 'delai_retrait_jours', type: 'number', min: 1, max: 365, inputmode: 'numeric', requis: true, valeur: r.delai_retrait_jours ?? 21, classe: 'g-champ-court', aide: 'Un rappel part tout seul à la moitié de ce délai.',
          }),
        ],
      }),

      carte({
        titre: 'Paiement',
        corps: [
          interrupteur({ libelle: 'Paiement sur place, au retrait', nom: 'sur_place_actif', coche: surPlace.actif !== false }),
          h('fieldset', { class: 'g-champ g-cases-ligne' },
            h('legend', { class: 'g-champ-libelle' }, 'Moyens acceptés sur place'),
            Object.entries(MODE_PAIEMENT).map(([cle, texte]) => caseACocher({ libelle: texte, nom: `sur_place_mode_${cle}`, coche: modesSurPlace.has(cle) }))),
          h('hr', { class: 'g-separateur' }),
          interrupteur({
            libelle: 'Virement Interac à l\'avance', nom: 'interac_actif', coche: Boolean(interac.actif),
            aide: boite.active
              ? 'Le client voit l\'adresse et les consignes après sa commande. Les avis de virement qui arrivent dans la boîte de la librairie sont reconnus tout seuls (voir plus bas).'
              : 'Le client voit l\'adresse et les consignes après sa commande. L\'équipe enregistre le paiement à réception du virement.',
          }),
          champ({ libelle: 'Adresse qui reçoit les virements', nom: 'paiement_interac_courriel', type: 'email', inputmode: 'email', longueurMax: 254, valeur: interac.courriel }),
          champ({ libelle: 'Consignes pour le virement', nom: 'paiement_interac_consignes', type: 'textarea', rangees: 2, longueurMax: 500, valeur: interac.consignes }),
        ],
      }),

      carte({
        titre: 'Commandes',
        corps: [
          champ({
            libelle: 'Exemplaires d\'un même livre par commande', nom: 'limite_par_livre', type: 'number', min: 1, max: 99, inputmode: 'numeric', requis: true, valeur: r.limite_par_livre ?? 10, classe: 'g-champ-court', aide: 'Limite par défaut. Une fiche de livre peut fixer sa propre limite.',
          }),
          interrupteur({
            libelle: 'Les clients peuvent annuler eux-mêmes', nom: 'annulation_client', coche: r.annulation_client !== false, aide: 'Depuis leur page de suivi, tant que rien n\'est payé ni remis.',
          }),
        ],
      }),

      carte({
        titre: 'Caisse',
        corps: [
          champ({
            libelle: 'Rabais permis aux vendeurs', nom: 'rabais_max_vendeur_pct', type: 'number', min: 0, max: 100, inputmode: 'numeric', requis: true, valeur: r.rabais_max_vendeur_pct ?? 10, suffixe: '%', classe: 'g-champ-court', aide: 'Plus haut rabais qu\'une personne au rôle vendeur peut accorder à la caisse. Les gestionnaires et administrateurs ne sont pas limités.',
          }),
        ],
      }),

      carte({
        titre: 'Courriels de l\'équipe',
        aide: 'Les personnes cochées reçoivent les courriels de la librairie à l\'adresse de leur compte : nouvelles commandes, messages des clients, virements à vérifier, résumé du matin. Une ou deux personnes suffisent. Chaque courriel a ses boutons pour agir en un clic.',
        corps: [
          h('fieldset', { class: 'g-champ g-cases-pile' },
            h('legend', { class: 'g-champ-libelle' }, 'Qui reçoit les courriels'),
            membres.length
              ? membres.map((m) => caseACocher({ libelle: membreTexte(m), nom: `avertir_${m.id}`, coche: avertis.has(m.id) }))
              : h('p', { class: 'g-secondaire' }, 'Aucun membre actif. Invitez l\'équipe dans l\'écran Équipe.'),
            h('p', { class: 'g-champ-erreur', 'aria-live': 'polite', 'data-erreur': 'membres_avertis' })),
          champ({
            libelle: 'Autres adresses', nom: 'notifications_equipe', type: 'textarea', rangees: 2, valeur: (r.notifications_equipe || []).join('\n'), aide: 'Pour quelqu\'un qui n\'a pas de compte. Une adresse par ligne.',
          }),
          h('fieldset', { class: 'g-champ g-cases-pile' },
            h('legend', { class: 'g-champ-libelle' }, 'Qui reçoit le bilan du mois'),
            membres.filter((m) => m.compta).map((m) => caseACocher({ libelle: membreTexte(m), nom: `bilan_${m.id}`, coche: bilan.has(m.id) })),
            h('p', { class: 'g-champ-aide' }, 'Personne de coché : le bilan part aux comptables de l\'équipe.'),
            h('p', { class: 'g-champ-erreur', 'aria-live': 'polite', 'data-erreur': 'bilan_membres' })),
        ],
      }),

      carte({
        titre: 'Ce que la librairie fait toute seule',
        corps: [
          interrupteur({
            libelle: 'Commande prête toute seule', nom: 'auto_prete_auto', coche: auto.prete_auto, aide: 'Quand tous les livres d\'une commande sont en stock, elle est marquée prête et le client est prévenu. Il reste à mettre ses livres de côté. Le client peut encore l\'annuler en ligne tant que rien n\'est payé ni remis.',
          }),
          interrupteur({
            libelle: 'Annuler les commandes oubliées', nom: 'auto_annulation_oubli', coche: auto.annulation_oubli, aide: `Après ${delai} jours sans retrait, le client reçoit un dernier avis. Sans nouvelles une semaine plus tard, la commande est annulée et les livres reviennent en vente. Jamais pour une commande payée ou sans courriel : elle apparaît dans le résumé du matin, avec le numéro à appeler.`,
          }),
          interrupteur({
            libelle: 'Résumé du matin', nom: 'auto_resume_matin', coche: auto.resume_matin, aide: 'Vers 7 h, les personnes cochées reçoivent ce qui attend : commandes à préparer, messages sans réponse, virements attendus, clients à appeler. Rien à faire, pas de courriel.',
          }),
          interrupteur({
            libelle: 'Bilan du mois', nom: 'auto_bilan_mensuel', coche: auto.bilan_mensuel, aide: 'Le 1er de chaque mois, le résumé du mois passé avec les fichiers des ventes, des paiements et des dépenses.',
          }),
          interrupteur({
            libelle: 'Enregistrer les virements Interac tout seuls', nom: 'auto_interac_auto', coche: auto.interac_auto,
            aide: 'Un avis Interac authentifié, déjà déposé, qui désigne une seule commande (numéro de commande ou de téléphone dans le message, ou nom et montant exact) est enregistré, et le client reçoit son reçu. Sinon, les personnes cochées reçoivent un courriel pour confirmer d\'un clic.',
          }),
          boite.active
            ? bandeau(`Boîte de réception branchée : ${boite.adresse}. Les réponses des clients arrivent dans le fil de leur commande, et une réponse d'un membre à un courriel de la librairie part au client.`, { type: 'succes' })
            : bandeau('La boîte de réception de la librairie n\'est pas encore branchée : les réponses aux courriels et les avis Interac ne peuvent pas encore être lus par la plateforme.', { type: 'info' }),
        ],
      }),

      h('div', { class: 'g-barre-enregistrer' }, etatBarre, boutonAnnuler, boutonEnregistrer));

    function majModes() {
      remplacer(zoneModes, modes.map((m, i) => {
        const entreeLibelle = h('input', { class: 'g-entree', name: `modes_retrait_${i}_libelle`, maxlength: 120, 'aria-label': 'Nom du mode de retrait', placeholder: 'À l\'église, après le culte du dimanche' });
        entreeLibelle.value = m.libelle || '';
        entreeLibelle.addEventListener('input', () => { m.libelle = entreeLibelle.value; });
        const entreeDetails = h('input', { class: 'g-entree', name: `modes_retrait_${i}_details`, maxlength: 200, 'aria-label': 'Adresse ou précisions', placeholder: 'Adresse ou précisions (facultatif)' });
        entreeDetails.value = m.details || '';
        entreeDetails.addEventListener('input', () => { m.details = entreeDetails.value; });
        const actif = h('input', { type: 'checkbox', role: 'switch', checked: m.actif, 'aria-label': `Proposer ce mode : ${m.libelle || 'nouveau mode'}` });
        actif.addEventListener('change', () => { m.actif = actif.checked; });
        return h('div', { class: ['g-mode-retrait', !m.actif && 'est-inactif'] },
          h('div', { class: 'g-mode-retrait-champs' },
            h('div', { class: 'g-champ' }, entreeLibelle, h('p', { class: 'g-champ-erreur', 'aria-live': 'polite' })),
            h('div', { class: 'g-champ' }, entreeDetails, h('p', { class: 'g-champ-erreur', 'aria-live': 'polite' }))),
          h('div', { class: 'g-mode-retrait-outils' },
            h('label', { class: 'g-inter g-inter-compact' }, h('span', { class: 'g-inter-libelle' }, 'Proposé'), actif, h('span', { class: 'g-inter-glissiere', 'aria-hidden': 'true' })),
            m.nouveau ? bouton('', {
              type: 'fantome', icone: 'corbeille', titre: 'Retirer ce mode', petit: true, onClick: () => { modes.splice(i, 1); marquer(); majModes(); },
            }) : null));
      }));
    }

    function ajouterMode() {
      modes.push({ cle: null, libelle: '', details: '', actif: true, nouveau: true });
      marquer();
      majModes();
      zoneModes.lastElementChild?.querySelector('input')?.focus();
    }

    function marquer() {
      modifie = true;
      etatBarre.textContent = 'Changements non enregistrés';
    }

    async function annulerChangements() {
      if (!modifie) return;
      const ok = await confirmer({ titre: 'Annuler les changements ?', message: 'Les réglages reviendront à leur dernière version enregistrée.', ok: 'Annuler les changements', annuler: 'Garder mes changements' });
      if (ok) {
        modifie = false;
        dessiner();
      }
    }

    /** Construit l'objet envoyé, ou null si une saisie est à corriger (erreurs affichées). */
    function lire() {
      const el = formulaire.elements;
      let ok = true;
      const erreur = (nom, texte) => {
        erreurChamp(formulaire, nom, texte);
        ok = false;
      };
      const entier = (nom, min, max, texte) => {
        const v = el[nom].value.trim();
        if (!/^\d+$/.test(v) || Number(v) < min || Number(v) > max) {
          erreur(nom, texte);
          return null;
        }
        return Number(v);
      };
      const courriel = (nom, requis = false) => {
        const v = el[nom].value.trim();
        if (!v) {
          if (requis) erreur(nom, 'Cette adresse est obligatoire.');
          return null;
        }
        if (!COURRIEL.test(v)) erreur(nom, 'Cette adresse de courriel n\'est pas valide.');
        return v;
      };

      const nom = el.nom.value.trim();
      if (!nom) erreur('nom', 'Le nom de la librairie est obligatoire.');

      const prises = new Set(modes.filter((m) => m.cle).map((m) => m.cle));
      const modesRetrait = modes.map((m, i) => {
        const libelle = (m.libelle || '').trim();
        if (!libelle) erreur(`modes_retrait_${i}_libelle`, 'Donnez un nom à ce mode de retrait.');
        let { cle } = m;
        if (!cle) {
          cle = cleDepuis(libelle, prises);
          prises.add(cle);
        }
        return {
          cle, libelle, details: (m.details || '').trim() || null, actif: Boolean(m.actif),
        };
      });
      if (!modesRetrait.some((m) => m.actif)) {
        messageFormulaire(formulaire, 'Gardez au moins un mode de retrait proposé, sinon personne ne pourra commander.');
        ok = false;
      }

      const modesSur = Object.keys(MODE_PAIEMENT).filter((cle) => el[`sur_place_mode_${cle}`].checked);
      const surPlaceActif = el.sur_place_actif.checked;
      if (surPlaceActif && !modesSur.length) erreur('sur_place_mode_comptant', 'Cochez au moins un moyen accepté sur place.');
      const interacActif = el.interac_actif.checked;
      const interacCourriel = courriel('paiement_interac_courriel', interacActif);
      if (!surPlaceActif && !interacActif) {
        messageFormulaire(formulaire, 'Gardez au moins une façon de payer : sur place ou par virement Interac.');
        ok = false;
      }

      const adresses = el.notifications_equipe.value.split(/[\n,;]+/).map((a) => a.trim()).filter(Boolean);
      const fausses = adresses.filter((a) => !COURRIEL.test(a));
      if (fausses.length) erreur('notifications_equipe', `Adresse à corriger : ${fausses.join(', ')}`);

      const resultat = {
        boutique_ouverte: el.boutique_ouverte.checked,
        message: el.message.value.trim() || null,
        nom,
        contact: { courriel: courriel('contact_courriel'), telephone: el.contact_telephone.value.trim() || null },
        courriel_reponse: courriel('courriel_reponse'),
        modes_retrait: modesRetrait,
        delai_retrait_jours: entier('delai_retrait_jours', 1, 365, 'Indiquez un nombre de jours entre 1 et 365.'),
        paiement: {
          sur_place: { actif: surPlaceActif, modes: modesSur },
          interac: { actif: interacActif, courriel: interacCourriel, consignes: el.paiement_interac_consignes.value.trim() || null },
        },
        limite_par_livre: entier('limite_par_livre', 1, 99, 'Indiquez un nombre entre 1 et 99.'),
        annulation_client: el.annulation_client.checked,
        rabais_max_vendeur_pct: entier('rabais_max_vendeur_pct', 0, 100, 'Indiquez un pourcentage entier entre 0 et 100.'),
        notifications_equipe: [...new Set(adresses.map((a) => a.toLowerCase()))],
        membres_avertis: membres.filter((m) => el[`avertir_${m.id}`]?.checked).map((m) => m.id),
        bilan_membres: membres.filter((m) => m.compta && el[`bilan_${m.id}`]?.checked).map((m) => m.id),
        automatismes: Object.fromEntries(Object.keys(AUTOMATISMES).map((cle) => [cle, el[`auto_${cle}`].checked])),
      };
      if (resultat.membres_avertis.length > 5) {
        messageFormulaire(formulaire, 'Cochez au plus cinq personnes pour les courriels de l\'équipe.');
        ok = false;
      }
      return ok ? resultat : null;
    }

    formulaire.addEventListener('input', marquer);
    formulaire.addEventListener('change', marquer);
    formulaire.addEventListener('submit', async (evenement) => {
      evenement.preventDefault();
      effacerErreurs(formulaire);
      const corps = lire();
      if (!corps) {
        formulaire.querySelector('[aria-invalid="true"]')?.focus();
        return;
      }
      await pendant(boutonEnregistrer, async () => {
        try {
          const reponse = await poster('reglages/enregistrer', corps);
          original = copie(reponse.reglages ?? { ...original, ...corps });
          membres = reponse.membres || membres;
          boite = reponse.boite || boite;
          modifie = false;
          changeAilleurs = false;
          reglagesPublics(true).catch(() => {});
          poulsMaintenant();
          dessiner();
          succes('Réglages enregistrés', { texte: corps.boutique_ouverte ? null : 'La boutique en ligne est fermée aux commandes.' });
        } catch (erreur) {
          if (erreur instanceof ErreurApi && erreur.statut === 422 && erreur.erreurs) {
            afficherErreurs(formulaire, erreur.erreurs, erreur.message);
            return;
          }
          traiterErreur(erreur, { formulaire });
        }
      });
    });

    remplacer(zone,
      entetePage('Réglages', { sousTitre: 'Comment la librairie fonctionne pour les clients et pour l\'équipe.' }),
      original.boutique_ouverte === false ? bandeau('La boutique en ligne est fermée : personne ne peut commander pour le moment.', { type: 'attention' }) : null,
      formulaire,
      aide('Aucune taxe n\'est perçue sur les livres : le total d\'une commande est le prix des livres, moins un rabais s\'il y en a un.'));
    majModes();

    signalerChangementAilleurs = () => {
      remplacer(zoneAlerte, bandeau('Quelqu\'un d\'autre vient d\'enregistrer les réglages. Enregistrer maintenant remplacera ses changements.', {
        type: 'attention',
        action: bouton('Voir sa version', { type: 'secondaire', petit: true, onClick: charger }),
      }));
    };
    if (changeAilleurs) signalerChangementAilleurs();
  }

  let signalerChangementAilleurs = () => {};

  charger();

  return {
    surPouls(cles) {
      if (!cles.includes('reglages') || !original) return;
      if (!modifie) charger();
      else {
        changeAilleurs = true;
        signalerChangementAilleurs();
      }
    },
    peutQuitter: () => !modifie,
  };
}
