// Interrogation régulière d'une ressource (suivi d'une commande, « Mes
// commandes ») : toutes les 15 secondes quand l'onglet est affiché, tout de
// suite au retour sur l'onglet ou au retour du réseau, jamais en arrière-plan.
// La réponse « inchangée » du serveur est très légère.

const ECART_MIN = 5000;

/**
 * @param {() => Promise<void>} fonction  appel à refaire
 * @param {object} options  intervalle en millisecondes
 * @returns {{ arreter: () => void, maintenant: () => void }}
 */
export function demarrerInterrogation(fonction, { intervalle = 15000 } = {}) {
  let minuterie = 0;
  let enCours = false;
  let arrete = false;
  // Le chargement de la page vient de lire la ressource : pas de deuxième appel tout de suite.
  let dernier = Date.now();

  const planifier = () => {
    clearTimeout(minuterie);
    if (!arrete && !document.hidden) minuterie = setTimeout(battre, intervalle);
  };

  async function battre() {
    if (enCours || arrete || document.hidden) return;
    enCours = true;
    dernier = Date.now();
    try {
      await fonction();
    } catch {
      // Une erreur passagère ne coupe pas le suivi : on réessaie au prochain tour.
    } finally {
      enCours = false;
      planifier();
    }
  }

  // Retour sur l'onglet ou du réseau : on relit, sauf si on vient de le faire.
  const relireSiUtile = () => {
    if (Date.now() - dernier < ECART_MIN) planifier();
    else battre();
  };
  const surVisibilite = () => {
    if (document.hidden) clearTimeout(minuterie);
    else relireSiUtile();
  };
  document.addEventListener('visibilitychange', surVisibilite);
  window.addEventListener('online', relireSiUtile);
  planifier();

  return {
    arreter() {
      arrete = true;
      clearTimeout(minuterie);
      document.removeEventListener('visibilitychange', surVisibilite);
      window.removeEventListener('online', relireSiUtile);
    },
    maintenant: battre,
  };
}
