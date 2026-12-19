# Librairie : contrat d'API et modèle de données

Source de vérité entre le backend PHP et les deux interfaces (publique et
gestion). Voir `PLAN.md` pour le contexte et les règles métier (section 5).
Tout écart se note dans la section « Écarts » en bas de ce fichier.

Version 2 (2026-12-01), après évaluation.

## 0. Conventions

- Base : `/api/librairie/<point>.php?r=<route>` ; paramètres GET en plus dans
  la chaîne de requête ; corps des `POST` en JSON (`Content-Type: application/json`),
  sauf les routes marquées « multipart ».
- Méthodes : `GET` pour lire, `POST` pour toute écriture. Une méthode non
  prévue reçoit `405`. Route inconnue : `404`.
- `POST` dont le type de contenu n'est pas celui attendu : `415`.
- `POST` sans `Origin` acceptable (voir PLAN 6) : `403`.
- Réponse réussie : `{"ok": true, ...données}`.
- Réponse en erreur : `{"ok": false, "message": "Phrase lisible par le public", "erreurs": {"champ": "message"}, "code": "..."}`
  (`erreurs` seulement en `422`, `code` facultatif).
- Codes : `200`, `201` (création), `304` (pouls inchangé), `400` (JSON illisible),
  `401` (non connecté), `403` (interdit, origine ou CSRF), `404`, `405`,
  `409` (version périmée, stock, état qui ne permet pas l'action), `413`,
  `415`, `422` (validation), `423` (blocage temporaire), `429`, `500`,
  `503` (`code: "indisponible"`, avec `Retry-After` : protection contre les abus
  momentanément hors service, la demande est refusée plutôt que laissée passer).
- `409` de version : `{"ok": false, "code": "version", "message": "Cette commande vient d'être modifiée par quelqu'un d'autre.", "actuel": {...}}`.
- Montants : entiers en cents (`*_cents`).
- Taxes : aucune (décision de l'église du 2026-12-05). Les champs `taxes` (toujours une liste vide) et `taxes_cents` (toujours `0`) restent dans les commandes, le panier, le résumé de la comptabilité et les tables pour ne pas casser le contrat ; aucun calcul, aucun réglage (les réglages n'ont pas d'objet `taxes`), aucun affichage de taxe.
- Dates : `YYYY-MM-DD` ; horodatages : ISO 8601 avec fuseau
  (`2026-12-01T14:05:00-05:00`), fuseau `America/Toronto`.
- Identifiants : entiers.
- Textes renvoyés : bruts (jamais de HTML). L'interface crée des nœuds texte.
- `Cache-Control: no-store` partout, sauf `catalogue` et `livre` (ETag +
  `Cache-Control: no-cache`) et pouls (ETag + `no-cache`).
- Gestion et « Mes commandes » : cookie de session envoyé automatiquement
  (`credentials: 'same-origin'`). Tout `POST` porte l'en-tête `X-CSRF-Token`
  (valeur reçue à la connexion, ou par `auth/moi` / `moi`). Le module
  `commun/http.js` s'en charge (`definirJetonCsrf`).
- Pagination : `?page=1&par_page=25` (100 max) ; réponse
  `"pagination": {"page", "par_page", "total", "pages"}`.
- Idempotence : les routes marquées « idem » exigent `cle_idempotence` (UUID v4,
  généré par `http.uuid()`), enregistrée dans `lib_idempotence` avec la route,
  l'empreinte du corps (SHA-256 du JSON normalisé) et l'objet créé ou modifié.
  Même clé et même corps : rien n'est refait, la route renvoie `200` avec
  l'**état actuel** de l'objet (et, pour `commande`, un lien de suivi avec un
  jeton neuf). Aucune réponse n'est stockée. Même clé, corps différent : `422`.

### Valeurs énumérées

| Nom | Valeurs |
|---|---|
| `disponibilite` | `en_stock`, `stock_limite`, `precommande`, `a_paraitre`, `epuise`, `disponible` |
| `statut_livre` | `brouillon`, `publie`, `archive` |
| `statut_commande` | `recue`, `en_attente_stock`, `prete`, `remise`, `annulee` |
| `statut_paiement` | `non_payee`, `partielle`, `payee`, `remboursee` |
| `canal` | `en_ligne`, `telephone`, `comptoir` |
| `mode_paiement` (saisi) | `comptant`, `carte`, `interac`, `cheque`, `autre` |
| `paiement_prevu` | `sur_place`, `interac` |
| `type_paiement` | `encaissement`, `remboursement` |
| `type_mouvement` | `reception`, `vente`, `retour_client`, `retour_fournisseur`, `ajustement`, `perte`, `don`, `inventaire` |
| `categorie_depense` | `achat_livres`, `transport`, `impression`, `materiel`, `frais_bancaires`, `autre` |
| `role` | `administrateur`, `gestionnaire`, `vendeur`, `comptable` |
| `auteur_message` | `client`, `equipe` |

Les libellés français sont dans `src/scripts/librairie/commun/libelles.js`
(s'y ajoutent `retour_client`, `retour_fournisseur`, `telephone`).

## 1. Modèle de données (`server/librairie-schema.sql`)

Règles : InnoDB, `utf8mb4_unicode_ci`, `DATETIME` fournis par PHP, colonnes
d'énumération en `VARCHAR(20)` validées par PHP (pas d'`ENUM`), clés
étrangères avec `ON DELETE RESTRICT` (rien ne se supprime en cascade), index
sur toute colonne filtrée. Noms de colonnes en français, lisibles dans phpMyAdmin.

| Table | Colonnes principales |
|---|---|
| `lib_auteurs` | id, nom, slug (unique), bio, cree_le, modifie_le |
| `lib_categories` | id, nom, slug (unique), description, ordre, cree_le |
| `lib_fournisseurs` | id, nom, contact, courriel, telephone, note, cree_le |
| `lib_livres` | id, slug (unique), titre, sous_titre, auteur_id, categorie_id, collection, tome, editeur, isbn, pages, langue, format, date_sortie, description, prix_cents, prix_barre_cents, cout_moyen_cents, stock_physique, stock_reserve, seuil_alerte, suivi_stock, precommande_ouverte, limite_par_commande, statut, vedette, couverture (base du nom, ex. `12-a1b2c3d4`), couverture_couleur, couverture_ratio, version, cree_le, modifie_le, publie_le |
| `lib_clients` | id, courriel (unique, minuscules), prenom, nom, telephone, note_interne, anonymise_le, cree_le, modifie_le |
| `lib_commandes` | id, reference (unique), client_id, client_prenom, client_nom, client_courriel, client_telephone (instantanés), canal, statut, statut_paiement, marquee_prete, partie_prete, retrait_cle, retrait_libelle, retrait_details, paiement_prevu, sous_total_cents, rabais_cents, taxes_cents, total_cents, paye_cents (net), note_client, note_interne, ip_hmac, cree_par, version, vue_le, cree_le, prete_le, remise_le, annulee_le, motif_annulation, modifie_le |
| `lib_commande_lignes` | id, commande_id, livre_id, titre, auteur (instantanés), prix_unitaire_cents, quantite, quantite_allouee, quantite_remise, quantite_annulee, cout_unitaire_cents |
| `lib_commande_jetons` | id, commande_id, jeton_hash (unique), cree_le, expire_le, revoque_le |
| `lib_messages` | id, commande_id, auteur (`client`\|`equipe`), utilisateur_id, texte, cree_le, lu_le |
| `lib_ventes` | id, jour (date), cree_le, commande_id, ligne_id, livre_id, type (`remise`\|`retour`), quantite (signée), montant_net_cents (signé, hors taxes, rabais déduit), taxes_cents (signé), cout_cents (signé), utilisateur_id |
| `lib_mouvements_stock` | id, livre_id, type, quantite (signée), stock_apres, cout_unitaire_cents, commande_id, reception_id, note, utilisateur_id, cree_le |
| `lib_receptions` | id, fournisseur_id, date_reception, reference_facture, note, total_cents, depense_id, utilisateur_id, cree_le |
| `lib_reception_lignes` | id, reception_id, livre_id, quantite, cout_unitaire_cents |
| `lib_paiements` | id, commande_id, type, mode, montant_cents (signé : négatif pour une contre-écriture), reference, note, recu_le (date), caisse_session_id, annulation_de (id du paiement annulé), motif, utilisateur_id, cree_le |
| `lib_depenses` | id, date_depense, categorie, libelle, fournisseur_id, montant_cents (signé), mode, reference, piece, piece_nom, reception_id, annulation_de, motif, utilisateur_id, cree_le |
| `lib_idempotence` | id, cle (unique), route, empreinte, entite, entite_id, utilisateur_id, cree_le (purgée après 30 jours) |
| `lib_caisse_sessions` | id, ouverte_par, ouverte_le, fond_initial_cents, fermee_par, fermee_le, comptant_attendu_cents, comptant_compte_cents, ecart_cents, note |
| `lib_alertes` | id, livre_id, client_id, courriel, prenom, jeton_hash (unique, remplacé par un jeton neuf à chaque courriel envoyé), cree_le, notifiee_le, retiree_le ; unique (livre_id, courriel) |
| `lib_utilisateurs` | id, courriel (unique), nom, role, mot_de_passe_hash, actif, cree_le, cree_par, derniere_connexion_le, mot_de_passe_change_le |
| `lib_sessions` | id, type (`gestion`\|`pre`\|`client`), utilisateur_id, client_id, jeton_hash (unique), csrf, cree_le, vu_le, expire_le, expire_absolu_le, ip_hmac, appareil |
| `lib_appareils` | id, utilisateur_id, jeton_hash (unique), appareil, cree_le, expire_le, revoque_le |
| `lib_codes` | id, type (`client`\|`gestion`), cible (courriel normalisé ou id utilisateur), session_id (pré-session), code_hash, essais, cree_le, expire_le, utilise_le |
| `lib_jetons` | id, utilisateur_id, type (`invitation`\|`reinitialisation`), jeton_hash (unique), cree_le, expire_le, utilise_le |
| `lib_tentatives` | id, type, cle_hmac, cree_le (échecs de connexion et de code, demandes de code) |
| `lib_courriels` | id, type, destinataire, commande_id, alerte_id, utilisateur_id, parametres (JSON sans secret), statut (`en_attente`\|`envoye`\|`echec`\|`abandonne`), tentatives, derniere_erreur, cree_le, prochain_essai_le, envoye_le |
| `lib_journal` | id, acteur (`equipe`\|`client`\|`systeme`), utilisateur_id, action, entite, entite_id, details (JSON, identifiants et valeurs, aucune donnée personnelle), ip_hmac, cree_le |
| `lib_reglages` | cle (clé primaire), valeur (JSON), modifie_le, modifie_par |
| `lib_compteurs` | cle (clé primaire), valeur |

Un paiement est « annulé » s'il existe une ligne `annulation_de = son id`.
Même règle pour les dépenses. Aucune ligne de ces deux tables n'est modifiée ni supprimée.

## 2. Objets

### Couverture

```json
{"petite": "/medias/librairie/12-a1b2c3d4-360.webp", "grande": "/medias/librairie/12-a1b2c3d4-720.webp", "partage": "/medias/librairie/12-a1b2c3d4-partage.jpg", "couleur": "#2b3a55", "ratio": 0.667}
```

`null` sans image : l'interface dessine une couverture typographique.

### `LivreCarte` (public)

```json
{
  "id": 12,
  "slug": "devenir-un-porteur-de-gloire",
  "titre": "Devenir un porteur de Gloire",
  "sous_titre": null,
  "auteur": {"id": 1, "nom": "Apôtre Mohammed Sanogo", "slug": "apotre-mohammed-sanogo"},
  "collection": null,
  "tome": null,
  "categorie": {"id": 3, "nom": "Vie chrétienne", "slug": "vie-chretienne"},
  "prix_cents": 3000,
  "prix_barre_cents": null,
  "couverture": {"petite": "...", "grande": "...", "partage": "...", "couleur": "#2b3a55", "ratio": 0.667},
  "date_sortie": "2026-03-08",
  "pages": 146,
  "editeur": "Vases d'Honneur Collection",
  "isbn": null,
  "disponibilite": "stock_limite",
  "restants": 2,
  "reservable": true,
  "nouveau": true,
  "vedette": false,
  "publie_le": "2026-11-20T10:00:00-05:00"
}
```

`restants` n'est renseigné que pour `stock_limite`. `nouveau` = publié depuis
moins de 45 jours. `reservable` = la disponibilité permet une commande et la boutique est ouverte.

### `LivreFiche` (public)

`LivreCarte` + `description` (texte brut, paragraphes séparés par une ligne
vide), `langue` (`fr`), `format` (texte libre, ex. « Broché »),
`limite_par_commande`, `similaires` (`LivreCarte[]`, 8 au plus : même auteur,
puis même collection, puis même catégorie).

### `ReglagesPublics`

```json
{
  "boutique_ouverte": true,
  "message": null,
  "nom": "Librairie Vases d'Honneur Chicoutimi",
  "contact": {"courriel": "contact@evhca.com", "telephone": "(438) 350-3229"},
  "modes_retrait": [
    {"cle": "eglise", "libelle": "À l'église, après le culte du dimanche", "details": "70 Rue Racine Est, Chicoutimi"}
  ],
  "paiement": {
    "sur_place": {"actif": true, "modes": ["comptant", "carte", "interac"]},
    "interac": {"actif": false, "courriel": null, "consignes": "Inscrivez votre numéro de commande dans le message du virement."}
  },
  "limite_par_livre": 10,
  "delai_retrait_jours": 21,
  "annulation_client": true
}
```

Valeurs par défaut à l'installation : boutique ouverte, un mode de retrait
(`eglise`, ci-dessus), paiement sur place actif (comptant, carte, interac),
Interac à l'avance inactif tant qu'aucune adresse n'est saisie, aucun réglage de taxe,
contact = coordonnées de l'église.

### `CommandeClient`

```json
{
  "reference": "LIB-2026-0042",
  "cree_le": "2026-12-01T10:12:00-05:00",
  "canal": "en_ligne",
  "statut": "en_attente_stock",
  "statut_paiement": "partielle",
  "partie_prete": true,
  "etapes": [
    {"cle": "recue", "libelle": "Reçue", "date": "2026-12-01T10:12:00-05:00", "fait": true, "partiel": false},
    {"cle": "en_attente_stock", "libelle": "En attente du livre", "date": "2026-12-01T10:12:00-05:00", "fait": true, "partiel": false},
    {"cle": "prete", "libelle": "En partie prête", "date": "2026-12-02T09:00:00-05:00", "fait": false, "partiel": true},
    {"cle": "remise", "libelle": "Remise", "date": null, "fait": false, "partiel": false}
  ],
  "historique": [
    {"date": "2026-12-02T09:00:00-05:00", "texte": "Une partie de votre commande est prête : vous pouvez déjà la récupérer."},
    {"date": "2026-12-02T08:55:00-05:00", "texte": "Paiement reçu : 20,00 $ par virement Interac."},
    {"date": "2026-12-01T10:12:00-05:00", "texte": "Commande reçue. Certains livres n'étaient pas encore en stock : ils vous seront réservés dès leur arrivée."}
  ],
  "lignes": [
    {"id": 81, "livre_id": 12, "slug": "devenir-un-porteur-de-gloire", "titre": "Devenir un porteur de Gloire", "collection": null, "tome": null, "auteur": "Apôtre Mohammed Sanogo", "couverture": {"petite": "...", "couleur": "#2b3a55", "ratio": 0.667}, "quantite": 2, "quantite_remise": 0, "quantite_annulee": 0, "pretes": 2, "en_attente": 0, "prix_unitaire_cents": 3000, "total_cents": 6000},
    {"id": 82, "livre_id": 5, "slug": "les-4-m-de-la-femme-de-dieu", "titre": "Les 4 M de la femme de Dieu", "collection": null, "tome": null, "auteur": "Pasteure Lilliane Sanogo", "couverture": null, "quantite": 1, "quantite_remise": 0, "quantite_annulee": 0, "pretes": 0, "en_attente": 1, "prix_unitaire_cents": 4000, "total_cents": 4000}
  ],
  "sous_total_cents": 10000,
  "rabais_cents": 0,
  "taxes": [],
  "total_cents": 10000,
  "paye_cents": 2000,
  "reste_cents": 8000,
  "paiements": [{"date": "2026-12-02", "mode": "interac", "montant_cents": 2000, "type": "encaissement"}],
  "retrait": {"cle": "eglise", "libelle": "À l'église, après le culte du dimanche", "details": "70 Rue Racine Est, Chicoutimi"},
  "paiement_prevu": "interac",
  "interac": {"courriel": "librairie@exemple.org", "message": "LIB-2026-0042"},
  "note_client": null,
  "messages": [{"id": 5, "auteur": "equipe", "nom": "La librairie", "texte": "Bonjour Marie, ...", "date": "2026-12-02T09:00:00-05:00"}],
  "annulable": false,
  "client": {"prenom": "Marie", "nom": "Tremblay", "courriel": "marie@exemple.com", "telephone": "418 555-0100"},
  "version": 4
}
```

- `etapes` : `recue` toujours ; `en_attente_stock` seulement si la commande a
  eu des quantités en attente ; `prete` ; `remise` ; si annulée, l'étape
  `annulee` remplace les étapes non faites. Tant que le reste attend, une
  partie prête ou déjà remise donne `partiel: true` (`fait` reste `false`),
  libellé « En partie prête » ou « En partie remise », daté de la dernière
  préparation ou remise du journal.
- `historique` : nouvelles datées, la plus récente d'abord, tirées du journal
  (`commande.creer`, `commande.attribution`, `commande.preparer`,
  `commande.remettre`, `commande.retour`, `commande.annuler`) et des paiements
  actifs. Ni messages (ils ont leur fil) ni rien d'interne.
- `pretes` = quantité allouée (prête à remettre si la commande est marquée prête).
- `interac` vaut `null` si le paiement prévu n'est pas Interac, si Interac
  n'est pas actif ou si la commande est payée.
- `annulable` : voir PLAN 5.4.
- Les messages de l'équipe sont signés « La librairie » côté client.
- `version` change à chaque modification de la commande, de ses paiements ou de ses messages.

## 3. Public : `/api/librairie/public.php`

| Méthode | Route | Corps / paramètres | Réponse |
|---|---|---|---|
| GET | `pouls` | `If-None-Match` | `{"ok":true,"catalogue":n,"stock":n,"reglages":n,"jour":"2026-12-01"}` ou `304` |
| GET | `catalogue` | | `{"ok":true,"livres":LivreCarte[],"auteurs":[{id,nom,slug,nb}],"categories":[{id,nom,slug,nb}],"collections":[{nom,nb}],"vedette":LivreCarte\|null,"reglages":ReglagesPublics}` (ETag) |
| GET | `livre` | `slug` | `{"ok":true,"livre":LivreFiche}` (ETag) ou `404` |
| GET | `sitemap` | | XML (`application/xml`) des fiches publiées, adresses `LIBRAIRIE_URL/librairie/<slug>` |
| POST | `panier` | `{"lignes":[{"livre_id":12,"quantite":2}]}` | `{"ok":true,"lignes":[{"livre_id","quantite","quantite_ok","reservee","en_attente","prix_unitaire_cents","total_cents","livre":LivreCarte,"avertissement":null}],"sous_total_cents","taxes":[],"total_cents","boutique_ouverte","mixte":bool}` |
| POST | `commande` | voir ci-dessous (idem) | `201 {"ok":true,"reference","suivi":"/librairie-suivi.html#ref=LIB-2026-0042&t=JETON","commande":CommandeClient}` |
| POST | `suivi` | `{"reference","jeton","version"?}` | `{"ok":true,"commande":CommandeClient}`, ou `{"ok":true,"inchange":true}` si `version` est à jour, ou `404` (même message si la référence ou le jeton est faux) |
| POST | `suivi/annuler` | `{"reference","jeton"}` | `{"ok":true,"commande":CommandeClient}` ou `409` |
| POST | `suivi/message` | `{"reference","jeton","texte"}` | `201 {"ok":true,"commande":CommandeClient}` |
| POST | `alerte` | `{"livre_id","courriel","prenom"?,"site_web":""}` | `{"ok":true}` (même réponse si déjà inscrit) |
| POST | `alerte/retirer` | `{"jeton"}` | `{"ok":true,"livre":{"titre"}}` (lien du courriel : `/librairie.html#alerte-retirer=JETON`) |

`quantite_ok` = quantité acceptée (bornée par la limite et, si le livre
n'accepte pas les précommandes, par le disponible) ; `reservee` = part
disponible tout de suite ; `en_attente` = part en précommande. `mixte` = au
moins une ligne avec `en_attente > 0` et au moins une avec `reservee > 0`.

Corps de `commande` :

```json
{
  "cle_idempotence": "8c1f0c8e-2a51-4a2f-9a1e-1b2c3d4e5f60",
  "client": {"prenom": "Marie", "nom": "Tremblay", "courriel": "marie@exemple.com", "telephone": "418 555-0000"},
  "lignes": [{"livre_id": 12, "quantite": 2}],
  "retrait": "eglise",
  "paiement_prevu": "sur_place",
  "note": "Je passerai dimanche prochain.",
  "site_web": ""
}
```

Validation : prénom et nom 1 à 80 caractères, courriel valide (254 max),
téléphone sans lettres (chiffres, espaces, `+()-.`) : Canada et États-Unis
10 chiffres (un 1 ou +1 devant est retiré, indicatif et central ne
commencent ni par 0 ni par 1), enregistré `418 555-0100` ; autre pays `+`
(ou `00`, `011`) et 8 à 15 chiffres, enregistré `+33 6 12 34 56 78` ; un
numéro qui commence par 0 sans `+` est refusé avec un message qui invite à
ajouter l'indicatif du pays. Même règle partout (`Validateur::telephone`,
page : `commun/telephone.js`) ; la page reconnaît aussi la province ou le
pays (`commun/telephone-pays.js`), l'affiche sous le champ et écrit le
numéro à la façon du pays, en retirant le 0 du pays (+33 06 devient +33 6).
La recherche de la gestion retrouve un numéro tapé sans espaces. 1 à 20 lignes, livre_id distincts, quantité 1 à
`limite_par_commande`, note 500 max, `retrait` et `paiement_prevu` parmi les
réglages actifs, `cle_idempotence` UUID v4. Boutique fermée : `409`
`{"code":"fermee"}`. Livre devenu non réservable ou quantité impossible :
`409` `{"code":"stock","lignes":[{"livre_id","disponible","message"}]}`.
Champ piège rempli : `201` factice sans rien créer (comme Eden), avec
`"reference": null`.

## 4. Couvertures et page livre

- Images publiées servies en statique depuis `/medias/librairie/` (voir PLAN 3.3).
- `GET /api/librairie/couverture.php?f=<nom>` : secours seulement. Nom validé
  par `^[0-9]+-[a-f0-9]{8}-(360\.webp|720\.webp|partage\.jpg)$`, lu dans
  `evh_private/librairie/couvertures/`, republié dans le dossier statique,
  puis servi avec le bon type, `Cache-Control: public, max-age=31536000, immutable`, ETag.
- `GET /librairie/<slug>` (réécrit vers `page-livre.php?slug=`) : renvoie
  `librairie-livre.html` où le bloc `<!--LIB-META-->...<!--/LIB-META-->` est
  remplacé par : `<title>`, `meta description` (160 caractères, tirée de la
  description ou d'une phrase construite avec titre et auteur), `canonical`
  (`LIBRAIRIE_URL/librairie/<slug>`), `robots index,follow`, Open Graph
  (`og:type=book`, `og:image` = image `partage` en adresse absolue, largeur et
  hauteur), Twitter, JSON-LD `Book` + `Offer` (prix, `CAD`, disponibilité
  schema.org). Ajoute `data-slug="<slug>"` sur `<body>`. Toutes les valeurs
  sont échappées (`htmlspecialchars` `ENT_QUOTES|ENT_SUBSTITUTE` pour le HTML,
  `json_encode` avec `JSON_HEX_TAG|JSON_HEX_AMP|JSON_HEX_APOS|JSON_HEX_QUOT`
  pour le JSON-LD). En-têtes de sécurité de PLAN 6. Slug inconnu ou non
  publié : `librairie-introuvable.html` (lien vers le catalogue), ou `404.html`
  du site si elle manque ; statut `404`, mêmes en-têtes que la fiche et
  `X-Robots-Tag: noindex`.

## 5. « Mes commandes » : `/api/librairie/client.php`

Cookie de session `evh_lib_client` (`__Host-evh_lib_client` en production).

| Méthode | Route | Corps | Réponse |
|---|---|---|---|
| POST | `code` | `{"courriel"}` | `{"ok":true}` toujours (même si inconnu) ; `429` si trop de demandes |
| POST | `connexion` | `{"courriel","code"}` | `{"ok":true,"client":{id,prenom,nom,courriel,telephone},"csrf"}` ; `422` code faux ou expiré |
| GET | `moi` | | `{"ok":true,"client":{...},"csrf"}` ou `401` |
| POST | `deconnexion` | | `{"ok":true}` |
| GET | `commandes` | `version`? (somme de contrôle de la liste) | `{"ok":true,"version":"<hash>","commandes":CommandeClient[]}` (plus récentes d'abord) ou `{"ok":true,"inchange":true}` |
| POST | `commandes/annuler` | `{"reference"}` | `{"ok":true,"commande":CommandeClient}` ou `409` |
| POST | `commandes/message` | `{"reference","texte"}` | `201 {"ok":true,"commande":CommandeClient}` |
| POST | `profil` | `{"prenom","nom","telephone"}` | `{"ok":true,"client":{...}}` |
| GET | `alertes` | | `{"ok":true,"alertes":[{"id","livre":LivreCarte,"cree_le"}]}` |
| POST | `alertes/retirer` | `{"id"}` | `{"ok":true}` |

Un client voit les commandes dont `client_id` est le sien (et seulement
celles-là : toute référence d'un autre client donne `404`). Le code est
valable 10 minutes, 5 essais ; limites en PLAN 6.

Fiche client : **toute commande** (en ligne, téléphone, caisse avec courriel)
cherche la fiche par courriel normalisé (minuscules, espaces retirés) et la
crée si elle manque. Une commande passée sans être connecté ne modifie jamais
le prénom, le nom ni le téléphone d'une fiche existante : ces valeurs vont
dans les instantanés de la commande. La connexion par code crée la fiche
seulement si elle manque ; `profil` la modifie.

## 6. Gestion : `/api/librairie/gestion.php`

Cookie `evh_lib_admin` (`__Host-evh_lib_admin` en production), cookie de
pré-session `evh_lib_pre` (10 min), cookie d'appareil de confiance
`evh_lib_appareil` (`__Host-` en production). Chaque route indique sa
permission (colonne « Perm. ») ; « session » = connecté, sans permission
particulière ; « aucune » = route publique d'authentification.

### 6.1 Authentification et compte

| Méthode | Route | Perm. | Corps | Réponse |
|---|---|---|---|---|
| POST | `auth/connexion` | aucune | `{"courriel","mot_de_passe"}` | appareil de confiance valide : `{"ok":true,"utilisateur","csrf"}` ; sinon `{"ok":true,"etape":"code","courriel_masque":"ma***@exemple.com","csrf"}` + cookie de pré-session (`csrf` : jeton de la pré-session, à envoyer en `X-CSRF-Token` à `auth/code` et `auth/code/renvoyer`) ; `422` identifiants refusés (message unique) ; `423` blocage temporaire |
| POST | `auth/code` | pré-session | `{"code","se_souvenir":true}` | `{"ok":true,"utilisateur","csrf"}` ; `422` |
| POST | `auth/code/renvoyer` | pré-session | `{}` | `{"ok":true}` (60 s entre deux envois) |
| GET | `auth/moi` | session | | `{"ok":true,"utilisateur","csrf"}` ou `401` |
| POST | `auth/deconnexion` | session | `{}` | `{"ok":true}` |
| POST | `auth/oubli` | aucune | `{"courriel"}` | `{"ok":true}` toujours |
| POST | `auth/jeton` | aucune | `{"jeton"}` | `{"ok":true,"type":"invitation"\|"reinitialisation","courriel_masque","nom"}` ou `404` |
| POST | `auth/nouveau-mot-de-passe` | aucune | `{"jeton","mot_de_passe"}` | `{"ok":true}` (accepte aussi une invitation ; ferme toutes les sessions et appareils de confiance) |
| POST | `auth/mot-de-passe` | session | `{"actuel","nouveau"}` | `{"ok":true}` (ferme les autres sessions et les appareils de confiance) |
| GET | `auth/sessions` | session | | `{"ok":true,"sessions":[{"id","appareil","cree_le","vu_le","courante":bool}]}` |
| POST | `auth/sessions/fermer` | session | `{"id"}` ou `{"toutes_sauf_courante":true}` | `{"ok":true}` |

`auth/connexion`, `auth/oubli`, `auth/jeton` et `auth/nouveau-mot-de-passe`
n'exigent pas de jeton CSRF (pas encore de session) mais exigent l'origine.
`auth/code` et `auth/code/renvoyer` exigent le jeton `csrf` de la pré-session
(renvoyé par `auth/connexion` avec `etape: "code"`) : `403` `code: "csrf"` sinon.

`Utilisateur` : `{"id","courriel","nom","role","role_libelle","permissions":["commandes.voir",...],"derniere_connexion_le"}`.

Liens envoyés par courriel : `LIBRAIRIE_URL/librairie-gestion.html#/jeton/<JETON>`
(invitation et réinitialisation, 48 h, usage unique).

### 6.2 Pouls et tableau de bord

| Méthode | Route | Perm. | Réponse |
|---|---|---|---|
| GET | `pouls` | session | `{"ok":true,"commandes":n,"catalogue":n,"stock":n,"compta":n,"reglages":n,"equipe":n,"messages":n,"non_vues":n,"a_preparer":n,"messages_non_lus":n,"jour":"2026-12-01","derniere":{"id","reference","client","total_cents","cree_le"}\|null}` ou `304` |
| GET | `tableau` (`?periode=jour\|semaine\|mois\|annee`) | `tableau.voir` | voir ci-dessous |

`derniere` = dernière commande en ligne ou par téléphone (les ventes au comptoir
n'y figurent pas : rien à annoncer) ; `a_preparer` = commandes `recue` ; `non_vues` = commandes jamais ouvertes ;
`messages_non_lus` = messages de clients non lus par l'équipe.

```json
{
  "ok": true,
  "periode": {"du": "2026-12-01", "au": "2026-12-01"},
  "chiffres": {
    "ventes_cents": 12500, "ventes_precedente_cents": 9000, "nb_ventes": 6,
    "encaisse_cents": 11000, "commandes_a_preparer": 3, "commandes_pretes": 2,
    "commandes_en_attente_stock": 1, "a_recevoir_cents": 4000, "messages_non_lus": 1,
    "livres_stock_faible": 2, "valeur_stock_cents": 145000
  },
  "serie": [{"date": "2026-11-02", "ventes_cents": 0, "nb": 0}],
  "meilleurs": [{"livre_id": 12, "titre": "...", "collection": "Boost", "tome": 4, "quantite": 14, "ventes_cents": 42000}],
  "stock_faible": [{"livre_id": 3, "titre": "...", "collection": null, "tome": null, "disponible": 1, "seuil": 3}],
  "a_paraitre": [{"livre_id": 5, "titre": "...", "collection": null, "tome": null, "date_sortie": "2027-01-15", "reservations": 4}],
  "activite": [{"date": "...", "texte": "Commande LIB-2026-0042 marquée prête", "utilisateur": "Marie T."}]
}
```

`serie` couvre les 30 derniers jours, jour par jour, jours vides compris.
`ventes_*` viennent du journal des ventes (montants nets). Champs
financiers (`ventes_*`, `encaisse_cents`, `a_recevoir_cents`,
`valeur_stock_cents`) à `null` sans `compta.voir`, sauf `ventes_cents` et
`nb_ventes` du jour (utiles à la caisse).

### 6.3 Catalogue

`LivreGestion` = `LivreFiche` sans `similaires`, plus : `statut`, `vedette`,
`suivi_stock`, `precommande_ouverte`, `stock_physique`, `stock_reserve`,
`disponible`, `seuil_alerte`, `cout_moyen_cents`, `limite_par_commande`,
`en_attente` (quantité en précommande), `alertes_en_attente`, `version`,
`cree_le`, `modifie_le`, `publie_le`, `auteur_id`, `categorie_id`.
`cout_moyen_cents` à `null` sans `compta.voir` ni `stock.gerer`.

| Méthode | Route | Perm. | Corps / paramètres | Réponse |
|---|---|---|---|---|
| GET | `livres` | `catalogue.voir` | `q`, `statut`, `disponibilite`, `categorie_id`, `auteur_id` | `{"ok":true,"livres":LivreGestion[]}` (sans pagination) |
| GET | `livres/detail` | `catalogue.voir` | `id` | `{"ok":true,"livre":LivreGestion,"mouvements":Mouvement[] (20 derniers),"doublons":[{id,titre}]}` |
| POST | `livres/enregistrer` | `catalogue.gerer` | `{"id"?,"version"?,"titre","sous_titre","auteur_id","categorie_id","collection","tome","editeur","isbn","pages","langue","format","date_sortie","description","prix_cents","prix_barre_cents","cout_moyen_cents"(création seulement),"seuil_alerte","suivi_stock","precommande_ouverte","limite_par_commande","statut","vedette","slug"?}` | `200/201 {"ok":true,"livre":LivreGestion,"avertissements":["Un livre au titre proche existe déjà : ...", "Ce numéro ISBN est déjà celui de ..."]}` |
| POST | `livres/couverture` | `catalogue.gerer` | multipart `id`, `fichier` | `{"ok":true,"livre":LivreGestion}` |
| POST | `livres/couverture/retirer` | `catalogue.gerer` | `{"id"}` | `{"ok":true,"livre"}` |
| POST | `livres/statut` | `catalogue.gerer` | `{"ids":[..],"statut"}` | `{"ok":true,"modifies":n}` |
| POST | `livres/vedette` | `catalogue.gerer` | `{"id"}` (`null` pour aucun ; un seul livre du moment) | `{"ok":true}` |
| POST | `livres/dupliquer` | `catalogue.gerer` | `{"id"}` | `201 {"ok":true,"livre"}` (brouillon, stock 0, sans couverture ni ISBN) |
| GET | `referentiels` | `catalogue.voir` | | `{"ok":true,"auteurs":[{id,nom,slug,bio,nb_livres}],"categories":[{id,nom,slug,description,ordre,nb_livres}],"collections":[{nom,nb_livres}],"fournisseurs":[{id,nom,contact,courriel,telephone,note,nb_receptions,nb_depenses}]}` |
| POST | `auteurs/enregistrer` | `catalogue.gerer` | `{"id"?,"nom","bio"?}` | `{"ok":true,"auteur"}` |
| POST | `auteurs/supprimer` | `catalogue.gerer` | `{"id"}` | `{"ok":true}` ou `409` si utilisé |
| POST | `categories/enregistrer` | `catalogue.gerer` | `{"id"?,"nom","description"?,"ordre"?}` | `{"ok":true,"categorie"}` |
| POST | `categories/supprimer` | `catalogue.gerer` | `{"id"}` | `{"ok":true}` ou `409` |
| POST | `fournisseurs/enregistrer` | `stock.gerer` | `{"id"?,"nom","contact","courriel","telephone","note"}` | `{"ok":true,"fournisseur"}` |
| POST | `fournisseurs/supprimer` | `stock.gerer` | `{"id"}` | `{"ok":true}` ou `409` |
| POST | `livres/import/apercu` | `catalogue.gerer` | multipart `fichier` (CSV, 1 Mo) | `{"ok":true,"lignes":[{"numero","donnees","erreurs":[],"doublon_de":null}]}` |
| POST | `livres/import/valider` | `catalogue.gerer` | `{"lignes":[donnees...]}` | `{"ok":true,"crees":n}` |

### 6.4 Stock

`Mouvement` : `{"id","date","type","quantite","stock_apres","cout_unitaire_cents","note","livre":{"id","titre"},"commande":{"id","reference"}|null,"reception_id","utilisateur"}`.

| Méthode | Route | Perm. | Corps / paramètres | Réponse |
|---|---|---|---|---|
| GET | `stock` | `catalogue.voir` | | `{"ok":true,"livres":[{"livre_id","titre","auteur","collection","tome","stock_physique","stock_reserve","disponible","seuil_alerte","cout_moyen_cents","valeur_cents","en_attente","disponibilite","suivi_stock"}],"totaux":{"exemplaires","valeur_cents"}}` (valeurs à `null` sans `compta.voir` ni `stock.gerer`) |
| GET | `stock/mouvements` | `catalogue.voir` | `livre_id`?, `type`?, `du`?, `au`?, `page` | `{"ok":true,"mouvements":Mouvement[],"pagination"}` |
| POST | `stock/ajuster` | `stock.gerer` | `{"livre_id","type":"ajustement"\|"perte"\|"don"\|"retour_fournisseur","quantite":-2,"note","desallouer":false}` | `{"ok":true,"livre":LivreGestion,"desallouees":["LIB-..."]}` ; note obligatoire ; `409` `{"code":"sous_reserve"}` si la baisse passe sous le réservé sans `desallouer` |
| POST | `stock/inventaire` | `stock.gerer` | `{"lignes":[{"livre_id","compte"}],"note","desallouer":false}` | `{"ok":true,"ecarts":[{"livre_id","avant","apres"}],"commandes_completees":[...]}` |
| GET | `receptions` | `catalogue.voir` | `page` | `{"ok":true,"receptions":[{"id","date","fournisseur","reference_facture","total_cents","nb_exemplaires","utilisateur"}],"pagination"}` |
| GET | `receptions/detail` | `catalogue.voir` | `id` | `{"ok":true,"reception":{...,"lignes":[{"livre_id","titre","collection","tome","quantite","cout_unitaire_cents"}],"depense_id"}}` |
| POST | `receptions/enregistrer` | `stock.gerer` | idem ; `{"cle_idempotence","fournisseur_id"?,"date","reference_facture"?,"note"?,"lignes":[{"livre_id","quantite","cout_unitaire_cents"}],"creer_depense":true,"mode_paiement":"interac"}` | `201 {"ok":true,"reception_id","commandes_completees":["LIB-2026-0040"],"commandes_pretes":["LIB-2026-0040"],"alertes_en_file":n}` (`commandes_pretes` : celles marquées prêtes toutes seules) |
| POST | `stock/recalculer` | `stock.gerer` | `{}` | `{"ok":true,"corriges":[{"livre_id","avant","apres"}]}` |

### 6.5 Commandes

`CommandeResume` : `{"id","reference","cree_le","canal","statut","statut_paiement","partie_prete","client":{"id","nom","courriel","telephone"},"nb_articles","total_cents","paye_cents","reste_cents","retrait_libelle","paiement_prevu","vue":bool,"en_attente":int,"messages_non_lus":int}`.

`CommandeGestion` = `CommandeClient` + `id`, `client.id` (fiche `lib_clients`, `null` pour une vente au comptoir sans client), `vue_le`, `note_interne`,
`remboursement_du_cents` (calculé par le serveur : `max(0, net payé - montant TTC des quantités déjà remises)`, `0` si rien n'est dû ; l'interface l'affiche tel quel),
`marquee_prete`, `lignes[].quantite_allouee`, `lignes[].cout_unitaire_cents`,
`paiements[]` complets (`id`, `type`, `mode`, `montant_cents`, `reference`,
`note`, `recu_le`, `utilisateur`, `annule`, `annulation_de`),
`messages[]` avec `utilisateur` (nom) et `lu_le`, `historique`
(`[{"date","texte","utilisateur"}]`), `courriels` (`[{"type","statut","envoye_le"}]`),
`actions` (`{"marquer_prete":bool,"marquer_prete_partielle":bool,"remettre":bool,"annuler":bool,"retour":bool}`).

| Méthode | Route | Perm. | Corps / paramètres | Réponse |
|---|---|---|---|---|
| GET | `commandes` | `commandes.voir` | `statut`, `paiement`, `canal`, `q`, `du`, `au`, `page`, `par_page`, `tri` (`recentes`\|`anciennes`) | `{"ok":true,"commandes":CommandeResume[],"pagination","compteurs":{"recue","en_attente_stock","prete","remise","annulee","non_vues","messages_non_lus"}}` |
| GET | `commandes/detail` | `commandes.voir` | `id` | `{"ok":true,"commande":CommandeGestion}` (pose `vue_le` à la première ouverture ; marque lus les messages du client si `commandes.gerer`) |
| POST | `commandes/creer` | `commandes.gerer` | idem ; `{"cle_idempotence","client":{prenom,nom,courriel,telephone},"lignes":[{"livre_id","quantite"}],"retrait","paiement_prevu","note_interne"?,"notifier":true}` (canal `telephone`, courriel obligatoire pour notifier) | `201 {"ok":true,"commande":CommandeGestion}` |
| POST | `commandes/preparer` | `commandes.gerer` | `{"id","version","partielle":false,"notifier":true}` | `{"ok":true,"commande"}` ; `409` si quelque chose attend et `partielle` est faux |
| POST | `commandes/preparer-groupe` | `commandes.gerer` | `{"ids":[..],"notifier":true}` | `{"ok":true,"modifiees":["LIB-..."],"refusees":[{"reference","raison"}]}` |
| POST | `commandes/remettre` | `commandes.gerer` | `{"id","version","lignes"?:[{"ligne_id","quantite"}]}` (défaut : tout l'alloué) | `{"ok":true,"commande"}` |
| POST | `commandes/annuler` | `commandes.gerer` (+ `commandes.annuler_payee` si un remboursement est dû) | idem ; `{"cle_idempotence","id","version","motif","notifier":true,"remboursement"?:{"mode","montant_cents","reference"?}}` | `{"ok":true,"commande"}` ; remboursement dû = `max(0, net payé - montant TTC des quantités déjà remises)` ; `422` si le remboursement fourni ne correspond pas à ce montant |
| POST | `commandes/note` | `commandes.gerer` | `{"id","note_interne"}` | `{"ok":true}` |
| POST | `commandes/message` | `commandes.gerer` | `{"id","texte","notifier":true}` | `201 {"ok":true,"commande"}` (courriel au client avec lien de suivi neuf) |
| POST | `commandes/paiement` | `paiements.enregistrer` (remboursement : `paiements.rembourser`) | idem ; `{"cle_idempotence","commande_id","type":"encaissement"\|"remboursement","mode","montant_cents","recu_le"?,"reference"?,"note"?,"recu_courriel":true}` | `{"ok":true,"commande"}` ; comptant sans caisse ouverte : `409` `{"code":"caisse_fermee"}` ; remboursement limité au net payé |
| POST | `commandes/paiement/annuler` | `paiements.rembourser` | idem ; `{"cle_idempotence","paiement_id","motif"}` | `{"ok":true,"commande"}` (contre-écriture datée du jour) |
| POST | `commandes/courriel` | `commandes.gerer` | `{"id","type":"confirmation"\|"prete"}` | `{"ok":true}` |
| POST | `commandes/retour` | `commandes.gerer` + `paiements.rembourser` si remboursement | idem ; `{"cle_idempotence","id","version","lignes":[{"ligne_id","quantite"}],"remettre_en_stock":true,"remboursement"?:{"mode","montant_cents"}}` | `{"ok":true,"commande"}` (P2) |
| GET | `commandes/impression` | `commandes.voir` | `statut=prete` ou `ids=1,2,3` | `{"ok":true,"commandes":CommandeGestion[]}` (pour la liste papier et les bons de préparation) |

### 6.6 Caisse

`SessionCaisse` : `{"id","ouverte_le","ouverte_par","fond_initial_cents","ventes_cents","nb_ventes","encaisse":{"comptant","carte","interac","cheque","autre"},"rembourse_comptant_cents","comptant_attendu_cents","fermee_le","fermee_par","comptant_compte_cents","ecart_cents","note"}`.

| Méthode | Route | Perm. | Corps | Réponse |
|---|---|---|---|---|
| GET | `caisse` | `caisse.utiliser` | | `{"ok":true,"session":SessionCaisse\|null,"livres":[{"id","titre","auteur","collection","tome","isbn","prix_cents","disponible","suivi_stock","couverture"}],"pretes":CommandeResume[]}` |
| POST | `caisse/ouvrir` | `caisse.utiliser` | `{"fond_initial_cents"}` | `{"ok":true,"session"}` ; `409` si une session est déjà ouverte |
| POST | `caisse/vente` | `caisse.utiliser` | idem ; `{"cle_idempotence","lignes":[{"livre_id","quantite","prix_unitaire_cents"?}],"rabais_cents":0,"paiements":[{"mode","montant_cents","recu_cents"?}],"client"?:{"prenom","nom","courriel","telephone"},"envoyer_recu":false}` | `201 {"ok":true,"commande":CommandeGestion,"monnaie_cents":1200}` |
| POST | `caisse/retrait` | `caisse.utiliser` | idem ; `{"cle_idempotence","commande_id","version","paiements":[{"mode","montant_cents","recu_cents"?}],"envoyer_recu":false}` | `{"ok":true,"commande":CommandeGestion,"monnaie_cents":0}` |
| POST | `caisse/fermer` | `caisse.utiliser` | `{"comptant_compte_cents","note"?}` | `{"ok":true,"session"}` |
| GET | `caisse/sessions` | `caisse.utiliser` ou `compta.voir` | `page` | `{"ok":true,"sessions":SessionCaisse[],"pagination"}` |

Paiement en comptant à la caisse : `recu_cents` = somme donnée par le client ;
`montant_cents` = part appliquée à la commande ; `monnaie_cents` = rendu.
Seul `montant_cents` est enregistré. `prix_unitaire_cents` n'est pris en
compte qu'avec `catalogue.gerer`. Rabais au-delà de `rabais_max_vendeur_pct`
pour le rôle vendeur : `403`. Total payé inférieur au total d'une vente
directe : `422`. Pour un retrait, le paiement peut être nul ou partiel
(la commande reste due, l'écran le dit clairement).

### 6.7 Clients, messages et listes d'attente

| Méthode | Route | Perm. | Corps / paramètres | Réponse |
|---|---|---|---|---|
| GET | `clients` | `clients.voir` | `q`, `page` | `{"ok":true,"clients":[{"id","prenom","nom","courriel","telephone","nb_commandes","total_cents","derniere_commande_le","anonymise"}],"pagination"}` |
| GET | `clients/detail` | `clients.voir` | `id` | `{"ok":true,"client":{...,"note_interne","cree_le","anonymise":bool},"commandes":CommandeResume[],"alertes":[{"id","livre_id","titre","cree_le","notifiee_le"}]}` |
| POST | `clients/note` | `clients.gerer` | `{"id","note_interne"}` | `{"ok":true}` |
| POST | `clients/anonymiser` | `clients.anonymiser` | `{"id","confirmation":"ANONYMISER"}` | `{"ok":true}` (refus `409` si une commande est encore active) |
| GET | `messages` | `commandes.voir` | `non_lus`? (`1`) | `{"ok":true,"fils":[{"commande":{"id","reference","client":{"id","nom","prenom"}\|null},"dernier":{"auteur","nom","texte","date"},"non_lus":n}]}` |
| GET | `alertes` | `alertes.gerer` | | `{"ok":true,"livres":[{"livre":LivreCarte,"en_attente":n,"notifiees":n,"personnes":[{"id","prenom","courriel","cree_le","notifiee_le"}]}]}` |
| POST | `alertes/notifier` | `alertes.gerer` | `{"livre_id"}` | `{"ok":true,"en_file":n}` (seulement si le livre est réservable) |

### 6.8 Comptabilité et exports

| Méthode | Route | Perm. | Paramètres / corps | Réponse |
|---|---|---|---|---|
| GET | `compta/resume` | `compta.voir` | `du`, `au` | voir ci-dessous |
| GET | `compta/paiements` | `compta.voir` | `du`, `au`, `mode`, `type`, `page` | `{"ok":true,"paiements":[{"id","recu_le","type","mode","montant_cents","reference","commande":{"id","reference"},"client","utilisateur","annule","annulation_de","caisse_session_id"}],"pagination","totaux":{"encaissements_cents","remboursements_cents"}}` |
| GET | `compta/depenses` | `compta.voir` | `du`, `au`, `categorie`, `page` | `{"ok":true,"depenses":[{"id","date","categorie","libelle","fournisseur","montant_cents","mode","reference","piece":bool,"reception_id","annulee":bool,"annulation_de","motif"}],"pagination","total_cents"}` |
| POST | `compta/depenses/enregistrer` | `compta.gerer` | multipart, idem : `cle_idempotence`, `date`, `categorie`, `libelle`, `montant_cents`, `mode`, `fournisseur_id`?, `reference`?, `piece`? (PDF, JPEG, PNG, 8 Mo) | `201 {"ok":true,"depense"}` |
| POST | `compta/depenses/annuler` | `compta.gerer` | idem ; `{"cle_idempotence","id","motif"}` | `{"ok":true}` |
| GET | `compta/piece` | `compta.voir` | `id` | fichier en téléchargement |
| GET | `export` | `exports` (`type=clients` : `clients.gerer`) | `type` (`ventes`, `lignes`, `paiements`, `depenses`, `stock`, `commandes`, `clients`), `du`, `au` | `text/csv; charset=utf-8`, `Content-Disposition: attachment; filename="librairie-ventes-2026-12-01.csv"` |

```json
{
  "ok": true,
  "periode": {"du": "2026-11-01", "au": "2026-11-30"},
  "ventes": {"brutes_cents": 0, "rabais_cents": 0, "nettes_cents": 0, "cout_cents": 0, "marge_brute_cents": 0, "nb_commandes": 0, "nb_exemplaires": 0},
  "encaissements": {"total_cents": 0, "par_mode": {"comptant": 0, "carte": 0, "interac": 0, "cheque": 0, "autre": 0}},
  "remboursements_cents": 0,
  "depenses": {"total_cents": 0, "par_categorie": {"achat_livres": 0, "transport": 0, "impression": 0, "materiel": 0, "frais_bancaires": 0, "autre": 0}},
  "resultat_tresorerie_cents": 0,
  "taxes": [],
  "a_recevoir_cents": 0,
  "acomptes_cents": 0,
  "valeur_stock_cents": 0,
  "par_livre": [{"livre_id": 0, "titre": "", "collection": null, "tome": null, "quantite": 0, "ventes_cents": 0, "marge_brute_cents": 0}],
  "clotures": []
}
```

`a_recevoir_cents`, `acomptes_cents` et `valeur_stock_cents` sont calculés à
la date de fin de période pour les deux premiers, à aujourd'hui pour la valeur
du stock. `clotures` = `SessionCaisse[]` fermées dans la période.

### 6.9 Réglages, équipe, journal

| Méthode | Route | Perm. | Corps | Réponse |
|---|---|---|---|---|
| GET | `reglages` | `reglages.gerer` | | `{"ok":true,"reglages":Reglages,"membres":[{"id","nom","courriel","role","role_libelle","compta","invitation"}],"boite":{"active","adresse"}}` |
| GET | `reglages/publics` | session | | `{"ok":true,"reglages":ReglagesPublics,"rabais_max_vendeur_pct":n}` (pour la caisse et la saisie téléphone) |
| POST | `reglages/enregistrer` | `reglages.gerer` | `Reglages` (partiel accepté) | `{"ok":true,"reglages","membres","boite"}` |
| GET | `equipe` | `equipe.gerer` | | `{"ok":true,"utilisateurs":[{"id","nom","courriel","role","actif","invitation_en_attente","derniere_connexion_le","cree_le","sessions_actives"}]}` |
| POST | `equipe/inviter` | `equipe.gerer` | `{"nom","courriel","role"}` | `201 {"ok":true,"utilisateur"}` (courriel d'invitation) |
| POST | `equipe/modifier` | `equipe.gerer` | `{"id","nom"?,"role"?,"actif"?}` | `{"ok":true,"utilisateur"}` ; refus de retirer le dernier administrateur actif ou de se désactiver soi-même ; rôle ou activité changés : sessions et appareils fermés |
| POST | `equipe/renvoyer` | `equipe.gerer` | `{"id"}` | `{"ok":true}` (nouvelle invitation, ou lien de réinitialisation si le compte est déjà activé) |
| POST | `equipe/sessions/fermer` | `equipe.gerer` | `{"id"}` (utilisateur) | `{"ok":true}` |
| GET | `journal` | `journal.voir` | `utilisateur_id`?, `entite`?, `page` | `{"ok":true,"entrees":[{"id","date","utilisateur","action","entite","entite_id","texte"}],"pagination"}` |

`Reglages` = `ReglagesPublics` (avec `modes_retrait[].actif`), plus
`courriel_reponse` (adresse de réponse des courriels), `notifications_equipe`
(liste de courriels en plus des membres avertis), `rabais_max_vendeur_pct` (0 à 100, défaut 10),
`membres_avertis` (identifiants de 0 à 5 membres actifs qui reçoivent les courriels de
l'équipe à l'adresse de leur compte), `bilan_membres` (0 à 5 membres avec
`compta.voir` ; vide : les comptables actifs) et `automatismes`
(`{"prete_auto","annulation_oubli","resume_matin","bilan_mensuel","interac_auto"}`,
booléens, tous `true` par défaut). Un membre désactivé ne reçoit plus rien, sans
qu'on touche au réglage.
Aucun réglage de taxes : pas d'objet `taxes` dans `Reglages`, et `reglages/enregistrer` ignore un champ `taxes` reçu.
Le `texte` du journal est rédigé au moment de la lecture à partir des
identifiants (jamais stocké avec des noms).

## 7. Courriels

| Type | Destinataire | Déclencheur | File |
|---|---|---|---|
| `confirmation` | client | commande créée (référence, récapitulatif, retrait, paiement, lien de suivi) | oui |
| `equipe_nouvelle` | équipe (1) | commande créée (boutons « Ouvrir », « Marquer prête », « Enregistrer le virement », « Appeler ») | oui |
| `prete` | client | commande ou partie marquée prête (avec `notifier`), ou prête toute seule à la réception des livres | oui |
| `annulee` | client | annulation (par l'équipe ou le client) | oui |
| `paiement` | client | encaissement enregistré avec `recu_courriel` (reçu) | oui |
| `recu_caisse` | client | vente ou retrait au comptoir avec `envoyer_recu` | oui |
| `message` | client | message de l'équipe | oui |
| `equipe_message` | équipe (1) | message d'un client, écrit dans son suivi ou en réponse à un courriel (un courriel au plus par commande et par heure, compteur remis à zéro quand l'équipe répond) | oui |
| `equipe_annulee` | équipe (1) | commande annulée par le client depuis son suivi | oui |
| `dernier_avis` | client | Cron : prête depuis `delai_retrait_jours`, rien de payé ni remis, deux jours au moins après le rappel ; donne la date limite | non (immédiat) |
| `equipe_resume` | équipe (1) | Cron : résumé du matin, vers 7 h, seulement s'il y a quelque chose à faire | non (immédiat) |
| `equipe_bilan` | `bilan_membres` ou comptables | Cron : le 1er du mois à partir de 7 h, bilan du mois passé avec trois fichiers CSV joints | non (immédiat) |
| `equipe_interac` | équipe (1) | avis Interac reçu dans la boîte et pas enregistré tout seul (bouton par commande possible, paiement prérempli) | oui |
| `equipe_courriel` | équipe (1) | courriel reçu dans la boîte qui n'est ni une réponse rangée ni un avis Interac (adresse de réponse : l'expéditeur) | oui |
| `rappel_retrait` | client | Cron : prête depuis plus de `delai_retrait_jours / 2` jours, une seule fois | oui |
| `alerte_dispo` | inscrit liste d'attente | livre redevenu réservable (lots de 50 par passage du Cron) | oui |
| `code_client` | client | demande de code | non (immédiat) |
| `code_gestion` | utilisateur | 2e étape de connexion | non (immédiat) |
| `avertissement_securite` | utilisateur | trop de codes faux | non (immédiat) |
| `invitation`, `reinitialisation` | utilisateur | équipe, mot de passe oublié | non (immédiat ; échec signalé à l'écran) |

Les courriels de la file sont rendus au moment de l'envoi (jeton de suivi
neuf, données à jour). Nouvel essai par le Cron : 1 h, 3 h, 12 h, puis
`abandonne` après 4 essais. Gabarit commun sobre (logo, couleurs du site,
version texte), adresse de réponse = `courriel_reponse`, expéditeur
`LIBRAIRIE_MAIL_FROM` / `LIBRAIRIE_MAIL_FROM_NAME`. Tous les textes
respectent les règles de ton du plan.

`alerte_dispo` : au moment de l'envoi, un jeton de désinscription neuf est
généré et son hachage remplace `jeton_hash` de l'alerte. Le lien et l'en-tête
`List-Unsubscribe` pointent vers `LIBRAIRIE_URL/librairie.html#alerte-retirer=<JETON>`
(adresse HTTPS d'une page, sans `List-Unsubscribe-Post`).

(1) Équipe : l'adresse de connexion des `membres_avertis` actifs, puis
`notifications_equipe`. Les boutons des courriels de l'équipe ouvrent la gestion sur
`#/commandes?commande=<id>&action=<preparer|encaisser|repondre>` (avec
`montant`, `mode`, `reference` pour `encaisser`) : l'action demandée s'affiche,
déjà remplie, et rien n'est fait sans confirmation. Les paramètres d'action sont
retirés de l'adresse une fois lus.

Chaque courriel d'une commande porte un `Message-ID` signé
(`<lib.c<id>.<hmac12>.<hasard>@domaine>`). Quand la boîte de réception est branchée,
l'adresse de réponse des courriels des commandes est cette boîte, et une réponse qui
cite cet identifiant est rangée dans le fil de la bonne commande. Tous les courriels
partent avec `Auto-Submitted: auto-generated`.

## 8. Écarts

(Une entrée par décision : date, route, écart, raison.)

- 2026-12-05, sur décision de l'église : aucune taxe sur la librairie. Plus de réglage ni de calcul de taxes (le format `taux_bp` et sa question de la TVQ disparaissent avec). `taxes` reste une liste vide et `taxes_cents` vaut toujours `0` ; total = sous-total - rabais. Pas de ligne de taxes dans les reçus, le suivi, la caisse, la comptabilité ni les exports (colonne taxes retirée des CSV).
- 2026-12-05. `CommandeGestion` reçoit `client.id` (lien vers la fiche client) et `remboursement_du_cents` (calcul fait par le serveur seulement ; `commandes/annuler` garde le `422` si le remboursement fourni diffère).
- 2026-12-05, socle, `public.php?r=commande` : les clés de `erreurs` (422) sont celles des champs sans le préfixe `client.` : `prenom`, `nom`, `courriel`, `telephone`, plus `lignes`, `retrait`, `paiement_prevu`, `note`, `cle_idempotence`. Raison : mêmes noms que les champs du formulaire (le panier accepte les deux formes).
- 2026-12-05, socle, `gestion.php?r=auth/connexion` : l'appareil de confiance échappe aussi au blocage par adresse (20 échecs en 24 h), pas seulement au blocage par IP. Raison : un tiers qui connaît l'adresse d'un vendeur ne doit pas pouvoir bloquer la caisse.
- 2026-12-05, socle, `lib_livres.limite_par_commande` : colonne facultative ; `NULL` veut dire que le réglage `limite_par_livre` s'applique. `LivreFiche.limite_par_commande` donne toujours la limite effective (entier). Raison : changer le réglage global sans repasser sur chaque livre.
- 2026-12-05, socle, `lib_commandes` : sans taxe, les colonnes `taxes_detail` et `taxes_incluses` du premier schéma sont retirées de `server/librairie-schema.sql` (le code ne les lit plus ; une base déjà créée peut les garder sans effet). `Commandes::remboursementDu($commande, $lignes)` est la seule fonction du calcul du remboursement dû, pour `remboursement_du_cents` comme pour le `422` de `commandes/annuler`.
- 2026-12-05. Précisions demandées par le front de la gestion :
  - `client` dans `messages` (`fils[].commande.client`) et dans `compta/paiements[]` : objet `{"id": entier ou null, "nom": texte}`, ou `null` pour une vente au comptoir sans client. `utilisateur` dans les listes : texte (nom), ou `null` pour le système.
  - Contre-écritures (`lib_paiements`, `lib_depenses`) : même `type` (et même `categorie` pour une dépense) que l'écriture annulée, `montant_cents` NÉGATIF, `annulation_de` = id de l'écriture annulée ; celle-ci est renvoyée avec `annule: true` (paiement) ou `annulee: true` (dépense). Les totaux sont des sommes algébriques : `encaissements_cents` = somme des lignes `encaissement` (contre-écritures comprises), `remboursements_cents` = somme des lignes `remboursement` (montants positifs pour un remboursement, négatifs pour son annulation).
  - Valeurs de `entite` du journal (filtre et réponse) : `commande`, `paiement`, `livre`, `auteur`, `categorie`, `fournisseur`, `stock`, `reception`, `client`, `alerte`, `caisse`, `depense`, `reglages`, `utilisateur`. Aucune autre.
  - `Mouvement` contient `livre` (`{"id","titre"}`).
  - Fournisseurs dans `referentiels` : `nb_receptions` et `nb_depenses` ; `fournisseurs/supprimer` répond `409` si l'un des deux est non nul.
  - Import CSV (`livres/import/apercu`) : UTF-8 (BOM accepté) ou Windows-1252, séparateur `;` ou `,` détecté sur la ligne d'en-tête, 500 lignes au plus. Colonnes reconnues par leur en-tête (casse et accents ignorés, ordre libre) : `titre` (obligatoire), `sous_titre`, `auteur` (nom ; auteur créé à la validation s'il n'existe pas, après normalisation comme l'importeur), `categorie` (nom existant, sinon erreur sur la ligne), `collection`, `tome`, `editeur`, `isbn` (10 ou 13 chiffres, clé vérifiée), `pages`, `langue`, `format`, `date_sortie` (AAAA-MM-JJ), `prix` (dollars, virgule ou point : `12,50`), `description`. Colonne inconnue : ignorée et signalée une fois. Chaque cellule passe par la même validation que `livres/enregistrer`. `donnees` renvoyées = valeurs normalisées (`prix_cents`, `auteur`, `categorie_id`...). `livres/import/valider` REVALIDE tout côté serveur (jamais de confiance dans ce que renvoie le navigateur), crée les livres en `brouillon`, stock 0, sans couverture, dans une seule transaction, avec une clé d'idempotence (`cle_idempotence`).
  - Retour de livres (P2) : le serveur calcule le remboursement proposé (prix payé de la ligne, rabais de la commande réparti au prorata) et refuse en `422` un montant supérieur ; un montant inférieur, ou nul, est accepté.
- 2026-12-05, site public, `public.php?r=alerte` : constaté en essai réel, un livre déjà réservable renvoie `409 {"code":"disponible","message":"Ce livre est disponible : vous pouvez le réserver dès maintenant."}`, réponse absente du tableau de la section 3. Le front l'affiche telle quelle sous le formulaire « Prévenez-moi ». À ajouter au tableau si le comportement est voulu.
- 2026-12-05, serveur de la gestion. Écarts et précisions de la gestion, tous additifs :
  - `commandes/paiement` : un encaissement plus grand que le reste à payer est refusé en `422` (`montant_cents`), pour éviter une faute de frappe (250 $ au lieu de 25 $). Le remboursement reste limité au net payé.
  - `caisse/vente` et `caisse/retrait` exigent une session ouverte quel que soit le mode (`409 caisse_fermee`) ; les paiements par carte, Interac, chèque ou autre faits à la caisse portent aussi `caisse_session_id` (le comptant attendu ne compte que le comptant). `caisse/vente` : la somme des `montant_cents` doit être égale au total (`422` si elle est plus petite ou plus grande ; la monnaie passe par `recu_cents`). Codes ajoutés : `409 caisse_ouverte` (ouvrir une caisse déjà ouverte), `403 rabais` (plafond du vendeur), `409 stock` avec `lignes` comme à la commande en ligne.
  - `SessionCaisse.ventes_cents` et `nb_ventes` : journal des ventes entre l'ouverture et la fermeture (ou maintenant), montants nets, retours déduits.
  - `commandes/preparer` : `409` avec `code: "attente"` quand des livres attendent du stock et que `partielle` est faux ; `code: "etat"` pour les autres refus.
  - `livres/import/apercu` renvoie aussi `avertissements` (colonnes ignorées). `livres/import/valider` : `cle_idempotence` facultative (le front actuel ne l'envoie pas), réponse `200 {"crees": n}`.
  - Champs ajoutés : `stock/ajuster` renvoie `commandes_completees` ; `stock.livres[]` contient `statut` ; dépense : `fournisseur_id`, `piece_nom` ; `compta/paiements[]` : `note`, `motif` ; `clients/detail.alertes[]` : `retiree_le` ; `equipe/inviter` : `avertissement` (texte ou `null`) quand le courriel d'invitation n'a pas pu partir (le compte est créé, « Renvoyer » le relance).
  - `serie` du tableau sans `compta.voir` : `ventes_cents` à `null`, `nb` gardé ; `meilleurs[].ventes_cents` à `null` sans `compta.voir`.
  - Journal : l'action `export` n'a pas d'entité (`entite` à `null`) ; les livres importés sont journalisés un par un (`livre.import`, entité `livre`).
- 2026-12-05, à la suite de la revue de sécurité du socle :
  - Alertes « Prévenez-moi » d'un visiteur non connecté : double confirmation. `POST alerte` répond toujours `{"ok":true,"confirmation":true}` (même réponse si l'adresse est déjà inscrite ou confirmée) et envoie le courriel `alerte_confirmation` (lien `LIBRAIRIE_URL/librairie.html#alerte-confirmer=<JETON>`, jeton haché, valable 7 jours, usage unique ; au plus 3 courriels de confirmation par adresse et par 24 h, et la limite par IP existante). L'alerte ne devient active qu'après `POST alerte/confirmer` `{"jeton"}` qui répond `{"ok":true,"livre":{"titre"}}` ou `404` (même message pour un jeton faux, expiré ou déjà utilisé). Une personne connectée à « Mes commandes » dont l'adresse est celle de l'alerte est inscrite tout de suite : `{"ok":true,"confirmation":false}`. Une alerte retirée par son titulaire ne se réactive que par une nouvelle confirmation. Les alertes non confirmées sont purgées après 7 jours.
  - Aucun texte saisi par le public n'apparaît dans un courriel envoyé à une adresse non confirmée : courriels d'alerte sans prénom (« Bonjour, »). Les prénoms et noms saisis par le public (commande, profil, alerte) : 1 à 60 caractères, lettres de toutes langues avec leurs accents, espaces, trait d'union, apostrophe droite et point seulement ; sinon `422` avec un message clair sur le champ.
  - Courriels de code (`code_client`, `code_gestion`) : le code n'est jamais dans le sujet, seulement dans le corps.
  - Durées de conservation (purges de `librairie-taches.php`) : contenu des courriels de la file (envoyés ou en échec définitif) vidé après 90 jours ; alertes envoyées ou retirées supprimées après 12 mois ; `ip_hmac` des commandes et du journal mis à `null` après 12 mois ; `lib_tentatives` après 30 jours ; `lib_idempotence` après 30 jours (déjà prévu). À décrire dans la page Confidentialité.
  - Couvertures : les marges unies (presque blanches ou d'une seule couleur) autour de l'image sont retirées automatiquement avant le redimensionnement ; le livre lui-même n'est jamais recadré.
- 2026-12-05, à la suite de la revue de sécurité du serveur de la gestion :
  - Isolation : chaque connexion de la librairie passe en `READ COMMITTED` (fixé avec le `sql_mode` à l'ouverture de la connexion), pour qu'aucune lecture faite avant un verrou ne fige une vue périmée. En plus, toute valeur de stock, de réserve, de coût moyen ou de quantité d'une ligne qui sert à écrire est relue `FOR UPDATE` dans la transaction (ou écrite en relatif). `stock/recalculer` verrouille d'abord `lib_livres` (`SELECT id FROM lib_livres ORDER BY id FOR UPDATE`).
  - Tableau de bord : les montants de dépenses et l'écart de caisse dans `activite` ne sont renvoyés qu'avec `compta.voir`.
  - Export `commandes` : courriel et téléphone des clients seulement avec `clients.gerer` (comme l'export `clients`) ; sinon le nom seul.
  - Exports : au-delà de 50 000 lignes, `422` avec un message qui demande de réduire la période (jamais de coupure silencieuse).
  - Équipe : un compte dont l'invitation n'est pas encore acceptée ne compte pas comme administrateur actif pour la règle du dernier administrateur.
  - Anonymisation d'un client : aussi les messages de l'équipe (texte remplacé par « Message retiré »), `reference` et `note` des paiements et de leurs contre-écritures, `motif_annulation`, les courriels en file, les alertes et leurs confirmations, `derniere_erreur`.
  - `livres/import/valider` exige `cle_idempotence` (`422` sinon).
- 2026-12-05, à la suite de la même revue du socle (tous les changements sont additifs, sauf le premier) :
  - `gestion.php?r=auth/connexion` : la réponse de l'étape « code » contient `csrf` ; `auth/code` et `auth/code/renvoyer` exigent `X-CSRF-Token` égal à ce jeton (`403 csrf` sinon). Raison : P13, la pré-session était le seul état sans jeton CSRF. Le front de la gestion doit appeler `definirJetonCsrf(reponse.csrf)` quand `etape` vaut `code` (constat C-005).
  - `auth/connexion` : 30 échecs par IP en 15 minutes, toutes adresses confondues, donnent `423` ; pour une adresse sans compte actif, `429` « Trop de connexions en même temps » si 3 vérifications de mot de passe sont déjà en cours depuis 1 seconde. L'appareil de confiance n'est concerné par aucune des deux. Raison : P2.
  - Limites (codes, connexions, commandes) comptées sous verrou : une rafale de requêtes simultanées ne dépasse jamais la limite (P1). Si le stockage des limites est hors service : `503 indisponible` avec `Retry-After: 120`, jamais de passage sans limite (P7). Clé par IP : une adresse IPv6 compte pour son préfixe /64 (P8).
  - Liens par jeton (`suivi`, `suivi/message`, `suivi/annuler`, `alerte/retirer`, `alerte/confirmer`, `auth/jeton`) : un lien valide passe toujours ; au-delà de 30 liens faux par heure depuis une IP, seuls les liens faux reçoivent `429` (constat C-002).
  - `cle_idempotence` (toutes les routes qui l'acceptent) : la clé est liée à la route ET à la personne (membre de l'équipe, ou public). Rejouée par une autre personne ou sur une autre route : `422` sur `cle_idempotence`, même message qu'un contenu différent, rien de l'opération d'origine. Raison : revue securite-gestion R2.
  - Base déjà installée : `server/librairie/mise-a-niveau.sql` (rejouable) ajoute `lib_alerte_confirmations`. Couvertures déjà enregistrées : `php api/_lib/cli/librairie-couvertures.php` (rejouable, `--essai` pour voir sans écrire).
- 2026-12-06, `GET messages` : `fils[].dernier.nom` (ajout) = nom du membre de l'équipe quand `auteur` vaut `equipe` (« La librairie » si le message n'a pas de membre), `null` quand le message vient du client (le front affiche alors `commande.client.nom`). Même règle que `messages[].nom` de `commandes/detail`, qui donnait déjà le nom de chaque membre.
- 2026-12-06, réglages publics et de la gestion (`ReglagesPublics`, `Reglages`, donc `catalogue`, `reglages`, `reglages/publics`) : l'objet `taxes` (`prix_taxes_incluses`, `lignes`) est retiré. Raison : aucune taxe sur la librairie (décision de l'église) ; l'objet affirmait des prix « taxes incluses » et aucun des deux fronts ne le lisait. Un champ `taxes` envoyé à `reglages/enregistrer` reste ignoré. Les commandes, le panier et le résumé de la comptabilité gardent `taxes: []` et `taxes_cents: 0`, comme le dit l'entrée du 2026-12-05.
- 2026-12-06, `GET messages` : `fils[].commande.client` reçoit `prenom` (ajout) = `client_prenom` de la commande, `null` s'il est vide (client anonymisé). `client` reste `null` pour une commande sans client. Raison : le front de la gestion s'adresse au client par son prénom.
- 2026-12-06, `GET /librairie/<slug>` : un livre inconnu ou non publié reçoit `librairie-introuvable.html` (phrase et lien vers le catalogue), `404.html` si cette page n'est pas construite ; statut `404`, mêmes en-têtes que la fiche, `X-Robots-Tag: noindex`.
- 2026-12-07, série et tome (ajouts) : `collection` et `tome` dans `caisse` (livres), `stock`, `commandes/detail` et le suivi client (`lignes`), `receptions/detail` (`lignes`), `tableau` (`meilleurs`, `stock_faible`, `a_paraitre`) et `compta/resume` (`par_livre`). Les exports `lignes` et `stock`, le journal d'activité et les courriels (reçus, commande prête, « Prévenez-moi ») écrivent « Titre (Série, tome N) ». Raison : plusieurs tomes d'une même série portent le même titre.
- 2026-12-07, courriel `annulee` : la phrase du remboursement dit le moyen (« par virement Interac », « en argent comptant », « sur votre carte », « par chèque »), lu dans le paramètre `rembourse_mode` mis en file par `commandes/annuler`.
- 2026-12-07, `livres/dupliquer` : la copie n'a pas d'ISBN (un code-barres désigne un seul livre). `livres/enregistrer` avertit (`avertissements`) si l'ISBN est déjà celui d'un autre livre, sans bloquer.
- 2026-12-08, courriels de l'équipe et tâches automatiques (tous les changements sont additifs, aucune modification de la base : les repères des tâches sont des lignes `etat.*` de `lib_reglages`, ignorées par `Reglages::tous()`) :
  - Membres avertis : voir `Reglages` (section 6.9) et la note (1) de la section 7. `notifications_equipe` reste pour les adresses sans compte.
  - Commande prête toute seule (`automatismes.prete_auto`) : à la création si tout est en stock (journal `commande.preparer` par `systeme`, détails `automatique: true` ; le courriel `confirmation` dit alors « reçue et prête »), et à l'attribution du stock (réception, annulation, inventaire) dès qu'une commande n'attend plus rien (courriel `prete`). Le client peut encore annuler lui-même une commande devenue prête toute seule, tant que rien n'est payé ni remis (`annulable` de `CommandeClient`) ; une commande préparée par l'équipe ne l'est plus.
  - Commandes oubliées (`automatismes.annulation_oubli`) : `dernier_avis` à la date du délai de retrait (jamais pour une commande payée, en partie remise ou sans courriel, ni le même jour que le rappel), puis annulation par `systeme` une semaine plus tard si le client n'a rien écrit depuis (motif « Commande non récupérée après le dernier avis », livres remis en vente, courriel `annulee` aimable). Les commandes sans courriel ou payées sont listées dans le résumé du matin, avec le numéro à appeler.
  - Boîte de réception (facultative) : avec `LIBRAIRIE_IMAP_PASSWORD` dans `evh_private/.env` (et au besoin `LIBRAIRIE_IMAP_USER`, par défaut `LIBRAIRIE_MAIL_FROM`, `LIBRAIRIE_IMAP_HOST` = `imap.hostinger.com`, `LIBRAIRIE_IMAP_PORT` = 993, `LIBRAIRIE_IMAP_SECURE` = `ssl`), la tâche automatique relève les 14 derniers jours (40 courriels au plus par passage) et range chaque courriel dans le dossier `Librairie-traites` : réponse d'un client (texte sans la citation, lignes coupées par la messagerie recousues, ajouté au fil, équipe prévenue), réponse d'un membre qui a `commandes.gerer` et dont le courriel porte une signature DKIM valide du domaine de son adresse (envoyée au client comme message de la librairie ; sans cette signature, seulement transmise à l'équipe), avis Interac, réponses automatiques ignorées, le reste transmis par `equipe_courriel`. Sans référence signée, un courriel d'un client est rangé par le numéro de commande écrit dans le sujet ou le texte, ou dans sa seule commande en cours. Un courriel n'est jamais rangé deux fois (empreinte du `Message-ID`). Client IMAP écrit sans l'extension `imap` (retirée de PHP 8.4).
  - Virements Interac (`automatismes.interac_auto`) : enregistrés tout seuls (journal par `systeme`, reçu `paiement` au client) seulement si l'avis vient de `interac.ca` avec une signature DKIM valide, que l'argent est déposé, qu'une seule commande correspond (numéro de commande, sinon numéro de téléphone du client dans le message du virement, sinon nom de l'expéditeur et montant exact du reste à payer) et que le montant ne dépasse pas le reste à payer. Un même numéro de référence Interac n'est jamais enregistré deux fois. Sinon : `equipe_interac` et journal `interac.a_confirmer`.
  - Tâche automatique `librairie-taches.php` : à lancer toutes les 5 minutes (relève de la boîte, file de courriels) ; les tâches de l'heure (rappels, derniers avis, annulations, livres attendus, purges) passent une fois par heure au plus ; résumé du matin et bilan du mois une fois chacun. Options : `--resume`, `--bilan` (ou `--bilan=AAAA-MM`), `--horaire`. Un verrou MariaDB (`GET_LOCK`) empêche deux passages en même temps.
  - Journal : nouvelles actions `commande.dernier_avis`, `interac.a_confirmer`, `bilan.envoyer` ; `commande.message` porte `par_courriel: true` quand le message est arrivé par courriel ; pour les actions de `systeme`, `utilisateur` vaut « Automatique ».
- 2026-12-19, livre sans prix (« Prix à confirmer ») : `lib_livres.prix_cents` et `lib_commande_lignes.prix_unitaire_cents` acceptent NULL (section 2026-12-19 de `mise-a-niveau.sql`, à passer avant le code).
  - Partout où un livre est renvoyé (`LivreCarte`, `LivreGestion`, `caisse`), `prix_cents` peut valoir `null`. Le livre reste visible et réservable. La fiche n'a pas d'`offers` dans ses données JSON-LD.
  - `panier`, `CommandeClient`, `CommandeResume` et `CommandeGestion` portent `prix_a_confirmer` (booléen). S'il est vrai, les lignes sans prix ont `prix_unitaire_cents` et `total_cents` à `null`, et `sous_total_cents`, `total_cents` et `reste_cents` ne comptent que les prix connus. Une commande n'est jamais « payée » tant qu'un prix manque.
  - `livres/enregistrer` avec un prix là où il n'y en avait pas : les commandes non annulées qui attendaient ce prix le reçoivent dans la même transaction (total, statut de paiement, journal `commande.prix`, pouls `commandes`). Retirer un prix ne change pas les commandes déjà chiffrées. `prix_barre_cents` sans `prix_cents` : `422`.
  - `commandes/remettre` et `caisse/retrait` : `409` de code `prix` si un livre à remettre n'a pas de prix. `caisse/vente` : `409` de code `stock` avec le message du livre, sauf si une personne qui a `catalogue.gerer` envoie `prix_unitaire_cents`.
  - Import CSV : une case `prix` vide crée le livre sans prix. Exports : case vide (stock) ou « à confirmer » (commandes).
