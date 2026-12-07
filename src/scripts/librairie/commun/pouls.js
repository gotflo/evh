// Temps réel de la librairie : on interroge un « pouls » très léger (quelques
// compteurs, réponse 304 vide quand rien n'a bougé) et on ne recharge que ce qui
// a changé. Pas de websocket possible sur l'hébergement mutualisé.

/**
 * @param {object} options
 * @param {string} options.url             adresse du pouls (voir http.adresse)
 * @param {number} [options.visible]       intervalle quand l'onglet est affiché (ms)
 * @param {number|null} [options.cache]    intervalle quand l'onglet est caché (ms), null = en pause
 * @param {(changes: string[], versions: object, donnees: object) => void} options.surChangement
 * @param {(donnees: object) => void} [options.surDonnees]  appelé à chaque nouvelle réponse (200)
 * @param {(statut: number|string) => void} [options.surStatut]
 *   Nombre : appelé pour toute réponse qui n'est ni 2xx ni 304 (statut HTTP),
 *   et avec 0 à chaque essai resté sans réponse. Avec cette option, un 401
 *   arrête le pouls (session finie : inutile d'insister).
 *   Texte : changement d'état de la liaison, une fois par changement.
 *   'hors_ligne' au premier essai sans réponse (juste avant le 0),
 *   'en_ligne' au premier succès (2xx ou 304) après un échec quel qu'il soit.
 *   Un écran peut ainsi afficher « Hors ligne » puis retirer le bandeau.
 * @returns {{ arreter: () => void, maintenant: () => void, pret: Promise<void> }}
 *   pret : résolue après le premier battement (réussi ou non), qui sert de
 *   référence. Lire la ressource après pret garantit qu'aucun changement
 *   tombé entre les deux n'est manqué.
 */
export function demarrerPouls({ url, visible = 15000, cache = null, surChangement, surDonnees, surStatut }) {
  let etag = '';
  let versions = null;
  let minuterie = 0;
  let enCours = false;
  let arrete = false;
  let echecs = 0;
  // Pour surStatut : liaison perdue (aucune réponse) et échec en cours (quel qu'il soit).
  let horsLigne = false;
  let enEchec = false;
  let signalerPret;
  const pret = new Promise((resoudre) => { signalerPret = resoudre; });

  const intervalle = () => {
    const attente = echecs > 0 ? Math.min(120000, visible * 2 ** echecs) : visible;
    // Onglet caché : en pause si cache vaut null, même après un échec.
    if (document.hidden) return cache === null || cache === undefined ? null : Math.max(cache, attente);
    return attente;
  };

  const planifier = () => {
    clearTimeout(minuterie);
    if (arrete) return;
    const delai = intervalle();
    if (delai === null || delai === undefined) return;
    minuterie = setTimeout(battre, delai);
  };

  function arreter() {
    arrete = true;
    clearTimeout(minuterie);
    document.removeEventListener('visibilitychange', surVisibilite);
    window.removeEventListener('online', surEnLigne);
  }

  async function battre() {
    if (enCours || arrete) return;
    enCours = true;
    try {
      const entetes = { Accept: 'application/json' };
      if (etag) entetes['If-None-Match'] = etag;
      let reponse;
      try {
        reponse = await fetch(url, { headers: entetes, credentials: 'same-origin', cache: 'no-store' });
      } catch {
        echecs += 1;
        enEchec = true;
        if (!horsLigne) {
          horsLigne = true;
          surStatut?.('hors_ligne');
        }
        surStatut?.(0);
        return;
      }
      if (reponse.status === 304) {
        echecs = 0;
        retablie();
        return;
      }
      if (!reponse.ok) {
        echecs += 1;
        enEchec = true;
        surStatut?.(reponse.status);
        if (reponse.status === 401 && surStatut) arreter();
        return;
      }
      etag = reponse.headers.get('ETag') || '';
      const donnees = await reponse.json();
      echecs = 0;
      retablie();
      surDonnees?.(donnees);
      const nouvelles = {};
      for (const [cle, valeur] of Object.entries(donnees)) {
        if (typeof valeur === 'number') nouvelles[cle] = valeur;
      }
      if (versions) {
        const changes = Object.keys(nouvelles).filter((cle) => nouvelles[cle] !== versions[cle]);
        if (changes.length) surChangement(changes, nouvelles, donnees);
      }
      versions = nouvelles;
    } catch {
      echecs += 1;
    } finally {
      enCours = false;
      signalerPret();
      planifier();
    }
  }

  /** Premier succès après un échec : la liaison est rétablie. */
  function retablie() {
    horsLigne = false;
    if (!enEchec) return;
    enEchec = false;
    surStatut?.('en_ligne');
  }

  function surVisibilite() {
    if (!document.hidden) battre();
    else planifier();
  }
  function surEnLigne() {
    echecs = 0;
    battre();
  }

  document.addEventListener('visibilitychange', surVisibilite);
  window.addEventListener('online', surEnLigne);
  battre();

  return {
    arreter,
    maintenant() {
      battre();
    },
    pret,
  };
}
