# Backend PHP du site (formulaire Eden)

Le site reste un site statique Astro. Seul le formulaire d'inscription aux cours
de mariage Eden a besoin d'un serveur : un petit backend PHP, livré avec le site
dans `public/api/` (donc copié dans `dist/api/` à chaque `npm run build`).

```
public/api/
  .htaccess                 pas de listing des dossiers, en-têtes de sécurité
  eden/inscription.php      reçoit le formulaire Eden
  youtube/latest.php        dernières vidéos YouTube (section « Derniers enseignements »)
  _lib/                     code interne, interdit au web (.htaccess)
    bootstrap.php           chargement + emplacement du dossier privé
    Config, Database, Mailer, Logger, RateLimiter, Http, Phone
    Eden/                   validation, photos, enregistrement, courriels
    Youtube/                lecture du flux RSS de la chaîne, avec cache
    cli/eden-relancer-courriels.php   renvoi des courriels en échec (Cron)
    vendor/PHPMailer/       envoi SMTP (PHPMailer 6.10, licence LGPL)
server/
  eden-schema.sql           table MySQL à importer une fois
  evh_private.env.example   modèle de configuration privée
```

Prérequis serveur : PHP 8.1 ou plus, extensions `pdo_mysql`, `gd` (avec WebP),
`fileinfo`, `mbstring`, `openssl`, `dom`, `curl`. Elles sont actives par défaut chez Hostinger.

## Le dossier privé `evh_private`

Mots de passe, photos en attente et journaux ne doivent jamais être accessibles
depuis le web. Ils vivent dans un dossier `evh_private` placé **à côté** de
`public_html`, jamais dedans :

```
domains/vasesdhonneurchicoutimi.org/
  public_html/          le contenu de dist/
  evh_private/
    .env                la configuration (copiée depuis server/evh_private.env.example)
    eden/photos/        photos en attente d'envoi (vidé automatiquement)
    logs/               journal mensuel, sans données personnelles
    cache/ratelimit/    compteurs anti-abus
    cache/youtube-latest.json   dernières vidéos YouTube (10 minutes)
```

Les sous-dossiers sont créés tout seuls au premier envoi. Seul `.env` est à créer.

## Mise en production sur Hostinger

1. **Version de PHP** : hPanel > Avancé > Configuration PHP, choisir 8.1 ou plus.
   Dans l'onglet « Options PHP », vérifier `upload_max_filesize` au moins `10M`
   et `post_max_size` au moins `25M`.
2. **Base de données** : hPanel > Bases de données > Gestion. Créer une base et
   son utilisateur, puis phpMyAdmin > la base > Importer > `server/eden-schema.sql`.
3. **Boîte d'envoi** : hPanel > Emails. Créer (ou choisir) une adresse du domaine,
   par exemple `eden@vasesdhonneurchicoutimi.org`. Elle servira d'expéditeur.
   Les courriels partent ensuite par Brevo : voir « Envoi des courriels » plus bas.
4. **Configuration** : avec le Gestionnaire de fichiers, créer le dossier
   `evh_private` à côté de `public_html`, puis y créer le fichier `.env` à partir
   de `server/evh_private.env.example` (base, mot de passe de la boîte d'envoi...).
5. **Site** : `npm run build`, puis envoyer le **contenu** de `dist/` dans
   `public_html/`, comme d'habitude. Le dossier `api/` en fait partie.
6. **Relance des courriels** (conseillé) : hPanel > Avancé > Tâches Cron, une fois
   par heure :
   `/usr/bin/php /home/<compte>/domains/vasesdhonneurchicoutimi.org/public_html/api/_lib/cli/eden-relancer-courriels.php`

## Envoi des courriels (Brevo)

L'expéditeur est `eden@vasesdhonneurchicoutimi.org`, mais les courriels ne passent
pas par le relais SMTP d'Hostinger : ce relais est partagé par de nombreux clients
et certains serveurs le refusent. Le 2026-10-09, celui de `evhca.com` (Titan)
rejetait les courriels destinés au coach (« Sender IP rejected: spam rate
exceeded »). Ces refus arrivent après coup dans la boîte `eden@`, sous forme de
courriels « Undelivered Mail », et le site n'en sait rien.

Les envois passent donc par **Brevo**, un service d'envoi transactionnel :

- dans Brevo, le domaine `vasesdhonneurchicoutimi.org` est authentifié (code Brevo,
  clés DKIM `brevo1` et `brevo2`, DMARC avec `rua=mailto:rua@dmarc.brevo.com`) et
  `eden@vasesdhonneurchicoutimi.org` est déclaré comme expéditeur ;
- dans `evh_private/.env` : `SMTP_HOST=smtp-relay.brevo.com`, `SMTP_PORT=587`,
  `SMTP_SECURE=tls`, `SMTP_USER` = l'identifiant affiché dans Brevo > SMTP & API,
  `SMTP_PASSWORD` = une clé SMTP générée au même endroit ;
- chaque envoi est visible dans Brevo > Transactional > Logs (« Delivered » quand
  le serveur du destinataire l'a accepté).

L'ancienne configuration Hostinger reste en commentaire dans `evh_private/.env`.

## Renvoyer une inscription à l'équipe

Si un courriel d'inscription n'est pas arrivé au destinataire principal, il suffit
de le marquer « à renvoyer » dans phpMyAdmin (onglet SQL de la base) :

```sql
UPDATE eden_inscriptions
   SET courriel_equipe_statut = 'echec', courriel_tentatives = 0
 WHERE reference = 'EDEN-2026-0001';
```

La tâche Cron le renvoie au début de l'heure suivante. Comme les photos ont déjà
été supprimées après le premier envoi, ce renvoi part **uniquement** à
`EDEN_EMAIL_TO` (pas de copie), avec un objet commençant par « Renvoi : » et sans
pièce jointe. Le candidat ne reçoit pas de nouvelle confirmation.

## Phase de test, puis vraies adresses

Le modèle `.env` est livré en **phase de test** : toutes les inscriptions arrivent
à une seule adresse, sans copie. Une fois tout validé, remplacer dans
`evh_private/.env` les lignes `EDEN_EMAIL_TO`, `EDEN_EMAIL_CC` et `EDEN_EMAIL_BCC` (copie cachée) par les vraies
adresses (déjà écrites en commentaire juste en dessous). Aucune autre modification
ni aucun nouveau build n'est nécessaire : le `.env` est relu à chaque envoi.

## Vérifier après la mise en ligne

- `https://<domaine>/api/_lib/Config.php` doit afficher une erreur **403**.
- `https://<domaine>/api/eden/inscription.php` ouvert dans le navigateur doit
  répondre « Méthode non autorisée » (405) : PHP fonctionne.
- Faire une inscription d'essai depuis `/eden-inscription.html` :
  - la page de confirmation affiche un numéro `EDEN-AAAA-NNNN` ;
  - deux courriels arrivent : celui de l'équipe (avec les 2 photos en pièces
    jointes) et la confirmation du candidat. Regarder aussi les indésirables ;
  - phpMyAdmin : une ligne dans `eden_inscriptions`, colonnes
    `courriel_equipe_statut` et `courriel_candidat_statut` à `envoye` ;
  - `evh_private/eden/photos/` ne contient plus rien (photos supprimées après envoi).
- En cas de souci, lire `evh_private/logs/evh-AAAA-MM.log`.

Pour éviter que les courriels finissent en indésirables, vérifier dans hPanel >
Emails que les enregistrements DNS SPF et DKIM du domaine sont actifs.

## Consulter les inscriptions

Il n'y a pas d'écran d'administration : les inscriptions arrivent par courriel et
restent consultables dans phpMyAdmin (table `eden_inscriptions`, colonnes en
français). La colonne `paiement_statut` vaut `en_attente` : l'équipe peut la
passer à `paye` à la main après réception du virement.

## Vidéos YouTube (« Derniers enseignements »)

La section de l'accueil se met à jour toute seule, sans nouveau build :

1. au build, `src/utils/fetchYoutube.mjs` écrit les vidéos du moment dans le HTML
   (repli, et contenu lu par Google) ;
2. à chaque visite, le navigateur appelle `/api/youtube/latest.php`, qui lit le
   flux RSS public de la chaîne (aucune clé API, aucun quota) et le garde
   10 minutes dans `evh_private/cache/youtube-latest.json`. Une vidéo publiée
   apparaît donc sur le site au plus 15 minutes plus tard environ.

Si YouTube ne répond pas, le script renvoie la dernière liste connue ; s'il n'en
a aucune, la page garde simplement les vidéos écrites au build. Les Shorts sont
écartés. Vérification : `https://<domaine>/api/youtube/latest.php` doit afficher
du JSON avec une liste `videos`.

## Tests

Tests des règles de validation (navigateur) :

```bash
npm test
```

Tests d'intégration du backend (requêtes HTTP réelles, MySQL, courriels) : ils
demandent un MySQL local avec une base de test, Mailpit (faux serveur SMTP, fourni
avec Laragon) et un dossier privé de test dont le `.env` contient `APP_ENV=local`,
`MAIL_DRIVER=smtp`, `SMTP_HOST=127.0.0.1`, `SMTP_PORT=1025`, `SMTP_SECURE=none`.
Ils vident la table et la boîte Mailpit : base de test uniquement.

```bash
npm run build
EVH_PRIVATE_DIR=/chemin/evh_private_test php -S 127.0.0.1:8099 -t dist
EVH_PRIVATE_DIR=/chemin/evh_private_test php tests/eden/api.test.php
```

## Librairie

Vitrine, réservations, « Mes commandes » et gestion de la librairie. Le contrat
d'API est dans `server/librairie/API.md`, les règles dans `server/librairie/PLAN.md`.

```
public/api/librairie/
  public.php        catalogue, panier, commande, suivi, alertes
  client.php        « Mes commandes » (connexion par code reçu par courriel)
  gestion.php       gestion de l'équipe (connexion en deux étapes)
  page-livre.php    page d'un livre /librairie/<slug> avec ses balises de partage
  couverture.php    secours : republie une couverture absente du dossier public
  .htaccess         seuls ces cinq fichiers sont accessibles
public/api/_lib/Librairie/        code (Socle, domaine, contrôleurs)
public/api/_lib/cli/librairie-admin.php     premier administrateur (invitation)
public/api/_lib/cli/librairie-importer.php  catalogue de référence
public/api/_lib/cli/librairie-taches.php    tâches de chaque heure (Cron)
public/api/_lib/cli/librairie-couvertures.php  refait les couvertures déjà enregistrées
server/librairie-schema.sql                 tables lib_* à importer une fois
server/librairie/mise-a-niveau.sql          mise à niveau d'une base déjà installée
```

Dossiers créés tout seuls : `evh_private/librairie/couvertures/` (originaux des
couvertures) et `public_html/medias/librairie/` (images publiées). Ce dernier
n'est pas dans `dist/` : ne jamais le supprimer lors d'un envoi. S'il manque une
image, `couverture.php` la republie depuis l'original.

### Installation

1. phpMyAdmin > la base > Importer > `server/librairie-schema.sql` (sans effet
   sur les tables Eden ; peut être réimporté, rien n'est écrasé).
2. Compléter `evh_private/.env` avec les variables `LIBRAIRIE_*` du modèle
   `server/evh_private.env.example` (clé secrète neuve, adresse du site, expéditeur).
3. Premier administrateur, depuis le terminal SSH :
   `php public_html/api/_lib/cli/librairie-admin.php courriel@exemple.org "Prénom Nom"`.
   L'invitation arrive par courriel (lien valable 48 heures) ; relancer la même
   commande la renvoie.
4. Catalogue de départ : copier `server/librairie/catalogue-reference.json` et
   `server/librairie/couvertures-reference/` dans un dossier hors de
   `public_html` (par exemple `evh_private/import/`), puis
   `php public_html/api/_lib/cli/librairie-importer.php evh_private/import`.
   Rejouable sans doublon. Les livres arrivent publiés, en
   précommande, stock 0 : vérifier prix et stock dans la gestion.
5. Cron, une fois par heure, avec le même PHP que le site :
   `/usr/bin/php /home/<compte>/domains/vasesdhonneurchicoutimi.org/public_html/api/_lib/cli/librairie-taches.php`

La tâche envoie les rappels de retrait (commande prête depuis la moitié du délai
de retrait, un seul rappel), prévient les personnes qui attendent un livre
devenu disponible, renvoie les courriels en retard ou en échec (après 1 h, 3 h
puis 12 h) et purge codes, sessions, jetons et traces d'essais expirés. Elle
applique aussi les durées de conservation (API.md section 8) : demandes
d'alerte non confirmées supprimées après 7 jours, adresse et contenu des
courriels partis vidés après 90 jours, alertes envoyées ou retirées supprimées
après 12 mois, empreinte d'IP des commandes et du journal effacée après
12 mois, traces d'essais et clés d'idempotence supprimées après 30 jours. Elle
affiche un court bilan.

### Mise à jour d'une base déjà installée

Après chaque envoi du code, phpMyAdmin > la base > Importer >
`server/librairie/mise-a-niveau.sql`. Le fichier est rejouable : chaque
instruction ne fait rien si le changement est déjà là, aucune donnée n'est
supprimée ni vidée. Lot du 2026-12-05 : table `lib_alerte_confirmations`
(alertes « Prévenez-moi » confirmées par courriel).

Couvertures enregistrées avant le 2026-12-05 (marges unies autour du livre) :
depuis le terminal SSH, une fois le code envoyé,

```bash
php public_html/api/_lib/cli/librairie-couvertures.php --essai   # liste ce qui changera
php public_html/api/_lib/cli/librairie-couvertures.php           # refait, rejouable
```

L'outil part de l'original gardé dans `evh_private/librairie/couvertures/`,
publie les nouveaux fichiers, met le livre à jour puis supprime les anciens
fichiers. Une couverture sans marge unie, ou déjà refaite, n'est pas touchée.
En développement, donner `LIBRAIRIE_MEDIAS_DIR` comme pour le serveur `-t public`.

MySQL : la librairie ouvre ses connexions en READ COMMITTED (chaque lecture
voit le dernier état validé ; les écritures se font sous verrou). Seul un
serveur qui journalise en mode STATEMENT garde REPEATABLE READ, sinon il
refuserait les écritures. Une transaction interrompue par un interblocage est
rejouée jusqu'à 3 fois.

### Développement

Bases `evh_librairie_dev` (pour les interfaces) et `evh_librairie_test` (tests),
dossiers privés distincts avec `APP_ENV=local`. Données de développement
(recrée les tables, importe le catalogue, crée un compte par rôle, du stock et
deux commandes ; identifiants écrits dans `<dossier privé>/IDENTIFIANTS-DEV.txt`,
jamais dans le dépôt) :

```bash
EVH_PRIVATE_DIR=/chemin/evh_private_dev php tests/librairie/donnees-dev.php
npm run build
EVH_PRIVATE_DIR=/chemin/evh_private_dev php -S 127.0.0.1:8099 -t dist server/librairie/routeur-dev.php
```

`server/librairie/routeur-dev.php` reproduit les règles `.htaccess` : chemin
normalisé (barres doublées, barre inverse, « . »), fichier servi seulement si
l'adresse donne son nom exact, majuscules comprises, comme sur l'hébergeur. Avec
`-t public` (API seule, pour `astro dev`), donner aussi `LIBRAIRIE_MEDIAS_DIR`
vers un dossier hors du dépôt.

### Tests de la librairie

Recrée les tables `lib_*` de la base de test ; dans Mailpit, seuls les courriels
de l'essai (adresses `@socle-essai.test`) sont retirés à la fin.

```bash
npm run build
EVH_PRIVATE_DIR=/chemin/evh_private_test php -S 127.0.0.1:8098 -t dist server/librairie/routeur-dev.php
EVH_PRIVATE_DIR=/chemin/evh_private_test php tests/librairie/api-socle.test.php
```

Le `.env` de test doit avoir `LIBRAIRIE_URL=http://127.0.0.1:8098` (ou l'adresse
donnée par `LIBRAIRIE_TEST_URL`). Le scénario 12 lance lui-même des serveurs PHP
de plus sur les ports 18101 à 18112 (requêtes simultanées) et les arrête.

Tests de la gestion : base `evh_librairie_test_gestion` exigée
(`APP_ENV=local`), `LIBRAIRIE_URL=http://127.0.0.1:8096` dans le `.env` du
dossier privé de test ; courriels de l'essai en `@gestion-essai.test`, retirés
de Mailpit à la fin.

```bash
EVH_PRIVATE_DIR=/chemin/evh_private_test_gestion LIBRAIRIE_MEDIAS_DIR=/chemin/evh_private_test_gestion/medias-librairie php -S 127.0.0.1:8096 -t public server/librairie/routeur-dev.php
EVH_PRIVATE_DIR=/chemin/evh_private_test_gestion php tests/librairie/api-gestion.test.php
```
