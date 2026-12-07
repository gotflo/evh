# Essais de bout en bout de la librairie

Cette suite pilote un Chrome sans fenêtre par le
protocole DevTools (port 9223) et l'API en direct, sur un environnement isolé :

- site construit dans `D:/projets/evh_e2e_site` (jamais `dist/`) ;
- dossier privé `D:/projets/evh_private_e2e`, base `evh_librairie_e2e` ;
- serveur PHP `http://127.0.0.1:8093` (routeur de développement) ;
- Mailpit dédié (SMTP 1027, API `http://127.0.0.1:8027`) ;
- captures et `resultats.json` dans `D:/projets/evh_e2e_captures`.

## Lancer

```
node --experimental-websocket tests/librairie/e2e/lancer.e2e.mjs
```

La commande construit le site, démarre le serveur s'il ne répond pas déjà,
remet la base à zéro avant chaque scénario (`tests/librairie/donnees-dev.php`),
vide Mailpit et lance Chrome. Code de sortie 1 si une vérification échoue.

Options :

- `--sans-build` : garder le site déjà construit ;
- `--sans-reinit` : ne pas remettre la base à zéro ;
- `--liste` : afficher les scénarios ;
- un ou plusieurs noms partiels : `... lancer.e2e.mjs --sans-build temps-reel`.

Chemins modifiables par variables `EVH_E2E_PHP`, `EVH_E2E_MYSQL`,
`EVH_E2E_PRIVE`, `EVH_E2E_SITE`, `EVH_E2E_CAPTURES`, `EVH_E2E_BASE`,
`EVH_E2E_MAILPIT`, `EVH_E2E_BASE_SQL` (doit commencer par `evh_librairie_e2e`),
`EVH_E2E_PORT_CDP`.

## Contenu

- `outils/` : pilote DevTools, environnement (serveur, base, Mailpit, API),
  contrôles d'affichage, gestes répétés, outils de la gestion ;
- `scenarios/*.e2e.mjs` : un scénario par fichier, dans l'ordre des numéros.

Les fichiers ne contiennent pas « test » dans leur nom : `npm test` ne les
lance pas.
