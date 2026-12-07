<?php
declare(strict_types=1);

// API publique de la librairie : catalogue, fiche, panier, commande, suivi,
// listes d'attente, pouls, plan du site. Voir server/librairie/API.md.
// Toute la logique est dans _lib/Librairie (dossier fermé au web).

ini_set('display_errors', '0');

$config = require dirname(__DIR__) . '/_lib/bootstrap.php';

Evh\Librairie\Socle\Routeur::servir(
    new Evh\Librairie\Socle\Contexte($config),
    Evh\Librairie\Public\PublicControleur::routes(),
    static fn () => null
);
