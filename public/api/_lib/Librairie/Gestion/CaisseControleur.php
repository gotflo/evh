<?php
declare(strict_types=1);

namespace Evh\Librairie\Gestion;

use Evh\Librairie\Caisse\Caisse;
use Evh\Librairie\Commandes\Commandes;
use Evh\Librairie\Socle\ErreurHttp;
use Evh\Librairie\Socle\Reponse;

/**
 * Caisse du comptoir (API 6.6).
 */
final class CaisseControleur extends ControleurGestion
{
    /** GET caisse */
    public function ecran(): array
    {
        $pretes = $this->ctx->base()->lignes(
            'SELECT * FROM lib_commandes WHERE statut = ? OR (statut = ? AND partie_prete = 1) ORDER BY cree_le, id LIMIT 200',
            [Commandes::PRETE, Commandes::EN_ATTENTE]
        );

        return [
            'session' => $this->caisse()->ouverte(),
            'livres' => $this->caisse()->livres(),
            'pretes' => $this->ctx->service(VueCommande::class)->resumes($pretes),
        ];
    }

    /** POST caisse/ouvrir */
    public function ouvrir(): array
    {
        $v = $this->validateur();
        $fond = $v->entier('fond_initial_cents', 0, Caisse::MAX_MONTANT);
        $v->verifier();

        return ['session' => $this->caisse()->ouvrir((int) $fond, $this->moi())];
    }

    /** POST caisse/vente (idempotente) */
    public function vente(): Reponse
    {
        $resultat = $this->caisse()->vendre($this->corps(), $this->identite ?? throw ErreurHttp::nonConnecte());

        // 201 à la création, 200 au rejeu (même clé, même corps : API.md, « Idempotence »).
        return Reponse::json(['commande' => $this->commande($resultat['commande_id']), 'monnaie_cents' => $resultat['monnaie_cents']], $resultat['rejeu'] ? 200 : 201);
    }

    /** POST caisse/retrait (idempotent) */
    public function retrait(): array
    {
        $resultat = $this->caisse()->retirer($this->corps(), $this->identite ?? throw ErreurHttp::nonConnecte());

        return ['commande' => $this->commande($resultat['commande_id']), 'monnaie_cents' => $resultat['monnaie_cents']];
    }

    /** POST caisse/fermer */
    public function fermer(): array
    {
        $v = $this->validateur();
        $compte = $v->entier('comptant_compte_cents', 0, 10 * Caisse::MAX_MONTANT);
        $note = $v->texte('note', 1, 500, false, true);
        $v->verifier();

        return ['session' => $this->caisse()->fermer((int) $compte, $note, $this->moi())];
    }

    /** GET caisse/sessions */
    public function sessions(): array
    {
        $pagination = $this->pagination(20);
        $resultat = $this->caisse()->sessions($pagination['par_page'], $pagination['decalage']);

        return ['sessions' => $resultat['sessions'], 'pagination' => self::infosPagination($pagination, $resultat['total'])];
    }

    private function caisse(): Caisse
    {
        return $this->ctx->service(Caisse::class);
    }

    /** @return array<string, mixed> CommandeGestion */
    private function commande(int $id): array
    {
        $commande = $this->ctx->commandes()->charger($id) ?? throw ErreurHttp::introuvable();

        return $this->ctx->service(VueCommande::class)->gestion($commande, $this->identite);
    }
}
