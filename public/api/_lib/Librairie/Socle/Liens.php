<?php
declare(strict_types=1);

namespace Evh\Librairie\Socle;

use Evh\Config;

/**
 * Liens absolus (courriels, canonical, og:image, invitations, plan du site),
 * toujours construits à partir de LIBRAIRIE_URL, jamais à partir de HTTP_HOST.
 */
final class Liens
{
    public function __construct(private readonly Config $config)
    {
    }

    /** « https://vasesdhonneurchicoutimi.org », sans barre finale. */
    public function base(): string
    {
        $url = rtrim($this->config->get('LIBRAIRIE_URL'), '/');
        if (!preg_match('#^https?://[a-z0-9.-]+(:[0-9]{1,5})?$#i', $url)) {
            throw new \RuntimeException('LIBRAIRIE_URL manquant ou invalide dans evh_private/.env');
        }

        return $url;
    }

    /** Vrai si le site est servi en HTTPS (cookies Secure et préfixe __Host-). */
    public function securise(): bool
    {
        return str_starts_with(strtolower($this->config->get('LIBRAIRIE_URL')), 'https://');
    }

    public function absolu(string $chemin): string
    {
        return $this->base() . '/' . ltrim($chemin, '/');
    }

    /** Lien relatif de suivi : le jeton reste dans le fragment (jamais envoyé au serveur). */
    public static function suiviRelatif(string $reference, string $jeton): string
    {
        return '/librairie-suivi.html#ref=' . rawurlencode($reference) . '&t=' . rawurlencode($jeton);
    }

    public function suivi(string $reference, string $jeton): string
    {
        return $this->absolu(self::suiviRelatif($reference, $jeton));
    }

    public function livre(string $slug): string
    {
        return $this->absolu('/librairie/' . rawurlencode($slug));
    }

    public function vitrine(): string
    {
        return $this->absolu('/librairie.html');
    }

    public function mesCommandes(): string
    {
        return $this->absolu('/librairie-commandes.html');
    }

    /** Lien de confirmation d'une demande « Prévenez-moi » (7 jours, usage unique). */
    public function alerteConfirmer(string $jeton): string
    {
        return $this->absolu('/librairie.html#alerte-confirmer=' . rawurlencode($jeton));
    }

    public function alerteRetirer(string $jeton): string
    {
        return $this->absolu('/librairie.html#alerte-retirer=' . rawurlencode($jeton));
    }

    public function gestion(string $route = ''): string
    {
        return $this->absolu('/librairie-gestion.html' . ($route !== '' ? '#/' . ltrim($route, '/') : ''));
    }

    public function gestionJeton(string $jeton): string
    {
        return $this->gestion('jeton/' . rawurlencode($jeton));
    }
}
