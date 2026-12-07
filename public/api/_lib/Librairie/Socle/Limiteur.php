<?php
declare(strict_types=1);

namespace Evh\Librairie\Socle;

/**
 * Limitation des abus (PLAN 6).
 *  - Tentatives en base (lib_tentatives) : échecs de connexion, codes faux,
 *    demandes de code, commandes. La clé est toujours un HMAC (jamais un
 *    courriel ou une IP).
 *  - Fenêtre glissante par fichier pour le débit des requêtes : messages,
 *    alertes, mot de passe oublié.
 *
 * Requêtes simultanées : essayer() compte et note sous un verrou MySQL nommé
 * propre à la clé, donc au plus $max requêtes passent, même en rafale.
 * Le limiteur par fichier tient sous flock. Si le verrou ou le fichier ne
 * peuvent pas être pris, la demande est refusée (503), jamais laissée passer.
 */
final class Limiteur
{
    /** Vérifications Argon2id simultanées au plus pour des adresses sans compte (tout le site). */
    public const JETONS_ARGON2 = 3;

    public const INDISPONIBLE = 'Le service est momentanément indisponible. Réessayez dans quelques minutes.';

    public function __construct(private readonly Contexte $ctx)
    {
    }

    public function noter(string $type, string $cle): int
    {
        return $this->ctx->base()->inserer('lib_tentatives', [
            'type' => $type,
            'cle_hmac' => $this->cleHmac($type, $cle),
            'cree_le' => Horloge::maintenant(),
        ]);
    }

    public function compter(string $type, string $cle, int $secondes): int
    {
        return (int) $this->ctx->base()->valeur(
            'SELECT COUNT(*) FROM lib_tentatives WHERE type = ? AND cle_hmac = ? AND cree_le > ?',
            [$type, $this->cleHmac($type, $cle), Horloge::decale("-{$secondes} seconds")]
        );
    }

    /** Date de la dernière tentative de ce type pour cette clé, ou null. */
    public function derniere(string $type, string $cle): ?string
    {
        $valeur = $this->ctx->base()->valeur(
            'SELECT MAX(cree_le) FROM lib_tentatives WHERE type = ? AND cle_hmac = ?',
            [$type, $this->cleHmac($type, $cle)]
        );

        return is_string($valeur) ? $valeur : null;
    }

    public function effacer(string $type, string $cle): void
    {
        $this->ctx->base()->executer(
            'DELETE FROM lib_tentatives WHERE type = ? AND cle_hmac = ?',
            [$type, $this->cleHmac($type, $cle)]
        );
    }

    /**
     * Note une tentative si la limite le permet, en une seule étape sûre
     * (verrou nommé autour du compte et de l'écriture). Renvoie l'identifiant
     * de la tentative notée, à passer à retirer() si elle ne doit finalement
     * pas compter, ou null si la limite est atteinte (rien n'est noté).
     *
     * Avec $pause : au-delà de $max tentatives sur $secondes, la clé n'est
     * bloquée que si la dernière date de moins de $pause secondes.
     * Hors transaction seulement : la tentative doit être visible des autres
     * requêtes dès que le verrou est rendu.
     */
    public function essayer(string $type, string $cle, int $max, int $secondes, ?int $pause = null): ?int
    {
        return $this->sousVerrou($type, $cle, function () use ($type, $cle, $max, $secondes, $pause): ?int {
            if ($this->compter($type, $cle, $secondes) >= $max) {
                $derniere = $pause === null ? null : $this->derniere($type, $cle);
                if ($pause === null || ($derniere !== null && $derniere > Horloge::decale("-{$pause} seconds"))) {
                    return null;
                }
            }

            return $this->noter($type, $cle);
        });
    }

    /**
     * Comme essayer(), avec plusieurs fenêtres pour la même clé, par exemple
     * [60 => 1, 3600 => 3] : une par minute et trois par heure. La tentative
     * n'est notée qu'une fois. $depassee reçoit la durée de la fenêtre pleine.
     *
     * @param array<int, int> $fenetres limite par durée en secondes
     */
    public function essayerFenetres(string $type, string $cle, array $fenetres, ?int &$depassee = null): ?int
    {
        $depassee = null;
        ksort($fenetres);
        $plein = null;
        $id = $this->sousVerrou($type, $cle, function () use ($type, $cle, $fenetres, &$plein): ?int {
            foreach ($fenetres as $secondes => $max) {
                if ($this->compter($type, $cle, (int) $secondes) >= $max) {
                    $plein = (int) $secondes;
                    return null;
                }
            }

            return $this->noter($type, $cle);
        });
        $depassee = $plein;

        return $id;
    }

    /**
     * Note une tentative et renvoie le total de la fenêtre, le sien compris.
     * Les requêtes simultanées reçoivent des totaux tous différents : un seuil
     * atteint (« === 10 ») ne déclenche son action qu'une fois.
     */
    public function noterEtCompter(string $type, string $cle, int $secondes): int
    {
        return $this->sousVerrou($type, $cle, function () use ($type, $cle, $secondes): int {
            $this->noter($type, $cle);

            return $this->compter($type, $cle, $secondes);
        });
    }

    /** Retire une tentative notée par essayer() (succès, rejeu, demande refusée plus loin). */
    public function retirer(?int $id): void
    {
        if ($id !== null) {
            $this->ctx->base()->executer('DELETE FROM lib_tentatives WHERE id = ?', [$id]);
        }
    }

    /**
     * Fenêtre glissante par fichier : false si la limite est atteinte (la
     * tentative n'est pas comptée). 503 si le fichier ne peut pas être ouvert.
     */
    public function permettre(string $nom, string $cle, int $max, int $secondes): bool
    {
        $poignee = $this->ouvrirFichier('cache/ratelimit', hash('sha256', 'librairie|' . $nom . '|' . $this->ctx->securite()->hmac($cle)) . '.json', 'c+');
        try {
            if (!flock($poignee, LOCK_EX)) {
                $this->panne('verrou du limiteur impossible');
            }
            $maintenant = time();
            $coups = json_decode((string) stream_get_contents($poignee), true);
            $coups = array_values(array_filter(
                is_array($coups) ? $coups : [],
                static fn ($t) => is_int($t) && $t > $maintenant - $secondes
            ));
            if (count($coups) >= $max) {
                return false;
            }
            $coups[] = $maintenant;
            if (!ftruncate($poignee, 0) || !rewind($poignee) || fwrite($poignee, (string) json_encode($coups)) === false) {
                $this->panne('écriture du limiteur impossible');
            }

            return true;
        } finally {
            flock($poignee, LOCK_UN);
            fclose($poignee);
        }
    }

    /** Comme permettre(), mais lance une erreur 429 avec le message donné. */
    public function exiger(string $nom, string $cle, int $max, int $secondes, ?string $message = null): void
    {
        if (!$this->permettre($nom, $cle, $max, $secondes)) {
            throw $message === null ? ErreurHttp::tropDeDemandes() : ErreurHttp::tropDeDemandes($message);
        }
    }

    /**
     * Prend un des JETONS_ARGON2 jetons de calcul (verrou fichier non
     * bloquant), en patientant au plus une seconde. Renvoie la fonction qui
     * rend le jeton ; 429 si tous restent pris.
     */
    public function jetonArgon2(): \Closure
    {
        $fin = microtime(true) + 1.0;
        do {
            for ($i = 0; $i < self::JETONS_ARGON2; $i++) {
                $poignee = $this->ouvrirFichier('cache/argon2', 'jeton-' . $i . '.lock', 'c');
                if (flock($poignee, LOCK_EX | LOCK_NB)) {
                    return static function () use ($poignee): void {
                        flock($poignee, LOCK_UN);
                        fclose($poignee);
                    };
                }
                fclose($poignee);
            }
            usleep(random_int(40_000, 80_000));
        } while (microtime(true) < $fin);

        throw ErreurHttp::tropDeDemandes('Trop de connexions en même temps. Patientez quelques secondes, puis réessayez.');
    }

    private function cleHmac(string $type, string $cle): string
    {
        return $this->ctx->securite()->hmac($type . '|' . $cle);
    }

    /**
     * @template T
     * @param callable(): T $fonction
     * @return T
     */
    private function sousVerrou(string $type, string $cle, callable $fonction): mixed
    {
        $base = $this->ctx->base();
        if ($base->enTransaction()) {
            throw new \LogicException('Limiteur : une tentative se note hors transaction.');
        }
        // Nom de verrou de 64 caractères au plus, sans donnée lisible.
        $nom = 'evh_lib_' . substr($this->cleHmac($type, $cle), 0, 48);
        if ((int) $base->valeur('SELECT GET_LOCK(?, 5)', [$nom]) !== 1) {
            throw ErreurHttp::tropDeDemandes('Trop de demandes en même temps. Patientez un instant, puis réessayez.');
        }
        try {
            return $fonction();
        } finally {
            $base->valeur('SELECT RELEASE_LOCK(?)', [$nom]);
        }
    }

    /** @return resource */
    private function ouvrirFichier(string $dossier, string $fichier, string $mode)
    {
        try {
            $chemin = $this->ctx->config->privatePath($dossier) . '/' . $fichier;
        } catch (\Throwable) {
            $this->panne('dossier ' . $dossier . ' impossible à créer');
        }
        $poignee = @fopen($chemin, $mode);
        if ($poignee === false) {
            $this->panne('fichier du limiteur impossible à ouvrir (' . $dossier . ')');
        }

        return $poignee;
    }

    /** Refus en 503, journalisé au plus une fois par heure et par processus de panne. */
    private function panne(string $raison): never
    {
        static $deja = false;
        if (!$deja) {
            $deja = true;
            $marque = sys_get_temp_dir() . '/evh-librairie-limiteur-' . substr(hash('sha256', __DIR__), 0, 12) . '.panne';
            $derniere = @filemtime($marque);
            if ($derniere === false || $derniere < time() - 3600) {
                @touch($marque);
                $this->ctx->logger()->error('Librairie : limiteur indisponible, demandes refusées', ['raison' => $raison]);
            }
        }

        throw new ErreurHttp(503, self::INDISPONIBLE, 'indisponible', [], [], ['Retry-After' => '120']);
    }
}
