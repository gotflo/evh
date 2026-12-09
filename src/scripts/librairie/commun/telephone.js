// Numéros de téléphone : saisie guidée (chiffres seulement, numéro reconnu et
// mis en forme pendant la frappe) et règle proche de celle du serveur
// (Validateur::telephone), qui reste la référence.
// Canada et États-Unis : 10 chiffres, écrits 418 555-0123 ; un 1 ou un +1
// devant est reconnu puis retiré ; la province (ou le pays du +1) est nommée.
// Ailleurs : + (ou 00, 011), l'indicatif du pays reconnu, puis le numéro
// écrit à la façon du pays (+33 6 12 34 56 78, +225 07 07 07 07 07).

import { PAYS, FORMATS, regionAmeriqueDuNord } from './telephone-pays.js';

const EXEMPLE = '418 555-0123';

/** Indicatif de pays au début des chiffres (1 à 3 chiffres), ou ''. */
function indicatifPays(chiffres) {
  for (let longueur = 1; longueur <= 3; longueur += 1) {
    const code = chiffres.slice(0, longueur);
    if (code.length === longueur && PAYS[code]) return code;
  }
  return '';
}

/**
 * Lit une saisie, quelle que soit sa forme : (418) 555-0123, 418.555.0123,
 * 1-418-555-0123, +1 418 555 0123, +33 6 12 34 56 78, 0033 06..., 011 225...
 * Renvoie, pour un numéro d'Amérique du Nord : national (10 chiffres attendus),
 * indicatif ('1' tapé ou non), region ; pour un autre pays : pays, code,
 * national (sans le zéro du pays), zero (zéro du pays tapé), reste (tous les
 * chiffres après le +).
 */
export function analyserTelephone(valeur) {
  const brut = String(valeur ?? '').trim();
  const lettres = /\p{L}/u.test(brut);
  const chiffres = brut.replace(/\D/g, '');

  // Préfixes de sortie vers l'étranger : + , 011 (Amérique du Nord) et 00 (ailleurs).
  let prefixe = '';
  let reste = chiffres;
  if (brut.startsWith('+')) {
    prefixe = '+';
  } else if (chiffres.startsWith('011') && chiffres.length > 3) {
    prefixe = '011';
    reste = chiffres.slice(3);
  } else if (chiffres.startsWith('00') && chiffres.length > 2) {
    prefixe = '00';
    reste = chiffres.slice(2);
  }

  if (prefixe && !reste.startsWith('1')) {
    const code = indicatifPays(reste);
    let national = code ? reste.slice(code.length) : '';
    const zero = Boolean(code && FORMATS[code]?.zero && national.startsWith('0'));
    if (zero) national = national.slice(1);
    return { lettres, international: true, prefixe, reste, code, pays: code ? PAYS[code] : '', national, zero, indicatif: '', region: '' };
  }

  // Amérique du Nord : un 1 devant (un indicatif régional ne commence jamais par 1).
  const indicatif = reste.startsWith('1') ? '1' : '';
  const national = indicatif ? reste.slice(1) : reste;
  return {
    lettres, international: false, prefixe, reste, code: '1', pays: '', national, zero: false, indicatif,
    region: national.length >= 3 ? regionAmeriqueDuNord(national.slice(0, 3)) : '',
  };
}

/** Où se trouve le numéro, en clair (« Québec, Canada », « Côte d'Ivoire ») ; '' si on ne sait pas encore. */
export function lieuTelephone(valeur) {
  const a = analyserTelephone(valeur);
  if (a.lettres) return '';
  return a.international ? a.pays : a.region;
}

/** Chiffres regroupés selon un modèle ; au-delà du modèle, par deux. */
function grouper(chiffres, groupes) {
  const morceaux = [];
  let i = 0;
  for (const taille of groupes) {
    if (i >= chiffres.length) break;
    morceaux.push(chiffres.slice(i, i + taille));
    i += taille;
  }
  while (i < chiffres.length) {
    morceaux.push(chiffres.slice(i, i + 2));
    i += 2;
  }
  return morceaux.join(' ');
}

/** Modèle de groupes d'un pays pour une longueur donnée (forme courte d'un fixe, par exemple). */
function modele(code, longueur, final) {
  const format = FORMATS[code];
  if (format) {
    if (final && format.court && longueur === Math.min(...format.longueurs)) return format.court;
    return format.groupes;
  }
  // Pays sans forme connue : par deux jusqu'à 8 chiffres, sinon par trois.
  if (longueur <= 8) return longueur % 2 ? [3] : [];
  return [3, 3, 3, 3, 3];
}

/**
 * Forme écrite d'un numéro. Pendant la frappe, ce qui est tapé reste visible
 * (le 1 ou +1, le zéro du pays) ; à la fin (final), un numéro d'ici s'écrit
 * 418 555-0123 et un numéro d'ailleurs +indicatif sans le zéro du pays.
 */
export function formaterTelephone(valeur, { final = false } = {}) {
  const a = analyserTelephone(valeur);

  if (a.international) {
    // 00 et 011 deviennent + : la forme connue partout.
    if (!a.code) return `+${a.reste}`;
    if (!a.national && !a.zero) return `+${a.code}`;
    let groupes = grouper(a.national, modele(a.code, a.national.length, final));
    if (a.zero && !final) groupes = `0${groupes}`;
    return `+${a.code} ${groupes}`.trim();
  }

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

/** Message d'erreur pour un numéro, ou '' s'il est bon. */
export function erreurTelephone(valeur) {
  const brut = String(valeur ?? '').trim();
  if (!brut) return 'Indiquez un numéro de téléphone.';
  const a = analyserTelephone(brut);
  if (a.lettres) return 'Le numéro ne peut contenir que des chiffres.';

  if (a.international) {
    if (!a.code) {
      return a.reste.length < 3 && !a.reste.startsWith('0')
        ? 'Ce numéro international ne semble pas complet : + puis l\'indicatif du pays et le numéro (exemple : +33 6 12 34 56 78).'
        : 'Indicatif de pays inconnu : vérifiez les chiffres après le +.';
    }
    const longueurs = FORMATS[a.code]?.longueurs;
    const lieu = `après +${a.code} (${a.pays})`;
    if (longueurs) {
      const attendu = longueurs.join(' ou ');
      if (a.national.length < Math.min(...longueurs)) return `Il manque des chiffres : ${lieu}, le numéro en compte ${attendu}.`;
      if (a.national.length > Math.max(...longueurs)) return `Ce numéro a trop de chiffres : ${lieu}, il en compte ${attendu}.`;
      if (!longueurs.includes(a.national.length)) return `Vérifiez le numéro : ${lieu}, il compte ${attendu} chiffres.`;
      return '';
    }
    // Pays sans longueur connue : 8 à 15 chiffres en tout, comme le serveur.
    const total = a.code.length + a.national.length;
    if (total < 8) return `Il manque des chiffres ${lieu}.`;
    if (total > 15) return `Ce numéro a trop de chiffres ${lieu}.`;
    return '';
  }

  const n = a.national;
  if (/^0/.test(n) && !a.indicatif) {
    return 'Ce numéro ne ressemble pas à un numéro d\'ici. S\'il est d\'un autre pays, ajoutez + et l\'indicatif du pays devant (exemple : +33 pour la France, +225 pour la Côte d\'Ivoire).';
  }
  if (n.length < 10) return `Il manque des chiffres : le numéro en compte 10, indicatif régional compris (exemple : ${EXEMPLE}).`;
  if (n.length > 10) return 'Ce numéro a trop de chiffres. Pour un numéro hors du Canada et des États-Unis, commencez par + et l\'indicatif du pays.';
  if (/^[01]/.test(n)) return 'Vérifiez les 3 premiers chiffres : un indicatif régional ne commence pas par 0 ni par 1 (exemple : 418 ou 581).';
  if (/^\d{3}[01]/.test(n)) return 'Vérifiez les chiffres après l\'indicatif régional : ils ne commencent pas par 0 ni par 1.';
  return '';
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

/** Ligne « Reconnu : Québec, Canada » juste sous le champ. */
function ligneLieu(champ) {
  let ligne = champ.parentElement?.querySelector(':scope > .tel-lieu');
  if (!ligne) {
    const gestion = Boolean(champ.closest('.g-champ'));
    ligne = document.createElement('p');
    ligne.className = `${gestion ? 'g-champ-aide' : 'lib-champ-aide'} tel-lieu`;
    ligne.id = `${champ.id || `tel-${Math.random().toString(36).slice(2, 8)}`}-lieu`;
    ligne.setAttribute('aria-live', 'polite');
    ligne.hidden = true;
    champ.insertAdjacentElement('afterend', ligne);
    const decrit = champ.getAttribute('aria-describedby');
    champ.setAttribute('aria-describedby', decrit ? `${decrit} ${ligne.id}` : ligne.id);
  }
  return ligne;
}

function montrerLieu(champ) {
  const ligne = ligneLieu(champ);
  const lieu = lieuTelephone(champ.value);
  const texte = lieu ? `Reconnu : ${lieu}` : '';
  if (ligne.textContent !== texte) ligne.textContent = texte;
  ligne.hidden = !texte;
}

function remettreEnForme(champ, { final = false } = {}) {
  const avant = champ.value;
  const curseur = champ.selectionStart ?? avant.length;
  const utiles = utilesAvant(avant, curseur);
  const propre = formaterTelephone(avant, { final });
  if (propre !== avant) {
    champ.value = propre;
    if (!final && document.activeElement === champ) {
      const position = positionApres(propre, utiles);
      champ.setSelectionRange(position, position);
    }
  }
  montrerLieu(champ);
}

/**
 * Rend un champ de téléphone « intelligent » : lettres refusées (avec un mot
 * sous le champ), pays ou province reconnus, numéro mis en forme pendant la
 * frappe, au collage et au remplissage automatique, effacement naturel
 * par-dessus les espaces et le tiret, forme finale en quittant le champ.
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

  champ.addEventListener('input', () => {
    // Collage, remplissage automatique ou clavier qui ne prévient pas : les lettres disparaissent.
    if (/\p{L}/u.test(champ.value)) signaler(champ, 'Lettres retirées : le numéro ne prend que des chiffres.');
    remettreEnForme(champ);
  });

  // Valeur posée par le code (coordonnées mémorisées, fiche client) : mise en forme au premier regard.
  champ.addEventListener('focus', () => remettreEnForme(champ, { final: true }));
  champ.addEventListener('blur', () => remettreEnForme(champ, { final: true }));
  champ.addEventListener('change', () => remettreEnForme(champ, { final: true }));

  remettreEnForme(champ, { final: true });
}
