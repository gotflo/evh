// Calculs purs de la gestion (sans DOM), testés par tests/librairie/gestion-calculs.test.mjs.
// Le serveur refait toujours ses propres calculs : ceux-ci servent à guider la saisie.

/** Lit « #/commandes?statut=recue&commande=12 » et renvoie { chemin, params }. */
export function lireHash(hash) {
  const brut = String(hash ?? '').replace(/^#/, '');
  const [cheminBrut, requete = ''] = brut.split('?');
  let chemin = cheminBrut || '/';
  if (!chemin.startsWith('/')) chemin = `/${chemin}`;
  if (chemin.length > 1) chemin = chemin.replace(/\/+$/, '');
  const params = {};
  for (const [cle, valeur] of new URLSearchParams(requete)) params[cle] = valeur;
  return { chemin, params };
}

/** Construit « #/chemin?a=1 » en ignorant les paramètres vides. */
export function construireHash(chemin, params = {}) {
  const recherche = new URLSearchParams();
  for (const [cle, valeur] of Object.entries(params)) {
    if (valeur === undefined || valeur === null || valeur === '' || valeur === false) continue;
    recherche.set(cle, String(valeur));
  }
  const requete = recherche.toString();
  return `#${chemin || '/'}${requete ? `?${requete}` : ''}`;
}

/** Somme d'une liste de nombres (les valeurs non numériques comptent pour 0). */
export function somme(valeurs) {
  return valeurs.reduce((total, v) => total + (Number.isFinite(v) ? v : 0), 0);
}

/** Sous-total d'un panier de caisse : [{ prix_unitaire_cents, quantite }]. */
export function sousTotal(lignes) {
  return somme(lignes.map((l) => (l.prix_unitaire_cents || 0) * (l.quantite || 0)));
}

/** Rabais maximal permis en cents pour un pourcentage plafond (arrondi vers le bas). */
export function rabaisMaximal(sousTotalCents, pourcent) {
  if (!Number.isFinite(pourcent) || pourcent < 0) return 0;
  return Math.floor((sousTotalCents * Math.min(pourcent, 100)) / 100);
}

/** Rabais en cents à partir d'une saisie en pourcentage. */
export function rabaisDepuisPourcent(sousTotalCents, pourcent) {
  if (!Number.isFinite(pourcent) || pourcent <= 0) return 0;
  return Math.round((sousTotalCents * Math.min(pourcent, 100)) / 100);
}

/**
 * Totaux d'une vente au comptoir. Aucune taxe : total = sous-total - rabais.
 * rabais : { type: 'montant' | 'pourcent', valeur } (cents ou pour cent).
 * plafondPct : rabais maximal en pour cent (rôle vendeur), null sans plafond.
 */
export function totauxVente(brut, rabais = {}, plafondPct = null) {
  let montant = rabais?.type === 'pourcent'
    ? rabaisDepuisPourcent(brut, rabais.valeur)
    : Math.min(brut, Math.max(0, Number.isFinite(rabais?.valeur) ? rabais.valeur : 0));
  const plafond = Number.isFinite(plafondPct) ? rabaisMaximal(brut, plafondPct) : brut;
  const plafonne = montant > plafond;
  if (plafonne) montant = plafond;
  return {
    brut, rabais: montant, total: Math.max(0, brut - montant), plafond, plafonne,
  };
}

/**
 * Bilan d'une liste de paiements de caisse :
 * [{ mode, montant_cents, recu_cents? }] pour un total à payer.
 * Renvoie le total appliqué, le reste à payer et la monnaie à rendre (comptant seulement).
 */
export function bilanPaiements(paiements, totalCents) {
  const applique = somme(paiements.map((p) => p.montant_cents || 0));
  const monnaie = somme(paiements.map((p) => (
    p.mode === 'comptant' && Number.isFinite(p.recu_cents) && p.recu_cents > (p.montant_cents || 0)
      ? p.recu_cents - (p.montant_cents || 0)
      : 0
  )));
  return {
    applique,
    reste: Math.max(0, totalCents - applique),
    surplus: Math.max(0, applique - totalCents),
    monnaie,
  };
}

/** Écart de caisse : compté moins attendu (positif = surplus, négatif = manque). */
export function ecartCaisse(compteCents, attenduCents) {
  return (compteCents || 0) - (attenduCents || 0);
}

/**
 * Remboursement dû à l'annulation : seul le serveur le calcule
 * (remboursement_du_cents). Rien de payé : 0. Payé mais montant absent :
 * null, l'interface demande alors de recharger au lieu de deviner.
 */
export function remboursementDu(commande) {
  const valeur = commande?.remboursement_du_cents;
  if (Number.isFinite(valeur)) return Math.max(0, valeur);
  return (commande?.paye_cents || 0) > 0 ? null : 0;
}

/** ISBN tapé ou lu par une douchette : chiffres seulement (et X final pour l'ISBN-10). */
export function normaliserIsbn(texte) {
  return String(texte ?? '').toUpperCase().replace(/[^0-9X]/g, '');
}

/** Vrai si le texte ressemble à un ISBN ou à un code-barres EAN-13. */
export function estIsbn(texte) {
  const propre = normaliserIsbn(texte);
  return /^\d{9}[\dX]$/.test(propre) || /^\d{13}$/.test(propre);
}

/** Décale une date « AAAA-MM-JJ » d'un nombre de jours. */
export function decalerJour(jour, n) {
  const [a, m, j] = jour.split('-').map(Number);
  const d = new Date(Date.UTC(a, m - 1, j + n, 12));
  return d.toISOString().slice(0, 10);
}

/** Périodes toutes faites pour la comptabilité, à partir du jour donné. */
export function periode(cle, aujourdhui) {
  const [a, m] = aujourdhui.split('-').map(Number);
  const deux = (n) => String(n).padStart(2, '0');
  const finMois = (annee, mois) => new Date(Date.UTC(annee, mois, 0, 12)).toISOString().slice(0, 10);
  switch (cle) {
    case 'jour':
      return { du: aujourdhui, au: aujourdhui };
    case 'semaine': {
      // Semaine du dimanche au samedi, comme le calendrier de l'église.
      const [aa, mm, jj] = aujourdhui.split('-').map(Number);
      const jourSemaine = new Date(Date.UTC(aa, mm - 1, jj, 12)).getUTCDay();
      return { du: decalerJour(aujourdhui, -jourSemaine), au: aujourdhui };
    }
    case 'mois_precedent': {
      const annee = m === 1 ? a - 1 : a;
      const mois = m === 1 ? 12 : m - 1;
      return { du: `${annee}-${deux(mois)}-01`, au: finMois(annee, mois) };
    }
    case 'annee':
      return { du: `${a}-01-01`, au: aujourdhui };
    case 'annee_precedente':
      return { du: `${a - 1}-01-01`, au: `${a - 1}-12-31` };
    case 'trente_jours':
      return { du: decalerJour(aujourdhui, -29), au: aujourdhui };
    case 'mois':
    default:
      return { du: `${a}-${deux(m)}-01`, au: aujourdhui };
  }
}

/**
 * Numéros de page à montrer : la première, la dernière et les voisines de la
 * page courante ; null marque un saut (« ... »).
 */
export function pagesAAfficher(page, pages) {
  if (!Number.isFinite(pages) || pages < 1) return [];
  const courante = Math.min(Math.max(1, page || 1), pages);
  const numeros = [...new Set([1, pages, courante - 1, courante, courante + 1])]
    .filter((n) => n >= 1 && n <= pages)
    .sort((a, b) => a - b);
  const resultat = [];
  numeros.forEach((n, i) => {
    if (i > 0 && n - numeros[i - 1] > 1) resultat.push(null);
    resultat.push(n);
  });
  return resultat;
}

/** Initiales d'un nom, pour les pastilles de personne. */
export function initiales(nom) {
  const mots = String(nom ?? '').trim().split(/\s+/).filter(Boolean);
  if (!mots.length) return '?';
  const premiere = mots[0][0] || '';
  const derniere = mots.length > 1 ? mots[mots.length - 1][0] : '';
  return (premiere + derniere).toUpperCase();
}

/** Différence entre un compte d'inventaire saisi et le stock connu, ou null si rien n'est saisi. */
export function ecartInventaire(compteTexte, physique) {
  const propre = String(compteTexte ?? '').trim();
  if (propre === '' || !/^\d+$/.test(propre)) return null;
  return Number(propre) - (physique || 0);
}

/**
 * Effet d'un paiement sur l'argent de la librairie : positif s'il entre,
 * négatif s'il sort. Une contre-écriture garde le type de l'écriture annulée
 * avec un montant négatif (API.md 8) : l'annulation d'un remboursement fait
 * donc revenir l'argent.
 */
export function effetPaiement(paiement) {
  const montant = Number(paiement?.montant_cents) || 0;
  return paiement?.type === 'remboursement' ? -montant : montant;
}

/** Montant d'un tableau de compta avec son signe : « - 30,00 $ » ou « 30,00 $ ». */
export function texteSigne(cents, formater) {
  const valeur = Number(cents) || 0;
  return valeur < 0 ? `- ${formater(-valeur)}` : formater(valeur);
}

/** « Virement Interac » devient « virement Interac » : seule l'initiale change, les noms propres restent. */
export function minusculeInitiale(texte) {
  const propre = String(texte ?? '');
  return propre.charAt(0).toLowerCase() + propre.slice(1);
}

/**
 * Comptes d'inventaire gardés sur l'appareil : { livre_id: { compte, physique, date } },
 * où physique est le stock du système au moment du compte. Les anciens comptes
 * (un simple nombre en texte) restent lisibles, sans stock de départ connu.
 */
export function normaliserComptes(brut) {
  const comptes = {};
  if (!brut || typeof brut !== 'object') return comptes;
  for (const [id, valeur] of Object.entries(brut)) {
    const objet = valeur && typeof valeur === 'object';
    const compte = String((objet ? valeur.compte : valeur) ?? '').trim();
    if (compte === '') continue;
    comptes[id] = {
      compte,
      physique: objet && Number.isFinite(valeur.physique) ? valeur.physique : null,
      date: objet && typeof valeur.date === 'string' ? valeur.date : null,
    };
  }
  return comptes;
}

/** Vrai si le stock du système a changé depuis le compte (vente ou réception entre-temps). */
export function stockABouge(entree, physiqueActuel) {
  if (!entree || entree.physique === null || entree.physique === undefined) return false;
  return entree.physique !== (physiqueActuel || 0);
}

/** « 30 secondes », « 2 minutes » : délai d'attente donné par le serveur (Retry-After). */
export function dureeAttente(secondes) {
  const s = Math.max(1, Math.ceil(Number(secondes) || 0));
  if (s < 60) return `${s} seconde${s > 1 ? 's' : ''}`;
  const m = Math.ceil(s / 60);
  return `${m} minute${m > 1 ? 's' : ''}`;
}

/**
 * Message d'un 429 ou d'un 503 : la première phrase du serveur, puis le délai
 * exact quand il est connu. Sans délai, le message du serveur reste tel quel.
 */
export function messageAttente(message, secondes) {
  const texte = String(message ?? '');
  if (!Number.isFinite(secondes) || secondes <= 0) return texte;
  const premiere = texte.split(/(?<=\.)\s+/)[0];
  return `${premiere} Réessayez dans ${dureeAttente(secondes)}.`;
}

/**
 * « Boost, tome 4 » : distingue deux livres au même titre (les tomes 3 et 4
 * de Boost s'appellent tous deux « À son image pour dominer »). null sans collection.
 */
export function serieLivre(livre) {
  if (!livre?.collection) return null;
  return livre.tome ? `${livre.collection}, tome ${livre.tome}` : livre.collection;
}

/** « À son image pour dominer (Boost, tome 4) », pour choisir le bon livre. */
export function titreAvecSerie(livre) {
  const serie = serieLivre(livre);
  return serie ? `${livre.titre} (${serie})` : livre.titre;
}
