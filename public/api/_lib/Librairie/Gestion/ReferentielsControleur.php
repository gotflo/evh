<?php
declare(strict_types=1);

namespace Evh\Librairie\Gestion;

use Evh\Librairie\Catalogue\Referentiels;

/**
 * Auteurs, catégories, collections et fournisseurs (API 6.3).
 */
final class ReferentielsControleur extends ControleurGestion
{
    /** GET referentiels */
    public function tout(): array
    {
        return $this->service()->tout();
    }

    /** POST auteurs/enregistrer */
    public function enregistrerAuteur(): array
    {
        return ['auteur' => $this->service()->enregistrerAuteur($this->corps(), $this->moi())];
    }

    /** POST auteurs/supprimer */
    public function supprimerAuteur(): array
    {
        $this->service()->supprimerAuteur($this->idCorps(), $this->moi());

        return [];
    }

    /** POST categories/enregistrer */
    public function enregistrerCategorie(): array
    {
        return ['categorie' => $this->service()->enregistrerCategorie($this->corps(), $this->moi())];
    }

    /** POST categories/supprimer */
    public function supprimerCategorie(): array
    {
        $this->service()->supprimerCategorie($this->idCorps(), $this->moi());

        return [];
    }

    /** POST fournisseurs/enregistrer */
    public function enregistrerFournisseur(): array
    {
        return ['fournisseur' => $this->service()->enregistrerFournisseur($this->corps(), $this->moi())];
    }

    /** POST fournisseurs/supprimer */
    public function supprimerFournisseur(): array
    {
        $this->service()->supprimerFournisseur($this->idCorps(), $this->moi());

        return [];
    }

    private function service(): Referentiels
    {
        return $this->ctx->service(Referentiels::class);
    }
}
