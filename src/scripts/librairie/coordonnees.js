// Coordonnées gardées sur cet appareil, seulement si la personne l'a demandé
// (case « Mémoriser mes coordonnées » de la réservation).

const CLE = 'evh-lib-coordonnees';
const CHAMPS = ['prenom', 'nom', 'courriel', 'telephone'];

export function lireCoordonnees() {
  try {
    const brut = JSON.parse(localStorage.getItem(CLE) || 'null');
    if (!brut || typeof brut !== 'object') return null;
    return Object.fromEntries(CHAMPS.map((c) => [c, typeof brut[c] === 'string' ? brut[c].slice(0, 254) : '']));
  } catch {
    return null;
  }
}

export function memoriserCoordonnees(coordonnees) {
  try {
    localStorage.setItem(CLE, JSON.stringify(Object.fromEntries(CHAMPS.map((c) => [c, String(coordonnees[c] ?? '')]))));
  } catch {
    // Stockage refusé : rien de grave, il faudra simplement les retaper.
  }
}

export function oublierCoordonnees() {
  try {
    localStorage.removeItem(CLE);
  } catch {
    // Rien à faire.
  }
}
