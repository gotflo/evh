<?php
declare(strict_types=1);

namespace Evh\Librairie\Gestion;

use Evh\Librairie\Socle\Controleur;

/**
 * Réglages dans la gestion (API 6.9). Le socle fournit « reglages/publics » ;
 * la lecture et l'enregistrement complets (reglages.gerer) s'ajoutent ici,
 * avec le service Reglages::tous() et Reglages::enregistrer().
 */
final class ReglagesControleur extends Controleur
{
    public function publics(): array
    {
        $reglages = $this->ctx->reglages();

        return [
            'reglages' => $reglages->publics(),
            'rabais_max_vendeur_pct' => (int) $reglages->valeur('rabais_max_vendeur_pct'),
        ];
    }

    /** GET reglages (réglages complets, sans taxe réglable). */
    public function tous(): array
    {
        return ['reglages' => $this->ctx->reglages()->tous()];
    }

    /** POST reglages/enregistrer (partiel accepté ; un champ « taxes » est ignoré). */
    public function enregistrer(): array
    {
        $partiel = $this->corps();
        unset($partiel['taxes']);
        $utilisateurId = (int) $this->utilisateurId();

        return ['reglages' => $this->ctx->reglages()->enregistrer($partiel, $utilisateurId)];
    }
}
