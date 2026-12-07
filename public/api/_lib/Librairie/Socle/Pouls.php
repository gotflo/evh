<?php
declare(strict_types=1);

namespace Evh\Librairie\Socle;

use Evh\Config;

/**
 * Compteurs du temps réel (PLAN 3.4), dans evh_private/cache/librairie-pouls.json.
 *
 * Chaque écriture terminée incrémente le compteur de ce qu'elle a changé,
 * APRÈS le COMMIT. Le navigateur interroge le pouls et ne recharge que la
 * ressource dont le compteur a bougé. L'« époque » change si le fichier est
 * recréé : un vieil ETag ne peut donc jamais correspondre à de nouvelles données.
 */
final class Pouls
{
    public const CLES = ['commandes', 'catalogue', 'stock', 'compta', 'reglages', 'equipe', 'messages'];

    public function __construct(private readonly Config $config)
    {
    }

    /** @return array{epoque: string, commandes: int, catalogue: int, stock: int, compta: int, reglages: int, equipe: int, messages: int} */
    public function lire(): array
    {
        $contenu = @file_get_contents($this->fichier());
        $donnees = is_string($contenu) ? json_decode($contenu, true) : null;
        if (!is_array($donnees) || !is_string($donnees['epoque'] ?? null)) {
            return $this->modifier(static fn (array $d) => $d);
        }

        return self::completer($donnees);
    }

    /** Incrémente les compteurs donnés (à appeler après le COMMIT). */
    public function incrementer(string ...$cles): void
    {
        $cles = array_values(array_intersect(array_unique($cles), self::CLES));
        if ($cles === []) {
            return;
        }
        $this->modifier(static function (array $d) use ($cles): array {
            foreach ($cles as $cle) {
                $d[$cle] = ($d[$cle] ?? 0) + 1;
            }
            return $d;
        });
    }

    /** Étiquette courte pour un ETag : époque + compteurs choisis + jour à Toronto. */
    public function etiquette(array $cles, string $extra = ''): string
    {
        $pouls = $this->lire();
        $parties = [$pouls['epoque'], Horloge::aujourdhui(), $extra];
        foreach ($cles as $cle) {
            $parties[] = $cle . '=' . ($pouls[$cle] ?? 0);
        }

        return '"' . substr(hash('sha256', implode('|', $parties)), 0, 32) . '"';
    }

    /** @param callable(array<string, mixed>): array<string, mixed> $changement */
    private function modifier(callable $changement): array
    {
        $poignee = @fopen($this->fichier(), 'c+');
        if ($poignee === false) {
            return self::completer(['epoque' => 'sans-fichier']);
        }
        try {
            flock($poignee, LOCK_EX);
            $donnees = json_decode((string) stream_get_contents($poignee), true);
            if (!is_array($donnees) || !is_string($donnees['epoque'] ?? null)) {
                $donnees = ['epoque' => bin2hex(random_bytes(4))];
            }
            $donnees = self::completer($changement(self::completer($donnees)));
            ftruncate($poignee, 0);
            rewind($poignee);
            fwrite($poignee, (string) json_encode($donnees));
            fflush($poignee);

            return $donnees;
        } finally {
            flock($poignee, LOCK_UN);
            fclose($poignee);
        }
    }

    private static function completer(array $donnees): array
    {
        $resultat = ['epoque' => (string) $donnees['epoque']];
        foreach (self::CLES as $cle) {
            $resultat[$cle] = is_int($donnees[$cle] ?? null) ? $donnees[$cle] : 0;
        }

        return $resultat;
    }

    private function fichier(): string
    {
        return $this->config->privatePath('cache') . '/librairie-pouls.json';
    }
}
