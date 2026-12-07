// Contrôles d'affichage exécutés dans la page : débordement horizontal, cibles
// tactiles, textes coupés, éléments masqués par d'autres, images déformées,
// caractères interdits et ponctuation. Les caractères sont écrits en \u pour
// que ce fichier passe lui-même le test des caractères interdits.

/** Motif des caractères interdits (PLAN 7.1), en code source échappé. */
export const MOTIF_INTERDITS = String.raw`[\u2014\u2013\u2190-\u21FF\u27F5-\u27FF\u2026\u2713\u2714\u2716\u2717\u2605\u2606\u2728\u2018\u2019\u201C\u201D\u2600-\u26FF\u2700-\u27BF]|[\u{1F300}-\u{1FAFF}]`;

const NOMS_INTERDITS = String.raw`({
  '\u2014': 'tiret cadratin U+2014', '\u2013': 'tiret demi-cadratin U+2013', '\u2026': 'points de suspension U+2026',
  '\u2018': 'apostrophe courbe U+2018', '\u2019': 'apostrophe courbe U+2019', '\u201C': 'guillemet anglais U+201C', '\u201D': 'guillemet anglais U+201D',
})`;

/** Vérifie dans un texte (courriel, réponse) : renvoie la liste des caractères interdits trouvés avec leur contexte. */
export function interditsDans(texte) {
  const motif = new RegExp(MOTIF_INTERDITS, 'gu');
  const trouves = [];
  for (const m of String(texte ?? '').matchAll(motif)) {
    const cp = m[0].codePointAt(0).toString(16).toUpperCase().padStart(4, '0');
    trouves.push(`U+${cp} dans « ${texte.slice(Math.max(0, m.index - 30), m.index + 30).replace(/\s+/g, ' ')} »`);
  }
  return trouves;
}

/**
 * Coque commune du site (bandeau, menu mobile, pied de page) : composants
 * antérieurs à la librairie, contrôlés à part par coqueDuSite().
 */
export const COQUE_DU_SITE = '.nav, .nav-mobile, .footer';

/** Code injecté : texte visible de la racine, sans les zones exclues. */
const TEXTE_EN_PORTEE = (racine, exclure) => `
    const racinePortee = document.querySelector(${JSON.stringify(racine)}) || document.body;
    const zonesExclues = ${JSON.stringify(exclure)} ? [...racinePortee.querySelectorAll(${JSON.stringify(exclure)})] : [];
    const affichages = zonesExclues.map((z) => z.style.getPropertyValue('display'));
    zonesExclues.forEach((z) => z.style.setProperty('display', 'none', 'important'));
    const texteEnPortee = racinePortee.innerText;
    zonesExclues.forEach((z, i) => { if (affichages[i]) z.style.setProperty('display', affichages[i]); else z.style.removeProperty('display'); });`;

/** Débordement horizontal : la page est-elle plus large que l'écran, et à cause de quoi. */
export function debordement(page) {
  return page.eval(`(() => {
    const largeur = window.innerWidth;
    const doc = document.documentElement;
    const coupables = [];
    if (doc.scrollWidth > largeur + 1) {
      for (const el of document.body.querySelectorAll('*')) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        const cs = getComputedStyle(el);
        if (cs.position === 'fixed' && cs.visibility === 'hidden') continue;
        if (r.right > largeur + 1 || r.left < -1) {
          // On ne garde que l'élément le plus profond qui déborde, pas tous ses parents.
          if (![...el.children].some((c) => { const rc = c.getBoundingClientRect(); return rc.right > largeur + 1 || rc.left < -1; })) {
            coupables.push((el.tagName.toLowerCase() + '.' + String(el.className).split(' ').filter(Boolean).slice(0, 2).join('.')).slice(0, 70) + ' [' + Math.round(r.left) + ',' + Math.round(r.right) + ']');
          }
        }
        if (coupables.length > 8) break;
      }
    }
    return { scrollWidth: doc.scrollWidth, largeur, deborde: doc.scrollWidth > largeur + 1, coupables };
  })()`);
}

/** Cibles tactiles visibles plus petites que 44 px (liens dans le texte exclus). */
export function petitesCibles(page, minimum = 44, { racine = 'body', exclure = COQUE_DU_SITE } = {}) {
  return page.eval(`(() => {
    const min = ${minimum};
    const petites = [];
    const vus = new Set();
    const base = document.querySelector(${JSON.stringify(racine)}) || document.body;
    const elements = base.querySelectorAll('a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [tabindex]:not([tabindex="-1"])');
    // Fenêtre modale ouverte : le reste de la page est inerte, seul son contenu se touche.
    const modale = document.querySelector('dialog:modal');
    for (const el of elements) {
      if (el.closest('[hidden], [inert], [aria-hidden=true], dialog:not([open])')) continue;
      if (modale && !modale.contains(el)) continue;
      if (${JSON.stringify(exclure)} && el.closest(${JSON.stringify(exclure)})) continue;
      // Contenu d'un menu <details> fermé (content-visibility: hidden) : pas affiché.
      if (el.checkVisibility && !el.checkVisibility()) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none') continue;
      let cible = el;
      // Case ou bouton radio masqué : c'est l'étiquette qui reçoit le doigt.
      if (el.tagName === 'INPUT' && ['radio', 'checkbox'].includes(el.type)) cible = el.closest('label') || (el.id && document.querySelector('label[for="' + el.id + '"]')) || el;
      if (vus.has(cible)) continue;
      vus.add(cible);
      let r = cible.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      // Champ visuellement caché (1 x 1, découpé) : c'est son étiquette qui reçoit le doigt.
      if (r.width <= 1 && r.height <= 1) continue;
      // Lien d'évitement placé hors de la page tant qu'il n'a pas le focus (clavier seulement).
      if (r.bottom + scrollY <= 0 || r.right + scrollX <= 0) continue;
      if (cs.opacity === '0' && cible === el) continue;
      // Lien étiré (::after en position absolue) : toute la carte reçoit le doigt.
      const apres = getComputedStyle(el, '::after');
      if (apres.content !== 'none' && apres.position === 'absolute' && el.offsetParent) {
        const rp = el.offsetParent.getBoundingClientRect();
        if (rp.width >= r.width && rp.height >= r.height) r = rp;
      }
      // Lien au fil du texte (exception admise par les règles d'accessibilité).
      if (el.tagName === 'A' && cs.display === 'inline' && el.parentElement && /^(P|LI|SPAN|DD|TD|SMALL|STRONG|EM|LABEL)$/.test(el.parentElement.tagName) && (el.parentElement.textContent || '').trim().length > (el.textContent || '').trim().length + 8) continue;
      if (r.width < min - 0.5 || r.height < min - 0.5) {
        const nom = (el.getAttribute('aria-label') || el.textContent || el.value || el.name || '').trim().replace(/\\s+/g, ' ').slice(0, 40);
        petites.push(el.tagName.toLowerCase() + (el.className ? '.' + String(el.className).split(' ')[0] : '') + ' « ' + nom + ' » ' + Math.round(r.width) + 'x' + Math.round(r.height));
      }
    }
    return petites;
  })()`);
}

/** Textes coupés sans points de suspension, et éléments interactifs masqués par un autre. */
export function textesEtRecouvrements(page, { racine = 'body', exclure = COQUE_DU_SITE } = {}) {
  return page.eval(`(() => {
    const coupes = [];
    const base = document.querySelector(${JSON.stringify(racine)}) || document.body;
    const horsPortee = (el) => ${JSON.stringify(exclure)} && el.closest(${JSON.stringify(exclure)});
    for (const el of base.querySelectorAll('h1, h2, h3, h4, p, a, button, span, label, dt, dd, li, strong, legend, option')) {
      if (el.closest('[hidden], [aria-hidden=true], .sr-only, dialog:not([open])') || horsPortee(el)) continue;
      // Contenu d'un menu <details> fermé (content-visibility: hidden) : pas affiché.
      if (el.checkVisibility && !el.checkVisibility()) continue;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      // Texte réservé aux lecteurs d'écran (clip, 1 px) : masqué exprès.
      if (el.clientWidth <= 1 || el.clientHeight <= 1) continue;
      const csm = getComputedStyle(el);
      if (/^rect\\(0/.test(csm.clip) || /inset\\(50%/.test(csm.clipPath)) continue;
      if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
      const cs = getComputedStyle(el);
      const cache = /hidden|clip/.test(cs.overflowX + cs.overflow);
      if (!cache) continue;
      const lignesMax = cs.webkitLineClamp && cs.webkitLineClamp !== 'none';
      if (el.scrollWidth > el.clientWidth + 1 && cs.textOverflow !== 'ellipsis' && !lignesMax) {
        coupes.push(el.tagName.toLowerCase() + '.' + String(el.className).split(' ')[0] + ' « ' + el.textContent.trim().slice(0, 40) + ' » ' + el.scrollWidth + '>' + el.clientWidth);
      }
      if (el.scrollHeight > el.clientHeight + 2 && !lignesMax && cs.overflowY !== 'auto' && cs.overflowY !== 'scroll' && el.clientHeight > 0) {
        coupes.push(el.tagName.toLowerCase() + '.' + String(el.className).split(' ')[0] + ' « ' + el.textContent.trim().slice(0, 40) + ' » hauteur ' + el.scrollHeight + '>' + el.clientHeight);
      }
      if (coupes.length > 10) break;
    }
    const masques = [];
    const modale = document.querySelector('dialog:modal');
    for (const el of base.querySelectorAll('a[href], button, input:not([type=hidden]), select, textarea')) {
      if (el.closest('[hidden], [inert], [aria-hidden=true], dialog:not([open]), .lib-piege') || horsPortee(el)) continue;
      // Fenêtre modale ouverte : ce qui est derrière est inerte (et recouvert, c'est voulu).
      if (modale && !modale.contains(el)) continue;
      if (el.checkVisibility && !el.checkVisibility()) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) continue;
      if (r.top < 0 || r.bottom > innerHeight || r.left < 0 || r.right > innerWidth) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.opacity === '0') continue;
      let x = r.left + r.width / 2, y = r.top + r.height / 2;
      let dessus = document.elementFromPoint(x, y);
      const couvre = (d) => d && d !== el && !el.contains(d) && !d.contains(el) && !(el.labels && [...el.labels].some((l) => l.contains(d)));
      // Sous une barre collante ou fixe : on fait défiler l'élément au centre et on regarde de nouveau.
      const collante = (d) => { for (let n = d; n && n !== document.body; n = n.parentElement) { const p = getComputedStyle(n).position; if (p === 'sticky' || p === 'fixed') return true; } return false; };
      if (couvre(dessus) && collante(dessus)) {
        const sx = scrollX, sy = scrollY;
        el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
        const r2 = el.getBoundingClientRect();
        x = r2.left + r2.width / 2; y = r2.top + r2.height / 2;
        dessus = document.elementFromPoint(x, y);
        window.scrollTo({ left: sx, top: sy, behavior: 'instant' });
      }
      if (couvre(dessus)) {
        masques.push((el.textContent || el.getAttribute('aria-label') || el.name || el.tagName).trim().replace(/\\s+/g, ' ').slice(0, 40) + ' sous ' + dessus.tagName.toLowerCase() + '.' + String(dessus.className).split(' ')[0]);
      }
      if (masques.length > 10) break;
    }
    return { coupes, masques };
  })()`);
}

/** Images déformées (proportions forcées sans object-fit) ou cassées. */
export function imagesDeformees(page) {
  return page.eval(`(() => {
    const problemes = [];
    for (const img of document.images) {
      const r = img.getBoundingClientRect();
      if (!r.width || !r.height || img.closest('[hidden]')) continue;
      if (img.complete && img.naturalWidth === 0) { problemes.push('image cassée ' + img.currentSrc.slice(-60)); continue; }
      if (!img.naturalWidth) continue;
      const cs = getComputedStyle(img);
      if (cs.objectFit === 'contain' || cs.objectFit === 'cover' || cs.objectFit === 'scale-down') continue;
      const naturel = img.naturalWidth / img.naturalHeight;
      const affiche = r.width / r.height;
      if (Math.abs(naturel - affiche) / naturel > 0.03) problemes.push('déformée ' + img.currentSrc.slice(-50) + ' naturel ' + naturel.toFixed(2) + ' affiché ' + affiche.toFixed(2));
    }
    return problemes;
  })()`);
}

/** Texte visible et attributs lus (aria-label, placeholder, alt, title) avec caractères interdits. */
export function caracteresInterdits(page, { racine = 'body', exclure = COQUE_DU_SITE } = {}) {
  return page.eval(`(() => {
    const motif = new RegExp(${JSON.stringify(MOTIF_INTERDITS)}, 'gu');
    const noms = ${NOMS_INTERDITS};
    ${TEXTE_EN_PORTEE(racine, exclure)}
    const textes = [document.title, texteEnPortee];
    for (const el of (document.querySelector(${JSON.stringify(racine)}) || document.body).querySelectorAll('[aria-label], [placeholder], [alt], [title]')) {
      if (${JSON.stringify(exclure)} && el.closest(${JSON.stringify(exclure)})) continue;
      for (const a of ['aria-label', 'placeholder', 'alt', 'title']) if (el.getAttribute(a)) textes.push(el.getAttribute(a));
    }
    for (const el of document.querySelectorAll('meta[name=description], meta[property^="og:"]')) if (el.getAttribute('content')) textes.push(el.getAttribute('content'));
    const trouves = [];
    for (const t of textes) for (const m of String(t).matchAll(motif)) {
      const cp = 'U+' + m[0].codePointAt(0).toString(16).toUpperCase().padStart(4, '0');
      trouves.push((noms[m[0]] || cp) + ' : « ' + t.slice(Math.max(0, m.index - 25), m.index + 25).replace(/\\s+/g, ' ') + ' »');
    }
    return [...new Set(trouves)];
  })()`);
}

/** Ponctuation française : deux-points, guillemets français, mention de taxe. */
export function ponctuation(page, { racine = 'body', exclure = COQUE_DU_SITE } = {}) {
  return page.eval(`(() => {
    ${TEXTE_EN_PORTEE(racine, exclure)}
    const texte = texteEnPortee;
    const problemes = [];
    const ajouter = (motif, nom) => {
      for (const m of texte.matchAll(motif)) problemes.push(nom + ' : « ' + texte.slice(Math.max(0, m.index - 25), m.index + 25).replace(/\\s+/g, ' ') + ' »');
    };
    ajouter(/[A-Za-z\\u00C0-\\u00FF0-9)»][:](?!\\/\\/)(?=\\s)/g, 'deux-points sans espace avant');
    ajouter(/«(?![\\s\\u00A0\\u202F])/g, 'guillemet ouvrant sans espace après');
    ajouter(/(?<![\\s\\u00A0\\u202F])»/g, 'guillemet fermant sans espace avant');
    ajouter(/"[^"\\n]{1,60}"/g, 'guillemets droits');
    ajouter(/\\btaxes?\\b|\\bTPS\\b|\\bTVQ\\b|\\bTTC\\b/gi, 'mention de taxe');
    ajouter(/\\.\\.\\./g, 'trois points');
    ajouter(/[!]{2,}|[?]{2,}/g, 'ponctuation doublée');
    ajouter(/ {2,}\\S/g, 'espaces doublées');
    return [...new Set(problemes)].slice(0, 20);
  })()`);
}

/** Coque du site : liens atteignables au clavier dans une zone aria-hidden (menu mobile fermé). */
export function coqueDuSite(page) {
  return page.eval(`(() => {
    const focusables = [...document.querySelectorAll('[aria-hidden=true] a[href], [aria-hidden=true] button, [aria-hidden=true] input, [aria-hidden=true] [tabindex]:not([tabindex="-1"])')]
      .filter((el) => el.tabIndex >= 0 && !el.closest('[inert], [hidden]') && getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).display !== 'none' && el.getClientRects().length > 0);
    return focusables.map((el) => (el.textContent || el.getAttribute('aria-label') || el.tagName).trim().replace(/\\s+/g, ' ').slice(0, 30));
  })()`);
}

/** Tous les contrôles d'affichage d'un coup. */
export async function controlerAffichage(page, { mobile = false, racine = 'body', exclure = COQUE_DU_SITE } = {}) {
  const portee = { racine, exclure };
  const [deb, cibles, tr, images, interdits] = await Promise.all([
    debordement(page),
    mobile ? petitesCibles(page, 44, portee) : Promise.resolve([]),
    textesEtRecouvrements(page, portee),
    imagesDeformees(page),
    caracteresInterdits(page, portee),
  ]);
  return { debordement: deb, cibles, coupes: tr.coupes, masques: tr.masques, images, interdits };
}

/** Les onze tailles d'écran demandées (largeur, hauteur), paysage mobile compris. */
export const TAILLES = [
  [320, 640], [360, 740], [375, 812], [414, 896], [768, 1024], [1024, 768],
  [1280, 800], [1440, 900], [1920, 1080], [2560, 1440], [812, 375],
];

/** Taille traitée comme un écran tactile (téléphone, tablette en portrait, paysage mobile). */
export const estMobile = (largeur, hauteur) => largeur <= 768 || hauteur <= 414;
