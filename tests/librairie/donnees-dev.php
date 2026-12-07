<?php
declare(strict_types=1);

/*
 * Données de développement de la librairie (jamais en production).
 *
 * Recrée toutes les tables lib_* de la base de DÉVELOPPEMENT, importe le
 * catalogue de référence, crée un administrateur (outil librairie-admin.php,
 * invitation reçue dans Mailpit) et une personne par rôle, puis enregistre du
 * stock par des réceptions (service Receptions) pour avoir des cas variés :
 * en stock, stock limité, précommande, à paraître, épuisé. Deux commandes
 * d'essai complètent le tout.
 *
 * Lancer :
 *   EVH_PRIVATE_DIR=D:/projets/evh_private_dev php tests/librairie/donnees-dev.php
 *
 * Les identifiants sont écrits dans <dossier privé>/IDENTIFIANTS-DEV.txt
 * (jamais dans le dépôt), puis « donnees ok » est ajouté à ETAT-SOCLE.txt.
 */

if (PHP_SAPI !== 'cli') {
    exit;
}

$prive = getenv('EVH_PRIVATE_DIR') ?: exit("EVH_PRIVATE_DIR doit pointer vers le dossier privé de développement.\n");
$prive = rtrim($prive, '/\\');
// Couvertures publiées hors du dépôt : le serveur de développement les republie au besoin.
putenv('LIBRAIRIE_MEDIAS_DIR=' . $prive . '/medias-librairie');

$config = require __DIR__ . '/../../public/api/_lib/bootstrap.php';
require __DIR__ . '/outils-base.php';
if ($config->get('APP_ENV') !== 'local' || !preg_match('/dbname=evh_librairie_(dev|test|e2e)\b/', $config->get('DB_DSN'))) {
    exit("Refus : APP_ENV=local et une base evh_librairie_dev, evh_librairie_test ou evh_librairie_e2e sont exigés.\n");
}

use Evh\Librairie\Socle\Contexte;
use Evh\Librairie\Socle\Horloge;
use Evh\Librairie\Socle\Permissions;
use Evh\Librairie\Socle\Securite;

/* ------------------------------------------------------------------ remise à zéro */

$ctx = new Contexte($config);
recreerTablesLibrairie($ctx->base()->pdo);
echo "Schéma recréé.\n";
viderDossiersLibrairie($prive);

/* ------------------------------------------------------------------ catalogue et administrateur */

$php = escapeshellarg(PHP_BINARY);
$cli = __DIR__ . '/../../public/api/_lib/cli/';
echo shell_exec($php . ' ' . escapeshellarg($cli . 'librairie-importer.php') . ' 2>&1');
$sortie = (string) shell_exec($php . ' ' . escapeshellarg($cli . 'librairie-admin.php') . ' admin@librairie.test "Administrateur Essai" 2>&1');
echo $sortie;
if (!preg_match('~#/jeton/([A-Za-z0-9_-]{43})~', $sortie, $m)) {
    exit("Lien d'invitation introuvable dans la sortie de librairie-admin.php.\n");
}

$identifiants = [];
$motDePasse = static fn (): string => 'dev-' . bin2hex(random_bytes(6)) . '-Lib';
$mdp = $motDePasse();
$ctx->equipe()->definirMotDePasse($m[1], $mdp);
$identifiants[] = ['administrateur', 'admin@librairie.test', $mdp];

foreach ([Permissions::GESTIONNAIRE, Permissions::VENDEUR, Permissions::COMPTABLE] as $role) {
    $courriel = $role . '@librairie.test';
    $id = $ctx->equipe()->creer(ucfirst($role) . ' Essai', $courriel, $role, 1);
    $mdp = $motDePasse();
    $ctx->equipe()->definirMotDePasse($ctx->equipe()->creerJeton($id, 'invitation'), $mdp);
    $identifiants[] = [$role, $courriel, $mdp];
}
echo "Équipe créée (un compte par rôle).\n";

/* ------------------------------------------------------------------ stock et cas variés */

$base = $ctx->base();
$idParSlug = static fn (string $slug): int => (int) ($base->valeur('SELECT id FROM lib_livres WHERE slug = ?', [$slug]) ?? exit("Livre absent : {$slug}\n"));

$stock = [
    'devenir-un-porteur-de-gloire' => [20, 1500],
    'j-ai-donne-ma-vie-a-jesus-que-dois-je-faire' => [12, 600],
    'je-suis-une-personne-heureuse-mon-secret' => [6, 600],
    'le-fruit-d-une-vie-ordonnee' => [8, 750],
    'boost-5-oint-et-consacre' => [15, 750],
    'insatisfait' => [2, 1700],
];
$lignes = [];
foreach ($stock as $slug => [$quantite, $cout]) {
    $lignes[] = ['livre_id' => $idParSlug($slug), 'quantite' => $quantite, 'cout_unitaire_cents' => $cout];
}
$reception = $ctx->receptions()->enregistrer([
    'date' => Horloge::aujourdhui(),
    'reference_facture' => 'ESSAI-001',
    'note' => 'Stock de départ (développement)',
    'lignes' => $lignes,
    'creer_depense' => true,
    'mode_paiement' => 'interac',
], 1, Securite::uuid(), ['essai' => 'stock de depart']);
echo "Réception n° {$reception['reception_id']} enregistrée.\n";

// Réglages propres au développement : à paraître, épuisé sans précommande, livre du moment.
$base->executer('UPDATE lib_livres SET date_sortie = ? WHERE id = ?', [date('Y-m-d', strtotime('+75 days')), $idParSlug('7-alertes-avant-que-ton-couple-ne-se-brise')]);
$base->executer('UPDATE lib_livres SET precommande_ouverte = 0 WHERE id = ?', [$idParSlug('manifeste-la-bonte-comme-dieu')]);
$base->executer('UPDATE lib_livres SET vedette = 1 WHERE id = ?', [$idParSlug('devenir-un-porteur-de-gloire')]);
$ctx->pouls()->incrementer('catalogue', 'stock');

/* ------------------------------------------------------------------ commandes d'essai */

$commande = static function (string $prenom, string $courriel, array $lignes) use ($ctx): string {
    $corps = [
        'cle_idempotence' => Securite::uuid(),
        'client' => ['prenom' => $prenom, 'nom' => 'Essai', 'courriel' => $courriel, 'telephone' => '418 555-0100'],
        'lignes' => $lignes,
        'retrait' => 'eglise',
        'paiement_prevu' => 'sur_place',
        'note' => '',
    ];
    $creation = $ctx->creation();
    $resultat = $creation->creer($creation->validerCorps($corps), $corps);

    return $resultat['reference'];
};
$r1 = $commande('Client', 'client.un@exemple.test', [
    ['livre_id' => $idParSlug('devenir-un-porteur-de-gloire'), 'quantite' => 2],
    ['livre_id' => $idParSlug('insatisfait'), 'quantite' => 1],
]);
$r2 = $commande('Cliente', 'client.deux@exemple.test', [
    ['livre_id' => $idParSlug('boost-5-oint-et-consacre'), 'quantite' => 1],
    ['livre_id' => $idParSlug('les-4-m-de-la-femme-de-dieu'), 'quantite' => 1],
]);
$ctx->executerTachesApresReponse();
echo "Commandes d'essai : {$r1} (en stock), {$r2} (mixte, un livre en précommande).\n";

/* ------------------------------------------------------------------ identifiants et état */

$texte = "Identifiants de développement de la librairie (base evh_librairie_dev).\n"
    . "Générés le " . Horloge::maintenant() . " par tests/librairie/donnees-dev.php. Ne jamais copier dans le dépôt.\n\n"
    . "Gestion : /librairie-gestion.html. Après le mot de passe, le code à 6 chiffres arrive\n"
    . "dans Mailpit (http://127.0.0.1:8025). Cocher « se souvenir de cet appareil » évite le code 30 jours.\n\n";
foreach ($identifiants as [$role, $courriel, $mdp]) {
    $texte .= str_pad($role, 15) . $courriel . '  ' . $mdp . "\n";
}
$texte .= "\n« Mes commandes » : client.un@exemple.test ({$r1}) ou client.deux@exemple.test ({$r2}),\n"
    . "code reçu dans Mailpit. Toute autre adresse fonctionne aussi (aucune commande).\n\n"
    . "Livres utiles :\n"
    . "  en stock         devenir-un-porteur-de-gloire (livre du moment), boost-5-oint-et-consacre\n"
    . "  stock limité     insatisfait (2 exemplaires, 1 déjà réservé)\n"
    . "  précommande      les-4-m-de-la-femme-de-dieu et tous les livres sans stock\n"
    . "  à paraître       7-alertes-avant-que-ton-couple-ne-se-brise (date dans 75 jours)\n"
    . "  épuisé           manifeste-la-bonte-comme-dieu (précommandes fermées : « Prévenez-moi »)\n";
file_put_contents($prive . '/IDENTIFIANTS-DEV.txt', $texte);

$etat = $prive . '/ETAT-SOCLE.txt';
$lignesEtat = is_file($etat) ? (file($etat, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) ?: []) : [];
if (!in_array('donnees ok', $lignesEtat, true)) {
    file_put_contents($etat, "donnees ok\n", FILE_APPEND);
}
echo "Identifiants écrits dans IDENTIFIANTS-DEV.txt.\n";
