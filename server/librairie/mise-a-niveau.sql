-- Librairie : mise à niveau d'une base déjà créée avec une version plus
-- ancienne de server/librairie-schema.sql. Rejouable sans risque : chaque
-- instruction ne fait rien si le changement est déjà là. Aucune donnée n'est
-- supprimée ni vidée.
--
-- Production : phpMyAdmin > la base > Importer > ce fichier (après le
-- déploiement du code qui en a besoin, ou juste avant).
-- Développement : mysql -uroot evh_librairie_dev < server/librairie/mise-a-niveau.sql
--
-- Une section par lot de changements, datée, dans l'ordre.

-- ---------------------------------------------------------------- 2026-12-05

-- Alertes « Prévenez-moi » à double confirmation (API.md section 8,
-- 2026-12-05) : demandes en attente de confirmation.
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

-- ---------------------------------------------------------------- 2026-12-19

-- Livre sans prix (« Prix à confirmer ») : le prix devient facultatif, sur le
-- livre et sur les lignes des commandes prises avant qu'il soit fixé. À passer
-- AVANT le code qui en a besoin ; l'ancien code continue de fonctionner.
ALTER TABLE lib_livres MODIFY prix_cents INT UNSIGNED NULL;
ALTER TABLE lib_commande_lignes MODIFY prix_unitaire_cents INT NULL;
