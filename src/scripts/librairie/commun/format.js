// Mise en forme commune à la vitrine et à la gestion de la librairie.
// Montants reçus en cents (entiers), dates en « AAAA-MM-JJ », horodatages ISO 8601.

const FUSEAU = 'America/Toronto';

const formatMonnaie = new Intl.NumberFormat('fr-CA', { style: 'currency', currency: 'CAD' });
const formatNombre = new Intl.NumberFormat('fr-CA');
const formatJour = new Intl.DateTimeFormat('fr-CA', { day: 'numeric', month: 'long', year: 'numeric', timeZone: FUSEAU });
const formatJourCourt = new Intl.DateTimeFormat('fr-CA', { day: 'numeric', month: 'short', timeZone: FUSEAU });
const formatJourMois = new Intl.DateTimeFormat('fr-CA', { day: 'numeric', month: 'long', timeZone: FUSEAU });
const formatHeure = new Intl.DateTimeFormat('fr-CA', { hour: 'numeric', minute: '2-digit', timeZone: FUSEAU });
const formatRelatifFr = typeof Intl.RelativeTimeFormat === 'function'
  ? new Intl.RelativeTimeFormat('fr-CA', { numeric: 'auto' })
  : null;

/** 1250 donne « 12,50 $ ». */
export function prix(cents) {
  const valeur = Number.isFinite(cents) ? cents : 0;
  return formatMonnaie.format(valeur / 100);
}

/** Prix d'un livre, ou « Prix à confirmer » tant que l'équipe ne l'a pas fixé. */
export function prixOuConfirmer(cents, attente = 'Prix à confirmer') {
  return Number.isFinite(cents) ? prix(cents) : attente;
}

/** Total d'une commande, ou « À confirmer » s'il lui manque un prix. */
export function totalOuConfirmer(commande, cents = commande?.total_cents) {
  return commande?.prix_a_confirmer ? 'À confirmer' : prix(cents);
}

/** « 12,50 » sans symbole, pour les champs de saisie. */
export function montantSaisie(cents) {
  const valeur = Number.isFinite(cents) ? cents : 0;
  return (valeur / 100).toFixed(2).replace('.', ',');
}

/**
 * Lit un montant tapé par une personne (« 12 », « 12,5 », « 12.50 », « 12,50 $ »)
 * et renvoie des cents, ou null si la saisie n'est pas un montant.
 */
export function lireMontant(texte) {
  if (typeof texte === 'number') return Number.isFinite(texte) ? Math.round(texte * 100) : null;
  const propre = String(texte ?? '').replace(/[\s  $]/g, '').replace(',', '.');
  if (!/^-?\d+(\.\d{0,2})?$/.test(propre)) return null;
  return Math.round(parseFloat(propre) * 100);
}

export function nombre(n) {
  return formatNombre.format(Number.isFinite(n) ? n : 0);
}

/** « 1 livre », « 3 livres ». */
export function pluriel(n, singulier, plurielForme = `${singulier}s`) {
  return `${nombre(n)} ${Math.abs(n) > 1 ? plurielForme : singulier}`;
}

/** Une date « AAAA-MM-JJ » lue comme une date du calendrier (sans décalage de fuseau). */
function dateCalendrier(texte) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(texte ?? ''));
  if (!m) return null;
  // Midi UTC : le jour reste le même dans le fuseau de l'église.
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12));
}

function versDate(valeur) {
  if (!valeur) return null;
  const calendrier = dateCalendrier(valeur);
  if (calendrier) return calendrier;
  const d = new Date(valeur);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** « 1er » au lieu de « 1 » en début de mois, comme on l'écrit en français. */
function premier(texte) {
  return texte.replace(/^1 /, '1er ');
}

/** « 7 septembre 2026 », « 1er décembre 2026 ». */
export function date(valeur) {
  const d = versDate(valeur);
  return d ? premier(formatJour.format(d)) : '';
}

/** « 7 sept. ». */
export function dateCourte(valeur) {
  const d = versDate(valeur);
  return d ? formatJourCourt.format(d) : '';
}

/** « 7 septembre » (sans l'année), pratique pour les dates proches. */
export function jourMois(valeur) {
  const d = versDate(valeur);
  return d ? premier(formatJourMois.format(d)) : '';
}

/** « 7 septembre 2026 à 14 h 05 ». */
export function dateHeure(valeur) {
  const d = versDate(valeur);
  return d ? `${premier(formatJour.format(d))} à ${heure(d)}` : '';
}

/** « 14 h 05 ». */
export function heure(valeur) {
  const d = versDate(valeur);
  if (!d) return '';
  const parties = Object.fromEntries(formatHeure.formatToParts(d).map((p) => [p.type, p.value]));
  return `${Number(parties.hour)} h ${parties.minute}`;
}

/** « il y a 5 minutes », « hier », « dans 3 jours ». */
export function relatif(valeur, maintenant = Date.now()) {
  const d = versDate(valeur);
  if (!d) return '';
  const secondes = Math.round((d.getTime() - maintenant) / 1000);
  const abs = Math.abs(secondes);
  if (abs < 45) return "à l'instant";
  if (!formatRelatifFr) return dateHeure(d);
  if (abs < 3600) return formatRelatifFr.format(Math.round(secondes / 60), 'minute');
  if (abs < 86400) return formatRelatifFr.format(Math.round(secondes / 3600), 'hour');
  if (abs < 86400 * 30) return formatRelatifFr.format(Math.round(secondes / 86400), 'day');
  return date(d);
}

/** Date du jour dans le fuseau de l'église, « AAAA-MM-JJ ». */
export function aujourdhui() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: FUSEAU, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

/** Texte sans accents ni majuscules, pour comparer et rechercher. */
export function normaliser(texte) {
  return String(texte ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[\u2018\u2019']/g, ' ')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Découpe une description en paragraphes (lignes vides comme séparateur). */
export function paragraphes(texte) {
  return String(texte ?? '')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
}

/** Masque une adresse : « ma***@exemple.com ». */
export function courrielMasque(courriel) {
  const [nom, domaine] = String(courriel ?? '').split('@');
  if (!domaine) return '';
  return `${nom.slice(0, 2)}***@${domaine}`;
}
