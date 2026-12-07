<?php
declare(strict_types=1);

namespace Evh\Librairie\Socle;

/**
 * Dates et heures de la librairie, toujours dans le fuseau de l'église
 * (America/Toronto, posé par bootstrap.php). Le serveur SQL ne calcule jamais
 * l'heure lui-même : il est souvent réglé en UTC.
 */
final class Horloge
{
    public const FUSEAU = 'America/Toronto';

    /** « 2026-12-01 14:05:00 », pour une colonne DATETIME. */
    public static function maintenant(): string
    {
        return date('Y-m-d H:i:s');
    }

    /** « 2026-12-01 ». */
    public static function aujourdhui(): string
    {
        return date('Y-m-d');
    }

    /** Décalage par rapport à maintenant (ou à $depart), par exemple « +10 minutes ». */
    public static function decale(string $decalage, ?string $depart = null): string
    {
        $date = new \DateTimeImmutable($depart ?? 'now', new \DateTimeZone(self::FUSEAU));

        return $date->modify($decalage)->format('Y-m-d H:i:s');
    }

    /** « 2026-12-01T14:05:00-05:00 », ou null. */
    public static function iso(?string $dateHeure): ?string
    {
        if ($dateHeure === null || $dateHeure === '') {
            return null;
        }

        return (new \DateTimeImmutable($dateHeure, new \DateTimeZone(self::FUSEAU)))->format('c');
    }

    /** Vrai si la chaîne est une date réelle au format AAAA-MM-JJ. */
    public static function dateValide(string $date): bool
    {
        if (!preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $date, $m)) {
            return false;
        }

        return checkdate((int) $m[2], (int) $m[3], (int) $m[1]);
    }

    /** Nombre de jours entre deux dates (b moins a), heures ignorées. */
    public static function joursEntre(string $a, string $b): int
    {
        $da = new \DateTimeImmutable(substr($a, 0, 10));
        $db = new \DateTimeImmutable(substr($b, 0, 10));

        return (int) $da->diff($db)->format('%r%a');
    }
}
