-- Librairie Vases d'Honneur Chicoutimi : tables de la boutique de livres.
-- À importer dans la même base que Eden (phpMyAdmin > Importer). Le fichier
-- peut être réimporté sans risque : chaque table n'est créée que si elle manque.
--
-- Règles (voir server/librairie/PLAN.md et API.md) :
--  - montants en cents (entiers), jamais de nombres à virgule ;
--  - dates et heures fournies par PHP (fuseau America/Toronto) : aucune valeur
--    par défaut calculée par le serveur SQL, souvent réglé en UTC ;
--  - valeurs énumérées en VARCHAR, validées par PHP ;
--  - rien ne se supprime en cascade : clés étrangères en ON DELETE RESTRICT.
--
-- Compatible MySQL 8 et MariaDB 10.4 ou plus (collation utf8mb4_unicode_ci).

-- ---------------------------------------------------------------- référentiels

CREATE TABLE IF NOT EXISTS lib_auteurs (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  nom         VARCHAR(120) NOT NULL,
  slug        VARCHAR(140) NOT NULL,
  bio         TEXT         NULL,
  cree_le     DATETIME     NOT NULL,
  modifie_le  DATETIME     NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_lib_auteurs_slug (slug)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS lib_categories (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  nom         VARCHAR(80)  NOT NULL,
  slug        VARCHAR(100) NOT NULL,
  description VARCHAR(500) NULL,
  ordre       SMALLINT     NOT NULL DEFAULT 0,
  cree_le     DATETIME     NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_lib_categories_slug (slug)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS lib_fournisseurs (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  nom         VARCHAR(120)  NOT NULL,
  contact     VARCHAR(120)  NULL,
  courriel    VARCHAR(254)  NULL,
  telephone   VARCHAR(20)   NULL,
  note        VARCHAR(1000) NULL,
  cree_le     DATETIME      NOT NULL,
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- équipe

CREATE TABLE IF NOT EXISTS lib_utilisateurs (
  id                      INT UNSIGNED NOT NULL AUTO_INCREMENT,
  courriel                VARCHAR(254) NOT NULL,
  nom                     VARCHAR(120) NOT NULL,
  role                    VARCHAR(20)  NOT NULL,
  -- NULL tant que l'invitation n'a pas été acceptée.
  mot_de_passe_hash       VARCHAR(255) NULL,
  actif                   TINYINT(1)   NOT NULL DEFAULT 1,
  cree_le                 DATETIME     NOT NULL,
  cree_par                INT UNSIGNED NULL,
  derniere_connexion_le   DATETIME     NULL,
  mot_de_passe_change_le  DATETIME     NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_lib_utilisateurs_courriel (courriel),
  KEY idx_lib_utilisateurs_role (role, actif),
  CONSTRAINT fk_lib_utilisateurs_cree_par FOREIGN KEY (cree_par) REFERENCES lib_utilisateurs (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- catalogue

CREATE TABLE IF NOT EXISTS lib_livres (
  id                   INT UNSIGNED      NOT NULL AUTO_INCREMENT,
  slug                 VARCHAR(190)      NOT NULL,
  titre                VARCHAR(200)      NOT NULL,
  sous_titre           VARCHAR(200)      NULL,
  auteur_id            INT UNSIGNED      NULL,
  categorie_id         INT UNSIGNED      NULL,
  collection           VARCHAR(120)      NULL,
  tome                 SMALLINT UNSIGNED NULL,
  editeur              VARCHAR(120)      NULL,
  isbn                 VARCHAR(17)       NULL,
  pages                SMALLINT UNSIGNED NULL,
  langue               VARCHAR(5)        NOT NULL DEFAULT 'fr',
  format               VARCHAR(60)       NULL,
  date_sortie          DATE              NULL,
  description          TEXT              NULL,
  -- NULL : prix pas encore fixé (« Prix à confirmer » sur le site).
  prix_cents           INT UNSIGNED      NULL,
  prix_barre_cents     INT UNSIGNED      NULL,
  cout_moyen_cents     INT UNSIGNED      NOT NULL DEFAULT 0,
  stock_physique       INT               NOT NULL DEFAULT 0,
  -- Somme des quantités allouées des commandes non annulées (PLAN 5.2).
  stock_reserve        INT               NOT NULL DEFAULT 0,
  seuil_alerte         SMALLINT UNSIGNED NOT NULL DEFAULT 3,
  suivi_stock          TINYINT(1)        NOT NULL DEFAULT 1,
  precommande_ouverte  TINYINT(1)        NOT NULL DEFAULT 1,
  -- NULL : la limite générale des réglages (limite_par_livre) s'applique.
  limite_par_commande  SMALLINT UNSIGNED NULL,
  statut               VARCHAR(20)       NOT NULL DEFAULT 'brouillon',
  vedette              TINYINT(1)        NOT NULL DEFAULT 0,
  -- Base du nom des fichiers publiés, par exemple « 12-a1b2c3d4 ».
  couverture           VARCHAR(40)       NULL,
  couverture_couleur   CHAR(7)           NULL,
  couverture_ratio     DECIMAL(5,3)      NULL,
  version              INT UNSIGNED      NOT NULL DEFAULT 1,
  cree_le              DATETIME          NOT NULL,
  modifie_le           DATETIME          NOT NULL,
  publie_le            DATETIME          NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_lib_livres_slug (slug),
  KEY idx_lib_livres_statut (statut, vedette),
  KEY idx_lib_livres_auteur (auteur_id),
  KEY idx_lib_livres_categorie (categorie_id),
  KEY idx_lib_livres_collection (collection),
  KEY idx_lib_livres_isbn (isbn),
  KEY idx_lib_livres_titre (titre),
  CONSTRAINT fk_lib_livres_auteur FOREIGN KEY (auteur_id) REFERENCES lib_auteurs (id) ON DELETE RESTRICT,
  CONSTRAINT fk_lib_livres_categorie FOREIGN KEY (categorie_id) REFERENCES lib_categories (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- clients

CREATE TABLE IF NOT EXISTS lib_clients (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  -- Courriel normalisé : minuscules, sans espace.
  courriel      VARCHAR(254) NOT NULL,
  prenom        VARCHAR(80)  NULL,
  nom           VARCHAR(80)  NULL,
  telephone     VARCHAR(20)  NULL,
  note_interne  TEXT         NULL,
  anonymise_le  DATETIME     NULL,
  cree_le       DATETIME     NOT NULL,
  modifie_le    DATETIME     NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_lib_clients_courriel (courriel),
  KEY idx_lib_clients_nom (nom, prenom)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- caisse

CREATE TABLE IF NOT EXISTS lib_caisse_sessions (
  id                      INT UNSIGNED  NOT NULL AUTO_INCREMENT,
  ouverte_par             INT UNSIGNED  NOT NULL,
  ouverte_le              DATETIME      NOT NULL,
  fond_initial_cents      INT           NOT NULL DEFAULT 0,
  fermee_par              INT UNSIGNED  NULL,
  fermee_le               DATETIME      NULL,
  comptant_attendu_cents  INT           NULL,
  comptant_compte_cents   INT           NULL,
  ecart_cents             INT           NULL,
  note                    VARCHAR(500)  NULL,
  PRIMARY KEY (id),
  KEY idx_lib_caisse_ouverte (fermee_le),
  KEY idx_lib_caisse_ouverte_le (ouverte_le),
  CONSTRAINT fk_lib_caisse_ouverte_par FOREIGN KEY (ouverte_par) REFERENCES lib_utilisateurs (id) ON DELETE RESTRICT,
  CONSTRAINT fk_lib_caisse_fermee_par FOREIGN KEY (fermee_par) REFERENCES lib_utilisateurs (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- commandes

CREATE TABLE IF NOT EXISTS lib_commandes (
  id                 INT UNSIGNED NOT NULL AUTO_INCREMENT,
  reference          VARCHAR(20)  NOT NULL,
  client_id          INT UNSIGNED NULL,
  -- Instantanés des coordonnées au moment de la commande.
  client_prenom      VARCHAR(80)  NULL,
  client_nom         VARCHAR(80)  NULL,
  client_courriel    VARCHAR(254) NULL,
  client_telephone   VARCHAR(20)  NULL,
  canal              VARCHAR(20)  NOT NULL,
  statut             VARCHAR(20)  NOT NULL,
  statut_paiement    VARCHAR(20)  NOT NULL DEFAULT 'non_payee',
  marquee_prete      TINYINT(1)   NOT NULL DEFAULT 0,
  partie_prete       TINYINT(1)   NOT NULL DEFAULT 0,
  retrait_cle        VARCHAR(40)  NULL,
  retrait_libelle    VARCHAR(150) NULL,
  retrait_details    VARCHAR(300) NULL,
  paiement_prevu     VARCHAR(20)  NULL,
  sous_total_cents   INT          NOT NULL DEFAULT 0,
  rabais_cents       INT          NOT NULL DEFAULT 0,
  -- Aucune taxe sur la librairie : colonne gardée pour le contrat, toujours 0.
  taxes_cents        INT          NOT NULL DEFAULT 0,
  total_cents        INT          NOT NULL DEFAULT 0,
  -- Net payé : encaissements moins remboursements.
  paye_cents         INT          NOT NULL DEFAULT 0,
  note_client        VARCHAR(500) NULL,
  note_interne       TEXT         NULL,
  ip_hmac            CHAR(64)     NULL,
  cree_par           INT UNSIGNED NULL,
  version            INT UNSIGNED NOT NULL DEFAULT 1,
  vue_le             DATETIME     NULL,
  cree_le            DATETIME     NOT NULL,
  -- Première fois où une quantité a dû attendre du stock.
  en_attente_le      DATETIME     NULL,
  prete_le           DATETIME     NULL,
  remise_le          DATETIME     NULL,
  annulee_le         DATETIME     NULL,
  motif_annulation   VARCHAR(500) NULL,
  rappel_retrait_le  DATETIME     NULL,
  -- Dernier courriel « nouveau message » envoyé à l'équipe pour cette commande.
  equipe_message_le  DATETIME     NULL,
  modifie_le         DATETIME     NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_lib_commandes_reference (reference),
  KEY idx_lib_commandes_client (client_id, cree_le),
  KEY idx_lib_commandes_statut (statut, cree_le),
  KEY idx_lib_commandes_paiement (statut_paiement),
  KEY idx_lib_commandes_canal (canal),
  KEY idx_lib_commandes_cree_le (cree_le),
  KEY idx_lib_commandes_vue (vue_le),
  KEY idx_lib_commandes_courriel (client_courriel),
  CONSTRAINT fk_lib_commandes_client FOREIGN KEY (client_id) REFERENCES lib_clients (id) ON DELETE RESTRICT,
  CONSTRAINT fk_lib_commandes_cree_par FOREIGN KEY (cree_par) REFERENCES lib_utilisateurs (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- quantite = quantite_remise + quantite_annulee + quantite_allouee + en attente (calculée).
CREATE TABLE IF NOT EXISTS lib_commande_lignes (
  id                    INT UNSIGNED      NOT NULL AUTO_INCREMENT,
  commande_id           INT UNSIGNED      NOT NULL,
  livre_id              INT UNSIGNED      NOT NULL,
  titre                 VARCHAR(200)      NOT NULL,
  auteur                VARCHAR(120)      NULL,
  -- NULL : livre réservé avant que son prix soit fixé ; rempli quand
  -- l'équipe met le prix dans la fiche du livre.
  prix_unitaire_cents   INT               NULL,
  quantite              SMALLINT UNSIGNED NOT NULL,
  quantite_allouee      SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  quantite_remise       SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  quantite_annulee      SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  -- 1 : livre sans suivi du stock au moment de la commande (PLAN 5.1) ;
  -- sa quantité allouée ne réserve aucun exemplaire.
  sans_stock            TINYINT(1)        NOT NULL DEFAULT 0,
  -- Coût moyen pondéré figé au moment de la remise.
  cout_unitaire_cents   INT               NULL,
  PRIMARY KEY (id),
  KEY idx_lib_lignes_commande (commande_id),
  KEY idx_lib_lignes_livre (livre_id),
  CONSTRAINT fk_lib_lignes_commande FOREIGN KEY (commande_id) REFERENCES lib_commandes (id) ON DELETE RESTRICT,
  CONSTRAINT fk_lib_lignes_livre FOREIGN KEY (livre_id) REFERENCES lib_livres (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Jetons de suivi : seul le hachage SHA-256 est gardé.
CREATE TABLE IF NOT EXISTS lib_commande_jetons (
  id           INT UNSIGNED NOT NULL AUTO_INCREMENT,
  commande_id  INT UNSIGNED NOT NULL,
  jeton_hash   CHAR(64)     NOT NULL,
  cree_le      DATETIME     NOT NULL,
  expire_le    DATETIME     NOT NULL,
  revoque_le   DATETIME     NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_lib_jetons_suivi_hash (jeton_hash),
  KEY idx_lib_jetons_suivi_commande (commande_id),
  KEY idx_lib_jetons_suivi_expire (expire_le),
  CONSTRAINT fk_lib_jetons_suivi_commande FOREIGN KEY (commande_id) REFERENCES lib_commandes (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS lib_messages (
  id              INT UNSIGNED NOT NULL AUTO_INCREMENT,
  commande_id     INT UNSIGNED NOT NULL,
  auteur          VARCHAR(10)  NOT NULL,
  utilisateur_id  INT UNSIGNED NULL,
  texte           TEXT         NOT NULL,
  cree_le         DATETIME     NOT NULL,
  lu_le           DATETIME     NULL,
  PRIMARY KEY (id),
  KEY idx_lib_messages_commande (commande_id, cree_le),
  KEY idx_lib_messages_non_lus (auteur, lu_le),
  CONSTRAINT fk_lib_messages_commande FOREIGN KEY (commande_id) REFERENCES lib_commandes (id) ON DELETE RESTRICT,
  CONSTRAINT fk_lib_messages_utilisateur FOREIGN KEY (utilisateur_id) REFERENCES lib_utilisateurs (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- comptabilité

-- Journal des ventes : une écriture par quantité remise (positive) ou retournée (négative).
CREATE TABLE IF NOT EXISTS lib_ventes (
  id                 INT UNSIGNED NOT NULL AUTO_INCREMENT,
  jour               DATE         NOT NULL,
  cree_le            DATETIME     NOT NULL,
  commande_id        INT UNSIGNED NOT NULL,
  ligne_id           INT UNSIGNED NOT NULL,
  livre_id           INT UNSIGNED NOT NULL,
  type               VARCHAR(10)  NOT NULL,
  quantite           INT          NOT NULL,
  montant_net_cents  INT          NOT NULL,
  taxes_cents        INT          NOT NULL DEFAULT 0,
  cout_cents         INT          NOT NULL DEFAULT 0,
  utilisateur_id     INT UNSIGNED NULL,
  PRIMARY KEY (id),
  KEY idx_lib_ventes_jour (jour),
  KEY idx_lib_ventes_livre (livre_id, jour),
  KEY idx_lib_ventes_commande (commande_id),
  CONSTRAINT fk_lib_ventes_commande FOREIGN KEY (commande_id) REFERENCES lib_commandes (id) ON DELETE RESTRICT,
  CONSTRAINT fk_lib_ventes_ligne FOREIGN KEY (ligne_id) REFERENCES lib_commande_lignes (id) ON DELETE RESTRICT,
  CONSTRAINT fk_lib_ventes_livre FOREIGN KEY (livre_id) REFERENCES lib_livres (id) ON DELETE RESTRICT,
  CONSTRAINT fk_lib_ventes_utilisateur FOREIGN KEY (utilisateur_id) REFERENCES lib_utilisateurs (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Encaissements et remboursements. Une correction est une contre-écriture
-- (même type, montant négatif, annulation_de = le paiement corrigé) :
-- aucune ligne n'est modifiée ni supprimée.
CREATE TABLE IF NOT EXISTS lib_paiements (
  id                 INT UNSIGNED NOT NULL AUTO_INCREMENT,
  commande_id        INT UNSIGNED NOT NULL,
  type               VARCHAR(20)  NOT NULL,
  mode               VARCHAR(20)  NOT NULL,
  montant_cents      INT          NOT NULL,
  reference          VARCHAR(80)  NULL,
  note               VARCHAR(500) NULL,
  recu_le            DATE         NOT NULL,
  caisse_session_id  INT UNSIGNED NULL,
  annulation_de      INT UNSIGNED NULL,
  motif              VARCHAR(500) NULL,
  utilisateur_id     INT UNSIGNED NULL,
  cree_le            DATETIME     NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_lib_paiements_annulation (annulation_de),
  KEY idx_lib_paiements_commande (commande_id),
  KEY idx_lib_paiements_recu (recu_le),
  KEY idx_lib_paiements_caisse (caisse_session_id),
  CONSTRAINT fk_lib_paiements_commande FOREIGN KEY (commande_id) REFERENCES lib_commandes (id) ON DELETE RESTRICT,
  CONSTRAINT fk_lib_paiements_caisse FOREIGN KEY (caisse_session_id) REFERENCES lib_caisse_sessions (id) ON DELETE RESTRICT,
  CONSTRAINT fk_lib_paiements_annulation FOREIGN KEY (annulation_de) REFERENCES lib_paiements (id) ON DELETE RESTRICT,
  CONSTRAINT fk_lib_paiements_utilisateur FOREIGN KEY (utilisateur_id) REFERENCES lib_utilisateurs (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS lib_depenses (
  id              INT UNSIGNED NOT NULL AUTO_INCREMENT,
  date_depense    DATE         NOT NULL,
  categorie       VARCHAR(20)  NOT NULL,
  libelle         VARCHAR(200) NOT NULL,
  fournisseur_id  INT UNSIGNED NULL,
  montant_cents   INT          NOT NULL,
  mode            VARCHAR(20)  NULL,
  reference       VARCHAR(80)  NULL,
  -- Nom aléatoire du fichier dans evh_private/librairie/pieces/.
  piece           VARCHAR(80)  NULL,
  piece_nom       VARCHAR(200) NULL,
  reception_id    INT UNSIGNED NULL,
  annulation_de   INT UNSIGNED NULL,
  motif           VARCHAR(500) NULL,
  utilisateur_id  INT UNSIGNED NULL,
  cree_le         DATETIME     NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_lib_depenses_annulation (annulation_de),
  KEY idx_lib_depenses_date (date_depense),
  KEY idx_lib_depenses_categorie (categorie),
  KEY idx_lib_depenses_reception (reception_id),
  CONSTRAINT fk_lib_depenses_fournisseur FOREIGN KEY (fournisseur_id) REFERENCES lib_fournisseurs (id) ON DELETE RESTRICT,
  CONSTRAINT fk_lib_depenses_annulation FOREIGN KEY (annulation_de) REFERENCES lib_depenses (id) ON DELETE RESTRICT,
  CONSTRAINT fk_lib_depenses_utilisateur FOREIGN KEY (utilisateur_id) REFERENCES lib_utilisateurs (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- stock

CREATE TABLE IF NOT EXISTS lib_receptions (
  id                 INT UNSIGNED NOT NULL AUTO_INCREMENT,
  fournisseur_id     INT UNSIGNED NULL,
  date_reception     DATE         NOT NULL,
  reference_facture  VARCHAR(80)  NULL,
  note               VARCHAR(500) NULL,
  total_cents        INT          NOT NULL DEFAULT 0,
  depense_id         INT UNSIGNED NULL,
  utilisateur_id     INT UNSIGNED NULL,
  cree_le            DATETIME     NOT NULL,
  PRIMARY KEY (id),
  KEY idx_lib_receptions_date (date_reception),
  CONSTRAINT fk_lib_receptions_fournisseur FOREIGN KEY (fournisseur_id) REFERENCES lib_fournisseurs (id) ON DELETE RESTRICT,
  CONSTRAINT fk_lib_receptions_depense FOREIGN KEY (depense_id) REFERENCES lib_depenses (id) ON DELETE RESTRICT,
  CONSTRAINT fk_lib_receptions_utilisateur FOREIGN KEY (utilisateur_id) REFERENCES lib_utilisateurs (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS lib_reception_lignes (
  id                   INT UNSIGNED NOT NULL AUTO_INCREMENT,
  reception_id         INT UNSIGNED NOT NULL,
  livre_id             INT UNSIGNED NOT NULL,
  quantite             INT UNSIGNED NOT NULL,
  cout_unitaire_cents  INT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  KEY idx_lib_reception_lignes_reception (reception_id),
  KEY idx_lib_reception_lignes_livre (livre_id),
  CONSTRAINT fk_lib_reception_lignes_reception FOREIGN KEY (reception_id) REFERENCES lib_receptions (id) ON DELETE RESTRICT,
  CONSTRAINT fk_lib_reception_lignes_livre FOREIGN KEY (livre_id) REFERENCES lib_livres (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS lib_mouvements_stock (
  id                   INT UNSIGNED NOT NULL AUTO_INCREMENT,
  livre_id             INT UNSIGNED NOT NULL,
  type                 VARCHAR(20)  NOT NULL,
  quantite             INT          NOT NULL,
  stock_apres          INT          NOT NULL,
  cout_unitaire_cents  INT          NULL,
  commande_id          INT UNSIGNED NULL,
  reception_id         INT UNSIGNED NULL,
  note                 VARCHAR(500) NULL,
  utilisateur_id       INT UNSIGNED NULL,
  cree_le              DATETIME     NOT NULL,
  PRIMARY KEY (id),
  KEY idx_lib_mouvements_livre (livre_id, cree_le),
  KEY idx_lib_mouvements_type (type, cree_le),
  KEY idx_lib_mouvements_cree_le (cree_le),
  CONSTRAINT fk_lib_mouvements_livre FOREIGN KEY (livre_id) REFERENCES lib_livres (id) ON DELETE RESTRICT,
  CONSTRAINT fk_lib_mouvements_commande FOREIGN KEY (commande_id) REFERENCES lib_commandes (id) ON DELETE RESTRICT,
  CONSTRAINT fk_lib_mouvements_reception FOREIGN KEY (reception_id) REFERENCES lib_receptions (id) ON DELETE RESTRICT,
  CONSTRAINT fk_lib_mouvements_utilisateur FOREIGN KEY (utilisateur_id) REFERENCES lib_utilisateurs (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- listes d'attente

CREATE TABLE IF NOT EXISTS lib_alertes (
  id           INT UNSIGNED NOT NULL AUTO_INCREMENT,
  livre_id     INT UNSIGNED NOT NULL,
  client_id    INT UNSIGNED NULL,
  courriel     VARCHAR(254) NOT NULL,
  prenom       VARCHAR(80)  NULL,
  -- Remplacé par un jeton neuf à chaque courriel envoyé (désinscription).
  jeton_hash   CHAR(64)     NOT NULL,
  cree_le      DATETIME     NOT NULL,
  notifiee_le  DATETIME     NULL,
  retiree_le   DATETIME     NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_lib_alertes_jeton (jeton_hash),
  UNIQUE KEY uq_lib_alertes_livre_courriel (livre_id, courriel),
  KEY idx_lib_alertes_attente (livre_id, notifiee_le, retiree_le),
  KEY idx_lib_alertes_client (client_id),
  KEY idx_lib_alertes_courriel (courriel),
  CONSTRAINT fk_lib_alertes_livre FOREIGN KEY (livre_id) REFERENCES lib_livres (id) ON DELETE RESTRICT,
  CONSTRAINT fk_lib_alertes_client FOREIGN KEY (client_id) REFERENCES lib_clients (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Demandes « Prévenez-moi » d'un visiteur non connecté, en attente de la
-- confirmation par le lien du courriel (jeton haché, 7 jours, usage unique).
-- L'alerte n'est créée dans lib_alertes qu'à la confirmation. Purgées par le
-- Cron après 7 jours.
CREATE TABLE IF NOT EXISTS lib_alerte_confirmations (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  livre_id    INT UNSIGNED NOT NULL,
  courriel    VARCHAR(254) NOT NULL,
  prenom      VARCHAR(80)  NULL,
  jeton_hash  CHAR(64)     NOT NULL,
  cree_le     DATETIME     NOT NULL,
  expire_le   DATETIME     NOT NULL,
  utilise_le  DATETIME     NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_lib_alerte_confirmations_jeton (jeton_hash),
  KEY idx_lib_alerte_confirmations_courriel (courriel),
  KEY idx_lib_alerte_confirmations_cree_le (cree_le),
  CONSTRAINT fk_lib_alerte_confirmations_livre FOREIGN KEY (livre_id) REFERENCES lib_livres (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- sécurité

CREATE TABLE IF NOT EXISTS lib_idempotence (
  id              INT UNSIGNED NOT NULL AUTO_INCREMENT,
  cle             CHAR(36)     NOT NULL,
  route           VARCHAR(60)  NOT NULL,
  empreinte       CHAR(64)     NOT NULL,
  entite          VARCHAR(30)  NULL,
  entite_id       INT UNSIGNED NULL,
  utilisateur_id  INT UNSIGNED NULL,
  cree_le         DATETIME     NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_lib_idempotence_cle (cle),
  KEY idx_lib_idempotence_cree_le (cree_le)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Sessions de la gestion, pré-sessions (entre mot de passe et code) et
-- sessions de « Mes commandes ». Seul le hachage du jeton est gardé.
CREATE TABLE IF NOT EXISTS lib_sessions (
  id                INT UNSIGNED NOT NULL AUTO_INCREMENT,
  type              VARCHAR(10)  NOT NULL,
  utilisateur_id    INT UNSIGNED NULL,
  client_id         INT UNSIGNED NULL,
  jeton_hash        CHAR(64)     NOT NULL,
  csrf              CHAR(64)     NOT NULL,
  cree_le           DATETIME     NOT NULL,
  vu_le             DATETIME     NOT NULL,
  expire_le         DATETIME     NOT NULL,
  expire_absolu_le  DATETIME     NULL,
  ip_hmac           CHAR(64)     NULL,
  appareil          VARCHAR(100) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_lib_sessions_jeton (jeton_hash),
  KEY idx_lib_sessions_utilisateur (utilisateur_id, type),
  KEY idx_lib_sessions_client (client_id),
  KEY idx_lib_sessions_expire (expire_le),
  CONSTRAINT fk_lib_sessions_utilisateur FOREIGN KEY (utilisateur_id) REFERENCES lib_utilisateurs (id) ON DELETE RESTRICT,
  CONSTRAINT fk_lib_sessions_client FOREIGN KEY (client_id) REFERENCES lib_clients (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Appareils de confiance de la gestion (« se souvenir de cet appareil »).
CREATE TABLE IF NOT EXISTS lib_appareils (
  id              INT UNSIGNED NOT NULL AUTO_INCREMENT,
  utilisateur_id  INT UNSIGNED NOT NULL,
  jeton_hash      CHAR(64)     NOT NULL,
  appareil        VARCHAR(100) NULL,
  cree_le         DATETIME     NOT NULL,
  expire_le       DATETIME     NOT NULL,
  revoque_le      DATETIME     NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_lib_appareils_jeton (jeton_hash),
  KEY idx_lib_appareils_utilisateur (utilisateur_id),
  CONSTRAINT fk_lib_appareils_utilisateur FOREIGN KEY (utilisateur_id) REFERENCES lib_utilisateurs (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Codes à 6 chiffres (« Mes commandes » et 2e étape de la gestion), hachés.
CREATE TABLE IF NOT EXISTS lib_codes (
  id          INT UNSIGNED     NOT NULL AUTO_INCREMENT,
  type        VARCHAR(10)      NOT NULL,
  cible       VARCHAR(254)     NOT NULL,
  session_id  INT UNSIGNED     NULL,
  code_hash   CHAR(64)         NOT NULL,
  essais      TINYINT UNSIGNED NOT NULL DEFAULT 0,
  cree_le     DATETIME         NOT NULL,
  expire_le   DATETIME         NOT NULL,
  utilise_le  DATETIME         NULL,
  PRIMARY KEY (id),
  KEY idx_lib_codes_cible (type, cible, cree_le),
  KEY idx_lib_codes_session (session_id),
  KEY idx_lib_codes_expire (expire_le)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Invitations et réinitialisations de mot de passe de l'équipe.
CREATE TABLE IF NOT EXISTS lib_jetons (
  id              INT UNSIGNED NOT NULL AUTO_INCREMENT,
  utilisateur_id  INT UNSIGNED NOT NULL,
  type            VARCHAR(20)  NOT NULL,
  jeton_hash      CHAR(64)     NOT NULL,
  cree_le         DATETIME     NOT NULL,
  expire_le       DATETIME     NOT NULL,
  utilise_le      DATETIME     NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_lib_jetons_hash (jeton_hash),
  KEY idx_lib_jetons_utilisateur (utilisateur_id, type),
  KEY idx_lib_jetons_expire (expire_le),
  CONSTRAINT fk_lib_jetons_utilisateur FOREIGN KEY (utilisateur_id) REFERENCES lib_utilisateurs (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Échecs de connexion, codes faux, demandes de code : clé = HMAC (jamais en clair).
CREATE TABLE IF NOT EXISTS lib_tentatives (
  id        INT UNSIGNED NOT NULL AUTO_INCREMENT,
  type      VARCHAR(30)  NOT NULL,
  cle_hmac  CHAR(64)     NOT NULL,
  cree_le   DATETIME     NOT NULL,
  PRIMARY KEY (id),
  KEY idx_lib_tentatives_cle (type, cle_hmac, cree_le),
  KEY idx_lib_tentatives_cree_le (cree_le)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- courriels, journal, réglages

-- File des courriels : jamais de corps rendu ni de jeton ; le courriel est
-- rendu au moment de l'envoi, avec des données à jour.
CREATE TABLE IF NOT EXISTS lib_courriels (
  id                 INT UNSIGNED     NOT NULL AUTO_INCREMENT,
  type               VARCHAR(30)      NOT NULL,
  destinataire       VARCHAR(254)     NOT NULL,
  commande_id        INT UNSIGNED     NULL,
  alerte_id          INT UNSIGNED     NULL,
  utilisateur_id     INT UNSIGNED     NULL,
  parametres         TEXT             NULL,
  statut             VARCHAR(12)      NOT NULL DEFAULT 'en_attente',
  tentatives         TINYINT UNSIGNED NOT NULL DEFAULT 0,
  derniere_erreur    VARCHAR(255)     NULL,
  cree_le            DATETIME         NOT NULL,
  prochain_essai_le  DATETIME         NULL,
  -- Posé pendant un envoi pour qu'un même courriel ne parte jamais deux fois.
  verrou_le          DATETIME         NULL,
  envoye_le          DATETIME         NULL,
  PRIMARY KEY (id),
  KEY idx_lib_courriels_statut (statut, prochain_essai_le),
  KEY idx_lib_courriels_commande (commande_id),
  KEY idx_lib_courriels_type (type, cree_le),
  CONSTRAINT fk_lib_courriels_commande FOREIGN KEY (commande_id) REFERENCES lib_commandes (id) ON DELETE RESTRICT,
  CONSTRAINT fk_lib_courriels_alerte FOREIGN KEY (alerte_id) REFERENCES lib_alertes (id) ON DELETE RESTRICT,
  CONSTRAINT fk_lib_courriels_utilisateur FOREIGN KEY (utilisateur_id) REFERENCES lib_utilisateurs (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Journal d'activité : identifiants et valeurs, jamais de nom ni de courriel.
CREATE TABLE IF NOT EXISTS lib_journal (
  id              INT UNSIGNED NOT NULL AUTO_INCREMENT,
  acteur          VARCHAR(10)  NOT NULL,
  utilisateur_id  INT UNSIGNED NULL,
  action          VARCHAR(60)  NOT NULL,
  entite          VARCHAR(30)  NULL,
  entite_id       INT UNSIGNED NULL,
  details         TEXT         NULL,
  ip_hmac         CHAR(64)     NULL,
  cree_le         DATETIME     NOT NULL,
  PRIMARY KEY (id),
  KEY idx_lib_journal_cree_le (cree_le),
  KEY idx_lib_journal_entite (entite, entite_id),
  KEY idx_lib_journal_utilisateur (utilisateur_id, cree_le),
  CONSTRAINT fk_lib_journal_utilisateur FOREIGN KEY (utilisateur_id) REFERENCES lib_utilisateurs (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Réglages modifiés dans la gestion (les valeurs par défaut sont dans le code).
CREATE TABLE IF NOT EXISTS lib_reglages (
  cle          VARCHAR(60)  NOT NULL,
  valeur       TEXT         NOT NULL,
  modifie_le   DATETIME     NOT NULL,
  modifie_par  INT UNSIGNED NULL,
  PRIMARY KEY (cle),
  CONSTRAINT fk_lib_reglages_utilisateur FOREIGN KEY (modifie_par) REFERENCES lib_utilisateurs (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Compteurs verrouillés (numéros de commande par année).
CREATE TABLE IF NOT EXISTS lib_compteurs (
  cle     VARCHAR(40)  NOT NULL,
  valeur  INT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (cle)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
