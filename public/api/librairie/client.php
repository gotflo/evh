<?php
declare(strict_types=1);

// « Mes commandes » : connexion par code, commandes, messages, profil, alertes.
// Voir server/librairie/API.md (section 5).

ini_set('display_errors', '0');

$config = require dirname(__DIR__) . '/_lib/bootstrap.php';

Evh\Librairie\Socle\Routeur::servir(
    new Evh\Librairie\Socle\Contexte($config),
    Evh\Librairie\Client\ClientControleur::routes(),
    [Evh\Librairie\Client\ClientControleur::class, 'acces']
);
