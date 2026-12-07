<?php
declare(strict_types=1);

namespace Evh\Librairie\Socle;

/**
 * Base des contrôleurs : une méthode publique par route, qui renvoie un
 * tableau (réponse 200 {"ok": true, ...}) ou une Reponse, ou lance une ErreurHttp.
 */
abstract class Controleur
{
    public function __construct(
        protected readonly Contexte $ctx,
        protected readonly Requete $requete,
        protected readonly ?Identite $identite = null,
    ) {
    }

    /** @return array<string, mixed> */
    protected function corps(): array
    {
        return $this->requete->corps();
    }

    protected function validateur(): Validateur
    {
        return new Validateur($this->requete->corps());
    }

    /** Vérifie une permission en plus de celle de la route (ex. remboursement). */
    protected function exiger(string $permission): void
    {
        if ($this->identite === null || !$this->identite->peut($permission)) {
            throw ErreurHttp::interdit();
        }
    }

    protected function peut(string $permission): bool
    {
        return $this->identite !== null && $this->identite->peut($permission);
    }

    protected function utilisateurId(): ?int
    {
        return $this->identite?->utilisateurId();
    }

    /** Entier strictement positif lu dans le corps (identifiant), ou 422. */
    protected function idCorps(string $cle = 'id'): int
    {
        $v = $this->validateur();
        $id = $v->entier($cle, 1, 2147483647);
        $v->verifier();

        return (int) $id;
    }

    /** Identifiant lu dans l'adresse (?id=), ou 404. */
    protected function idParametre(string $cle = 'id'): int
    {
        $id = $this->requete->parametreEntier($cle);
        if ($id === null || $id < 1) {
            throw ErreurHttp::introuvable();
        }

        return $id;
    }
}
