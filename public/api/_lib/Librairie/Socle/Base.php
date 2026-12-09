<?php
declare(strict_types=1);

namespace Evh\Librairie\Socle;

use Evh\Config;
use Evh\Database;
use PDO;

/**
 * Accès à MySQL ou MariaDB pour la librairie. Toutes les requêtes sont
 * préparées ; les valeurs sont liées avec leur type (entier, texte, NULL).
 */
final class Base
{
    public const SQL_MODE = 'STRICT_TRANS_TABLES,NO_ZERO_DATE,NO_ZERO_IN_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION';

    /** @var list<callable> tâches à lancer après le COMMIT de la transaction en cours */
    private array $apresCommit = [];

    public function __construct(public readonly PDO $pdo)
    {
    }

    public static function connecter(Config $config): self
    {
        $pdo = Database::connect($config);
        $pdo->exec("SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci");
        $pdo->exec("SET SESSION sql_mode = '" . self::SQL_MODE . "'");
        self::isolation($pdo);

        return new self($pdo);
    }

    /**
     * READ COMMITTED (API.md section 8, revue securite-gestion G1) : chaque
     * lecture ordinaire voit le dernier état validé, jamais une vue figée au
     * début de la transaction. Les écritures sûres restent faites sous verrou
     * (FOR UPDATE). Exception : un serveur qui journalise en mode STATEMENT
     * refuserait alors toute écriture ; il garde REPEATABLE READ.
     */
    private static function isolation(PDO $pdo): void
    {
        try {
            $journal = $pdo->query('SELECT @@log_bin AS actif, @@binlog_format AS format')->fetch(PDO::FETCH_ASSOC);
        } catch (\PDOException) {
            $journal = false;
        }
        if (is_array($journal) && (int) $journal['actif'] === 1 && strtoupper((string) $journal['format']) === 'STATEMENT') {
            return;
        }
        $pdo->exec('SET SESSION TRANSACTION ISOLATION LEVEL READ COMMITTED');
    }

    /** @param array<int|string, mixed> $params */
    public function requete(string $sql, array $params = []): \PDOStatement
    {
        $stmt = $this->pdo->prepare($sql);
        foreach (array_values($params) as $i => $valeur) {
            $type = match (true) {
                $valeur === null => PDO::PARAM_NULL,
                is_bool($valeur) => PDO::PARAM_INT,
                is_int($valeur) => PDO::PARAM_INT,
                default => PDO::PARAM_STR,
            };
            $stmt->bindValue($i + 1, is_bool($valeur) ? (int) $valeur : $valeur, $type);
        }
        $stmt->execute();

        return $stmt;
    }

    /** @return array<string, mixed>|null */
    public function ligne(string $sql, array $params = []): ?array
    {
        $ligne = $this->requete($sql, $params)->fetch(PDO::FETCH_ASSOC);

        return $ligne === false ? null : $ligne;
    }

    /** @return list<array<string, mixed>> */
    public function lignes(string $sql, array $params = []): array
    {
        return $this->requete($sql, $params)->fetchAll(PDO::FETCH_ASSOC);
    }

    public function valeur(string $sql, array $params = []): mixed
    {
        $valeur = $this->requete($sql, $params)->fetchColumn();

        return $valeur === false ? null : $valeur;
    }

    /** @return list<mixed> */
    public function colonne(string $sql, array $params = []): array
    {
        return $this->requete($sql, $params)->fetchAll(PDO::FETCH_COLUMN);
    }

    /** Exécute une écriture et renvoie le nombre de lignes touchées. */
    public function executer(string $sql, array $params = []): int
    {
        return $this->requete($sql, $params)->rowCount();
    }

    /**
     * INSERT d'une ligne ; les noms de colonnes viennent toujours du code,
     * jamais de la requête du navigateur.
     *
     * @param array<string, mixed> $valeurs
     */
    public function inserer(string $table, array $valeurs): int
    {
        $colonnes = array_keys($valeurs);
        foreach ([$table, ...$colonnes] as $nom) {
            if (!preg_match('/^[a-z_][a-z0-9_]*$/', $nom)) {
                throw new \InvalidArgumentException('Nom SQL invalide : ' . $nom);
            }
        }
        $sql = sprintf(
            'INSERT INTO %s (%s) VALUES (%s)',
            $table,
            implode(', ', $colonnes),
            implode(', ', array_fill(0, count($colonnes), '?'))
        );
        $this->requete($sql, array_values($valeurs));

        return (int) $this->pdo->lastInsertId();
    }

    public function enTransaction(): bool
    {
        return $this->pdo->inTransaction();
    }

    /** Nombre d'essais d'une transaction interrompue par un interblocage ou une attente de verrou trop longue. */
    public const ESSAIS_TRANSACTION = 3;

    /**
     * Exécute $fonction dans une transaction (ou dans celle déjà ouverte).
     * Les tâches notées par apresCommit() ne partent qu'après le COMMIT.
     *
     * Un interblocage (erreur MySQL 1213), une attente de verrou trop longue
     * (1205) ou, sous MariaDB en REPEATABLE READ, une ligne modifiée depuis le
     * début de la transaction (1020) annule la transaction : elle est relancée depuis le début, trois
     * fois au plus, après une courte pause au hasard. $fonction doit donc
     * pouvoir être rejouée : ses effets hors base passent par apresCommit(),
     * vidé à chaque essai.
     *
     * @template T
     * @param callable(): T $fonction
     * @return T
     */
    public function transaction(callable $fonction): mixed
    {
        if ($this->pdo->inTransaction()) {
            return $fonction();
        }

        for ($essai = 1; ; $essai++) {
            $this->apresCommit = [];
            $this->pdo->beginTransaction();
            try {
                $resultat = $fonction();
                $this->pdo->commit();
                break;
            } catch (\Throwable $e) {
                if ($this->pdo->inTransaction()) {
                    $this->pdo->rollBack();
                }
                $this->apresCommit = [];
                if ($essai < self::ESSAIS_TRANSACTION && self::estConflitDeVerrou($e)) {
                    usleep(random_int(10_000, 60_000) * $essai);
                    continue;
                }
                throw $e;
            }
        }

        $taches = $this->apresCommit;
        $this->apresCommit = [];
        foreach ($taches as $tache) {
            $tache();
        }

        return $resultat;
    }

    /**
     * Interblocage (1213), attente de verrou dépassée (1205) ou ligne changée
     * depuis la lecture (1020, MariaDB 11.6 et plus avec
     * innodb_snapshot_isolation en REPEATABLE READ) : la transaction peut être rejouée.
     */
    public static function estConflitDeVerrou(\Throwable $e): bool
    {
        if (!$e instanceof \PDOException) {
            return false;
        }
        $code = (int) ($e->errorInfo[1] ?? 0);
        if ($code === 0 && preg_match('/\b(1213|1205|1020)\b/', $e->getMessage(), $m)) {
            $code = (int) $m[1];
        }

        return $code === 1213 || $code === 1205 || $code === 1020;
    }

    /** Lance $tache après le COMMIT, ou tout de suite hors transaction. */
    public function apresCommit(callable $tache): void
    {
        if ($this->pdo->inTransaction()) {
            $this->apresCommit[] = $tache;
            return;
        }
        $tache();
    }

    /** Valeur à placer dans un LIKE, avec les caractères spéciaux échappés. */
    public static function like(string $texte): string
    {
        return '%' . addcslashes($texte, '\\%_') . '%';
    }

    /**
     * Chiffres d'une recherche qui ressemble à un numéro de téléphone
     * (chiffres, espaces, + ( ) - .), au moins 3 ; sinon null.
     */
    public static function chiffresRecherche(string $texte): ?string
    {
        if (!preg_match('/^[\d\s().+\-]+$/', $texte)) {
            return null;
        }
        $chiffres = preg_replace('/\D/', '', $texte) ?? '';

        return strlen($chiffres) >= 3 ? $chiffres : null;
    }

    /** « ?, ?, ? » pour une liste IN (...) de $n valeurs. */
    public static function marques(int $n): string
    {
        return implode(', ', array_fill(0, max(1, $n), '?'));
    }

    public static function estDoublon(\PDOException $e): bool
    {
        return $e->getCode() === '23000' && str_contains($e->getMessage(), '1062');
    }
}
