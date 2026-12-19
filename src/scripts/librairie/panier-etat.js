// Règles du panier, sans navigateur : ces fonctions reçoivent une liste de
// lignes et en renvoient une nouvelle (testées avec node --test).
//
// Une ligne : { livre_id, quantite, apercu: { slug, titre, auteur, prix_cents, couverture, limite } }
// L'aperçu sert à afficher le panier tout de suite ; le serveur reste seul juge
// des prix et des quantités (route « panier »).

import { prix } from './commun/format.js';

export const MAX_LIGNES = 20;
export const LIMITE_DEFAUT = 10;

const entier = (valeur) => (Number.isInteger(valeur) ? valeur : Number.parseInt(valeur, 10));

function limiteDe(apercu, limite) {
  const valeur = entier(limite ?? apercu?.limite);
  return Number.isInteger(valeur) && valeur > 0 ? Math.min(valeur, 99) : LIMITE_DEFAUT;
}

function couvertureCourte(couverture) {
  if (!couverture || typeof couverture.petite !== 'string') return null;
  return {
    petite: couverture.petite,
    grande: typeof couverture.grande === 'string' ? couverture.grande : null,
    couleur: typeof couverture.couleur === 'string' ? couverture.couleur : null,
    ratio: Number.isFinite(couverture.ratio) ? couverture.ratio : null,
  };
}

/**
 * « Boost, tome 4 » : deux tomes peuvent porter le même titre. Lu depuis un
 * livre de l'API (collection, tome) ou depuis un aperçu déjà gardé (serie).
 */
function serieDe(livre) {
  if (typeof livre?.serie === 'string') return livre.serie.slice(0, 160);
  if (typeof livre?.collection !== 'string' || livre.collection === '') return '';
  return Number.isInteger(livre.tome) ? `${livre.collection}, tome ${livre.tome}` : livre.collection;
}

/** Aperçu à garder dans le panier, à partir d'un LivreCarte ou d'une LivreFiche. */
export function apercuDe(livre) {
  return {
    slug: String(livre?.slug ?? ''),
    titre: String(livre?.titre ?? ''),
    serie: serieDe(livre),
    auteur: String(livre?.auteur?.nom ?? livre?.auteur ?? ''),
    prix_cents: Number.isInteger(livre?.prix_cents) ? livre.prix_cents : null,
    couverture: couvertureCourte(livre?.couverture),
    limite: Number.isInteger(livre?.limite_par_commande) ? livre.limite_par_commande : null,
  };
}

/** Remet d'aplomb un panier relu depuis le stockage (données peut-être abîmées). */
export function normaliserPanier(brut) {
  if (!Array.isArray(brut)) return [];
  const vus = new Set();
  const lignes = [];
  for (const ligne of brut) {
    const id = entier(ligne?.livre_id);
    const quantite = entier(ligne?.quantite);
    if (!Number.isInteger(id) || id <= 0 || vus.has(id)) continue;
    if (!Number.isInteger(quantite) || quantite <= 0) continue;
    vus.add(id);
    const apercu = apercuDe(ligne.apercu ?? {});
    apercu.limite = Number.isInteger(ligne.apercu?.limite) ? ligne.apercu.limite : null;
    lignes.push({ livre_id: id, quantite: Math.min(quantite, limiteDe(apercu)), apercu });
    if (lignes.length >= MAX_LIGNES) break;
  }
  return lignes;
}

/**
 * Ajoute un livre. Renvoie { lignes, ajoutee, refus } où refus vaut null,
 * « plein » (trop de titres différents) ou « limite » (quantité maximale atteinte).
 */
export function ajouterLigne(lignes, livre, quantite = 1, limite) {
  const id = entier(livre?.id ?? livre?.livre_id);
  const demande = Math.max(1, entier(quantite) || 1);
  if (!Number.isInteger(id) || id <= 0) return { lignes, ajoutee: 0, refus: 'invalide' };

  const apercu = livre.apercu ? { ...livre.apercu } : apercuDe(livre);
  const max = limiteDe(apercu, limite);
  const existante = lignes.find((l) => l.livre_id === id);

  if (!existante) {
    if (lignes.length >= MAX_LIGNES) return { lignes, ajoutee: 0, refus: 'plein' };
    const q = Math.min(demande, max);
    return { lignes: [...lignes, { livre_id: id, quantite: q, apercu }], ajoutee: q, refus: null };
  }

  const q = Math.min(existante.quantite + demande, max);
  const ajoutee = q - existante.quantite;
  const nouvelles = lignes.map((l) => (l.livre_id === id
    ? { ...l, quantite: q, apercu: { ...l.apercu, ...apercu, limite: apercu.limite ?? l.apercu.limite } }
    : l));
  return { lignes: nouvelles, ajoutee, refus: ajoutee < demande ? 'limite' : null };
}

/** Fixe la quantité d'une ligne (0 la retire). */
export function fixerQuantite(lignes, livreId, quantite, limite) {
  const q = entier(quantite);
  if (!Number.isInteger(q) || q <= 0) return retirerLigne(lignes, livreId);
  return lignes.map((l) => (l.livre_id === livreId
    ? { ...l, quantite: Math.min(q, limiteDe(l.apercu, limite)) }
    : l));
}

export function retirerLigne(lignes, livreId) {
  return lignes.filter((l) => l.livre_id !== livreId);
}

/** Nombre d'exemplaires dans le panier. */
export function compterArticles(lignes) {
  return lignes.reduce((total, l) => total + l.quantite, 0);
}

/** Total calculé avec les prix connus, en attendant la réponse du serveur. */
export function sousTotalEstime(lignes) {
  return lignes.reduce((total, l) => total + (l.apercu.prix_cents ?? 0) * l.quantite, 0);
}

/** Corps envoyé aux routes « panier » et « commande ». */
export function corpsLignes(lignes) {
  return lignes.map((l) => ({ livre_id: l.livre_id, quantite: l.quantite }));
}

/**
 * Phrase du serveur rattachée au livre concerné : l'avertissement seul
 * (« Ce livre est épuisé pour le moment. ») ne dit pas de quel livre il s'agit.
 */
export function avertissementTitre(titre, avertissement, suite = '') {
  const texte = String(avertissement ?? '').trim();
  const phrase = texte ? texte.charAt(0).toLocaleLowerCase('fr-CA') + texte.slice(1) : '';
  const fin = phrase && !/[.!?]$/.test(phrase) ? `${phrase}.` : phrase;
  return [`« ${titre} » : ${fin}`, suite].filter(Boolean).join(' ');
}

/**
 * Applique la réponse de la route « panier » : prix et titres à jour, quantités
 * ramenées à ce qui est possible, livres devenus indisponibles retirés.
 * Renvoie { lignes, messages } ; chaque message est une phrase prête à afficher.
 */
export function appliquerRevalidation(lignes, reponse) {
  const parId = new Map((reponse?.lignes ?? []).map((r) => [r.livre_id, r]));
  const messages = [];
  const nouvelles = [];

  for (const ligne of lignes) {
    const r = parId.get(ligne.livre_id);
    const titre = r?.livre?.titre || ligne.apercu.titre || 'Un livre';

    if (!r) {
      messages.push(`« ${titre} » n'est plus proposé à la réservation. Nous l'avons retiré de votre panier.`);
      continue;
    }

    const ok = entier(r.quantite_ok);
    if (!Number.isInteger(ok) || ok <= 0) {
      messages.push(r.avertissement
        ? avertissementTitre(titre, r.avertissement, 'Nous l\'avons retiré de votre panier.')
        : `« ${titre} » n'est plus disponible pour le moment. Nous l'avons retiré de votre panier.`);
      continue;
    }

    const apercu = r.livre ? { ...apercuDe(r.livre), limite: ligne.apercu.limite } : { ...ligne.apercu };
    if (Number.isInteger(r.prix_unitaire_cents)) apercu.prix_cents = r.prix_unitaire_cents;

    const ancienPrix = ligne.apercu.prix_cents;
    if (Number.isInteger(ancienPrix) && Number.isInteger(apercu.prix_cents) && ancienPrix !== apercu.prix_cents) {
      messages.push(`Le prix de « ${titre} » est maintenant de ${prix(apercu.prix_cents)}.`);
    } else if (Number.isInteger(ancienPrix) && r.livre && apercu.prix_cents === null) {
      messages.push(`Le prix de « ${titre} » est à confirmer pour le moment.`);
    }

    if (ok < ligne.quantite) {
      messages.push(r.avertissement
        ? avertissementTitre(titre, r.avertissement, `La quantité passe à ${ok}.`)
        : `Pour « ${titre} », la quantité passe à ${ok}.`);
    } else if (r.avertissement) {
      messages.push(avertissementTitre(titre, r.avertissement));
    }

    nouvelles.push({ livre_id: ligne.livre_id, quantite: Math.min(ligne.quantite, ok), apercu });
  }

  return { lignes: nouvelles, messages };
}

/** Vrai si deux paniers contiennent les mêmes livres dans les mêmes quantités. */
export function memesLignes(a, b) {
  if (a.length !== b.length) return false;
  const parId = new Map(a.map((l) => [l.livre_id, l.quantite]));
  return b.every((l) => parId.get(l.livre_id) === l.quantite);
}
