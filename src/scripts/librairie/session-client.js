// Indice local d'une connexion à « Mes commandes » : posé à la connexion,
// retiré à la déconnexion ou à la fin de la session. Il évite au panier de
// demander « moi » au serveur pour presque tout le monde (réponse 401).
// Il ne contient aucune donnée : le cookie de session reste le seul juge.

const CLE = 'evh-lib-connecte';

export function noterConnexion(connecte) {
  try {
    if (connecte) localStorage.setItem(CLE, '1');
    else localStorage.removeItem(CLE);
  } catch {
    // Stockage refusé : le panier ne préremplira simplement pas les coordonnées.
  }
}

export function connexionProbable() {
  try {
    return localStorage.getItem(CLE) === '1';
  } catch {
    return false;
  }
}
