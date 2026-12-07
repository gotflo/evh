<?php
declare(strict_types=1);

// Gestion de la librairie (équipe) : table des routes et permissions dans
// _lib/Librairie/Gestion/Routes.php. Voir server/librairie/API.md (section 6).

ini_set('display_errors', '0');
// Traitement des couvertures et des pièces justificatives (images jusqu'à 40 mégapixels).
ini_set('memory_limit', '384M');
set_time_limit(90);

$config = require dirname(__DIR__) . '/_lib/bootstrap.php';

Evh\Librairie\Socle\Routeur::servir(
    new Evh\Librairie\Socle\Contexte($config),
    Evh\Librairie\Gestion\Routes::table(),
    [Evh\Librairie\Gestion\Routes::class, 'acces']
);
