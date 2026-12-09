// Numéros de téléphone : saisie guidée (chiffres seulement, mise en forme
// pendant la frappe) et règle identique à celle du serveur
// (Validateur::telephone).
// Canada et États-Unis : 10 chiffres, écrits 418 555-0123 ; un 1 ou un +1
// devant est reconnu puis retiré. Ailleurs : + (ou 00, 011) et l'indicatif
// du pays, 8 à 15 chiffres en tout.

const EXEMPLE = '418 555-0123';

/**
 * Lit une saisie, quelle que soit sa forme : (418) 555-0123, 418.555.0123,
 * 1-418-555-0123, +1 418 555 0123, +33 6 12 34 56 78, 0033 6...
 * @returns {{ lettres: boolean, international: boolean, indicatif: string, national: string, prefixe: string, espaces: string }}
 */
export function analyserTelephone(valeur) {
  const brut = String(valeur ?? '').trim();
  const lettres = /\p{L}/u.test(brut);
  const chiffres = brut.replace(/\D/g, '');
  const plus = brut.startsWith('+');

  // Préfixes de sortie vers l'étranger : 011 (Amérique du Nord) et 00 (ailleurs).
  let international = false;
  let reste = chiffres;
  let prefixe = '';
  if (plus) {
    prefixe = '+';
    international = !chiffres.startsWith('1');
  } else if (chiffres.startsWith('011') && chiffres.length > 3) {
    prefixe = '011';
    reste = chiffres.slice(3);
    international = !reste.startsWith('1');
  } else if (chiffres.startsWith('00') && chiffres.length > 2) {
    prefixe = '00';
    reste = chiffres.slice(2);
    international = !reste.startsWith('1');
  }

  if (international) {
    // Les espaces de la personne sont gardés (groupes propres à chaque pays).
    const corps = brut.replace(/[^\d ]/g, ' ').replace(/\s+/g, ' ').trim();
    const sansPrefixe = prefixe === '+' ? corps : corps.replace(new RegExp(`^${prefixe.split('').join(' ?')} ?`), '');
    return { lettres, international, indicatif: '', national: reste, prefixe, espaces: sansPrefixe };
  }
  // Amérique du Nord : un 1 devant 10 chiffres (ou devant un indicatif, qui
  // ne commence jamais par 1) est l'indicatif du pays.
  const indicatif = reste.startsWith('1') ? '1' : '';
  return { lettres, international: false, indicatif, national: indicatif ? reste.slice(1) : reste, prefixe, espaces: '' };
}

/** Message d'erreur pour un numéro, ou '' s'il est bon. */
export function erreurTelephone(valeur) {
  const brut = String(valeur ?? '').trim();
  if (!brut) return 'Indiquez un numéro de téléphone.';
  const a = analyserTelephone(brut);
  if (a.lettres) return 'Le numéro ne peut contenir que des chiffres.';
  if (a.international) {
    if (a.national.length < 8 || a.national.length > 15 || a.national.startsWith('0')) {
      return 'Ce numéro international ne semble pas complet : + puis l\'indicatif du pays et le numéro (exemple : +33 6 12 34 56 78).';
    }
    return '';
  }
  const n = a.national;
  if (n.length < 10) return `Il manque des chiffres : le numéro en compte 10, indicatif régional compris (exemple : ${EXEMPLE}).`;
  if (n.length > 10) return 'Ce numéro a trop de chiffres. Pour un numéro hors du Canada et des États-Unis, commencez par + et l\'indicatif du pays.';
  if (/^[01]/.test(n)) return 'Vérifiez les 3 premiers chiffres : un indicatif régional ne commence pas par 0 ni par 1 (exemple : 418 ou 581). Pour un numéro d\'un autre pays, commencez par + et l\'indicatif du pays.';
  if (/^\d{3}[01]/.test(n)) return 'Vérifiez les chiffres après l\'indicatif régional : ils ne commencent pas par 0 ni par 1.';
  return '';
}

/**
 * Forme écrite d'un numéro. Pendant la frappe, le préfixe tapé (1, +1) reste
 * affiché ; à la fin (final), un numéro d'ici s'écrit simplement 418 555-0123.
 */
export function formaterTelephone(valeur, { final = false } = {}) {
  const brut = String(valeur ?? '');
  const a = analyserTelephone(brut);
  // 00 et 011 deviennent + : la forme connue partout.
  if (a.international) return `+${a.espaces}`;
  const n = a.national;
  const groupes = n.length <= 3 ? n
    : n.length <= 6 ? `${n.slice(0, 3)} ${n.slice(3)}`
      : `${n.slice(0, 3)} ${n.slice(3, 6)}-${n.slice(6)}`;
  if (final) {
    // Préfixe gardé seulement si le numéro n'est pas complet (la personne voit ce qu'elle a tapé).
    return n.length === 10 || !(a.indicatif || a.prefixe) ? groupes : `${a.prefixe === '+' ? '+' : ''}${a.indicatif} ${groupes}`.trim();
  }
  if (!a.indicatif && !a.prefixe) return groupes;
  const debut = a.prefixe === '+' ? '+' : a.prefixe ? `${a.prefixe} ` : '';
  return `${debut}${a.indicatif}${groupes ? ` ${groupes}` : ''}`;
}

/** Nombre de caractères utiles (chiffres et +) avant une position. */
function utilesAvant(texte, position) {
  return (texte.slice(0, position).match(/[\d+]/g) ?? []).length;
}

/** Position juste après le n-ième caractère utile. */
function positionApres(texte, utiles) {
  if (utiles <= 0) return 0;
  let vus = 0;
  for (let i = 0; i < texte.length; i += 1) {
    if (/[\d+]/.test(texte[i])) vus += 1;
    if (vus === utiles) return i + 1;
  }
  return texte.length;
}

/** Message bref sous le champ (lettre refusée), puis retour au message d'avant. */
function signaler(champ, message) {
  const zone = champ.closest('.lib-champ, .g-champ')?.querySelector('.lib-champ-erreur, .g-champ-erreur');
  if (!zone) return;
  if (!('telAvant' in champ.dataset)) champ.dataset.telAvant = zone.textContent;
  zone.textContent = message;
  clearTimeout(Number(champ.dataset.telMinuterie));
  champ.dataset.telMinuterie = String(setTimeout(() => {
    if (zone.textContent === message) zone.textContent = champ.dataset.telAvant || '';
    delete champ.dataset.telAvant;
  }, 2500));
}

function remettreEnForme(champ, { final = false } = {}) {
  const avant = champ.value;
  const curseur = champ.selectionStart ?? avant.length;
  const utiles = utilesAvant(avant, curseur);
  const propre = formaterTelephone(avant, { final });
  if (propre === avant) return;
  champ.value = propre;
  if (!final && document.activeElement === champ) {
    const position = positionApres(propre, utiles);
    champ.setSelectionRange(position, position);
  }
}

/**
 * Rend un champ de téléphone « intelligent » : lettres refusées (avec un mot
 * sous le champ), numéro mis en forme pendant la frappe et au collage, effacement
 * naturel par-dessus les espaces et le tiret, forme finale en quittant le champ.
 */
export function brancherTelephone(champ) {
  if (!champ || champ.dataset.telephone) return;
  champ.dataset.telephone = 'oui';
  champ.setAttribute('inputmode', 'tel');
  if (!champ.getAttribute('autocomplete')) champ.setAttribute('autocomplete', 'tel');
  if (!champ.getAttribute('placeholder')) champ.setAttribute('placeholder', EXEMPLE);

  champ.addEventListener('beforeinput', (evenement) => {
    const { inputType, data } = evenement;
    if (inputType === 'insertText' && data && /[^\d\s+().-]/.test(data)) {
      // Lettre refusée ; si le clavier insère un bloc (suggestion, dictée), ses chiffres restent.
      evenement.preventDefault();
      signaler(champ, 'Le numéro ne prend que des chiffres.');
      const permis = data.replace(/[^\d\s+().-]/g, '');
      if (permis) {
        champ.setRangeText(permis, champ.selectionStart ?? champ.value.length, champ.selectionEnd ?? champ.value.length, 'end');
        champ.dispatchEvent(new Event('input', { bubbles: true }));
      }
      return;
    }
    // Effacer juste après une espace ou le tiret ajoutés : efface aussi le chiffre d'avant.
    if (inputType === 'deleteContentBackward' && champ.selectionStart === champ.selectionEnd) {
      const position = champ.selectionStart ?? 0;
      if (position > 1 && /[\s-]/.test(champ.value[position - 1]) && /\d/.test(champ.value[position - 2])) {
        evenement.preventDefault();
        const valeur = champ.value.slice(0, position - 2) + champ.value.slice(position);
        const utiles = utilesAvant(champ.value, position - 2);
        champ.value = formaterTelephone(valeur);
        const nouvelle = positionApres(champ.value, utiles);
        champ.setSelectionRange(nouvelle, nouvelle);
        champ.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }
  });

  champ.addEventListener('input', (evenement) => {
    // Collage ou clavier qui ne prévient pas : les lettres disparaissent à la mise en forme.
    if (/\p{L}/u.test(champ.value)) signaler(champ, 'Lettres retirées : le numéro ne prend que des chiffres.');
    remettreEnForme(champ);
  });

  champ.addEventListener('blur', () => remettreEnForme(champ, { final: true }));

  // Valeur déjà là (coordonnées mémorisées, fiche client) : mise en forme tout de suite.
  if (champ.value) remettreEnForme(champ, { final: true });
}
