// Relevé des vérifications : chaque scénario note ses constats (réussi ou non),
// le lanceur les rassemble dans un fichier JSON et un résumé lisible.

const VERT = '\x1b[32m';
const ROUGE = '\x1b[31m';
const GRIS = '\x1b[90m';
const FIN = '\x1b[0m';

export function creerRapport(scenario) {
  const resultats = [];
  const noter = (ok, libelle, details = null, constat = null) => {
    resultats.push({ scenario, libelle, ok: Boolean(ok), details, constat });
    const marque = ok ? `${VERT}ok${FIN}` : `${ROUGE}ECHEC${FIN}`;
    const suite = !ok && details ? ` ${GRIS}${typeof details === 'string' ? details : JSON.stringify(details).slice(0, 400)}${FIN}` : '';
    const ref = constat ? ` ${GRIS}[${constat}]${FIN}` : '';
    console.log(`  ${marque} ${libelle}${ref}${suite}`);
    return Boolean(ok);
  };
  return {
    scenario,
    resultats,
    /** ok(condition, libellé, détails en cas d'échec, constat lié) */
    ok: noter,
    egal(obtenu, attendu, libelle, constat = null) {
      return noter(obtenu === attendu, libelle, { attendu, obtenu }, constat);
    },
    /** Vérification d'une promesse qui ne doit pas lancer. */
    async essai(libelle, fonction, constat = null) {
      try {
        const valeur = await fonction();
        noter(true, libelle, null, constat);
        return valeur;
      } catch (erreur) {
        noter(false, libelle, erreur.message, constat);
        return undefined;
      }
    },
    note(texte) {
      console.log(`  ${GRIS}${texte}${FIN}`);
    },
  };
}
