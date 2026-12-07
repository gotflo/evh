<?php
declare(strict_types=1);

namespace Evh\Librairie\Socle;

use Evh\Config;

/**
 * Requête reçue par un point d'entrée : méthode, route (?r=), paramètres,
 * cookies, en-têtes et corps JSON. Contrôles de PLAN 6 : type de contenu
 * (415), taille (413), origine (403), JSON lisible (400).
 */
final class Requete
{
    /** Taille maximale d'un corps JSON. */
    public const TAILLE_JSON = 65536;

    /** @var array<string, mixed> */
    private array $corps = [];

    /**
     * @param array<string, mixed> $serveur $_SERVER
     * @param array<string, mixed> $get $_GET
     * @param array<string, mixed> $cookies $_COOKIE
     * @param array<string, mixed> $post $_POST (multipart)
     * @param array<string, mixed> $fichiers $_FILES (multipart)
     */
    public function __construct(
        private readonly array $serveur,
        private readonly array $get,
        private readonly array $cookies,
        private readonly array $post = [],
        private readonly array $fichiers = [],
    ) {
    }

    public static function depuisGlobales(): self
    {
        return new self($_SERVER, $_GET, $_COOKIE, $_POST, $_FILES);
    }

    public function methode(): string
    {
        return strtoupper((string) ($this->serveur['REQUEST_METHOD'] ?? 'GET'));
    }

    /** Route demandée (?r=), réduite aux caractères attendus. */
    public function route(): string
    {
        $route = $this->get['r'] ?? '';

        return is_string($route) && preg_match('#^[a-z0-9/-]{1,60}$#', $route) ? $route : '';
    }

    /** Paramètre de l'adresse (texte), ou null s'il manque ou n'est pas un texte. */
    public function parametre(string $nom): ?string
    {
        $valeur = $this->get[$nom] ?? null;

        return is_string($valeur) ? $valeur : null;
    }

    /** Paramètre entier positif de l'adresse, ou null. */
    public function parametreEntier(string $nom): ?int
    {
        $valeur = $this->parametre($nom);

        return $valeur !== null && preg_match('/^[0-9]{1,9}$/', $valeur) ? (int) $valeur : null;
    }

    public function entete(string $nom): string
    {
        $cle = 'HTTP_' . strtoupper(str_replace('-', '_', $nom));
        $valeur = $this->serveur[$cle] ?? '';
        if ($valeur === '' && strcasecmp($nom, 'Content-Type') === 0) {
            $valeur = $this->serveur['CONTENT_TYPE'] ?? '';
        }

        return is_string($valeur) ? trim($valeur) : '';
    }

    public function cookie(string $nom): ?string
    {
        $valeur = $this->cookies[$nom] ?? null;

        return is_string($valeur) && $valeur !== '' ? $valeur : null;
    }

    /**
     * Adresse IP pour les limites et les empreintes : une IPv4 telle quelle,
     * une IPv6 réduite à son préfixe /64 (un abonné reçoit souvent tout le
     * /64 et changerait d'adresse à chaque essai).
     */
    public function ip(): string
    {
        return self::cleIp((string) ($this->serveur['REMOTE_ADDR'] ?? '0.0.0.0'));
    }

    public static function cleIp(string $ip): string
    {
        $binaire = @inet_pton(trim($ip));
        if ($binaire === false || strlen($binaire) !== 16) {
            return $ip;
        }
        // IPv4 vue en IPv6 (::ffff:a.b.c.d) : on garde l'IPv4.
        if (str_starts_with($binaire, str_repeat("\0", 10) . "\xff\xff")) {
            return (string) inet_ntop(substr($binaire, 12));
        }

        return inet_ntop(substr($binaire, 0, 8) . str_repeat("\0", 8)) . '/64';
    }

    public function agent(): string
    {
        return substr((string) ($this->serveur['HTTP_USER_AGENT'] ?? ''), 0, 500);
    }

    public function longueur(): int
    {
        return (int) ($this->serveur['CONTENT_LENGTH'] ?? 0);
    }

    /** Type de contenu sans ses paramètres (« application/json »). */
    public function typeContenu(): string
    {
        return strtolower(trim(explode(';', $this->entete('Content-Type'))[0]));
    }

    /**
     * Origine d'un POST : Origin égal à LIBRAIRIE_URL ou à une origine de
     * ALLOWED_ORIGINS ; sans Origin, Sec-Fetch-Site doit valoir same-origin.
     */
    public function origineAcceptee(Config $config): bool
    {
        $origine = rtrim($this->entete('Origin'), '/');
        if ($origine === '') {
            return $this->entete('Sec-Fetch-Site') === 'same-origin';
        }

        $permises = $config->list('ALLOWED_ORIGINS');
        $url = parse_url($config->get('LIBRAIRIE_URL'));
        if (is_array($url) && isset($url['scheme'], $url['host'])) {
            $permises[] = $url['scheme'] . '://' . $url['host'] . (isset($url['port']) ? ':' . $url['port'] : '');
        }

        return in_array($origine, array_map(static fn (string $o) => rtrim($o, '/'), $permises), true);
    }

    /** Lit le corps JSON (objet attendu). Erreur 400 si illisible, 413 si trop gros. */
    public function lireJson(): void
    {
        if ($this->longueur() > self::TAILLE_JSON) {
            throw new ErreurHttp(413, 'Votre demande est trop volumineuse.');
        }
        $brut = (string) file_get_contents('php://input', false, null, 0, self::TAILLE_JSON + 1);
        if (strlen($brut) > self::TAILLE_JSON) {
            throw new ErreurHttp(413, 'Votre demande est trop volumineuse.');
        }
        if (trim($brut) === '') {
            $this->corps = [];
            return;
        }
        try {
            $donnees = json_decode($brut, true, 32, JSON_THROW_ON_ERROR);
        } catch (\JsonException) {
            throw new ErreurHttp(400, "Votre demande n'a pas pu être lue. Rechargez la page, puis réessayez.");
        }
        if (!is_array($donnees) || ($donnees !== [] && array_is_list($donnees))) {
            throw new ErreurHttp(400, "Votre demande n'a pas pu être lue. Rechargez la page, puis réessayez.");
        }
        $this->corps = $donnees;
    }

    /** @return array<string, mixed> */
    public function corps(): array
    {
        return $this->corps;
    }

    /** Champ d'un formulaire multipart (texte), ou null. */
    public function champ(string $nom): ?string
    {
        $valeur = $this->post[$nom] ?? null;

        return is_string($valeur) ? $valeur : null;
    }

    /**
     * Fichier envoyé par un formulaire multipart, déjà déposé par PHP.
     *
     * @return array{tmp_name: string, name: string, size: int, error: int}|null
     */
    public function fichier(string $nom): ?array
    {
        $f = $this->fichiers[$nom] ?? null;
        if (!is_array($f) || !is_string($f['tmp_name'] ?? null) || is_array($f['error'] ?? null)) {
            return null;
        }

        return [
            'tmp_name' => $f['tmp_name'],
            'name' => (string) ($f['name'] ?? ''),
            'size' => (int) ($f['size'] ?? 0),
            'error' => (int) ($f['error'] ?? UPLOAD_ERR_NO_FILE),
        ];
    }

    /** Valeur de If-None-Match, sans le préfixe W/ éventuel. */
    public function siAucuneCorrespondance(): string
    {
        return trim(preg_replace('#^W/#', '', $this->entete('If-None-Match')) ?? '');
    }
}
