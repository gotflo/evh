<?php
declare(strict_types=1);

namespace Evh\Librairie\Exports;

/** Valeur numérique déjà formatée pour le CSV (jamais préfixée d'une apostrophe). */
final class Montant
{
    public function __construct(public readonly string $texte)
    {
    }
}
