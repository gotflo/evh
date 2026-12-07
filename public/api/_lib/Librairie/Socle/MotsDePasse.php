<?php
declare(strict_types=1);

namespace Evh\Librairie\Socle;

/**
 * Mots de passe de l'équipe : Argon2id (sinon bcrypt), 10 à 200 caractères,
 * refus des mots de passe courants, rehachage automatique à la connexion.
 */
final class MotsDePasse
{
    public const MIN = 10;
    public const MAX = 200;

    // Hachages d'une valeur aléatoire jetée : vérifiés quand le compte n'existe
    // pas, pour que la réponse prenne le même temps (aucune énumération).
    private const FACTICE_ARGON = '$argon2id$v=19$m=65536,t=4,p=1$R0VRQkZkYm05em85ZEREag$o+BhzQjLNZBFJXCYRg0c0S8v6balIRA3j3cuTvLeOrY';
    private const FACTICE_BCRYPT = '$2y$10$109V/k5BmQL3jY5qvF2EW.7AEOhK/qowCPIUKLSfaEcRGwqOFxE5u';

    // Mots de passe parmi les plus utilisés (10 caractères ou plus), en minuscules.
    private const COURANTS = [
        '1234567890', '0123456789', '12345678910', '123456789a', '1234567890a', '0987654321',
        '1111111111', '0000000000', '1234512345', '1122334455', '1q2w3e4r5t', '1qaz2wsx3edc',
        'qwertyuiop', 'azertyuiop', 'qwertyuiop1', 'azertyuiop1', 'asdfghjkl1', 'zxcvbnm123',
        'password12', 'password123', 'password1234', 'passw0rd123', 'motdepasse', 'motdepasse1',
        'motdepasse123', 'iloveyou12', 'iloveyou123', 'jetaime123', 'jetaime1234', 'soleil1234',
        'bonjour123', 'bonjour1234', 'welcome123', 'bienvenue1', 'bienvenue123', 'princess12',
        'football12', 'football123', 'baseball12', 'superman12', 'starwars12', 'dragon1234',
        'monkey1234', 'sunshine12', 'abcdefghij', 'abcdef1234', 'abc1234567', 'abcd123456',
        'qazwsxedc1', 'trustno123', 'letmein123', 'admin12345', 'administrateur', 'administrator',
        'changeme123', 'secret1234', 'jesus12345', 'jesusestseigneur', 'jesusmonsauveur', 'dieuestamour',
        'dieuestbon', 'alleluia123', 'hallelujah1', 'amen123456', 'librairie1', 'librairie123',
        'vasesdhonneur', 'chicoutimi1', 'chicoutimi123', 'saguenay123', 'quebec1234', 'canada1234',
    ];

    public static function algorithme(): string|int
    {
        return defined('PASSWORD_ARGON2ID') ? PASSWORD_ARGON2ID : PASSWORD_BCRYPT;
    }

    public static function hacher(string $motDePasse): string
    {
        return password_hash($motDePasse, self::algorithme());
    }

    /** Vérifie un mot de passe ; sans hachage (compte inconnu), vérifie un hachage factice. */
    public static function verifier(string $motDePasse, ?string $hachage): bool
    {
        if ($hachage === null || $hachage === '') {
            password_verify($motDePasse, defined('PASSWORD_ARGON2ID') ? self::FACTICE_ARGON : self::FACTICE_BCRYPT);
            return false;
        }

        return password_verify($motDePasse, $hachage);
    }

    public static function doitRehacher(string $hachage): bool
    {
        return password_needs_rehash($hachage, self::algorithme());
    }

    /**
     * Message à afficher si le mot de passe ne convient pas, sinon null.
     *
     * @param list<string> $personnel courriel, nom : à ne pas reprendre tels quels
     */
    public static function probleme(string $motDePasse, array $personnel = []): ?string
    {
        $longueur = mb_strlen($motDePasse);
        if ($longueur < self::MIN) {
            return 'Choisissez un mot de passe d\'au moins ' . self::MIN . ' caractères.';
        }
        if ($longueur > self::MAX) {
            return 'Ce mot de passe est trop long (' . self::MAX . ' caractères au maximum).';
        }

        $simple = mb_strtolower(preg_replace('/\s+/u', '', $motDePasse) ?? '');
        if (in_array($simple, self::COURANTS, true) || count(array_unique(mb_str_split($simple))) <= 2) {
            return 'Ce mot de passe est trop courant. Choisissez-en un plus personnel, par exemple une courte phrase.';
        }
        foreach ($personnel as $valeur) {
            $valeur = mb_strtolower(trim(explode('@', $valeur)[0]));
            if (mb_strlen($valeur) >= 4 && str_contains($simple, preg_replace('/\s+/u', '', $valeur) ?? '')) {
                return 'Votre mot de passe ne doit pas reprendre votre nom ni votre adresse courriel.';
            }
        }

        return null;
    }
}
