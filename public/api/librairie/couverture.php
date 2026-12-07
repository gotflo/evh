<?php
declare(strict_types=1);

// Secours des couvertures : quand une image publiée manque dans
// medias/librairie/ (dossier effacé, déménagement), elle est republiée depuis
// le dossier privé puis servie. En temps normal, le serveur web sert les
// images directement, sans lancer PHP.

ini_set('display_errors', '0');

$config = require dirname(__DIR__) . '/_lib/bootstrap.php';
$ctx = new Evh\Librairie\Socle\Contexte($config);
$requete = Evh\Librairie\Socle\Requete::depuisGlobales();

try {
    if (!in_array($requete->methode(), ['GET', 'HEAD'], true)) {
        $reponse = Evh\Librairie\Socle\Reponse::brut('Méthode non autorisée', 'text/plain; charset=utf-8', ['Allow' => 'GET'], 405);
    } else {
        $reponse = $ctx->couvertures()->servirSecours($requete);
    }
} catch (Throwable $e) {
    $ctx->logger()->error('Librairie : couverture en échec', ['type' => $e::class, 'erreur' => $e->getMessage()]);
    $reponse = Evh\Librairie\Socle\Reponse::brut('Image indisponible', 'text/plain; charset=utf-8', [], 500);
}
$reponse->envoyer();
