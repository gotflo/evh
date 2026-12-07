<?php
declare(strict_types=1);

namespace Evh\Librairie\Socle;

/** La clé d'idempotence vient d'être enregistrée par une requête identique. */
final class DoublonIdempotence extends \RuntimeException
{
}
