// Nuit de Gloire 26-27 : après la soirée (1er janvier, 4 h), les liens passent à l'album ;
// à partir du 1er février 2027, tout ce qui porte data-ndg disparaît. Rien à refaire à la main.
// Ce code reste dans un fichier : les pages de la librairie refusent les scripts écrits dans la page.

const SOIREE_PASSEE = Date.parse('2027-01-01T04:00:00-05:00');
const ANNONCE_RETIREE = Date.parse('2027-02-01T00:00:00-05:00');

export function etape(maintenant) {
  if (maintenant >= ANNONCE_RETIREE) return 'fini';
  return maintenant >= SOIREE_PASSEE ? 'apres' : 'avant';
}

export function mettreAJourAnnonce(page, maintenant) {
  const moment = etape(maintenant);
  if (moment === 'avant') return;
  page.querySelectorAll('[data-ndg]').forEach((el) => {
    if (moment === 'fini') {
      el.hidden = true;
      el.style.display = 'none';
      return;
    }
    el.querySelectorAll('[data-ndg-avant]').forEach((x) => { x.hidden = true; });
    el.querySelectorAll('[data-ndg-apres]').forEach((x) => { x.hidden = false; });
    if (el.dataset.ndgLienApres) el.href = el.dataset.ndgLienApres;
  });
}
