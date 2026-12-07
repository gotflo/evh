// Lanceur de la suite de bout en bout de la librairie.
//
//   node --experimental-websocket tests/librairie/e2e/lancer.e2e.mjs [options] [scénarios...]
//
// Options : --sans-build (garde le site déjà construit), --sans-reinit (garde la
// base telle quelle), --liste (affiche les scénarios). Sans nom de scénario,
// tous sont joués dans l'ordre. Un nom partiel suffit (ex. « securite »).

import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { lancerNavigateur, violationsCsp } from './outils/cdp.mjs';
import { creerRapport } from './outils/verif.mjs';
import * as env from './outils/environnement.mjs';

if (typeof WebSocket !== 'function') {
  console.error('Lancer avec : node --experimental-websocket tests/librairie/e2e/lancer.e2e.mjs');
  process.exit(2);
}

const args = process.argv.slice(2);
const options = new Set(args.filter((a) => a.startsWith('--')));
const noms = args.filter((a) => !a.startsWith('--'));
const dossier = fileURLToPath(new URL('./scenarios/', import.meta.url));
const fichiers = readdirSync(dossier).filter((f) => f.endsWith('.e2e.mjs')).sort();
const choisis = noms.length ? fichiers.filter((f) => noms.some((n) => f.includes(n))) : fichiers;

if (options.has('--liste')) {
  for (const f of fichiers) console.log(f);
  process.exit(0);
}

const debut = Date.now();
console.log(`Suite de bout en bout : ${choisis.length} scénario(s)`);

if (!options.has('--sans-build')) {
  console.log('Construction du site dans', env.SITE);
  env.construire();
}

const arreterServeur = await env.demarrerServeur();
let navigateur = await lancerNavigateur();
const tous = [];

try {
  for (const fichier of choisis) {
    const module = await import(pathToFileURL(join(dossier, fichier)).href);
    console.log(`\n== ${fichier} : ${module.titre ?? ''}`);
    // Chrome perdu pendant le scénario précédent : relancé pour ne pas fausser les suivants.
    if (navigateur.perdu) {
      console.log(`  navigateur relancé (${navigateur.perdu})`);
      await navigateur.fermer().catch(() => {});
      navigateur = await lancerNavigateur();
    }
    if (module.reinitialiser !== false && !options.has('--sans-reinit')) {
      env.reinitialiser();
    }
    await env.viderCourriels();
    const rapport = creerRapport(fichier.replace('.e2e.mjs', ''));
    violationsCsp.length = 0;
    try {
      await module.default({ navigateur, rapport, env });
    } catch (erreur) {
      rapport.ok(false, 'scénario interrompu par une erreur', erreur.stack?.split('\n').slice(0, 4).join(' | '));
    }
    // Toutes les pages ouvertes par le scénario : aucune violation de la politique de sécurité du contenu.
    if (violationsCsp.length) rapport.ok(false, `aucune violation CSP dans la console (${violationsCsp.length})`, [...new Set(violationsCsp)].slice(0, 5));
    tous.push(...rapport.resultats);
  }
} finally {
  await navigateur.fermer();
  arreterServeur();
}

const echecs = tous.filter((r) => !r.ok);
const fichierResultats = join(env.CAPTURES, 'resultats.json');
writeFileSync(fichierResultats, JSON.stringify({ date: new Date().toISOString(), duree_s: Math.round((Date.now() - debut) / 1000), total: tous.length, echecs: echecs.length, resultats: tous }, null, 2));
console.log(`\n${tous.length} vérifications, ${echecs.length} échec(s), ${Math.round((Date.now() - debut) / 1000)} s. Détail : ${fichierResultats}`);
for (const e of echecs) console.log(`  - [${e.scenario}] ${e.libelle}${e.constat ? ` (${e.constat})` : ''}`);
process.exitCode = echecs.length ? 1 : 0;
