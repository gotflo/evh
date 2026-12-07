// Aucun caractère qui trahit un texte généré : tiret cadratin, flèches, emoji,
// points de suspension en un seul caractère, coches décoratives, apostrophes et
// guillemets anglais courbes. S'applique à tout ce qui touche la librairie.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, relative, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const racine = fileURLToPath(new URL('../../', import.meta.url));

const EMPLACEMENTS = [
  'src/pages',
  'src/components/librairie',
  'src/components/Navbar.astro',
  'src/components/Footer.astro',
  'src/layouts',
  'src/styles',
  'src/scripts/librairie',
  'src/scripts/librairie-gestion',
  'public/api/librairie',
  'public/api/_lib/Librairie',
  'public/api/_lib/cli',
  'server/librairie',
  'server/librairie-schema.sql',
  'tests/librairie',
];

// Seuls les fichiers dont le nom ou le chemin parle de la librairie sont lus
// dans les dossiers partagés avec le reste du site.
const PARTAGES = ['src/pages', 'src/layouts', 'src/styles', 'public/api/_lib/cli'];

const EXTENSIONS = new Set(['.astro', '.js', '.mjs', '.ts', '.css', '.php', '.sql', '.md', '.html', '.txt']);

const INTERDITS = [
  [/—/, 'tiret cadratin'],
  [/–/, 'tiret demi-cadratin'],
  [/[←-⇿⟵-⟿]/, 'flèche'],
  [/…/, 'points de suspension en un caractère'],
  [/[✓✔✖✗★☆✨]/, 'coche ou étoile décorative'],
  [/[‘’]/, 'apostrophe courbe (utiliser l\'apostrophe droite)'],
  [/[“”]/, 'guillemets anglais (utiliser « »)'],
  [/[\u{1f300}-\u{1faff}\u{2600}-\u{26ff}\u{2700}-\u{27bf}]/u, 'emoji ou pictogramme'],
];

function* fichiers(chemin) {
  const absolu = join(racine, chemin);
  if (!existsSync(absolu)) return;
  const infos = statSync(absolu);
  if (infos.isFile()) {
    yield absolu;
    return;
  }
  for (const nom of readdirSync(absolu)) {
    if (nom === 'node_modules' || nom === 'couvertures-reference' || nom === 'vendor') continue;
    yield* fichiers(join(chemin, nom));
  }
}

function concerne(absolu) {
  const rel = relative(racine, absolu).replace(/\\/g, '/');
  if (!EXTENSIONS.has(extname(rel))) return false;
  if (rel.endsWith('caracteres.test.mjs')) return false;
  const partage = PARTAGES.some((dossier) => rel.startsWith(`${dossier}/`));
  return !partage || /librairie|confidentialite/i.test(rel);
}

test('aucun caractère interdit dans les fichiers de la librairie', () => {
  const problemes = [];
  for (const emplacement of EMPLACEMENTS) {
    for (const absolu of fichiers(emplacement)) {
      if (!concerne(absolu)) continue;
      const lignes = readFileSync(absolu, 'utf8').split('\n');
      lignes.forEach((ligne, i) => {
        for (const [motif, nom] of INTERDITS) {
          if (motif.test(ligne)) {
            problemes.push(`${relative(racine, absolu)}:${i + 1} ${nom}`);
          }
        }
      });
    }
  }
  assert.deepEqual(problemes, [], `Caractères interdits :\n${problemes.join('\n')}`);
});
