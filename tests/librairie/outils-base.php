<?php
declare(strict_types=1);

/*
 * Outils partagés par donnees-dev.php et api-socle.test.php :
 * remise à zéro des tables lib_* et des dossiers privés de la librairie.
 * Jamais en production (les deux scripts vérifient APP_ENV et la base).
 */

/** Supprime toutes les tables lib_* puis les recrée depuis server/librairie-schema.sql. */
function recreerTablesLibrairie(PDO $pdo): void
{
    $pdo->exec('SET FOREIGN_KEY_CHECKS = 0');
    foreach ($pdo->query("SHOW TABLES LIKE 'lib\\_%'")->fetchAll(PDO::FETCH_COLUMN) as $table) {
        $pdo->exec('DROP TABLE `' . $table . '`');
    }
    $pdo->exec('SET FOREIGN_KEY_CHECKS = 1');
    // Commentaires retirés avant le découpage (certains contiennent « ; »).
    $schema = (string) preg_replace('/^\s*--.*$/m', '', (string) file_get_contents(__DIR__ . '/../../server/librairie-schema.sql'));
    foreach (preg_split('/;\s*\n/', $schema) ?: [] as $instruction) {
        if (preg_match('/CREATE\s+TABLE/i', $instruction)) {
            $pdo->exec($instruction);
        }
    }
}

/** Vide un dossier (fichiers et sous-dossiers) sans le supprimer. */
function viderDossier(string $dossier): void
{
    if (!is_dir($dossier)) {
        return;
    }
    foreach (new RecursiveIteratorIterator(new RecursiveDirectoryIterator($dossier, FilesystemIterator::SKIP_DOTS), RecursiveIteratorIterator::CHILD_FIRST) as $f) {
        $f->isDir() ? rmdir($f->getPathname()) : unlink($f->getPathname());
    }
}

/** Remet à zéro les dossiers privés de la librairie : couvertures, médias publiés, limitation, pouls. */
function viderDossiersLibrairie(string $prive): void
{
    viderDossier($prive . '/librairie/couvertures');
    viderDossier($prive . '/medias-librairie');
    viderDossier($prive . '/cache/ratelimit');
    @unlink($prive . '/cache/librairie-pouls.json');
}
