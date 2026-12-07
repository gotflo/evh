// Les pages de la librairie ont une CSP stricte (script-src 'self') : aucune
// d'elles ne doit contenir de script exécutable en ligne après le build.
// Le test est ignoré tant que dist/ n'existe pas (lancer npm run build avant).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = fileURLToPath(new URL('../../dist/', import.meta.url));

test('aucun script en ligne dans dist/librairie*.html', { skip: !existsSync(dist) && 'dist/ absent' }, () => {
  const pages = readdirSync(dist).filter((nom) => /^librairie[a-z-]*\.html$/.test(nom));
  const problemes = [];
  for (const nom of pages) {
    const html = readFileSync(join(dist, nom), 'utf8');
    for (const balise of html.match(/<script\b[^>]*>/gi) || []) {
      const donnees = /type=["']?application\/(ld\+)?json/i.test(balise);
      if (!donnees && !/\bsrc=/i.test(balise)) problemes.push(`${nom} : ${balise}`);
    }
    if (/\son[a-z]+\s*=/i.test(html.replace(/<script[\s\S]*?<\/script>/gi, ''))) {
      problemes.push(`${nom} : attribut d'événement en ligne (onclick, onload...)`);
    }
  }
  assert.deepEqual(problemes, []);
});
