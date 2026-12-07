<?php
declare(strict_types=1);

// Fiche d'un livre à l'adresse /librairie/<slug> (réécrite par le .htaccess
// racine vers page-livre.php?slug=) : la page librairie-livre.html avec les
// balises de partage et de référencement du livre.

ini_set('display_errors', '0');

$config = require dirname(__DIR__) . '/_lib/bootstrap.php';
$ctx = new Evh\Librairie\Socle\Contexte($config);
$requete = Evh\Librairie\Socle\Requete::depuisGlobales();

try {
    if (!in_array($requete->methode(), ['GET', 'HEAD'], true)) {
        $reponse = Evh\Librairie\Socle\Reponse::brut('Méthode non autorisée', 'text/plain; charset=utf-8', ['Allow' => 'GET'], 405);
    } else {
        $reponse = (new Evh\Librairie\Public\PageLivre($ctx))->servir($requete);
    }
} catch (Throwable $e) {
    $ctx->logger()->error('Librairie : page livre en échec', ['type' => $e::class, 'erreur' => $e->getMessage()]);
    $reponse = Evh\Librairie\Socle\Reponse::brut('Un problème technique est survenu. Réessayez dans un instant.', 'text/plain; charset=utf-8', [], 500);
}
$reponse->envoyer();
