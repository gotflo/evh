# Librairie Vases d'Honneur Chicoutimi : plan de développement

Document de référence du module : besoin, architecture, règles métier,
sécurité, design. Le contrat d'API et le modèle de données sont dans
`API.md`, à côté. Toute décision qui s'en écarte doit être notée dans la
section « Écarts » de `API.md` avant d'être codée.

Version 2 (2026-12-01), mise à jour le 2026-12-06.

## 1. Le besoin

Ajouter un onglet « Librairie » au site de l'église pour mettre en avant et
vendre les livres du ministère (Apôtre Mohammed Sanogo, Pasteure Lilliane Sanogo,
collection Vases d'Honneur...). Deux faces qui communiquent en temps réel :

- **Côté public** : vitrine, fiche de chaque livre, panier, réservation,
  suivi de commande avec messages, « Mes commandes » (commandes, reçus,
  alertes, profil).
- **Côté gestion** : catalogue, stock, commandes (y compris saisie d'une
  commande prise au téléphone), caisse du dimanche, clients, listes
  d'attente, messages, comptabilité, rapports, équipe, réglages.

Contraintes fixes :

- Même hébergement que le site (Hostinger mutualisé, LiteSpeed, PHP 8.1+,
  MySQL ou MariaDB), même dépôt, même déploiement (`dist/` + `evh_private/`).
- Pas de Node côté serveur, pas de websocket. Pas de React sur le site
  vitrine (Astro + JS natif, comme le reste du site).
- Sécurité au premier rang.
- Rendu humain : aucun tiret cadratin, aucun emoji, aucune flèche, aucun
  caractère unique de points de suspension, aucune apostrophe courbe, aucune
  formule creuse. Icônes en SVG fin. Contrôlé par `tests/librairie/caracteres.test.mjs`.

## 2. Ce que fait le site de référence, et ce qui lui manque

Référence : book-azure-delta.vercel.app (Messages de Vie, précommande de livres).
Catalogue relevé : 21 fiches (dont un doublon), champs titre, auteur, éditeur,
description, catégorie, prix, date de sortie, couverture, pages, actif. Copie
brute dans `catalogue-reference.json`, couvertures réduites dans `couvertures-reference/`.

Ce qu'il fait : liste de livres, fiche avec formulaire de précommande sans
paiement, panier, compte avec mot de passe, « Mes précommandes », page
« Qui sommes-nous ».

Ce qui lui manque (et que nous comblons) :

| Manque constaté | Notre réponse |
|---|---|
| Bloc « Livre en sélection » vide | Livre du moment choisi dans la gestion, avec repli automatique |
| Page Catégories vide, aucun filtre | Catégories, collections (série Boost), auteurs, filtres et tri |
| Icône de recherche sans vraie recherche | Recherche instantanée (titre, auteur, collection, ISBN), sans rechargement |
| Descriptions et pages absentes (un simple tiret, « À confirmer ») | Champs complets, et une fiche se replie proprement quand une info manque |
| Doublon (« La fidélité... » deux fois), auteurs écrits de 3 façons | Auteurs gérés comme fiches uniques, détection des doublons à la saisie |
| Aucune notion de stock | Stock réel, exemplaires réservés, « plus que 2 exemplaires », épuisé |
| Aucune date de retrait ni mode de paiement | Modes de retrait et de paiement configurables (sur place, Interac) |
| Suivi limité à un compte avec mot de passe de 6 caractères | Suivi par lien sécurisé reçu par courriel, « Mes commandes » par code à usage unique (sans mot de passe) |
| Pas de statut de commande visible | Étapes claires (reçue, en attente du livre, prête, remise) mises à jour en direct |
| Aucun échange avec la librairie | Fil de messages par commande, dans les deux sens, en direct |
| Aucune alerte de disponibilité | « Prévenez-moi » : courriel automatique quand le livre arrive |
| Aucun outil de vente sur place | Caisse pour la table du dimanche (vente, retrait d'une commande, reçu) |
| Aucune comptabilité | Encaissements, dépenses, marge, valeur du stock, clôture de caisse, exports |
| Partage social sans aperçu du livre | Chaque fiche a son titre, sa description et sa couverture pour l'aperçu (WhatsApp, Facebook) |

## 3. Architecture

```
Navigateur (pages Astro statiques + JS natif)
   |  fetch JSON same-origin, cookies HttpOnly
   v
public_html/api/librairie/*.php      points d'entrée minces
public_html/api/_lib/Librairie/      toute la logique (dossier interdit au web)
   |
   +-- MySQL / MariaDB (même base que Eden, tables préfixées lib_)
   +-- evh_private/librairie/        couvertures originales, pièces justificatives
   +-- public_html/medias/librairie/ couvertures WebP publiées (statique, PHP interdit)
   +-- evh_private/cache/librairie-pouls.json   compteurs du temps réel
   +-- Brevo SMTP (via le Mailer existant), file d'attente lib_courriels
   +-- Cron horaire : courriels en échec, rappels, alertes, purges
```

### 3.1 Pages publiques (Astro, format plat comme le reste du site)

| Adresse | Fichier | Rôle |
|---|---|---|
| `/librairie.html` | `src/pages/librairie.astro` | Vitrine : livre du moment, « Comment ça marche », nouveautés, à paraître, catalogue filtrable |
| `/librairie/<slug>` | `src/pages/librairie-livre.astro`, servi par `api/librairie/page-livre.php` | Fiche livre (balises de partage injectées côté serveur) |
| `/librairie-livre.html?livre=<slug>` | même page | Repli (développement) ; page statique en `noindex` |
| `/librairie-panier.html` | `src/pages/librairie-panier.astro` | Panier et réservation en étapes |
| `/librairie-suivi.html#ref=...&t=...` | `src/pages/librairie-suivi.astro` | Suivi d'une commande (lien du courriel, jeton dans le fragment) avec messages |
| `/librairie-commandes.html` | `src/pages/librairie-commandes.astro` | « Mes commandes » : connexion par code, commandes, reçus, messages, alertes, profil |
| `/librairie-gestion.html` | `src/pages/librairie-gestion.astro` | Application de gestion (une seule page, routes en `#/...`) |
| `/confidentialite.html` | `src/pages/confidentialite.astro` | Politique de confidentialité (Loi 25), liée depuis le panier et le pied de page |

Le jeton de suivi passe dans le fragment (`#`) : il n'est jamais envoyé au
serveur dans l'adresse, donc jamais dans les journaux ni dans l'en-tête Referer.
Le nom « Mes commandes » évite toute confusion avec l'espace membre de l'église.

Intégration au site :

- Lien « Librairie » dans la barre de navigation (bureau et mobile) et le pied
  de page ; `active: 'librairie'` ajouté aux types de `BaseLayout` et `Navbar`.
  La barre passe en menu burger sous 1200 px et est déjà serrée de 1201 à
  1340 px : le 9e lien demande un style propre à `Navbar.astro` (pas
  `styles.css`, gelé), vérifié de 1201 à 1440 px sans retour à la ligne ni débordement.
- `BaseLayout` reçoit une option `metaRemplacable` qui entoure son bloc de
  balises (title, description, canonical, robots, Open Graph, Twitter, JSON-LD)
  des marqueurs `<!--LIB-META-->` et `<!--/LIB-META-->`. `page-livre.php`
  remplace tout ce bloc. Astro conserve ces commentaires au build.
- Section discrète « La librairie » sur l'accueil (4 couvertures chargées en
  direct, masquée si l'API ne répond pas).
- `sitemap.xml.js` : `librairie` reste dans le plan du site ; `librairie-livre`,
  `librairie-panier`, `librairie-suivi`, `librairie-commandes`, `librairie-gestion`
  sont ajoutés à `EXCLUS`. Les fiches ont leur propre plan du site, généré par
  `public.php?r=sitemap`, déclaré dans `robots.txt`.
- `robots.txt` : `Disallow: /api/` reste, avec `Allow: /api/librairie/public.php`
  et `Allow: /api/librairie/couverture.php` (images de partage, rendu des
  fiches par les moteurs), et `Disallow: /librairie-gestion.html`.

### 3.2 Backend PHP

Points d'entrée (`public/api/librairie/`), chacun route avec `?r=` :

- `public.php` : catalogue, fiche, panier, commande, suivi et messages, alertes, pouls public, plan du site des fiches
- `client.php` : « Mes commandes » (session cookie)
- `gestion.php` : gestion (session cookie, jeton CSRF)
- `page-livre.php` : rend `librairie-livre.html` avec les balises du livre
- `couverture.php` : secours quand une couverture publiée manque (la republie puis la sert)
- `.htaccess` : n'autorise que ces cinq fichiers ; `noabort` pour LiteSpeed (envoi des courriels après la réponse)

Logique dans `public/api/_lib/Librairie/` (espace de noms `Evh\Librairie`),
découpée par domaine : `Socle/` (routeur, requête, réponses, base, sessions,
CSRF, permissions, limitation, journal, pouls, jetons, codes),
`Catalogue/`, `Stock/`, `Commandes/`, `Caisse/`, `Compta/`, `Clients/`,
`Alertes/`, `Messages/`, `Courriels/`, `Reglages/`, `Public/`, `Client/`,
`Gestion/` (contrôleurs des routes de gestion). Réutilise `Config`, `Database`,
`Mailer`, `Logger`, `RateLimiter`, `Http` sans casser Eden.

`MailMessage` reçoit trois paramètres facultatifs ajoutés à la fin du
constructeur : `from`, `fromName`, `headers` (pour `List-Unsubscribe`).
`Mailer` les utilise s'ils sont fournis. `tests/eden/api.test.php` doit
toujours passer.

Base de données :

- Tables `lib_*` dans la base existante. Schéma dans `server/librairie-schema.sql`.
- Chaque table : `ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
  (MySQL 8.4 en local, probablement MariaDB en production : la collation par
  défaut de MySQL 8 est refusée par MariaDB avant 11.4).
- Uniquement `DATETIME` et `DATE`, valeurs fournies par PHP (fuseau
  `America/Toronto`). Jamais `NOW()`, `CURRENT_TIMESTAMP`, `TIMESTAMP` : le
  serveur SQL est souvent en UTC.
- SQL interdit : opérateurs et fonctions JSON, `INSERT ... AS`, `LATERAL`,
  `SKIP LOCKED`, `REGEXP`, fonctions fenêtrées, CTE récursives.
  `ON DUPLICATE KEY UPDATE col = VALUES(col)` est permis.
- `SET SESSION sql_mode = 'STRICT_TRANS_TABLES,NO_ZERO_DATE,NO_ZERO_IN_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION'`
  à chaque connexion de la librairie.
- Montants toujours en **cents (entiers)**.

Liens absolus (courriels, canonical, `og:image`, invitation, réinitialisation,
plan du site) : construits à partir de `LIBRAIRIE_URL` (ex.
`https://vasesdhonneurchicoutimi.org`), jamais à partir de `HTTP_HOST`.

### 3.3 Couvertures

- À l'envoi : vérification (`finfo` + `getimagesize`, JPEG, PNG ou WebP, 8 Mo,
  40 mégapixels max), réencodage par GD (métadonnées supprimées), **sans
  recadrage** : l'image garde ses proportions. Beaucoup de couvertures sont
  des photos carrées de livres en volume ; un recadrage 2:3 les couperait.
- Fichiers produits : `<id>-<aléa 8 hex>-360.webp`, `-720.webp` (largeur),
  `-partage.jpg` (1200 x 630 : couverture centrée sur fond teal, pour l'aperçu
  social). Originaux et produits gardés dans `evh_private/librairie/couvertures/`.
- Publication : copie des produits dans `public_html/medias/librairie/`
  (chemin réglable par `LIBRAIRIE_MEDIAS_DIR`), dossier créé par PHP avec son
  `.htaccess` : tout refusé sauf `*.webp` et `*.jpg`, aucun PHP exécuté, cache
  d'un an immuable, `nosniff`, et réécriture vers `couverture.php?f=` si le
  fichier manque (déménagement, dossier effacé). Le serveur web sert donc les
  images sans lancer PHP, ce qui ménage la limite de processus le dimanche.
- L'API renvoie `couverture: {petite, grande, partage, couleur, ratio}` où
  `couleur` est la couleur dominante (fond du cadre) et `ratio` = largeur / hauteur.
- Interface : cadre au ratio 2:3, image en `object-fit: contain` sur le fond
  `couleur` (légèrement assombri) ; sans image, couverture typographique.

### 3.4 Temps réel sur un hébergement mutualisé

Pas de websocket possible, et un flux SSE garderait un processus PHP occupé par
visiteur. On retient un **pouls** très léger :

- Chaque écriture terminée (après le `COMMIT`) incrémente un compteur dans
  `evh_private/cache/librairie-pouls.json` (verrou `flock`). Un compteur
  incrémenté pour une transaction annulée ne fait qu'un rechargement inutile,
  jamais une donnée fausse.
- Pouls public : lecture du fichier seulement, aucune requête SQL. Pouls de la
  gestion : une seule requête (lecture de la session, **sans** mettre à jour
  `vu_le`, pour qu'un onglet oublié ne garde pas la session vivante) plus
  quelques compteurs (`non_vues`, `a_preparer`, `messages_non_lus`).
- Réponse avec ETag ; `304` vide quand rien n'a changé. L'ETag du catalogue
  et du pouls public inclut la date du jour à Toronto, parce que `a_paraitre`
  et `nouveau` changent à minuit sans aucune écriture.
- Gestion : interrogation toutes les 4 s quand l'onglet est visible, 30 s
  sinon, et tout de suite au retour sur l'onglet. Public : 15 s, onglet
  visible seulement.
- Suivi de commande et « Mes commandes » : la route de lecture accepte
  `version` ; si la commande n'a pas changé, réponse `{"ok":true,"inchange":true}`.
  Interrogation toutes les 30 s, onglet visible seulement.
- Quand un compteur change, seule la ressource concernée est rechargée et mise
  à jour sur place (pas de rechargement de page, pas de saut visuel).
- `BroadcastChannel` synchronise les onglets ouverts (panier, session).
- Gestion : toast « Nouvelle commande » ou « Nouveau message », titre d'onglet
  avec compteur, son discret et notification du navigateur, tous deux sur option.
- Conflits entre deux personnes : colonne `version` sur livres et commandes ;
  une modification sur une version périmée reçoit `409` et l'écran propose de recharger.

## 4. Fonctionnalités

Priorités : **P1** indispensable à la mise en ligne, **P2** important, **P3** bonus.
Ordre de livraison : tout P1 d'abord, de bout en bout ; P2 ensuite ; P3 si le temps le permet.

### 4.1 Côté public

- P1 Vitrine : en-tête humain, livre du moment, bloc « Comment ça marche »
  (choisir, réserver, récupérer à l'église), nouveautés, à paraître (date ou
  « date à venir »), catalogue complet.
- P1 Recherche instantanée (titre, sous-titre, auteur, collection, ISBN, sans
  accents ni casse), filtres (catégorie, auteur, collection, disponibilité),
  tri (nouveautés, titre, prix croissant ou décroissant, date de sortie). État
  dans l'adresse (`?q=&categorie=...`) pour partager une recherche.
- P1 Carte livre : couverture, titre, auteur, prix, pastille de disponibilité,
  bouton « Ajouter » directement depuis la liste.
- P1 Couverture absente : couverture typographique générée (titre + auteur sur
  fond teal ou crème), jamais un carré gris.
- P1 Fiche livre : couverture, titre, sous-titre, auteur (lien vers ses livres),
  collection et tome, éditeur, pages, ISBN, langue, date de sortie, prix
  (prix barré si promo), disponibilité en direct, quantité, ajout au panier,
  description en paragraphes, « Du même auteur », « Dans la même collection »,
  bouton partager (Web Share API, sinon copie du lien), « Prévenez-moi » si épuisé.
- P1 Panier : tiroir latéral sur toutes les pages de la librairie + page panier,
  enregistré dans `localStorage`, revalidé auprès du serveur à l'ouverture
  (prix, disponibilité, limites), messages clairs si un livre a changé.
  Un panier mixte (livre en stock + livre à paraître) est accepté : l'écran
  explique que les livres disponibles peuvent être récupérés tout de suite et
  les autres plus tard (remise partielle).
- P1 Réservation en étapes sur une seule page : coordonnées, retrait,
  paiement, récapitulatif, confirmation. Coordonnées mémorisées sur cet
  appareil (sur option). Clé d'idempotence : un double clic ne crée jamais
  deux commandes. Mention et lien vers la politique de confidentialité.
- P1 Modes de retrait configurables (ex. à l'église après le culte, au bureau
  sur rendez-vous). Pas d'envoi postal dans cette version.
- P1 Paiement : sur place (comptant, carte, Interac selon réglages) ou virement
  Interac à l'avance (adresse et message à inscrire : la référence de commande).
- P1 Confirmation : référence, récapitulatif, consignes de retrait et de
  paiement, lien de suivi, courriel de confirmation.
- P1 Suivi de commande : étapes datées, mises à jour en direct, paiement reçu
  ou restant, fil de messages avec la librairie, annulation possible tant que
  rien n'est remis, que la commande n'est pas prête et qu'aucun paiement n'est reçu.
- P1 « Mes commandes » sans mot de passe : courriel, code à 6 chiffres reçu par
  courriel, puis liste des commandes, détail, messages, annulation, reçus
  imprimables, profil (nom, téléphone), alertes en cours.
- P1 « Prévenez-moi » sur un livre épuisé ou à paraître (courriel,
  désinscription en un clic, en-tête `List-Unsubscribe`).
- P1 Boutique fermée temporairement : message en tête, réservations bloquées,
  catalogue toujours visible.
- P1 Sans JavaScript : message `noscript` avec téléphone et courriel pour commander.
- P2 Reçu imprimable (CSS d'impression) depuis le suivi et « Mes commandes »,
  avec la mention « Reçu de vente. Ce document n'est pas un reçu pour fins d'impôt. »
- P2 Recommander une commande passée en un clic (remet les livres au panier).
- P2 Partage d'une fiche avec aperçu (Open Graph avec l'image `-partage.jpg`,
  JSON-LD `Book` + `Offer`), plan du site des fiches.
- P2 Préchargement de la fiche au survol d'une carte (réactivité perçue).
- P3 Transitions entre pages (`@view-transition`, couverture qui glisse de la
  carte à la fiche), désactivées si `prefers-reduced-motion`.

### 4.2 Côté gestion

- P1 Connexion : courriel + mot de passe, puis code à 6 chiffres par courriel.
  « Se souvenir de cet appareil » 30 jours (pas de code sur cet appareil).
  Mot de passe oublié, invitation par courriel pour les nouveaux membres.
- P1 Tableau de bord : ventes du jour, de la semaine, du mois, commandes à
  traiter, prêtes non récupérées, impayés, messages non lus, stock faible,
  livres à paraître, courbe des ventes 30 jours, meilleurs titres, activité récente en direct.
- P1 Commandes : liste filtrable (statut, paiement, canal, période, recherche
  référence, nom ou courriel), pastille « nouvelle » tant que personne ne l'a
  ouverte, détail dans un panneau latéral, changement d'étape avec courriel au
  client (prête, annulée), remise totale ou partielle, paiements,
  remboursements, messages avec le client, notes internes, historique,
  impression du bon de préparation, renvoi du courriel de confirmation.
- P1 Saisie d'une commande prise au téléphone ou en personne (canal
  `telephone`), qui suit ensuite le même parcours qu'une commande en ligne.
- P1 Préparation groupée : cocher plusieurs commandes, « marquer prêtes ».
- P1 Caisse (table du dimanche) : une session de caisse ouverte pour l'église
  (fond initial), deux usages sur le même écran :
  1. **Retrait d'une commande** : recherche par référence ou nom, encaissement
     du reste, remise, reçu, en une seule opération.
  2. **Vente directe** : recherche ou lecteur de code-barres (ISBN), panier de
     caisse, rabais (plafond pour le rôle vendeur), paiement mixte, monnaie
     à rendre, reçu imprimé ou envoyé par courriel.
  Clôture avec comptage du comptant et écart, par toute personne qui a accès à
  la caisse. Liste imprimable des commandes prêtes pour le dimanche (secours
  papier si le réseau tombe). P3 : scan par la caméra (BarcodeDetector).
- P1 Catalogue : liste avec recherche et filtres, création et modification
  (tous les champs, couverture par glisser-déposer), brouillon, publié,
  archivé, livre du moment, duplication, détection de doublon (même titre et
  même auteur), slug automatique.
- P1 Auteurs, catégories, collections, fournisseurs : création, renommage,
  suppression si non utilisés.
- P1 Stock : inventaire (physique, réservé, disponible, seuil, valeur), réception
  de livres (fournisseur, quantités, coût unitaire, dépense créée
  automatiquement, attribution aux précommandes par ordre d'arrivée),
  ajustements (perte, don, correction, retour au fournisseur) avec motif,
  inventaire physique (saisie des comptes, écarts proposés), historique des
  mouvements par livre.
- P1 Clients : liste, fiche (coordonnées, commandes, total acheté, alertes),
  note interne, anonymisation (Loi 25) qui conserve les écritures comptables.
- P1 Messages : fil par commande, compteur des messages non lus dans le menu.
- P1 Listes d'attente : demandes par livre, alertes envoyées automatiquement
  quand le livre redevient réservable (par lots, quota du fournisseur de courriels), ou à la main.
- P1 Comptabilité : encaissements (par mode, par période), remboursements,
  dépenses (catégories, pièce justificative jointe), résultat de trésorerie,
  ventes et marge brute (coût moyen pondéré), valeur du stock, comptes à
  recevoir, acomptes reçus, clôtures de caisse.
  Aucune écriture n'est supprimée : une correction est une écriture d'annulation.
- P1 Exports CSV (ventes, lignes vendues, paiements, dépenses, stock,
  commandes, clients), compatibles Excel français (BOM, `;`, virgule décimale),
  colonnes texte protégées contre l'injection de formules.
- P1 Réglages : boutique ouverte ou fermée et message, coordonnées, modes de
  retrait, modes de paiement, adresse Interac, limites de quantité, délai de retrait,
  rabais maximal du vendeur, destinataires des notifications de l'équipe.
- P1 Équipe et rôles : invitation, rôle, désactivation, renvoi d'invitation,
  sessions actives (fermeture).
- P1 Journal d'activité : qui a fait quoi et quand (connexions, ventes,
  changements de statut, prix, stock, réglages, équipe).
- P2 Mon compte : changer de mot de passe, voir et fermer ses sessions.
- P2 Impression : bon de préparation, reçu, liste des commandes prêtes.
- P2 Import CSV de livres (aperçu, puis validation).
- P2 Notifications du navigateur et son discret (sur option).
- P2 Retour d'un livre après remise (remise en stock, remboursement).
- P3 Installation sur l'écran d'accueil (manifest) pour la tablette de caisse.
- P3 Dépôts bancaires du comptant, verrouillage d'une période comptable.

### 4.3 Rôles et permissions

| Permission (clé) | administrateur | gestionnaire | vendeur | comptable |
|---|:-:|:-:|:-:|:-:|
| `tableau.voir` | oui | oui | oui | oui |
| `commandes.voir` | oui | oui | oui | oui |
| `commandes.gerer` (étapes, remise, notes, messages, saisie téléphone) | oui | oui | oui | non |
| `commandes.annuler_payee` (annuler une commande qui a un paiement) | oui | oui | non | non |
| `paiements.enregistrer` | oui | oui | oui | oui |
| `paiements.rembourser` (remboursements, annulation d'un paiement) | oui | oui | non | oui |
| `caisse.utiliser` (ouvrir, vendre, retrait, fermer) | oui | oui | oui | non |
| `catalogue.voir` (catalogue et stock en lecture) | oui | oui | oui | oui |
| `catalogue.gerer` (livres, auteurs, catégories, import, prix modifié en caisse) | oui | oui | non | non |
| `stock.gerer` (réceptions, ajustements, inventaire, fournisseurs, recalcul) | oui | oui | non | non |
| `clients.voir` | oui | oui | oui | oui |
| `clients.gerer` (note, export des clients) | oui | oui | non | non |
| `clients.anonymiser` | oui | non | non | non |
| `alertes.gerer` | oui | oui | non | non |
| `compta.voir` | oui | oui | non | oui |
| `compta.gerer` (dépenses, pièces, annulations de dépenses) | oui | non | non | oui |
| `exports` (sauf clients) | oui | oui | non | oui |
| `reglages.gerer` | oui | non | non | non |
| `equipe.gerer` | oui | non | non | non |
| `journal.voir` | oui | non | non | non |

Les permissions sont relues en base à chaque requête (rôle actuel, compte
actif) et vérifiées côté serveur sur chaque route (clé indiquée dans `API.md`).
Changer le rôle d'une personne ou la désactiver ferme toutes ses sessions.
L'interface masque simplement ce qui n'est pas permis.

## 5. Règles métier

### 5.1 Disponibilité d'un livre (calculée, jamais saisie)

```
dispo = stock_physique - stock_reserve
statut != publie                        : invisible au public
date_sortie > aujourd'hui (Toronto)     : a_paraitre    (réservable si precommande_ouverte)
suivi_stock = 0                         : disponible    (réservable)
dispo > seuil_alerte                    : en_stock
dispo > 0                               : stock_limite  (« plus que N exemplaires »)
precommande_ouverte = 1                 : precommande
sinon                                   : epuise        (« Prévenez-moi »)
```

`suivi_stock = 0` (livre qu'on ne compte pas, par exemple imprimé à la
demande) : aucune réservation de stock, aucune ligne en attente, aucun
mouvement de stock ; la vente est quand même enregistrée au journal des
ventes, au coût moyen saisi.

### 5.2 Lignes de commande

Chaque ligne garde quatre quantités, avec toujours
`quantite = quantite_remise + quantite_annulee + quantite_allouee + en_attente` :

- `quantite` : commandée ;
- `quantite_remise` : déjà donnée au client ;
- `quantite_annulee` : retirée de la commande ;
- `quantite_allouee` : réservée dans le stock, pas encore remise ;
- `en_attente` (calculée) : attend du stock.

`stock_reserve` d'un livre = somme des `quantite_allouee` des commandes non
annulées. `stock/recalculer` le recalcule à partir des lignes.

### 5.3 Commande en ligne ou au téléphone

1. Validation stricte, prix recalculés côté serveur (le client n'envoie que
   des identifiants et des quantités).
2. Transaction ; verrou `SELECT ... FOR UPDATE` sur les livres concernés,
   **toujours par id croissant** (pas d'interblocage).
3. Chaque ligne réserve `min(quantité, dispo)`. Le reste passe en attente si
   le livre accepte les précommandes ; sinon refus clair (« Il ne reste que 2 exemplaires »).
   Une nouvelle commande ne réserve que le disponible : les précommandes plus
   anciennes ont déjà été servies par l'attribution (5.5).
4. Référence `LIB-AAAA-NNNN` (compteur annuel verrouillé dans `lib_compteurs`).
5. Jeton de suivi : 32 octets aléatoires, seul le hachage SHA-256 est stocké
   dans `lib_commande_jetons` (plusieurs jetons actifs possibles par commande,
   révocables, 180 jours). Le jeton en clair n'existe que dans la réponse de
   création et dans les courriels.
6. Courriels mis en file (`lib_courriels` : type, destinataire, commande,
   paramètres non secrets ; jamais de corps rendu ni de jeton). Chaque courriel
   est rendu au moment de l'envoi, avec un jeton de suivi neuf si besoin.
   Envoi après la réponse (`ignore_user_abort(true)`, puis
   `fastcgi_finish_request` ou `litespeed_finish_request`), Cron en secours.
   Les codes à 6 chiffres partent tout de suite, hors file, et ne sont jamais relancés.
7. Idempotence (table `lib_idempotence`, voir API 0) : même `cle_idempotence`
   et même empreinte du corps (SHA-256 du JSON normalisé) : rien n'est refait,
   on renvoie l'état actuel de la commande avec un nouveau lien de suivi
   (`200`) ; même clé avec un corps différent : `422`.
8. Fiche client : cherchée par courriel normalisé, créée si elle manque. Une
   commande ne modifie jamais le prénom, le nom ni le téléphone d'une fiche
   existante (ils vont dans les instantanés de la commande).

### 5.4 Statut d'une commande (calculé à chaque changement)

```
toutes les lignes soldées (remise + annulee = quantite)
    au moins une remise          : remise
    sinon                        : annulee
sinon, une ligne a en_attente > 0 : en_attente_stock
sinon, marquee_prete = 1          : prete
sinon                             : recue
```

`marquee_prete` est posé par l'équipe (« Marquer prête », courriel au client)
et retombe à 0 quand une nouvelle quantité est allouée après coup.
Actions de l'équipe :

- **Marquer prête** : seulement si rien n'est en attente. Possible aussi pour
  les seules quantités allouées d'une commande mixte (`partielle: true`) : le
  courriel précise ce qui est prêt et ce qui reste attendu ; le statut reste
  `en_attente_stock`, avec `partie_prete = 1`.
- **Remettre** (`commandes/remettre`, aussi utilisé par la caisse) : remet tout
  ou partie des quantités allouées ; possible depuis `recue` ou `prete`, et
  pour la partie allouée d'une commande `en_attente_stock`.
- **Annuler** : annule tout ce qui n'est pas remis ; libère les réservations
  et relance l'attribution (5.5). Remboursement dû =
  `max(0, net payé - montant TTC des quantités déjà remises)`. S'il est
  positif, il faut la permission `commandes.annuler_payee` et ce remboursement
  dans la même opération (pas d'avoir dans cette version) ; le client garde
  et paie ce qu'il a déjà reçu.
- **Retour** (P2) : après remise ; quantité remise en stock (`retour_client`),
  vente négative au journal des ventes, remboursement.

Le client peut annuler lui-même si : aucun paiement net, rien de remis,
statut `recue` ou `en_attente_stock`, réglage `annulation_client` actif.

### 5.5 Attribution du stock (un seul service, `Stock\Attribution`)

Appelée après **toute hausse du disponible** d'un livre : réception,
annulation, retour client, ajustement ou inventaire positif. Elle sert les
lignes en attente par ordre d'arrivée (`cree_le` de la commande, puis id),
dans la même transaction. Une commande dont plus rien n'attend repasse à
`recue` (à préparer). S'il reste du disponible et que le livre devient
réservable (`en_stock`, `stock_limite` ou `disponible`), les personnes en liste
d'attente sont prévenues (courriels en file, envoyés par lots). Le Cron
détecte aussi le passage de `date_sortie` (un livre `a_paraitre` qui devient
disponible) et lance les mêmes alertes.

Baisse du stock physique (perte, don, retour fournisseur, inventaire négatif) :
refusée si elle ferait passer le physique sous le réservé, sauf avec
`desallouer: true` : les réservations des commandes les plus récentes sont
alors retirées (elles repassent en attente, `marquee_prete` et `partie_prete`
retombent à 0), ce qui est journalisé et signalé à l'équipe (toast et
historique de la commande).

Types de mouvement et signe : `reception` (+), `vente` (-), `retour_client` (+),
`retour_fournisseur` (-), `ajustement` (+ ou -), `perte` (-), `don` (-),
`inventaire` (+ ou -).

### 5.6 Caisse

- Une seule session de caisse ouverte à la fois pour l'église (fond initial).
  Plusieurs personnes peuvent y vendre.
- Tout paiement en **comptant**, d'où qu'il vienne (caisse, retrait, détail
  d'une commande), exige une session ouverte et porte `caisse_session_id`.
  La contre-écriture d'un paiement comptant (annulation, remboursement) se
  rattache à la session **ouverte au moment de la correction** (jamais à une
  session close, qui est immuable) ; sans session ouverte : `409 caisse_fermee`.
  Le comptant est enregistré **net de la monnaie rendue** (reçu 50 $, rendu
  12 $ : encaissement de 38 $). La monnaie rendue est affichée et imprimée,
  pas comptabilisée.
- Vente directe : commande `canal = comptoir`, quantité limitée au disponible
  (sauf `suivi_stock = 0`), remise immédiate, paiements, mouvements de stock,
  le tout dans une transaction idempotente.
- Retrait (`caisse/retrait`) : retrouver la commande, encaisser, remettre tout
  ce qui est alloué, en une transaction idempotente.
- Rabais : réservé à `caisse.utiliser`, plafonné en pourcentage pour le rôle
  vendeur (`rabais_max_vendeur_pct`), journalisé.
- Clôture : comptant attendu = fond + encaissements comptant - remboursements
  comptant de la session ; écart = compté - attendu. Une clôture est immuable.

### 5.7 Comptabilité

- **Journal des ventes** (`lib_ventes`) : une écriture par quantité remise
  (positive) ou retournée (négative), datée du jour de la remise ou du
  retour. Montant net hors taxes, rabais de la commande réparti au prorata des
  lignes (arrondi au cent, le reste sur la plus grande ligne), coût = coût
  moyen pondéré figé sur la ligne au moment de la remise.
- **Taxes** : aucune (décision de l'église du 2026-12-05). Total = sous-total
  moins rabais. Les champs de taxes restent à zéro dans les tables.
- **Encaissements** (`lib_paiements`) : datés de `recu_le` (saisissable : par
  défaut aujourd'hui, jamais dans le futur, au plus 1 an en arrière).
- **Contre-écritures** : une annulation crée une écriture inverse datée du jour
  de la correction, motif obligatoire, journalisée. Rien n'est supprimé ni modifié.
- **Statut de paiement** d'une commande : `net = encaissements - remboursements`
  (paiements non annulés) ; `du` = total des quantités non annulées ;
  `net <= 0` et au moins un remboursement : `remboursee` ; `net <= 0` :
  `non_payee` ; `net < du` : `partielle` ; sinon `payee`.
- **Résultat de trésorerie** d'une période = encaissements - remboursements -
  dépenses. **Marge brute** = ventes nettes - coût des ventes. Les deux
  libellés sont distincts à l'écran.
- **À recevoir** = somme, sur les commandes non annulées, de
  `max(0, ventes remises TTC - net payé)`. **Acomptes** = somme de
  `max(0, net payé - ventes remises TTC)`.
- Toute requête qui déplace de l'argent porte une `cle_idempotence`.

## 6. Sécurité

- Requêtes SQL préparées uniquement, `LIKE` échappé.
- Validation stricte de chaque champ (types, longueurs, listes blanches, bornes).
- **Types de contenu** : tout `POST` doit être `application/json`, sauf les
  routes de téléversement (`multipart/form-data`) ; sinon `415`.
- **Origine** : tout `POST` exige `Origin` égal à `LIBRAIRIE_URL` (ou à une
  origine de `ALLOWED_ORIGINS`, utile en développement), ou, si `Origin`
  manque, `Sec-Fetch-Site: same-origin`. Sinon `403`.
- **Sessions** en base : jeton aléatoire de 32 octets dans un cookie
  `HttpOnly`, `SameSite=Strict`, `Path=/`, `Secure` et préfixe `__Host-` en
  production ; seul le hachage SHA-256 est stocké ; inactivité 2 h (gestion)
  ou 30 jours (client), durée absolue 12 h (gestion) ; nouveau jeton à chaque
  connexion ; fermeture possible.
- **CSRF** : en-tête `X-CSRF-Token` exigé sur tout `POST` de la gestion et de
  « Mes commandes » (comparaison `hash_equals`), en plus du contrôle d'origine
  et de `SameSite=Strict`.
- **Mots de passe** : `password_hash` Argon2id (sinon bcrypt), 10 caractères
  minimum, 200 maximum, refus des mots de passe courants, rehachage automatique.
- **Connexion de la gestion** :
  1. `auth/connexion` vérifie le mot de passe (`password_verify` exécuté aussi
     sur un hachage factice si le compte n'existe pas, temps constant), puis
     pose un cookie de **pré-session** de 10 minutes lié au compte et envoie le code.
  2. `auth/code` exige cette pré-session ; le code (6 chiffres, haché, 10 min,
     5 essais) est consommé par un `UPDATE ... WHERE utilise_le IS NULL` dont
     on vérifie le nombre de lignes. La vraie session est créée ensuite.
  3. Blocages : 5 échecs de mot de passe par couple (adresse, IP) donnent 15
     minutes de blocage (`423`), y compris pour une adresse inconnue ; 20
     échecs par adresse toutes IP confondues en 24 h bloquent l'adresse 1 h ;
     10 codes faux par compte en 24 h bloquent le compte et envoient un
     courriel d'avertissement. L'appareil de confiance n'est pas soumis au
     blocage par IP (la caisse ne peut pas être bloquée par un tiers).
  4. Appareil de confiance : jeton aléatoire haché en base, cookie `HttpOnly`
     (`__Host-` en production), 30 jours, révoqué à tout changement de mot de
     passe, de rôle ou à la désactivation.
- **« Mes commandes »** : code à usage unique, réponse identique que l'adresse
  soit connue ou non ; 3 codes par adresse et par heure, 10 par jour, 20 par
  IP et par heure ; 60 s entre deux envois ; une demande de code ne crée
  jamais de fiche (la fiche naît d'une commande, ou d'un code valide si elle manque).
- **Commande publique** : 30 commandes par heure et par IP (tout le Wi-Fi de
  l'église sort par une seule adresse) et 5 par heure par courriel, champ
  piège, clé d'idempotence, 20 lignes au plus, quantités bornées, prix recalculés.
- **Messages** : texte brut, 2000 caractères, 10 messages par heure par commande
  côté client.
- **Permissions** : relues à chaque requête ; un utilisateur ne peut ni retirer
  le rôle administrateur au dernier administrateur actif, ni se désactiver
  lui-même, ni attribuer un rôle sans `equipe.gerer`.
- **Téléversements** : couverture (voir 3.3) ; pièces justificatives (PDF, JPEG,
  PNG, 8 Mo) vérifiées par `finfo`, stockées hors du web sous un nom aléatoire,
  servies seulement aux personnes autorisées, en téléchargement
  (`Content-Disposition: attachment`, `nosniff`, `Content-Security-Policy: sandbox`).
- **Sortie** : JSON uniquement. Côté navigateur, jamais de `innerHTML` avec une
  donnée (module `commun/dom.js`). Description du livre en texte brut découpé en paragraphes.
- **En-têtes des pages de la librairie** (posés par `.htaccess` avec
  `<FilesMatch "^librairie[a-z-]*\.html$">`, par `page-livre.php` lui-même, et
  reproduits par `routeur-dev.php`) :
  `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`
  (aucun style en ligne : ni balise `<style>`, ni attribut `style=`, ni `setAttribute('style')` ;
  les scripts passent par `element.style`),
  `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`,
  `Permissions-Policy: camera=(self)` sur la gestion seulement, `camera=()` ailleurs.
  `astro.config.mjs` interdit tout script en ligne (`assetsInlineLimit: 0`) ;
  un test vérifie qu'aucun `dist/librairie*.html` ne contient de script exécutable en ligne.
- **Exports CSV** : colonnes texte protégées contre l'injection de formules
  (préfixe `'` devant `=`, `+`, `-`, `@`, tabulation, retour chariot).
- **Adresses IP** jamais stockées en clair : HMAC-SHA256 avec `LIBRAIRIE_SECRET`.
- **Erreurs** : message générique au public, détail seulement dans le journal privé.
- **Journal d'activité** pour toute action sensible ; il stocke des
  identifiants, pas des noms ni des courriels.
- **Purges (Cron)** : codes, pré-sessions, sessions et jetons expirés ;
  fichiers de `cache/ratelimit` de plus de 2 jours.
- **Loi 25 (Québec)** : seules les données utiles sont demandées, mention claire
  au moment de la commande, page de confidentialité, anonymisation d'un client
  (nom, courriel, téléphone remplacés dans la fiche, les commandes, les
  messages, la file de courriels et les alertes ; écritures comptables
  conservées sans données personnelles).

## 7. Design

### 7.1 Principes

- Même identité que le site : dégradé teal (`#0d5f57` à `#06302c`), or `#f0c419`,
  rouge `#d62828` en touche, Cormorant Garamond pour les titres, Inter pour le texte.
- Public : thème sombre teal du site, couvertures qui ressortent, cartes en
  verre dépoli comme les autres pages, beaucoup d'air, un seul accent or par zone.
- Gestion : même logique que l'espace membre (thème clair `#f2f5f6`, cartes
  blanches à coins généreux, barre latérale teal avec élément actif en or,
  en-tête collant translucide, tiroir latéral pour les détails, menu
  hors écran sur mobile, tableaux qui deviennent des cartes sur petit écran).
- Écrit par une personne de l'église : phrases courtes, chaleureuses,
  concrètes. Exemples du ton attendu :
  « Des livres pour grandir dans la foi, à réserver en ligne et à récupérer à l'église. »
  « Votre commande est prête. Elle vous attend à la table de la librairie, dimanche après le culte. »
  À proscrire : « Plongez dans un univers... », « Découvrez l'excellence... »,
  points d'exclamation en série, majuscules décoratives, phrases de remplissage.
- Interdits absolus (texte, code, commentaires, courriels) : tiret cadratin
  (U+2014), tiret demi-cadratin (U+2013), emoji, flèches de toute sorte
  (U+2190 à U+21FF), points de suspension en un seul caractère (U+2026),
  coches, étoiles et étincelles décoratives (U+2713, U+2714, U+2605, U+2728),
  apostrophes courbes (U+2018, U+2019 : le site utilise l'apostrophe droite),
  guillemets anglais (U+201C, U+201D : utiliser « »).
- Icônes : module `commun/icones.js` (trait fin, même jeu partout), `aria-hidden`.

### 7.2 Exigences

- Responsive de 320 px à 2560 px, vérifié à 320, 375, 414, 768, 1024, 1280,
  1440, 1920. Aucun débordement horizontal. Cibles tactiles de 44 px. Titres
  longs coupés proprement à 320 px. Zones sûres (`env(safe-area-inset-*)`) pour
  les barres fixes.
- Formulaires mobiles : texte des champs à 16 px minimum (pas de zoom iOS),
  `inputmode` et `autocomplete` justes (`email`, `tel`, `given-name`,
  `family-name`, `one-time-code`).
- Accessibilité : contraste AA, focus visible, navigation clavier complète,
  `aria-live` pour panier et messages, libellés sur tous les champs, ordre
  logique, `prefers-reduced-motion` respecté.
- Performance : couvertures WebP 360 et 720 px avec `srcset`, `loading="lazy"`,
  cadres au ratio fixe (aucun saut de mise en page), squelettes pendant les
  chargements, catalogue complet en un seul appel (revalidé par ETag avec
  `cache: 'no-cache'`) puis filtrage local.
- Formats : module `commun/format.js` (prix `12,00 $`, dates `1er décembre 2026`, heures `9 h 05`).

## 8. Organisation du code et tests

Modules communs aux deux écrans : `src/scripts/librairie/commun/`
(`format.js`, `http.js`, `pouls.js`, `dom.js`, `icones.js`, `libelles.js`).
Tout changement d'interface d'un module commun se vérifie dans la vitrine et
dans la gestion.

| Partie | Fichiers |
|---|---|
| Serveur, socle | `server/librairie-schema.sql`, `server/librairie/mise-a-niveau.sql`, `public/api/librairie/**`, `public/api/_lib/Librairie/**` (hors `Gestion/`, sauf l'authentification), `public/api/_lib/MailMessage.php`, `Mailer.php`, `public/api/_lib/cli/librairie-*.php`, `server/evh_private.env.example`, section librairie de `server/README.md` |
| Serveur, gestion | `public/api/_lib/Librairie/Gestion/**` et les services métier des dossiers de domaine (caisse, compta, stock, clients, exports) |
| Site public | `src/pages/librairie*.astro` (hors gestion), `confidentialite.astro`, `src/components/librairie/**`, `src/styles/librairie.css`, `librairie-couverture.css`, `src/scripts/librairie/**`, parties librairie de `Navbar.astro`, `Footer.astro`, `BaseLayout.astro`, `index.astro`, `sitemap.xml.js`, `public/robots.txt`, `public/.htaccess` |
| Gestion | `src/pages/librairie-gestion.astro`, `src/styles/librairie-gestion.css`, `src/scripts/librairie-gestion/**` |

**Services du socle réutilisés par la gestion** : attribution du stock
(`Stock\Attribution`), calcul du statut de commande et du statut de paiement,
création et annulation de commande, idempotence (`lib_idempotence`), jetons
(suivi, alertes, invitations), codes, file et gabarits de courriels, pouls,
journal, réglages, couvertures, contrôle de caisse ouverte pour tout paiement
comptant, enregistrement d'un paiement et d'un remboursement (un seul service
pour les trois chemins de remboursement). Un changement de leur comportement
se note d'abord dans la section « Écarts » de `API.md`.

Tests :

- Serveur, socle (`tests/librairie/api-socle.test.php`) : création de commande
  (prix recalculés, réservation, précommande, idempotence et empreinte), suivi
  par jeton, annulation client, codes client, connexion de la gestion en deux
  étapes, CSRF, `415`, origine refusée, blocages, en-têtes.
- Serveur, gestion (`tests/librairie/api-gestion.test.php`) : attribution FIFO
  (réception, annulation, inventaire), désallocation, remise partielle,
  clôture de caisse, retrait en caisse, résumé comptable (ventes, marge,
  résultat, à recevoir, acomptes), matrice route par rôle (`403`),
  idempotence des paiements.
- Écrans : fonctions pures (panier, filtres, calculs de la gestion) avec
  `node --test` ; parcours de bout en bout dans `tests/librairie/e2e/`.
- Toujours : `npm test` (dont les caractères interdits) et `npm run build`
  sans erreur. Aucune donnée inventée (descriptions, faits, personnes).

## 9. Environnement local

- MySQL 8.4 (Laragon), port 3306, utilisateur `root` sans mot de passe, bases
  `evh_librairie_dev` et `evh_librairie_test` (créées).
- Mailpit : SMTP 1025, interface http://127.0.0.1:8025.
- PHP : `C:\laragon\bin\php\php-8.3.30-Win32-vs16-x64\php.exe`.
- Dossiers privés : `D:\projets\evh_private_dev\` et `D:\projets\evh_private_test\`
  (`.env` prêts : `APP_ENV=local`, base, Mailpit, `LIBRAIRIE_SECRET`,
  `LIBRAIRIE_URL=http://127.0.0.1:8099`, `ALLOWED_ORIGINS`).
- Serveur : `npm run build`, puis
  `EVH_PRIVATE_DIR=D:/projets/evh_private_dev php -S 127.0.0.1:8099 -t dist server/librairie/routeur-dev.php`.
  Le routeur reproduit les règles `.htaccess`. Avec `-t public`, il sert l'API
  seule pour `astro dev`, qui relaie `/api` vers 8099.

## 10. Mise en production (après accord de l'utilisateur seulement)

1. Vérifier la version de la base dans phpMyAdmin (MySQL ou MariaDB) ;
   importer `server/librairie-schema.sql` dans la base existante.
2. Ajouter au `.env` privé : `LIBRAIRIE_SECRET` (64 caractères hexadécimaux
   aléatoires), `LIBRAIRIE_URL=https://vasesdhonneurchicoutimi.org`,
   `LIBRAIRIE_MAIL_FROM` (adresse du domaine authentifié chez Brevo),
   `LIBRAIRIE_MAIL_FROM_NAME`.
3. Créer le premier administrateur :
   `php api/_lib/cli/librairie-admin.php courriel "Nom"` (envoie une invitation).
4. Importer le catalogue initial (`librairie-importer.php`), vérifier prix et
   stock dans la gestion, puis publier.
5. Build depuis le commit, envoi des seuls fichiers changés (méthode habituelle).
6. Cron horaire : `librairie-taches.php`, avec le même PHP que le web
   (vérifier `php -v` du Cron, chemin complet du binaire si besoin).

## 11. Points à confirmer par l'église (sans bloquer le développement)

- Prix : ceux relevés sur le site de référence sont importés tels quels, à vérifier.
- Adresse Interac de la librairie et modes de paiement acceptés sur place.
- Lieux et horaires de retrait.
- Politique de confidentialité : la page décrit exactement ce que la librairie
  recueille ; la personne responsable de la protection des renseignements
  personnels est à confirmer par l'église (par défaut, selon la Loi 25, la
  personne ayant la plus haute autorité).
- Droit d'utiliser les couvertures du site de référence (livres du ministère).
- Paiement en ligne par carte et envoi postal : hors de cette version ;
  l'architecture permet de les ajouter plus tard.
