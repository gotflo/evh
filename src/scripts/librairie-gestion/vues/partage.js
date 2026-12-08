// Outils partagés par les écrans : chargement sans réponse périmée, champs
// de filtre, liens de contact, nom de la librairie pour les impressions.

import { h } from '../../librairie/commun/dom.js';
import { icone } from '../../librairie/commun/icones.js';
import { reglagesPublics } from '../etat.js';
import { lienBouton } from '../ui/elements.js';

/**
 * Chargeur qui annule la requête précédente : seule la dernière réponse
 * compte (filtres tapés vite, pouls qui arrive pendant un chargement).
 */
export function chargeurUnique() {
  let controleur = null;
  let numero = 0;
  return async (travail) => {
    controleur?.abort();
    controleur = new AbortController();
    const moi = ++numero;
    const resultat = await travail(controleur.signal);
    if (moi !== numero) throw new DOMException('Réponse périmée', 'AbortError');
    return resultat;
  };
}

export function estAnnulation(erreur) {
  return erreur?.name === 'AbortError';
}

/** « Marie Tremblay » à partir d'un objet client (prenom/nom ou nom seul). */
export function nomComplet(client) {
  if (!client) return '';
  const morceaux = [client.prenom, client.nom].filter(Boolean);
  return morceaux.length ? morceaux.join(' ') : (client.nom || client.courriel || '');
}

export { serieLivre, titreAvecSerie } from '../calculs.js';

export function lienCourriel(courriel) {
  if (!courriel) return null;
  return h('a', { href: `mailto:${courriel}`, class: 'g-lien-contact' }, icone('courriel', { taille: 16 }), h('span', {}, courriel));
}

export function lienTelephone(telephone) {
  if (!telephone) return null;
  const chiffres = String(telephone).replace(/[^\d+]/g, '');
  return h('a', { href: `tel:${chiffres}`, class: 'g-lien-contact' }, icone('telephone', { taille: 16 }), h('span', {}, telephone));
}

let mesureur = null;

/** Largeur d'un texte dans la police du champ (canevas hors page, rien n'est dessiné). */
function largeurTexte(texte, champ) {
  mesureur ??= document.createElement('canvas').getContext('2d');
  if (!mesureur) return 0;
  const style = getComputedStyle(champ);
  mesureur.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  return mesureur.measureText(texte).width;
}

/**
 * Indicatif qui tient en entier : parmi les textes proposés (du plus long au
 * plus court), le premier qui entre dans la largeur réelle du champ.
 */
function indicatifAdapte(entree, textes) {
  const choisir = () => {
    const style = getComputedStyle(entree);
    const place = entree.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 4;
    if (place <= 0) return;
    const texte = textes.find((t) => largeurTexte(t, entree) <= place) ?? textes[textes.length - 1];
    if (entree.placeholder !== texte) entree.placeholder = texte;
  };
  if (typeof ResizeObserver === 'function') new ResizeObserver(choisir).observe(entree);
}

/**
 * Champ de recherche avec loupe. surSaisie est appelé (différé) à chaque frappe.
 * placeholder : un texte, ou une liste du plus long au plus court (le plus long
 * qui tient est montré ; le libellé accessible reste etiquette).
 */
export function champRecherche({ valeur = '', placeholder = 'Rechercher', etiquette = 'Rechercher', surSaisie, surEntree, delai = 280, autofocus = false } = {}) {
  let minuterie = 0;
  const textes = Array.isArray(placeholder) ? placeholder : [placeholder];
  const entree = h('input', {
    type: 'search',
    class: 'g-entree',
    value: valeur,
    placeholder: textes[0],
    'aria-label': etiquette,
    autocomplete: 'off',
    enterkeyhint: 'search',
    autofocus,
  });
  entree.value = valeur;
  entree.addEventListener('input', () => {
    clearTimeout(minuterie);
    minuterie = setTimeout(() => surSaisie?.(entree.value.trim()), delai);
  });
  entree.addEventListener('keydown', (evenement) => {
    if (evenement.key === 'Enter') {
      // Entrée (ou la douchette, qui finit par Entrée) n'envoie jamais le
      // formulaire qui contient la recherche : réception, inventaire, commande.
      evenement.preventDefault();
      clearTimeout(minuterie);
      surSaisie?.(entree.value.trim());
      surEntree?.(entree.value.trim());
    }
  });
  if (textes.length > 1) indicatifAdapte(entree, textes);
  return { element: h('div', { class: 'g-recherche g-champ' }, icone('recherche', { taille: 18 }), entree), entree };
}

/** Liste déroulante de filtre, avec un libellé accessible. */
export function selectFiltre({ etiquette, options, valeur = '', surChange, classe = 'g-champ-filtre' }) {
  const select = h('select', { class: 'g-entree', 'aria-label': etiquette, onChange: () => surChange?.(select.value) },
    options.map((o) => h('option', { value: o.valeur }, o.texte)));
  select.value = valeur ?? '';
  return { element: h('div', { class: ['g-champ', classe] }, select), select };
}

/** Champ de date compact pour les filtres. */
export function dateFiltre({ etiquette, valeur = '', surChange, max }) {
  const entree = h('input', {
    type: 'date', class: 'g-entree', 'aria-label': etiquette, title: etiquette, max, onChange: () => surChange?.(entree.value),
  });
  entree.value = valeur ?? '';
  return { element: h('div', { class: 'g-champ g-champ-filtre g-champ-date' }, entree), entree };
}

/** Nom de la librairie (réglages), pour l'en-tête des impressions. */
export async function nomLibrairie() {
  try {
    const reponse = await reglagesPublics();
    return reponse.reglages?.nom || '';
  } catch {
    return '';
  }
}

export async function contactLibrairie() {
  try {
    const reponse = await reglagesPublics();
    return reponse.reglages?.contact || null;
  } catch {
    return null;
  }
}

/** Petite cellule « titre + sous-texte ». */
export function cellule(titre, sous, { classeTitre = '', classeSous = '' } = {}) {
  return h('span', { class: 'g-cellule' },
    h('span', { class: ['g-cellule-titre', classeTitre] }, titre),
    sous ? h('span', { class: ['g-cellule-sous', classeSous] }, sous) : null);
}

/** Nom du fichier annoncé par Content-Disposition (filename* d'abord). */
function nomFichier(disposition) {
  const texte = String(disposition || '');
  const etoile = texte.match(/filename\*=(?:UTF-8'')?([^;]+)/i);
  if (etoile) {
    try {
      return decodeURIComponent(etoile[1].trim().replace(/^"|"$/g, ''));
    } catch {
      // Nom mal encodé : on prend le nom simple ci-dessous.
    }
  }
  const simple = texte.match(/filename="?([^";]+)"?/i);
  return simple ? simple[1].trim() : null;
}

/**
 * Lien de téléchargement d'un export CSV. Le fichier est d'abord demandé ici :
 * si le serveur refuse (plus de 50 000 lignes, droits, session), son message
 * passe à surErreur(texte, erreurs) au lieu d'un fichier d'erreur
 * téléchargé. Un export réussi appelle surErreur(null).
 */
export function lienExport(texte, href, { surErreur, type = 'secondaire', petit = false } = {}) {
  const lienEl = lienBouton(texte, href, { icone: 'telecharger', type, petit, attrs: { download: '' } });
  let enCours = false;
  lienEl.addEventListener('click', async (evenement) => {
    evenement.preventDefault();
    if (enCours) return;
    enCours = true;
    lienEl.setAttribute('aria-busy', 'true');
    lienEl.classList.add('est-occupe');
    try {
      const reponse = await fetch(lienEl.getAttribute('href'), { credentials: 'same-origin', cache: 'no-store' });
      const typeContenu = reponse.headers.get('Content-Type') || '';
      if (!reponse.ok || typeContenu.includes('application/json')) {
        let donnees = null;
        try {
          donnees = await reponse.json();
        } catch {
          donnees = null;
        }
        // Un 422 porte le détail par champ (« au » pour plus de 50 000 lignes) : c'est lui qui parle à la personne.
        const details = donnees?.erreurs ? Object.values(donnees.erreurs).filter(Boolean).join(' ') : '';
        surErreur?.(details || donnees?.message || "Le fichier n'a pas pu être préparé. Réessayez dans un instant.", donnees?.erreurs ?? null);
        return;
      }
      const fichier = await reponse.blob();
      const adresseFichier = URL.createObjectURL(fichier);
      const temporaire = h('a', { href: adresseFichier, download: nomFichier(reponse.headers.get('Content-Disposition')) || 'export.csv', hidden: true });
      document.body.append(temporaire);
      temporaire.click();
      temporaire.remove();
      setTimeout(() => URL.revokeObjectURL(adresseFichier), 60000);
      surErreur?.(null);
    } catch {
      surErreur?.('Connexion impossible pour le moment. Vérifiez votre connexion Internet, puis réessayez.');
    } finally {
      enCours = false;
      lienEl.removeAttribute('aria-busy');
      lienEl.classList.remove('est-occupe');
    }
  });
  return lienEl;
}
