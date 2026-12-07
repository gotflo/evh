<?php
declare(strict_types=1);

namespace Evh\Librairie\Socle;

use Evh\Config;

/**
 * Jetons aléatoires, hachages, HMAC et codes à 6 chiffres.
 * Seuls les hachages sont gardés en base ; les adresses IP ne sont jamais
 * stockées en clair (HMAC-SHA256 avec LIBRAIRIE_SECRET).
 */
final class Securite
{
    private readonly string $secret;

    public function __construct(Config $config)
    {
        $secret = $config->get('LIBRAIRIE_SECRET');
        if (strlen($secret) < 32) {
            throw new \RuntimeException('LIBRAIRIE_SECRET manquant ou trop court dans evh_private/.env (64 caractères hexadécimaux).');
        }
        $this->secret = $secret;
    }

    /** Jeton de 32 octets aléatoires, lisible dans une adresse (base64url, 43 caractères). */
    public static function jeton(): string
    {
        return rtrim(strtr(base64_encode(random_bytes(32)), '+/', '-_'), '=');
    }

    /** Vrai si la chaîne a la forme d'un jeton produit par jeton(). */
    public static function formeJeton(mixed $jeton): bool
    {
        return is_string($jeton) && preg_match('/^[A-Za-z0-9_-]{43}$/', $jeton) === 1;
    }

    /** Hachage SHA-256 d'un jeton (ce qui est gardé en base). */
    public static function hachage(string $jeton): string
    {
        return hash('sha256', $jeton);
    }

    public function hmac(string $valeur): string
    {
        return hash_hmac('sha256', $valeur, $this->secret);
    }

    public function ipHmac(string $ip): string
    {
        return $this->hmac('ip|' . $ip);
    }

    /** Code à 6 chiffres, tiré uniformément. */
    public static function code(): string
    {
        return str_pad((string) random_int(0, 999999), 6, '0', STR_PAD_LEFT);
    }

    /** Hachage d'un code lié à sa cible : inutilisable sans le secret. */
    public function hachageCode(string $code, string $cible): string
    {
        return $this->hmac('code|' . $cible . '|' . $code);
    }

    /** UUID v4 (clés d'idempotence créées côté serveur). */
    public static function uuid(): string
    {
        $b = random_bytes(16);
        $b[6] = chr((ord($b[6]) & 0x0f) | 0x40);
        $b[8] = chr((ord($b[8]) & 0x3f) | 0x80);
        $h = bin2hex($b);

        return sprintf('%s-%s-%s-%s-%s', substr($h, 0, 8), substr($h, 8, 4), substr($h, 12, 4), substr($h, 16, 4), substr($h, 20));
    }

    /** « ma***@exemple.com ». */
    public static function masquerCourriel(string $courriel): string
    {
        $position = strrpos($courriel, '@');
        if ($position === false) {
            return '***';
        }
        $local = substr($courriel, 0, $position);

        return mb_substr($local, 0, min(2, max(1, mb_strlen($local) - 1))) . '***' . substr($courriel, $position);
    }

    /**
     * Texte technique (message d'erreur) sans adresse courriel : chaque adresse
     * devient « [adresse] ». Pour le journal technique et lib_courriels.derniere_erreur.
     */
    public static function sansAdresses(string $texte): string
    {
        return preg_replace('/[^\s<>()\[\]"\',;:@]+@[^\s<>()\[\]"\',;:@]+/u', '[adresse]', $texte) ?? '[message illisible]';
    }

    /**
     * Résumé lisible de l'appareil (« Chrome sur Windows ») pour la liste des
     * sessions : on ne garde jamais l'en-tête User-Agent complet.
     */
    public static function appareil(string $agent): string
    {
        $navigateur = match (true) {
            str_contains($agent, 'Edg/') => 'Edge',
            str_contains($agent, 'OPR/') || str_contains($agent, 'Opera') => 'Opera',
            str_contains($agent, 'Firefox/') => 'Firefox',
            str_contains($agent, 'SamsungBrowser/') => 'Samsung Internet',
            str_contains($agent, 'Chrome/') || str_contains($agent, 'CriOS/') => 'Chrome',
            str_contains($agent, 'Safari/') => 'Safari',
            default => 'Navigateur',
        };
        $systeme = match (true) {
            str_contains($agent, 'iPhone') => 'iPhone',
            str_contains($agent, 'iPad') => 'iPad',
            str_contains($agent, 'Android') => 'Android',
            str_contains($agent, 'Windows') => 'Windows',
            str_contains($agent, 'Mac OS X') || str_contains($agent, 'Macintosh') => 'Mac',
            str_contains($agent, 'CrOS') => 'Chromebook',
            str_contains($agent, 'Linux') => 'Linux',
            default => 'appareil inconnu',
        };

        return $navigateur . ' sur ' . $systeme;
    }
}
