<?php
declare(strict_types=1);

namespace Evh\Librairie\Socle;

/**
 * Sessions en base (lib_sessions) et appareils de confiance (lib_appareils).
 *
 * Jeton aléatoire de 32 octets dans un cookie HttpOnly, SameSite=Strict,
 * Path=/ (Secure et préfixe __Host- en HTTPS). Seul le hachage SHA-256 est
 * gardé. Nouveau jeton à chaque connexion.
 *  - gestion : 2 h d'inactivité, 12 h au plus ;
 *  - pre (entre le mot de passe et le code) : 10 minutes ;
 *  - client (« Mes commandes ») : 30 jours d'inactivité.
 */
final class Sessions
{
    public const GESTION = 'gestion';
    public const PRE = 'pre';
    public const CLIENT = 'client';

    public const COOKIE_GESTION = 'evh_lib_admin';
    public const COOKIE_PRE = 'evh_lib_pre';
    public const COOKIE_CLIENT = 'evh_lib_client';
    public const COOKIE_APPAREIL = 'evh_lib_appareil';

    public const DUREE_APPAREIL = 2592000;

    private const DUREES = [
        self::GESTION => ['inactivite' => 7200, 'absolue' => 43200, 'cookie' => self::COOKIE_GESTION],
        self::PRE => ['inactivite' => 600, 'absolue' => 600, 'cookie' => self::COOKIE_PRE],
        self::CLIENT => ['inactivite' => 2592000, 'absolue' => null, 'cookie' => self::COOKIE_CLIENT],
    ];

    /** Pas de mise à jour de vu_le plus d'une fois par minute. */
    private const RAFRAICHIR = 60;

    public function __construct(private readonly Contexte $ctx)
    {
    }

    public function nomCookie(string $base): string
    {
        return $this->ctx->liens()->securise() ? '__Host-' . $base : $base;
    }

    /**
     * Ouvre une session et pose son cookie.
     *
     * @return array{id: int, jeton: string, csrf: string}
     */
    public function ouvrir(string $type, ?int $utilisateurId, ?int $clientId, Requete $requete): array
    {
        $duree = self::DUREES[$type];
        $jeton = Securite::jeton();
        $csrf = bin2hex(random_bytes(32));
        $maintenant = Horloge::maintenant();

        $id = $this->ctx->base()->inserer('lib_sessions', [
            'type' => $type,
            'utilisateur_id' => $utilisateurId,
            'client_id' => $clientId,
            'jeton_hash' => Securite::hachage($jeton),
            'csrf' => $csrf,
            'cree_le' => $maintenant,
            'vu_le' => $maintenant,
            'expire_le' => Horloge::decale('+' . $duree['inactivite'] . ' seconds'),
            'expire_absolu_le' => $duree['absolue'] === null ? null : Horloge::decale('+' . $duree['absolue'] . ' seconds'),
            'ip_hmac' => $this->ctx->ipHmac(),
            'appareil' => Securite::appareil($requete->agent()),
        ]);
        $this->poserCookie($duree['cookie'], $jeton, $duree['absolue'] ?? $duree['inactivite']);

        return ['id' => $id, 'jeton' => $jeton, 'csrf' => $csrf];
    }

    /**
     * Session valide du type demandé, ou null. Une session expirée est
     * supprimée et son cookie effacé. Avec $toucher, l'activité est notée
     * (pas pour le pouls : un onglet oublié ne doit pas garder la session vivante).
     *
     * @return array<string, mixed>|null
     */
    public function lire(string $type, Requete $requete, bool $toucher = true): ?array
    {
        $duree = self::DUREES[$type];
        $jeton = $requete->cookie($this->nomCookie($duree['cookie']));
        if (!Securite::formeJeton($jeton)) {
            return null;
        }

        $base = $this->ctx->base();
        $session = $base->ligne('SELECT * FROM lib_sessions WHERE jeton_hash = ? AND type = ?', [Securite::hachage((string) $jeton), $type]);
        if ($session === null) {
            $this->effacerCookie($duree['cookie']);
            return null;
        }

        $maintenant = Horloge::maintenant();
        if ($session['expire_le'] <= $maintenant || ($session['expire_absolu_le'] !== null && $session['expire_absolu_le'] <= $maintenant)) {
            $base->executer('DELETE FROM lib_sessions WHERE id = ?', [(int) $session['id']]);
            $this->effacerCookie($duree['cookie']);
            return null;
        }

        if ($toucher && $session['vu_le'] < Horloge::decale('-' . self::RAFRAICHIR . ' seconds')) {
            $expire = Horloge::decale('+' . $duree['inactivite'] . ' seconds');
            if ($session['expire_absolu_le'] !== null && $session['expire_absolu_le'] < $expire) {
                $expire = $session['expire_absolu_le'];
            }
            $base->executer('UPDATE lib_sessions SET vu_le = ?, expire_le = ? WHERE id = ?', [$maintenant, $expire, (int) $session['id']]);
            $session['vu_le'] = $maintenant;
            $session['expire_le'] = $expire;
            if ($type === self::CLIENT) {
                // Le cookie de « Mes commandes » suit l'activité (30 jours glissants).
                $this->poserCookie($duree['cookie'], (string) $jeton, $duree['inactivite']);
            }
        }

        return $session;
    }

    /** Ferme une session (et efface son cookie si elle est celle de ce navigateur). */
    public function fermer(int $id, ?string $type = null): void
    {
        $this->ctx->base()->executer('DELETE FROM lib_sessions WHERE id = ?', [$id]);
        if ($type !== null) {
            $this->effacerCookie(self::DUREES[$type]['cookie']);
        }
    }

    /** Ferme toutes les sessions (et pré-sessions) d'un membre de l'équipe, sauf $sauf. */
    public function fermerUtilisateur(int $utilisateurId, ?int $sauf = null): int
    {
        return $this->ctx->base()->executer(
            'DELETE FROM lib_sessions WHERE utilisateur_id = ? AND type IN (?, ?) AND id <> ?',
            [$utilisateurId, self::GESTION, self::PRE, $sauf ?? 0]
        );
    }

    /** Ferme toutes les sessions « Mes commandes » d'un client. */
    public function fermerClient(int $clientId): int
    {
        return $this->ctx->base()->executer('DELETE FROM lib_sessions WHERE client_id = ? AND type = ?', [$clientId, self::CLIENT]);
    }

    /** Retient cet appareil 30 jours pour ce membre de l'équipe (pas de code demandé). */
    public function retenirAppareil(int $utilisateurId, Requete $requete): void
    {
        $jeton = Securite::jeton();
        $this->ctx->base()->inserer('lib_appareils', [
            'utilisateur_id' => $utilisateurId,
            'jeton_hash' => Securite::hachage($jeton),
            'appareil' => Securite::appareil($requete->agent()),
            'cree_le' => Horloge::maintenant(),
            'expire_le' => Horloge::decale('+' . self::DUREE_APPAREIL . ' seconds'),
        ]);
        $this->poserCookie(self::COOKIE_APPAREIL, $jeton, self::DUREE_APPAREIL);
    }

    /** Vrai si ce navigateur porte un appareil de confiance valide pour ce membre. */
    public function appareilDeConfiance(int $utilisateurId, Requete $requete): bool
    {
        $jeton = $requete->cookie($this->nomCookie(self::COOKIE_APPAREIL));
        if (!Securite::formeJeton($jeton)) {
            return false;
        }

        return $this->ctx->base()->valeur(
            'SELECT id FROM lib_appareils WHERE jeton_hash = ? AND utilisateur_id = ? AND revoque_le IS NULL AND expire_le > ?',
            [Securite::hachage((string) $jeton), $utilisateurId, Horloge::maintenant()]
        ) !== null;
    }

    /** Révoque tous les appareils de confiance d'un membre (mot de passe, rôle, désactivation). */
    public function revoquerAppareils(int $utilisateurId): int
    {
        return $this->ctx->base()->executer(
            'UPDATE lib_appareils SET revoque_le = ? WHERE utilisateur_id = ? AND revoque_le IS NULL',
            [Horloge::maintenant(), $utilisateurId]
        );
    }

    public function poserCookie(string $base, string $valeur, int $duree): void
    {
        if (headers_sent() || PHP_SAPI === 'cli') {
            return;
        }
        setcookie($this->nomCookie($base), $valeur, [
            'expires' => time() + $duree,
            'path' => '/',
            'secure' => $this->ctx->liens()->securise(),
            'httponly' => true,
            'samesite' => 'Strict',
        ]);
    }

    public function effacerCookie(string $base): void
    {
        if (headers_sent() || PHP_SAPI === 'cli') {
            return;
        }
        setcookie($this->nomCookie($base), '', [
            'expires' => time() - 3600,
            'path' => '/',
            'secure' => $this->ctx->liens()->securise(),
            'httponly' => true,
            'samesite' => 'Strict',
        ]);
    }
}
