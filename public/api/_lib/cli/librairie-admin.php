<?php
declare(strict_types=1);

// Crée un administrateur de la librairie et lui envoie son invitation par
// courriel (lien valable 48 heures pour choisir son mot de passe).
// Ligne de commande uniquement :
//   php api/_lib/cli/librairie-admin.php courriel@exemple.org "Prénom Nom"
// Si la personne existe déjà sans mot de passe, l'invitation est renvoyée.
// Avec APP_ENV=local, le lien est aussi affiché (développement seulement).

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

$config = require dirname(__DIR__) . '/bootstrap.php';

use Evh\Librairie\Socle\Contexte;
use Evh\Librairie\Socle\Permissions;
use Evh\Librairie\Socle\Validateur;

$courriel = Validateur::normaliserCourriel((string) ($argv[1] ?? ''));
$nom = Validateur::nettoyer((string) ($argv[2] ?? ''));
if ($courriel === null || mb_strlen($nom) < 2 || mb_strlen($nom) > 120) {
    fwrite(STDERR, "Usage : php librairie-admin.php courriel@exemple.org \"Prénom Nom\"\n");
    exit(1);
}

$ctx = new Contexte($config);
$equipe = $ctx->equipe();
$existant = $equipe->parCourriel($courriel);

if ($existant !== null && $existant['mot_de_passe_hash'] !== null) {
    fwrite(STDERR, "Cette adresse a déjà un compte actif dans l'équipe. Pour un oubli de mot de passe, utilisez « Mot de passe oublié » dans la gestion.\n");
    exit(1);
}

$id = $existant !== null ? (int) $existant['id'] : $equipe->creer($nom, $courriel, Permissions::ADMINISTRATEUR, null);
echo $existant !== null ? "Compte déjà créé, invitation renvoyée.\n" : "Administrateur créé (n° {$id}).\n";

try {
    $jeton = $equipe->inviter($id);
} catch (Throwable $e) {
    fwrite(STDERR, "L'invitation n'a pas pu partir : " . $e->getMessage() . "\nLe compte existe : relancez la même commande pour renvoyer l'invitation.\n");
    exit(1);
}

echo "Invitation envoyée à {$courriel} (lien valable 48 heures).\n";
if ($config->get('APP_ENV') === 'local') {
    echo 'Lien (développement) : ' . $ctx->liens()->gestionJeton($jeton) . "\n";
}
