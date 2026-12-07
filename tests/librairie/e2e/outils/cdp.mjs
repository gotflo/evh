// Pilote minimal de Chrome sans fenêtre par le protocole DevTools (CDP), sans
// aucune dépendance : un WebSocket vers le navigateur, des sessions « à plat »
// (flatten) par onglet, un contexte de navigation isolé par scénario.
//
// Exige Node 20 lancé avec --experimental-websocket (WebSocket global).

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, openSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

const CHROME = process.env.EVH_E2E_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = Number(process.env.EVH_E2E_PORT_CDP || 9223);

export const pause = (ms) => new Promise((r) => setTimeout(r, ms));

const TOUCHES = {
  Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
  Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
  Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
  Space: { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
  Backspace: { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 },
  Home: { key: 'Home', code: 'Home', windowsVirtualKeyCode: 36 },
  End: { key: 'End', code: 'End', windowsVirtualKeyCode: 35 },
};

/** Lance Chrome sans fenêtre et s'y connecte. */
/** Violations de la politique de sécurité du contenu vues dans toutes les pages (vidé par le lanceur). */
export const violationsCsp = [];

function journalChrome() {
  const dossier = process.env.EVH_E2E_CAPTURES || 'D:/projets/evh_e2e_captures';
  if (!existsSync(dossier)) return null;
  const fd = openSync(join(dossier, 'chrome-e2e.log'), 'a');
  writeFileSync(fd, `\n=== lancement ${new Date().toISOString()} (processus ${process.pid})\n`);
  return fd;
}

/**
 * Adresse DevTools du Chrome qu'on vient de lancer, lue sur sa sortie d'erreur.
 * Le 6 décembre, un autre outil lançait aussi Chrome sur le même port : interroger
 * http://127.0.0.1:PORT/json/version pouvait renvoyer l'adresse de l'autre navigateur
 * (le second Chrome se replie alors sur [::1]), et chacun refermait celui de l'autre.
 */
function adresseDevTools(processus, journal) {
  return new Promise((resoudre) => {
    let tampon = '';
    let trouve = false;
    processus.stderr.on('data', (morceau) => {
      const texte = String(morceau);
      if (journal !== null) {
        try { writeFileSync(journal, texte); } catch { /* journal fermé */ }
      }
      if (trouve) return;
      tampon += texte;
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(tampon);
      if (m) {
        trouve = true;
        resoudre(m[1]);
      }
    });
    processus.on('exit', () => { if (!trouve) resoudre(null); });
    setTimeout(() => { if (!trouve) resoudre(null); }, 15000);
  });
}

export async function lancerNavigateur() {
  const profil = mkdtempSync(join(tmpdir(), 'evh-e2e-chrome-'));
  const processus = spawn(CHROME, [
    '--headless=new',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profil}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-sync',
    '--disable-component-update',
    '--hide-scrollbars',
    '--mute-audio',
    '--lang=fr-CA',
    '--disable-features=Translate,OptimizationHints,MediaRouter',
    // Avertissements et erreurs de Chrome dans un journal (tour 3 : Chrome disparu pendant le scénario 23).
    '--enable-logging=stderr',
    '--log-level=1',
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });

  // L'adresse annoncée par ce Chrome-ci ; à défaut seulement, celle que donne le port.
  let url = await adresseDevTools(processus, journalChrome());
  for (let i = 0; i < 150 && !url; i += 1) {
    try {
      const reponse = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      url = (await reponse.json()).webSocketDebuggerUrl;
    } catch {
      await pause(100);
    }
  }
  if (!url) {
    processus.kill();
    throw new Error(`Chrome ne répond pas sur le port ${PORT}`);
  }
  const navigateur = new Navigateur(url, processus, profil);
  await navigateur.connecter();
  return navigateur;
}

class Navigateur {
  constructor(url, processus, profil) {
    this.url = url;
    this.processus = processus;
    this.profil = profil;
    this.suivant = 0;
    this.attentes = new Map();
    this.ecouteurs = new Map();
  }

  connecter() {
    return new Promise((resoudre, rejeter) => {
      this.ws = new WebSocket(this.url);
      this.ws.addEventListener('open', () => resoudre());
      this.ws.addEventListener('error', (e) => rejeter(new Error(`WebSocket CDP : ${e.message || 'erreur'}`)));
      this.ws.addEventListener('message', (evenement) => this.recevoir(JSON.parse(String(evenement.data))));
      // Connexion perdue (Chrome fermé ou planté) : chaque attente échoue au lieu de rester pendante.
      // (La fin du processus lancé n'est pas un signe fiable : sous Windows, chrome.exe peut rendre
      // la main avec le code 0 alors que le navigateur continue de tourner.)
      this.ws.addEventListener('close', () => this.perdre('connexion au navigateur fermée'));
    });
  }

  perdre(raison) {
    if (!this.perdu) this.perdu = raison;
    for (const [id, attente] of this.attentes) {
      this.attentes.delete(id);
      attente.rejeter(new Error(`${attente.methode} : ${raison}`));
    }
  }

  recevoir(message) {
    if (message.id !== undefined) {
      const attente = this.attentes.get(message.id);
      if (!attente) return;
      this.attentes.delete(message.id);
      if (message.error) attente.rejeter(new Error(`${attente.methode} : ${message.error.message}`));
      else attente.resoudre(message.result ?? {});
      return;
    }
    const cle = message.sessionId ?? '';
    for (const fonction of this.ecouteurs.get(cle) ?? []) fonction(message.method, message.params ?? {});
  }

  envoyer(methode, params = {}, sessionId) {
    this.suivant += 1;
    const id = this.suivant;
    const charge = { id, method: methode, params };
    if (sessionId) charge.sessionId = sessionId;
    return new Promise((resoudre, rejeter) => {
      if (this.perdu) {
        rejeter(new Error(`${methode} : ${this.perdu}`));
        return;
      }
      this.attentes.set(id, { resoudre, rejeter, methode });
      this.ws.send(JSON.stringify(charge));
    });
  }

  ecouter(sessionId, fonction) {
    const cle = sessionId ?? '';
    if (!this.ecouteurs.has(cle)) this.ecouteurs.set(cle, new Set());
    this.ecouteurs.get(cle).add(fonction);
    return () => this.ecouteurs.get(cle)?.delete(fonction);
  }

  /** Contexte isolé (cookies, stockage local) : un par scénario ou par personne. */
  async contexte() {
    const { browserContextId } = await this.envoyer('Target.createBrowserContext', { disposeOnDetach: true });
    return new Contexte(this, browserContextId);
  }

  async fermer() {
    try {
      await Promise.race([this.envoyer('Browser.close'), pause(3000)]);
    } catch {
      // Déjà fermé.
    }
    try {
      this.ws.close();
    } catch {
      // Rien.
    }
    // Sous Windows, Chrome garde ses fichiers un moment après la fin : on attend
    // la fin du processus, puis on réessaie la suppression du profil temporaire.
    const fin = new Promise((ok) => {
      if (this.processus.exitCode !== null) ok();
      else this.processus.once('exit', ok);
    });
    this.processus.kill();
    await Promise.race([fin, pause(5000)]);
    await pause(300);
    try {
      rmSync(this.profil, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch {
      // Fichiers encore verrouillés par Windows : le dossier temporaire sera nettoyé plus tard.
    }
  }
}

class Contexte {
  constructor(navigateur, id) {
    this.navigateur = navigateur;
    this.id = id;
    this.pages = [];
  }

  async page(options = {}) {
    const { targetId } = await this.navigateur.envoyer('Target.createTarget', { url: 'about:blank', browserContextId: this.id });
    const { sessionId } = await this.navigateur.envoyer('Target.attachToTarget', { targetId, flatten: true });
    const page = new Page(this.navigateur, sessionId, targetId);
    await page.preparer(options);
    this.pages.push(page);
    return page;
  }

  /** Cookies du contexte (pour vérifier leurs attributs). */
  async cookies() {
    const { cookies } = await this.navigateur.envoyer('Storage.getCookies', { browserContextId: this.id });
    return cookies;
  }

  async fermer() {
    for (const page of this.pages) await page.fermer().catch(() => {});
    await this.navigateur.envoyer('Target.disposeBrowserContext', { browserContextId: this.id }).catch(() => {});
  }
}

export class Page {
  constructor(navigateur, sessionId, targetId) {
    this.navigateur = navigateur;
    this.sessionId = sessionId;
    this.targetId = targetId;
    this.console = [];
    this.exceptions = [];
    this.journal = [];
    this.requetes = new Map();
    this.ordre = [];
    this.chargements = [];
    this.interceptions = [];
    this.dialogues = [];
    this.navigateur.ecouter(sessionId, (methode, params) => this.evenement(methode, params));
  }

  envoyer(methode, params) {
    return this.navigateur.envoyer(methode, params, this.sessionId);
  }

  evenement(methode, p) {
    switch (methode) {
      case 'Runtime.consoleAPICalled': {
        const texte = (p.args ?? []).map((a) => a.value ?? a.description ?? '').join(' ');
        this.console.push({ type: p.type, texte });
        if (/Content Security Policy/i.test(texte)) violationsCsp.push(texte.slice(0, 300));
        break;
      }
      case 'Runtime.exceptionThrown':
        this.exceptions.push(p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text ?? 'exception');
        break;
      case 'Log.entryAdded':
        this.journal.push({ niveau: p.entry.level, source: p.entry.source, texte: p.entry.text, url: p.entry.url });
        if (/Content Security Policy/i.test(p.entry.text || '')) violationsCsp.push(`${(p.entry.text || '').slice(0, 300)} ${p.entry.url ?? ''}`.trim());
        break;
      case 'Network.requestWillBeSent': {
        const r = { id: p.requestId, url: p.request.url, methode: p.request.method, type: p.type, debut: Date.now(), statut: null, echec: null, entetes: p.request.headers, corps: p.request.postData ?? null };
        this.requetes.set(p.requestId, r);
        this.ordre.push(r);
        break;
      }
      case 'Network.responseReceived': {
        const r = this.requetes.get(p.requestId);
        if (r) {
          r.statut = p.response.status;
          r.entetesReponse = p.response.headers;
          r.typeMime = p.response.mimeType;
        }
        break;
      }
      case 'Network.loadingFailed': {
        const r = this.requetes.get(p.requestId);
        if (r) r.echec = p.errorText + (p.canceled ? ' (annulée)' : '');
        break;
      }
      case 'Page.loadEventFired':
        for (const f of this.chargements.splice(0)) f();
        break;
      case 'Page.javascriptDialogOpening':
        this.dialogues.push(p.message);
        this.envoyer('Page.handleJavaScriptDialog', { accept: false }).catch(() => {});
        break;
      case 'Fetch.requestPaused':
        this.intercepter(p);
        break;
      default:
    }
  }

  async preparer({ largeur = 1280, hauteur = 800, mobile = false, echelle = 1 } = {}) {
    await this.envoyer('Page.enable');
    await this.envoyer('Runtime.enable');
    await this.envoyer('Network.enable');
    await this.envoyer('Log.enable');
    await this.envoyer('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
    await this.taille(largeur, hauteur, { mobile, echelle });
  }

  /** Taille d'écran ; mobile : écran tactile et méta viewport pris en compte. */
  async taille(largeur, hauteur, { mobile = false, echelle = 1 } = {}) {
    this.dimensions = { largeur, hauteur, mobile, echelle };
    await this.envoyer('Emulation.setDeviceMetricsOverride', {
      width: largeur,
      height: hauteur,
      deviceScaleFactor: echelle,
      mobile,
      screenOrientation: largeur > hauteur ? { type: 'landscapePrimary', angle: 90 } : { type: 'portraitPrimary', angle: 0 },
    });
    await this.envoyer('Emulation.setTouchEmulationEnabled', mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  }

  async media(caracteristiques = []) {
    await this.envoyer('Emulation.setEmulatedMedia', { media: '', features: caracteristiques });
  }

  /** Va à une adresse et attend la fin du chargement. */
  async aller(url, { delai = 20000 } = {}) {
    const charge = new Promise((resoudre) => this.chargements.push(resoudre));
    const resultat = await this.envoyer('Page.navigate', { url });
    if (resultat.errorText && resultat.errorText !== 'net::ERR_ABORTED') throw new Error(`Navigation vers ${url} : ${resultat.errorText}`);
    // Navigation dans le même document (seul le fragment # change) : aucun chargement ne viendra
    // (CDP omet loaderId) ; attendre 20 s à chaque écran rendait les scénarios 21 et 23 très lents.
    // (La promesse « charge » restée sans suite est résolue au prochain chargement, sans effet.)
    if (resultat.loaderId) await Promise.race([charge, pause(delai)]);
    await pause(150);
  }

  async recharger({ delai = 20000 } = {}) {
    const charge = new Promise((resoudre) => this.chargements.push(resoudre));
    await this.envoyer('Page.reload', { ignoreCache: false });
    await Promise.race([charge, pause(delai)]);
    await pause(150);
  }

  async precedent() {
    const charge = new Promise((resoudre) => this.chargements.push(resoudre));
    const { currentIndex, entries } = await this.envoyer('Page.getNavigationHistory');
    if (currentIndex <= 0) return;
    await this.envoyer('Page.navigateToHistoryEntry', { entryId: entries[currentIndex - 1].id });
    await Promise.race([charge, pause(1500)]);
    await pause(200);
  }

  /** Évalue une expression dans la page (promesses attendues, valeur renvoyée). */
  async eval(expression) {
    const { result, exceptionDetails } = await this.envoyer('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (exceptionDetails) {
      throw new Error(`eval : ${exceptionDetails.exception?.description ?? exceptionDetails.text}\n${expression.slice(0, 200)}`);
    }
    return result.value;
  }

  /** Attend qu'une expression devienne vraie ; renvoie sa valeur ou lance une erreur. */
  async attendre(expression, { delai = 10000, intervalle = 100, message = expression } = {}) {
    const fin = Date.now() + delai;
    let derniere;
    while (Date.now() < fin) {
      try {
        derniere = await this.eval(expression);
        if (derniere) return derniere;
      } catch (e) {
        derniere = e.message;
      }
      await pause(intervalle);
    }
    // Capture et texte visible au moment de l'échec, pour le diagnostic.
    let etat = '';
    try {
      const nom = `echec-${new Date().toISOString().replace(/[:.]/g, '-')}.png`;
      const dossier = process.env.EVH_E2E_CAPTURES || 'D:/projets/evh_e2e_captures';
      await this.capture(`${dossier}/${nom}`);
      const texte = await this.eval("(document.querySelector('main') || document.body).innerText.replace(/\\s+/g, ' ').slice(0, 400)");
      etat = ` | capture ${nom} | texte : ${texte}`;
    } catch { /* page fermée */ }
    throw new Error(`Délai dépassé (${delai} ms) : ${message}${etat}`);
  }

  /** Comme attendre, sans lancer : renvoie false si le délai passe. */
  async attendreSans(expression, options = {}) {
    try {
      return await this.attendre(expression, options);
    } catch {
      return false;
    }
  }

  /** Centre d'un élément visible (après défilement), et ce qui se trouve vraiment à ce point. */
  async position(selecteur) {
    return this.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(selecteur)});
      if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      const dessus = document.elementFromPoint(x, y);
      return { x, y, largeur: r.width, hauteur: r.height, couvert: !!dessus && !(el === dessus || el.contains(dessus)), dessus: dessus ? dessus.className || dessus.tagName : null };
    })()`);
  }

  /** Vrai clic de souris au centre de l'élément. */
  async cliquer(selecteur, { exiger = true } = {}) {
    const p = await this.position(selecteur);
    if (!p) {
      if (exiger) throw new Error(`Élément introuvable : ${selecteur}`);
      return null;
    }
    await this.envoyer('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
    await this.envoyer('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 });
    await this.envoyer('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1 });
    await pause(80);
    return p;
  }

  /** Double clic rapide (deux clics à quelques millisecondes). */
  async doubleClic(selecteur) {
    const p = await this.position(selecteur);
    if (!p) throw new Error(`Élément introuvable : ${selecteur}`);
    for (const clickCount of [1, 2]) {
      await this.envoyer('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount });
      await this.envoyer('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount });
    }
    await pause(80);
  }

  /** Remplit un champ comme une personne : focus, efface, tape le texte. */
  async saisir(selecteur, texte, { vider = true } = {}) {
    const ok = await this.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(selecteur)});
      if (!el) return false;
      el.scrollIntoView({ block: 'center', behavior: 'instant' });
      el.focus();
      if (${vider}) { el.select?.(); if (el.value !== undefined) { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); } }
      return true;
    })()`);
    if (!ok) throw new Error(`Champ introuvable : ${selecteur}`);
    if (texte) await this.envoyer('Input.insertText', { text: texte });
    await pause(30);
  }

  async touche(nom, { maj = false, ctrl = false, repeter = 1 } = {}) {
    const def = TOUCHES[nom] ?? { key: nom, code: `Key${nom.toUpperCase()}`, windowsVirtualKeyCode: nom.toUpperCase().charCodeAt(0), text: nom };
    const modifiers = (maj ? 8 : 0) | (ctrl ? 2 : 0);
    for (let i = 0; i < repeter; i += 1) {
      await this.envoyer('Input.dispatchKeyEvent', { type: def.text ? 'keyDown' : 'rawKeyDown', modifiers, ...def });
      await this.envoyer('Input.dispatchKeyEvent', { type: 'keyUp', modifiers, key: def.key, code: def.code, windowsVirtualKeyCode: def.windowsVirtualKeyCode });
      await pause(40);
    }
  }

  /** Description de l'élément qui a le focus. */
  async focus() {
    return this.eval(`(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return {
        balise: el.tagName.toLowerCase(),
        texte: (el.getAttribute('aria-label') || el.textContent || el.value || '').trim().replace(/\\s+/g, ' ').slice(0, 60),
        id: el.id, classe: String(el.className).slice(0, 80),
        visible: r.width > 0 && r.height > 0,
        contour: cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0 ? cs.outlineStyle + ' ' + cs.outlineWidth : '',
        ombre: cs.boxShadow !== 'none' ? cs.boxShadow.slice(0, 60) : '',
        focusVisible: el.matches(':focus-visible'),
        dansDialogue: !!el.closest('dialog[open]'),
      };
    })()`);
  }

  async capture(chemin, { pleinePage = false } = {}) {
    let clip;
    if (pleinePage) {
      const taille = await this.eval('({ l: document.documentElement.scrollWidth, h: Math.min(document.documentElement.scrollHeight, 12000) })');
      clip = { x: 0, y: 0, width: taille.l, height: taille.h, scale: 1 };
    }
    const { data } = await this.envoyer('Page.captureScreenshot', { format: 'png', captureBeyondViewport: pleinePage, ...(clip ? { clip } : {}) });
    mkdirSync(dirname(chemin), { recursive: true });
    writeFileSync(chemin, Buffer.from(data, 'base64'));
    return chemin;
  }

  /** Réseau : hors ligne, ou lent (latence en ms, débits en octets par seconde). */
  async reseau({ horsLigne = false, latence = 0, descendant = -1, montant = -1 } = {}) {
    await this.envoyer('Network.emulateNetworkConditions', {
      offline: horsLigne, latency: latence, downloadThroughput: descendant, uploadThroughput: montant,
    });
  }

  /**
   * Intercepte les requêtes dont l'adresse contient « motif » ; gestionnaire(requete)
   * renvoie { statut, corps, entetes } pour répondre à la place du serveur, ou null pour laisser passer.
   */
  /**
   * Intercepte les requêtes dont l'adresse contient le motif. Étape « Request » :
   * la requête ne part pas. Étape « Response » : elle arrive au serveur (avec les
   * vrais témoins), seule la réponse est remplacée (réponse perdue).
   */
  async intercepterRequetes(motif, gestionnaire, { etape = 'Request' } = {}) {
    this.interceptions.push({ motif, gestionnaire, etape });
    await this.envoyer('Fetch.enable', { patterns: this.interceptions.map((i) => ({ urlPattern: `*${i.motif}*`, requestStage: i.etape })) });
  }

  async arreterInterceptions() {
    this.interceptions = [];
    await this.envoyer('Fetch.disable').catch(() => {});
  }

  async intercepter(p) {
    const regle = this.interceptions.find((i) => p.request.url.includes(i.motif));
    const reponse = regle ? await regle.gestionnaire(p.request) : null;
    if (!reponse) {
      const suite = p.responseStatusCode !== undefined ? 'Fetch.continueResponse' : 'Fetch.continueRequest';
      await this.envoyer(suite, { requestId: p.requestId }).catch(() => this.envoyer('Fetch.continueRequest', { requestId: p.requestId }).catch(() => {}));
      return;
    }
    const entetes = Object.entries({ 'Content-Type': 'application/json; charset=utf-8', ...(reponse.entetes ?? {}) })
      .map(([name, value]) => ({ name, value }));
    await this.envoyer('Fetch.fulfillRequest', {
      requestId: p.requestId,
      responseCode: reponse.statut ?? 500,
      responseHeaders: entetes,
      body: Buffer.from(reponse.corps ?? '').toString('base64'),
    }).catch(() => {});
  }

  /** Requêtes vues depuis un instant donné (Date.now()). */
  requetesDepuis(instant = 0) {
    return this.ordre.filter((r) => r.debut >= instant);
  }

  oublier() {
    this.console = [];
    this.exceptions = [];
    this.journal = [];
    this.ordre = [];
    this.requetes.clear();
    this.dialogues = [];
  }

  /** Erreurs visibles dans la console : exceptions, console.error, journal du navigateur. */
  erreurs({ ignorer = [] } = {}) {
    const toutes = [
      ...this.exceptions.map((t) => `exception : ${t}`),
      ...this.console.filter((c) => c.type === 'error' || c.type === 'assert').map((c) => `console.${c.type} : ${c.texte}`),
      ...this.journal.filter((j) => j.niveau === 'error').map((j) => `${j.source} : ${j.texte} ${j.url ?? ''}`.trim()),
    ];
    return toutes.filter((t) => !ignorer.some((motif) => (motif instanceof RegExp ? motif.test(t) : t.includes(motif))));
  }

  async fermer() {
    await this.navigateur.envoyer('Target.closeTarget', { targetId: this.targetId }).catch(() => {});
  }
}
