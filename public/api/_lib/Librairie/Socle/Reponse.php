<?php
declare(strict_types=1);

namespace Evh\Librairie\Socle;

/**
 * Réponse HTTP de l'API : JSON par défaut, réponse vide (304) ou contenu brut
 * (plan du site, image, page HTML, fichier CSV).
 */
final class Reponse
{
    /**
     * @param array<string, mixed>|null $corps
     * @param array<string, string> $entetes
     */
    public function __construct(
        public readonly int $statut,
        public readonly ?array $corps,
        public array $entetes = [],
        public readonly ?string $brut = null,
    ) {
    }

    /**
     * @param array<string, mixed> $donnees
     * @param array<string, string> $entetes
     */
    public static function json(array $donnees, int $statut = 200, array $entetes = []): self
    {
        return new self($statut, ['ok' => true] + $donnees, $entetes);
    }

    /** @param array<string, string> $entetes */
    public static function vide(int $statut, array $entetes = []): self
    {
        return new self($statut, null, $entetes);
    }

    /** @param array<string, string> $entetes */
    public static function brut(string $contenu, string $type, array $entetes = [], int $statut = 200): self
    {
        return new self($statut, null, ['Content-Type' => $type] + $entetes, $contenu);
    }

    public static function erreur(int $statut, string $message): self
    {
        return new self($statut, ['ok' => false, 'message' => $message]);
    }

    /**
     * Envoie la réponse. Avec $suite, la connexion est fermée tout de suite
     * pour que le navigateur n'attende pas les tâches lancées après (courriels).
     */
    public function envoyer(bool $suite = false): void
    {
        $corps = $this->brut;
        $entetes = $this->entetes;
        if ($this->corps !== null) {
            $corps = (string) json_encode($this->corps, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
            $entetes['Content-Type'] ??= 'application/json; charset=utf-8';
            $entetes['Content-Security-Policy'] ??= "default-src 'none'; frame-ancestors 'none'";
        }
        $entetes['Cache-Control'] ??= 'no-store';
        $entetes['X-Content-Type-Options'] = 'nosniff';
        $entetes['Referrer-Policy'] ??= 'same-origin';
        if ($this->statut === 304) {
            $corps = null;
        }

        if (!headers_sent()) {
            http_response_code($this->statut);
            header_remove('X-Powered-By');
            foreach ($entetes as $nom => $valeur) {
                header($nom . ': ' . $valeur);
            }
            if ($corps !== null || $suite) {
                header('Content-Length: ' . strlen((string) $corps));
            }
            if ($suite) {
                header('Connection: close');
            }
        }

        if ($suite) {
            ignore_user_abort(true);
        }
        if ($corps !== null) {
            echo $corps;
        }
        if ($suite) {
            while (ob_get_level() > 0) {
                ob_end_flush();
            }
            flush();
            if (function_exists('fastcgi_finish_request')) {
                fastcgi_finish_request();
            } elseif (function_exists('litespeed_finish_request')) {
                litespeed_finish_request();
            }
        }
    }
}
