<?php
declare(strict_types=1);

/*
 * Tests d'intégration de la gestion de la librairie : vraies
 * requêtes HTTP vers gestion.php, vérifications dans MySQL et dans Mailpit
 * (PLAN section 8).
 *
 * Couvre : matrice route par rôle (403), attribution FIFO (réception,
 * annulation, inventaire), désallocation, remise partielle, caisse (ouverture,
 * vente, retrait, clôture), idempotence des paiements, résumé comptable
 * (ventes, marge, résultat, à recevoir, acomptes), dépenses et pièces,
 * exports CSV, import CSV, catalogue, clients, équipe et journal.
 *
 * Prérequis :
 *  - le serveur PHP lancé avec le dossier privé de TEST de la gestion :
 *      EVH_PRIVATE_DIR=<dossier> LIBRAIRIE_MEDIAS_DIR=<dossier>/medias-librairie \
 *      php -S 127.0.0.1:8096 -t public server/librairie/routeur-dev.php
 *  - MySQL avec la base evh_librairie_test_gestion (LIBRAIRIE_URL du .env de
 *    test = http://127.0.0.1:8096) ;
 *  - Mailpit (SMTP 1025, interface 8025).
 *
 * Lancer : EVH_PRIVATE_DIR=<dossier> php tests/librairie/api-gestion.test.php
 * ATTENTION : recrée toutes les tables lib_* de la base de test. Dans Mailpit,
 * seuls les courriels envoyés aux adresses de l'essai sont retirés à la fin.
 */

if (PHP_SAPI !== 'cli') {
    exit;
}

$prive = rtrim(getenv('EVH_PRIVATE_DIR') ?: exit("EVH_PRIVATE_DIR doit pointer vers le dossier privé de TEST.\n"), '/\\');
$adresseServeur = rtrim(getenv('LIBRAIRIE_TEST_URL') ?: 'http://127.0.0.1:8096', '/');
$mailpit = getenv('LIBRAIRIE_TEST_MAILPIT') ?: 'http://127.0.0.1:8025';
putenv('LIBRAIRIE_MEDIAS_DIR=' . $prive . '/medias-librairie');

$config = require __DIR__ . '/../../public/api/_lib/bootstrap.php';
require __DIR__ . '/outils-base.php';
if ($config->get('APP_ENV') !== 'local' || !preg_match('/dbname=evh_librairie_test_gestion\b/', (string) $config->get('DB_DSN'))) {
    exit("Refus : APP_ENV=local et la base evh_librairie_test_gestion sont exigés.\n");
}

use Evh\Librairie\Caisse\Caisse;
use Evh\Librairie\Commandes\Commandes;
use Evh\Librairie\Exports\Csv;
use Evh\Librairie\Gestion\Routes;
use Evh\Librairie\Socle\Contexte;
use Evh\Librairie\Socle\ErreurHttp;
use Evh\Librairie\Socle\Horloge;
use Evh\Librairie\Socle\Identite;
use Evh\Librairie\Socle\Permissions;
use Evh\Librairie\Socle\Securite;
use Evh\Librairie\Socle\Sessions;
use Evh\Librairie\Stock\Ajustements;
use Evh\Librairie\Stock\Remises;

/* ------------------------------------------------------------------ outils */

$reussis = 0;
$echecs = 0;
$adressesEssai = [];
$suffixe = bin2hex(random_bytes(3));

/** Note une vérification ; en cas d'échec, $detail (réponse reçue...) est affiché en abrégé. */
function verifier(bool $condition, string $libelle, mixed $detail = null): void
{
    global $reussis, $echecs;
    if ($condition) {
        $reussis++;
        echo "  ok    {$libelle}\n";
    } else {
        $echecs++;
        echo "  ÉCHEC {$libelle}\n";
        if ($detail !== null) {
            if (is_array($detail) && array_key_exists('json', $detail) && array_key_exists('statut', $detail)) {
                $detail = ['statut' => $detail['statut'], 'json' => $detail['json'] ?? substr((string) $detail['brut'], 0, 300)];
            }
            echo '        ' . substr((string) json_encode($detail, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), 0, 1200) . "\n";
        }
    }
}

/** Valeur au bout d'un chemin « a.b.c » (null si absente). */
function lire(mixed $objet, string $chemin): mixed
{
    foreach (explode('.', $chemin) as $cle) {
        if (!is_array($objet) || !array_key_exists($cle, $objet)) {
            return null;
        }
        $objet = $objet[$cle];
    }

    return $objet;
}

/** Vrai si la clé existe au bout du chemin et vaut null (un champ masqué, pas un champ absent). */
function estNul(mixed $objet, string $chemin): bool
{
    $parties = explode('.', $chemin);
    $derniere = array_pop($parties);
    $parent = $parties === [] ? $objet : lire($objet, implode('.', $parties));

    return is_array($parent) && array_key_exists($derniere, $parent) && $parent[$derniere] === null;
}

function scenario(string $titre): void
{
    echo "\n{$titre}\n";
}

/** Adresse propre à cet essai (retirée de Mailpit à la fin). */
function adresse(string $nom): string
{
    global $suffixe, $adressesEssai;
    $adresse = "{$nom}.{$suffixe}@gestion-essai.test";
    $adressesEssai[$adresse] = true;

    return $adresse;
}

/** Chemin d'une route de la gestion. */
function route(string $route, array $parametres = []): string
{
    return '/api/librairie/gestion.php?r=' . $route . ($parametres === [] ? '' : '&' . http_build_query($parametres));
}

/** Code d'erreur d'une réponse (champ « code »), ou null. */
function code(array $r): ?string
{
    return is_array($r['json']) ? ($r['json']['code'] ?? null) : null;
}

/** Navigateur minimal d'une personne de l'équipe : cookie de session, jeton CSRF, origine du site. */
final class Navigateur
{
    public function __construct(
        private readonly string $base,
        private readonly string $origine,
        private readonly ?string $jeton = null,
        private readonly ?string $csrf = null,
    ) {
    }

    public function get(string $route, array $parametres = []): array
    {
        return $this->appel('GET', route($route, $parametres), null);
    }

    public function post(string $route, mixed $corps = [], array $entetes = []): array
    {
        $brut = is_string($corps) ? $corps : json_encode($corps === [] ? new stdClass() : $corps, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);

        return $this->appel('POST', route($route), $brut, $entetes + ['Content-Type' => 'application/json']);
    }

    /** @param array<string, array{0: string, 1: string, 2: string}> $fichiers champ => [chemin, type, nom] */
    public function multipart(string $route, array $champs, array $fichiers = []): array
    {
        foreach ($fichiers as $nom => [$chemin, $type, $nomFichier]) {
            $champs[$nom] = new CURLFile($chemin, $type, $nomFichier);
        }

        return $this->appel('POST', route($route), $champs);
    }

    public function appel(string $methode, string $chemin, string|array|null $donnees, array $entetes = []): array
    {
        $entetes += ['Origin' => $this->origine];
        if ($this->jeton !== null) {
            $entetes['Cookie'] = 'evh_lib_admin=' . $this->jeton;
            if ($methode === 'POST' && $this->csrf !== null) {
                $entetes += ['X-CSRF-Token' => $this->csrf];
            }
        }
        $recu = [];
        $ch = curl_init($this->base . $chemin);
        curl_setopt_array($ch, [
            CURLOPT_CUSTOMREQUEST => $methode,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT => 60,
            CURLOPT_HTTPHEADER => array_map(static fn ($n, $v) => "{$n}: {$v}", array_keys($entetes), $entetes),
            CURLOPT_HEADERFUNCTION => static function ($ch, string $ligne) use (&$recu): int {
                if (str_contains($ligne, ':')) {
                    [$nom, $valeur] = array_map('trim', explode(':', $ligne, 2));
                    $recu[strtolower($nom)] = $valeur;
                }

                return strlen($ligne);
            },
        ]);
        if ($donnees !== null) {
            curl_setopt($ch, CURLOPT_POSTFIELDS, $donnees);
        }
        $corps = (string) curl_exec($ch);
        $statut = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        curl_close($ch);

        return ['statut' => $statut, 'entetes' => $recu, 'json' => json_decode($corps, true), 'brut' => $corps];
    }
}

function mailpit(string $methode, string $chemin): mixed
{
    global $mailpit;
    $ch = curl_init($mailpit . $chemin);
    curl_setopt_array($ch, [CURLOPT_CUSTOMREQUEST => $methode, CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 10]);
    $brut = (string) curl_exec($ch);
    curl_close($ch);

    return json_decode($brut, true) ?? $brut;
}

/** Courriels reçus par une adresse, du plus récent au plus ancien (résumés Mailpit). */
function courrielsPour(string $adresse): array
{
    return mailpit('GET', '/api/v1/search?query=' . rawurlencode('to:' . $adresse))['messages'] ?? [];
}

/** Attend (8 s au plus) que l'adresse ait reçu $nombre courriels, puis renvoie le plus récent en entier. */
function attendreCourriel(string $adresse, int $nombre = 1): ?array
{
    for ($i = 0; $i < 40; $i++) {
        $liste = courrielsPour($adresse);
        if (count($liste) >= $nombre) {
            return mailpit('GET', '/api/v1/message/' . $liste[0]['ID']);
        }
        usleep(200000);
    }

    return null;
}

/** Ouvre directement une session de gestion (sans passer par le code à 6 chiffres). */
function navigateurPour(int $utilisateurId): Navigateur
{
    global $base, $adresseServeur, $origine;
    $jeton = Securite::jeton();
    $csrf = bin2hex(random_bytes(32));
    $maintenant = Horloge::maintenant();
    $base->inserer('lib_sessions', [
        'type' => Sessions::GESTION,
        'utilisateur_id' => $utilisateurId,
        'client_id' => null,
        'jeton_hash' => Securite::hachage($jeton),
        'csrf' => $csrf,
        'cree_le' => $maintenant,
        'vu_le' => $maintenant,
        'expire_le' => Horloge::decale('+2 hours'),
        'expire_absolu_le' => Horloge::decale('+12 hours'),
        'ip_hmac' => null,
        'appareil' => 'Essai automatique',
    ]);

    return new Navigateur($adresseServeur, $origine, $jeton, $csrf);
}

function commandeBase(int $id): array
{
    global $base;

    return $base->ligne('SELECT * FROM lib_commandes WHERE id = ?', [$id]) ?? [];
}

function versionCommande(int $id): int
{
    return (int) (commandeBase($id)['version'] ?? 0);
}

function livreBase(int $id): array
{
    global $base;

    return $base->ligne('SELECT * FROM lib_livres WHERE id = ?', [$id]) ?? [];
}

function alloue(int $commandeId): int
{
    global $base;

    return (int) $base->valeur('SELECT COALESCE(SUM(quantite_allouee), 0) FROM lib_commande_lignes WHERE commande_id = ?', [$commandeId]);
}

function courrielEnFile(string $type, string $destinataire): bool
{
    global $base;

    return (int) $base->valeur('SELECT COUNT(*) FROM lib_courriels WHERE type = ? AND destinataire = ?', [$type, $destinataire]) > 0;
}

/**
 * Processus enfant des essais de course (revue securite-gestion G1, G2, G11).
 * Lance l'opération en REPEATABLE READ pendant que le parent tient un verrou
 * (réception du livre, clôture de la caisse) : le code doit relire sous verrou
 * ce qu'il écrit, quel que soit le niveau d'isolation. Écrit un JSON
 * {resultat} ou {statut, code}, avec la durée passée dans l'opération.
 *
 * @param list<string> $args mode, commande_id, version, ligne_id, utilisateur_id, livre_id
 */
function enfantCourse(Contexte $ctx, array $args): int
{
    $mode = (string) ($args[0] ?? '');
    [$commandeId, $version, $ligneId, $utilisateurId, $livreId] = array_map('intval', array_slice($args + array_fill(0, 6, '0'), 1, 5));
    $base = $ctx->base();
    $base->pdo->exec('SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    $identite = new Identite(Sessions::GESTION, ['id' => 0, 'csrf' => ''], $base->ligne('SELECT * FROM lib_utilisateurs WHERE id = ?', [$utilisateurId]));
    $remises = $ctx->service(Remises::class);
    $caisse = $ctx->service(Caisse::class);
    $prix = (int) $base->valeur('SELECT prix_cents FROM lib_livres WHERE id = ?', [$livreId]);
    $debut = microtime(true);
    try {
        $sortie = ['resultat' => match ($mode) {
            'remettre' => $remises->remettre($commandeId, $version, null, $utilisateurId),
            'retour' => $base->transaction(static fn () => $remises->retourner($commandeId, $version, [$ligneId => 2], true, null, $utilisateurId)),
            'retrait' => $caisse->retirer(['cle_idempotence' => Securite::uuid(), 'commande_id' => $commandeId, 'version' => $version, 'paiements' => []], $identite),
            'vente' => $caisse->vendre(['cle_idempotence' => Securite::uuid(), 'lignes' => [['livre_id' => $livreId, 'quantite' => 1]], 'rabais_cents' => $prix, 'paiements' => [], 'envoyer_recu' => false], $identite),
            'recalculer' => $ctx->service(Ajustements::class)->recalculer($utilisateurId),
        }];
    } catch (ErreurHttp $e) {
        $sortie = ['statut' => $e->statut, 'code' => $e->codeErreur];
    } catch (\Throwable $e) {
        $sortie = ['erreur' => get_class($e) . ' : ' . $e->getMessage()];
    }
    echo json_encode($sortie + ['attente' => round(microtime(true) - $debut, 2)], JSON_UNESCAPED_UNICODE);

    return 0;
}

if (($argv[1] ?? '') === '--course') {
    exit(enfantCourse(new Contexte($config), array_slice($argv, 2)));
}

/* ------------------------------------------------------------------ préparation */

$ctx = new Contexte($config);
$base = $ctx->base();
recreerTablesLibrairie($base->pdo);
viderDossiersLibrairie($prive);
viderDossier($prive . '/librairie/pieces');

$origine = rtrim((string) $config->get('LIBRAIRIE_URL'), '/');
if (@file_get_contents($adresseServeur . '/api/librairie/public.php?r=pouls') === false) {
    exit("Le serveur de test ne répond pas sur {$adresseServeur} (voir les prérequis en tête de fichier).\n");
}

$temporaire = sys_get_temp_dir() . '/evh-gestion-essai-' . $suffixe;
@mkdir($temporaire, 0700, true);
// Ménage même si l'essai s'arrête en route : courriels de l'essai dans Mailpit, fichiers temporaires.
register_shutdown_function(static function () use ($temporaire): void {
    global $adressesEssai;
    foreach (array_keys($adressesEssai) as $adresseEssai) {
        mailpit('DELETE', '/api/v1/search?query=' . rawurlencode('to:' . $adresseEssai));
    }
    viderDossier($temporaire);
    @rmdir($temporaire);
});
$aujourdhui = Horloge::aujourdhui();

$roles = [
    'admin' => Permissions::ADMINISTRATEUR,
    'gestionnaire' => Permissions::GESTIONNAIRE,
    'vendeur' => Permissions::VENDEUR,
    'comptable' => Permissions::COMPTABLE,
];
$comptes = [];
foreach ($roles as $nom => $role) {
    $id = $ctx->equipe()->creer(ucfirst($nom) . ' Essai', adresse($nom), $role, null);
    $comptes[$nom] = ['id' => $id, 'role' => $role, 'nav' => navigateurPour($id)];
}
$admin = $comptes['admin']['nav'];
$gest = $comptes['gestionnaire']['nav'];
$vendeur = $comptes['vendeur']['nav'];
$comptable = $comptes['comptable']['nav'];
$anonyme = new Navigateur($adresseServeur, $origine);

/* ------------------------------------------------------------------ 1. accès */

scenario('1. Accès : session, CSRF, origine et matrice route par rôle');
verifier($anonyme->get('tableau')['statut'] === 401, 'sans session : 401');
verifier($anonyme->post('caisse/ouvrir', ['fond_initial_cents' => 0])['statut'] === 401, 'POST sans session : 401');
$r = $admin->post('caisse/ouvrir', ['fond_initial_cents' => 0], ['X-CSRF-Token' => str_repeat('0', 64)]);
verifier($r['statut'] === 403 && code($r) === 'csrf', 'jeton CSRF faux : 403 « csrf »');
verifier($admin->post('caisse/ouvrir', ['fond_initial_cents' => 0], ['Origin' => 'https://autre-site.exemple'])['statut'] === 403, 'autre origine : 403');
verifier($admin->post('caisse/ouvrir', 'fond=0', ['Content-Type' => 'application/x-www-form-urlencoded'])['statut'] === 415, 'mauvais type de contenu : 415');
verifier($admin->get('route-inconnue')['statut'] === 404, 'route inconnue : 404');

$erreursMatrice = [];
$nbRoutes = 0;
foreach (Routes::table() as $cle => $definition) {
    [$methode, $nomRoute] = explode(' ', $cle, 2);
    $niveau = $definition[2] ?? Routes::AUCUNE;
    if (is_string($niveau) && in_array($niveau, [Routes::AUCUNE, Routes::PRE, Routes::SESSION], true)) {
        continue;
    }
    $nbRoutes++;
    $multipart = (bool) ($definition[3]['multipart'] ?? false);
    foreach ($comptes as $nom => $compte) {
        $permis = false;
        foreach ((array) $niveau as $permission) {
            $permis = $permis || Permissions::a($compte['role'], $permission);
        }
        $r = match (true) {
            $methode === 'GET' => $compte['nav']->get($nomRoute),
            $multipart => $compte['nav']->multipart($nomRoute, ['essai' => '1']),
            default => $compte['nav']->post($nomRoute, []),
        };
        $conforme = $permis
            ? !in_array($r['statut'], [401, 403, 415], true) && $r['statut'] < 500
            : $r['statut'] === 403 && code($r) === null;
        if (!$conforme) {
            $erreursMatrice[] = "{$cle} ({$nom}) : {$r['statut']}";
        }
    }
}
verifier($erreursMatrice === [], "matrice : {$nbRoutes} routes x 4 rôles, 403 exactement là où PLAN 4.3 refuse"
    . ($erreursMatrice === [] ? '' : ' : ' . implode(', ', array_slice($erreursMatrice, 0, 10))));
verifier((int) $base->valeur('SELECT COUNT(*) FROM lib_caisse_sessions') === 0 && (int) $base->valeur('SELECT COUNT(*) FROM lib_commandes') === 0, 'matrice : aucune écriture avec un corps vide');

/* ------------------------------------------------------------------ 2. réglages et référentiels */

scenario('2. Réglages et référentiels');
$adresseEquipe = adresse('equipe');
$r = $admin->post('reglages/enregistrer', ['notifications_equipe' => [$adresseEquipe], 'taxes' => ['lignes' => [['nom' => 'TPS', 'taux' => 5]]]]);
verifier($r['statut'] === 200 && ($r['json']['reglages']['notifications_equipe'] ?? null) === [$adresseEquipe], 'réglages enregistrés (adresse de l\'équipe)');
verifier(is_array($r['json']['reglages'] ?? null) && !array_key_exists('taxes', $r['json']['reglages']), 'champ taxes ignoré, aucun réglage de taxe (E12)');
$r = $admin->get('reglages');
verifier($r['statut'] === 200 && ($r['json']['reglages']['rabais_max_vendeur_pct'] ?? null) === 10, 'lecture des réglages complets');

$r = $gest->post('auteurs/enregistrer', ['nom' => 'Paul Essai', 'bio' => 'Pasteur et auteur.']);
$auteurId = (int) ($r['json']['auteur']['id'] ?? 0);
verifier($r['statut'] === 200 && $auteurId > 0, 'auteur enregistré');
$r = $gest->post('categories/enregistrer', ['nom' => 'Vie chrétienne']);
$categorieId = (int) ($r['json']['categorie']['id'] ?? 0);
verifier($r['statut'] === 200 && ($r['json']['categorie']['slug'] ?? '') === 'vie-chretienne', 'catégorie enregistrée (slug sans accent)');
$r = $gest->post('fournisseurs/enregistrer', ['nom' => 'Diffusion Essai', 'courriel' => adresse('fournisseur'), 'telephone' => '418 555-0199']);
$fournisseurId = (int) ($r['json']['fournisseur']['id'] ?? 0);
verifier($r['statut'] === 200 && $fournisseurId > 0, 'fournisseur enregistré');
$r = $gest->post('fournisseurs/enregistrer', ['nom' => 'Sans courriel', 'courriel' => 'pas-une-adresse']);
verifier($r['statut'] === 422 && isset($r['json']['erreurs']['courriel']), 'courriel de fournisseur invalide : 422');

/* ------------------------------------------------------------------ 3. catalogue */

scenario('3. Catalogue : livres, version, duplication, couverture, import CSV');
$corpsLivre = static fn (string $titre, int $prix, array $autres = []): array => array_replace([
    'titre' => $titre,
    'auteur_id' => $auteurId,
    'categorie_id' => $categorieId,
    'prix_cents' => $prix,
    'statut' => 'publie',
    'suivi_stock' => true,
    'precommande_ouverte' => true,
    'seuil_alerte' => 1,
], $autres);
$r = $gest->post('livres/enregistrer', $corpsLivre('Le livre A', 2000));
$livreA = $r['json']['livre'] ?? [];
verifier($r['statut'] === 201 && ($livreA['statut'] ?? '') === 'publie' && ($livreA['stock_physique'] ?? -1) === 0, 'livre créé : 201, publié, stock 0');
$livreB = $gest->post('livres/enregistrer', $corpsLivre('Le livre B', 1500, ['isbn' => '978-2-07-036822-8']))['json']['livre'] ?? [];
verifier(($livreB['isbn'] ?? null) === '9782070368228', 'ISBN enregistré à la création, tirets retirés', $livreB['isbn'] ?? 'absent');
$r = $gest->post('livres/enregistrer', $corpsLivre('Le livre C', 1000, ['precommande_ouverte' => false, 'isbn' => '9782070368228']));
$livreC = $r['json']['livre'] ?? [];
verifier(str_contains(implode(' ', $r['json']['avertissements'] ?? []), 'ISBN'), 'ISBN déjà pris par un autre livre : avertissement', $r['json']['avertissements'] ?? []);
$A = (int) ($livreA['id'] ?? 0);
$B = (int) ($livreB['id'] ?? 0);
$C = (int) ($livreC['id'] ?? 0);
verifier($A > 0 && $B > 0 && $C > 0, 'trois livres créés');

$corpsB = $corpsLivre('Le livre B', 1500, ['id' => $B, 'version' => (int) ($livreB['version'] ?? 0), 'description' => 'Un beau livre.', 'isbn' => '9780306406157']);
$r = $gest->post('livres/enregistrer', $corpsB);
verifier($r['statut'] === 200 && ($r['json']['livre']['version'] ?? 0) === (int) $livreB['version'] + 1, 'modification : 200, version suivante');
verifier(($r['json']['livre']['isbn'] ?? null) === '9780306406157', 'ISBN modifié enregistré', $r['json']['livre']['isbn'] ?? 'absent');
$r = $gest->post('livres/enregistrer', $corpsB);
verifier($r['statut'] === 409 && code($r) === 'version', 'version périmée : 409 « version »');

$r = $gest->post('livres/dupliquer', ['id' => $B]);
$copie = $r['json']['livre'] ?? [];
verifier($r['statut'] === 201 && ($copie['statut'] ?? '') === 'brouillon' && ($copie['stock_physique'] ?? -1) === 0 && ($copie['id'] ?? $B) !== $B, 'duplication : 201, brouillon sans stock');
verifier(array_key_exists('isbn', $copie) && $copie['isbn'] === null && ($corpsB['isbn'] ?? null) !== null, "duplication : l'ISBN n'est pas recopié (un code-barres par livre)", $copie['isbn'] ?? 'absent');
$r = $gest->post('livres/statut', ['ids' => [(int) ($copie['id'] ?? 0)], 'statut' => 'archive']);
verifier($r['statut'] === 200 && ($r['json']['modifies'] ?? 0) === 1, 'changement de statut groupé');
verifier($gest->post('livres/vedette', ['id' => $A])['statut'] === 200 && (int) livreBase($A)['vedette'] === 1, 'livre du moment');

$png = $temporaire . '/couverture.png';
$image = imagecreatetruecolor(600, 900);
imagefill($image, 0, 0, (int) imagecolorallocate($image, 20, 110, 110));
imagepng($image, $png);
imagedestroy($image);
$r = $gest->multipart('livres/couverture', ['id' => (string) $A], ['fichier' => [$png, 'image/png', 'couverture.png']]);
verifier($r['statut'] === 200 && ($r['json']['livre']['couverture'] ?? null) !== null, 'couverture téléversée');
$faux = $temporaire . '/faux.png';
file_put_contents($faux, "<?php echo 'pas une image';");
$r = $gest->multipart('livres/couverture', ['id' => (string) $A], ['fichier' => [$faux, 'image/png', 'faux.png']]);
verifier($r['statut'] === 422, 'faux fichier image : 422');
$r = $gest->post('livres/couverture/retirer', ['id' => $A]);
verifier($r['statut'] === 200 && estNul($r['json'], 'livre.couverture'), 'couverture retirée', $r);

$csv = $temporaire . '/import.csv';
file_put_contents($csv, "\xEF\xBB\xBFTitre;Auteur;Catégorie;ISBN;Prix;Colonne inconnue\r\n"
    . "Le chemin de la foi;Marc Nouveau;Vie chrétienne;0-306-40615-2;12,50;x\r\n"
    . ";Sans titre;Vie chrétienne;;5;\r\n"
    . "Livre sans catégorie connue;Marc Nouveau;Romans;;8;\r\n");
$r = $gest->multipart('livres/import/apercu', [], ['fichier' => [$csv, 'text/csv', 'import.csv']]);
$lignesImport = $r['json']['lignes'] ?? [];
verifier($r['statut'] === 200 && count($lignesImport) === 3, 'aperçu de l\'import : trois lignes lues');
verifier(($lignesImport[0]['erreurs'] ?? ['x']) === [] && ($lignesImport[1]['erreurs'] ?? []) !== [] && ($lignesImport[2]['erreurs'] ?? []) !== [], 'ligne valide sans erreur ; titre manquant et catégorie inconnue signalés');
verifier(($r['json']['avertissements'] ?? []) !== [], 'colonne inconnue signalée');
$corpsImport = ['cle_idempotence' => Securite::uuid(), 'lignes' => [$lignesImport[0]['donnees'] ?? []]];
$r = $gest->post('livres/import/valider', $corpsImport);
$importe = $base->ligne("SELECT l.*, a.nom AS auteur FROM lib_livres l LEFT JOIN lib_auteurs a ON a.id = l.auteur_id WHERE l.titre = 'Le chemin de la foi'");
verifier($r['statut'] === 200 && ($r['json']['crees'] ?? 0) === 1 && $importe !== null && $importe['statut'] === 'brouillon' && (int) $importe['prix_cents'] === 1250 && $importe['auteur'] === 'Marc Nouveau', 'import validé : brouillon à 12,50 $, auteur créé');
verifier(($importe['isbn'] ?? null) === '0306406152', "import : l'ISBN du fichier est enregistré", $importe['isbn'] ?? 'absent');
$r = $gest->post('livres/import/valider', $corpsImport);
verifier($r['statut'] === 200 && (int) $base->valeur("SELECT COUNT(*) FROM lib_livres WHERE titre = 'Le chemin de la foi'") === 1, 'import rejoué avec la même clé : aucun doublon');
$r = $gest->post('livres/import/valider', ['cle_idempotence' => Securite::uuid(), 'lignes' => [($lignesImport[1]['donnees'] ?? [])]]);
verifier($r['statut'] === 422 && !isset($r['json']['erreurs']['cle_idempotence']), 'ligne invalide revalidée par le serveur : 422', $r);
// Revue securite-gestion G12 : sans clé, un double envoi créerait les livres deux fois.
$r = $gest->post('livres/import/valider', ['lignes' => [['titre' => 'Import sans clé'] + ($lignesImport[0]['donnees'] ?? [])]]);
verifier($r['statut'] === 422 && isset($r['json']['erreurs']['cle_idempotence']) && (int) $base->valeur("SELECT COUNT(*) FROM lib_livres WHERE titre = 'Import sans clé'") === 0, 'import sans clé d\'idempotence : 422, rien de créé', $r);

$r = $gest->post('auteurs/supprimer', ['id' => $auteurId]);
verifier($r['statut'] === 409, 'auteur utilisé : suppression refusée (409)');
$r = $vendeur->get('livres', ['q' => 'livre A']);
verifier($r['statut'] === 200 && count($r['json']['livres'] ?? []) === 1 && estNul($r['json'], 'livres.0.cout_moyen_cents'), 'recherche de livres ; coût masqué au vendeur', $r);
$r = $gest->get('livres/detail', ['id' => $A]);
verifier($r['statut'] === 200 && ($r['json']['livre']['id'] ?? 0) === $A && is_array($r['json']['mouvements'] ?? null), 'fiche d\'un livre');
$r = $vendeur->get('referentiels');
verifier($r['statut'] === 200 && ($r['json']['fournisseurs'][0]['nb_receptions'] ?? null) === 0, 'référentiels avec compteurs');

/* ------------------------------------------------------------------ 4. attribution FIFO */

scenario('4. Attribution FIFO : réception, annulation, inventaire, désallocation');
$prenoms = [];
$creerCommande = static function (Navigateur $nav, string $prenom, array $lignes, bool $notifier = true) use (&$prenoms): array {
    $prenoms[$prenom] = adresse(strtolower($prenom));

    return $nav->post('commandes/creer', [
        'cle_idempotence' => Securite::uuid(),
        'client' => ['prenom' => $prenom, 'nom' => 'Essai', 'courriel' => $prenoms[$prenom], 'telephone' => '418 555-0101'],
        'lignes' => $lignes,
        'retrait' => 'eglise',
        'paiement_prevu' => 'sur_place',
        'notifier' => $notifier,
    ]);
};
$r = $creerCommande($vendeur, 'Alice', [['livre_id' => $A, 'quantite' => 2]]);
$t1 = $r['json']['commande'] ?? [];
verifier($r['statut'] === 201 && ($t1['statut'] ?? '') === Commandes::EN_ATTENTE && ($t1['canal'] ?? '') === 'telephone', 'saisie téléphone : 201, en attente de stock');
$t2 = $creerCommande($vendeur, 'Bruno', [['livre_id' => $A, 'quantite' => 1]])['json']['commande'] ?? [];
$t3 = $creerCommande($vendeur, 'Chloe', [['livre_id' => $A, 'quantite' => 2]])['json']['commande'] ?? [];
verifier(courrielEnFile('equipe_nouvelle', $adresseEquipe) && courrielEnFile('confirmation', $prenoms['Alice']), 'courriels de confirmation et d\'équipe en file');
$r = $vendeur->post('commandes/creer', ['cle_idempotence' => Securite::uuid(), 'client' => ['prenom' => 'Sans', 'nom' => 'Contact'], 'lignes' => [['livre_id' => $A, 'quantite' => 1]], 'retrait' => 'eglise', 'paiement_prevu' => 'sur_place', 'notifier' => false]);
verifier($r['statut'] === 422, 'saisie sans courriel ni téléphone : 422');

$r = $gest->post('receptions/enregistrer', [
    'cle_idempotence' => Securite::uuid(),
    'fournisseur_id' => $fournisseurId,
    'date' => $aujourdhui,
    'reference_facture' => 'F-001',
    'lignes' => [['livre_id' => $A, 'quantite' => 3, 'cout_unitaire_cents' => 800]],
    'creer_depense' => false,
]);
$receptionA = (int) ($r['json']['reception_id'] ?? 0);
verifier($r['statut'] === 201 && ($r['json']['commandes_completees'] ?? []) === [$t1['reference'] ?? '', $t2['reference'] ?? ''], 'réception de 3 : les deux premières commandes sont complétées (FIFO)');
verifier(commandeBase((int) $t1['id'])['statut'] === Commandes::RECUE && commandeBase((int) $t3['id'])['statut'] === Commandes::EN_ATTENTE && alloue((int) $t3['id']) === 0, 'la troisième attend toujours');
verifier((int) livreBase($A)['stock_physique'] === 3 && (int) livreBase($A)['stock_reserve'] === 3 && (int) livreBase($A)['cout_moyen_cents'] === 800, 'stock 3, réservé 3, coût moyen 8 $');
$r = $gest->post('receptions/enregistrer', ['cle_idempotence' => Securite::uuid(), 'fournisseur_id' => 999999, 'date' => $aujourdhui, 'lignes' => [['livre_id' => $A, 'quantite' => 1, 'cout_unitaire_cents' => 800]], 'creer_depense' => false]);
verifier($r['statut'] === 422, 'fournisseur inconnu : 422');

$r = $vendeur->post('commandes/annuler', ['cle_idempotence' => Securite::uuid(), 'id' => (int) $t1['id'], 'version' => versionCommande((int) $t1['id']), 'motif' => 'Le client a changé d\'avis.', 'notifier' => false]);
verifier($r['statut'] === 200 && ($r['json']['commande']['statut'] ?? '') === Commandes::ANNULEE, 'annulation de la première commande');
verifier(commandeBase((int) $t3['id'])['statut'] === Commandes::RECUE && alloue((int) $t3['id']) === 2, 'annulation : les 2 exemplaires libérés vont à la commande suivante (FIFO)');

$t4 = $creerCommande($vendeur, 'Denis', [['livre_id' => $A, 'quantite' => 1]])['json']['commande'] ?? [];
verifier(commandeBase((int) $t4['id'])['statut'] === Commandes::EN_ATTENTE, 'nouvelle commande en attente (tout est réservé)');
$r = $gest->post('stock/inventaire', ['lignes' => [['livre_id' => $A, 'compte' => 4]], 'note' => 'Inventaire du mois']);
verifier($r['statut'] === 200 && ($r['json']['ecarts'] ?? []) === [['livre_id' => $A, 'avant' => 3, 'apres' => 4]] && ($r['json']['commandes_completees'] ?? []) === [$t4['reference'] ?? ''], 'inventaire +1 : écart noté, commande en attente complétée');
$r = $gest->post('stock/inventaire', ['lignes' => [['livre_id' => $A, 'compte' => 4], ['livre_id' => $A, 'compte' => 3]]]);
verifier($r['statut'] === 422, 'inventaire avec un livre en double : 422');

$r = $gest->post('stock/ajuster', ['livre_id' => $A, 'type' => 'perte', 'quantite' => -2, 'note' => 'Deux livres abîmés']);
verifier($r['statut'] === 409 && code($r) === 'sous_reserve', 'baisse sous le réservé sans désallouer : 409 « sous_reserve »');
$r = $gest->post('stock/ajuster', ['livre_id' => $A, 'type' => 'perte', 'quantite' => -2, 'note' => 'Deux livres abîmés', 'desallouer' => true]);
verifier($r['statut'] === 200 && ($r['json']['desallouees'] ?? []) === [$t4['reference'] ?? '', $t3['reference'] ?? ''], 'désallocation : les commandes les plus récentes d\'abord');
verifier(($r['json']['livre']['stock_physique'] ?? 0) === 2 && ($r['json']['livre']['stock_reserve'] ?? 0) === 2, 'stock 2, réservé 2');
verifier(commandeBase((int) $t4['id'])['statut'] === Commandes::EN_ATTENTE && commandeBase((int) $t3['id'])['statut'] === Commandes::EN_ATTENTE && alloue((int) $t3['id']) === 1, 'les deux commandes repassent en attente (une garde 1 exemplaire)');
$r = $gest->post('stock/ajuster', ['livre_id' => $A, 'type' => 'perte', 'quantite' => -1, 'note' => '']);
verifier($r['statut'] === 422, 'ajustement sans motif : 422');
$r = $vendeur->get('stock/mouvements', ['livre_id' => $A]);
verifier($r['statut'] === 200 && count($r['json']['mouvements'] ?? []) >= 3, 'mouvements du livre');
$r = $vendeur->get('stock');
$ligneA = array_values(array_filter($r['json']['livres'] ?? [], static fn (array $l) => $l['livre_id'] === $A))[0] ?? [];
verifier($r['statut'] === 200 && estNul($ligneA, 'cout_moyen_cents') && estNul($r['json'], 'totaux.valeur_cents'), 'état du stock : valeurs masquées au vendeur', [$ligneA, $r['json']['totaux'] ?? null]);
$r = $gest->get('stock');
$ligneA = array_values(array_filter($r['json']['livres'] ?? [], static fn (array $l) => $l['livre_id'] === $A))[0] ?? [];
verifier(($ligneA['cout_moyen_cents'] ?? null) === 800 && ($ligneA['valeur_cents'] ?? null) === 1600, 'état du stock : valeur visible au gestionnaire');
$r = $vendeur->get('receptions/detail', ['id' => $receptionA]);
verifier($r['statut'] === 200 && ($r['json']['reception']['lignes'][0]['quantite'] ?? 0) === 3, 'détail d\'une réception');
$r = $gest->post('stock/recalculer', []);
verifier($r['statut'] === 200 && ($r['json']['corriges'] ?? null) === [], 'recalcul du réservé : rien à corriger');

/* ------------------------------------------------------------------ 5. préparation et remise partielle */

scenario('5. Préparation, remise partielle, messages');
$idT3 = (int) $t3['id'];
$r = $vendeur->post('commandes/preparer', ['id' => $idT3, 'version' => versionCommande($idT3), 'partielle' => false]);
verifier($r['statut'] === 409 && code($r) === 'attente', 'préparer en entier une commande qui attend : 409 « attente »');
$versionAvant = versionCommande($idT3);
$r = $vendeur->post('commandes/preparer', ['id' => $idT3, 'version' => $versionAvant, 'partielle' => true, 'notifier' => true]);
verifier($r['statut'] === 200 && ($r['json']['commande']['partie_prete'] ?? false) === true, 'partie disponible marquée prête');
verifier(courrielEnFile('prete', $prenoms['Chloe']), 'courriel « prête » en file');
$r = $vendeur->post('commandes/remettre', ['id' => $idT3, 'version' => $versionAvant]);
verifier($r['statut'] === 409 && code($r) === 'version', 'remise avec une version périmée : 409 « version »');
$r = $vendeur->post('commandes/remettre', ['id' => $idT3, 'version' => versionCommande($idT3)]);
$ligneT3 = $r['json']['commande']['lignes'][0] ?? [];
verifier($r['statut'] === 200 && ($ligneT3['quantite_remise'] ?? 0) === 1 && ($r['json']['commande']['statut'] ?? '') === Commandes::EN_ATTENTE, 'remise partielle : 1 exemplaire remis, la commande attend le reste');
$vente = $base->ligne("SELECT * FROM lib_ventes WHERE commande_id = ? AND type = 'remise'", [$idT3]);
verifier($vente !== null && (int) $vente['quantite'] === 1 && (int) $vente['montant_net_cents'] === 2000 && (int) $vente['cout_cents'] === 800, 'journal des ventes : 1 exemplaire, 20 $, coût 8 $');
verifier((int) livreBase($A)['stock_physique'] === 1 && (int) livreBase($A)['stock_reserve'] === 1, 'stock et réservé diminués de 1');

$idT2 = (int) $t2['id'];
$r = $vendeur->post('commandes/preparer', ['id' => $idT2, 'version' => versionCommande($idT2), 'notifier' => true]);
verifier($r['statut'] === 200 && ($r['json']['commande']['statut'] ?? '') === Commandes::PRETE, 'commande complète marquée prête');
$courriel = attendreCourriel($prenoms['Bruno'], 2);
verifier($courriel !== null, 'courriel « prête » reçu par le client');
$equipe = attendreCourriel($adresseEquipe);
verifier($equipe !== null && str_contains((string) ($equipe['Text'] ?? ''), 'librairie-gestion.html#/commandes?commande='), 'courriel à l\'équipe avec le lien vers la commande');
$r = $vendeur->post('commandes/preparer', ['id' => $idT2, 'version' => versionCommande($idT2)]);
verifier($r['statut'] === 409 && code($r) === 'etat', 'déjà prête : 409 « etat »');

$avantPouls = $vendeur->get('pouls')['json']['commandes'] ?? null;
$r = $vendeur->post('commandes/note', ['id' => $idT3, 'note_interne' => 'Appeler avant de passer.']);
$apresPouls = $vendeur->get('pouls')['json']['commandes'] ?? null;
verifier($r['statut'] === 200 && commandeBase($idT3)['note_interne'] === 'Appeler avant de passer.' && $avantPouls !== $apresPouls, 'note interne enregistrée, pouls « commandes » avancé');
$r = $vendeur->post('commandes/message', ['id' => $idT3, 'texte' => 'Le deuxième exemplaire arrive bientôt.', 'notifier' => false]);
verifier($r['statut'] === 201 && count($r['json']['commande']['messages'] ?? []) === 1, 'message au client : 201');
$r = $vendeur->get('messages');
verifier($r['statut'] === 200 && ($r['json']['fils'][0]['commande']['id'] ?? 0) === $idT3 && ($r['json']['fils'][0]['dernier']['nom'] ?? null) === 'Vendeur Essai', 'fils de messages : dernier message avec le nom du membre de l\'équipe', $r);
$base->inserer('lib_messages', ['commande_id' => $idT2, 'auteur' => 'client', 'texte' => 'Je passe samedi.', 'cree_le' => Horloge::maintenant()]);
$r = $vendeur->get('messages', ['non_lus' => 1]);
$filT2 = array_values(array_filter($r['json']['fils'] ?? [], static fn (array $f) => ($f['commande']['id'] ?? 0) === $idT2))[0] ?? [];
verifier(($filT2['dernier']['auteur'] ?? '') === 'client' && estNul($filT2, 'dernier.nom') && ($filT2['commande']['client']['nom'] ?? '') === 'Bruno Essai', 'fil dont le dernier message vient du client : nom à null, client dans commande.client', $filT2);
verifier(($filT2['commande']['client']['prenom'] ?? null) === commandeBase($idT2)['client_prenom'] && ($filT2['commande']['client']['prenom'] ?? '') === 'Bruno', 'fil de messages : prénom du client de la commande dans commande.client.prenom', $filT2);
$base->executer("UPDATE lib_messages SET lu_le = ? WHERE commande_id = ? AND auteur = 'client'", [Horloge::maintenant(), $idT2]);
$r = $vendeur->post('commandes/courriel', ['id' => $idT2, 'type' => 'prete']);
verifier($r['statut'] === 200, 'renvoi du courriel « prête »', $r);
$r = $vendeur->post('commandes/courriel', ['id' => $idT3, 'type' => 'prete']);
verifier($r['statut'] === 409, 'rien de prêt : renvoi du courriel « prête » refusé (409)', $r);
$r = $vendeur->get('commandes', ['statut' => Commandes::EN_ATTENTE]);
verifier($r['statut'] === 200 && ($r['json']['pagination']['total'] ?? 0) === 2 && ($r['json']['compteurs'][Commandes::ANNULEE] ?? 0) === 1, 'liste filtrée et compteurs');
$r = $vendeur->get('commandes/detail', ['id' => $idT3]);
verifier($r['statut'] === 200 && ($r['json']['commande']['actions']['remettre'] ?? true) === false && is_array($r['json']['commande']['historique'] ?? null), 'détail : actions et historique');
$r = $vendeur->get('commandes/impression', ['ids' => $idT2 . ',' . $idT3]);
verifier($r['statut'] === 200 && count($r['json']['commandes'] ?? []) === 2, 'impression de bons de préparation');

/* ------------------------------------------------------------------ 6. alertes */

scenario('6. Listes d\'attente « Prévenez-moi »');
$lucie = adresse('lucie');
$r = $anonyme->appel('POST', '/api/librairie/public.php?r=alerte', json_encode(['livre_id' => $C, 'courriel' => $lucie, 'prenom' => 'Lucie', 'site_web' => '']), ['Content-Type' => 'application/json']);
verifier($r['statut'] === 200, 'inscription publique à une alerte', $r);
if (($r['json']['confirmation'] ?? false) === true) {
    // Double confirmation (API 8, revue de sécurité du socle) : l'alerte devient active par le lien reçu.
    $courriel = attendreCourriel($lucie);
    $jeton = preg_match('/#alerte-confirmer=([A-Za-z0-9_-]{43})/', (string) ($courriel['Text'] ?? ''), $m) ? $m[1] : '';
    $r = $anonyme->appel('POST', '/api/librairie/public.php?r=alerte/confirmer', json_encode(['jeton' => $jeton]), ['Content-Type' => 'application/json']);
    verifier($r['statut'] === 200, 'alerte confirmée par le lien du courriel', $r);
}
$r = $gest->get('alertes');
verifier($r['statut'] === 200 && ($r['json']['livres'][0]['en_attente'] ?? 0) === 1, 'liste des alertes par livre');
$r = $gest->post('alertes/notifier', ['livre_id' => $C]);
verifier($r['statut'] === 409, 'prévenir alors que le livre n\'est pas disponible : 409');
$r = $gest->post('receptions/enregistrer', ['cle_idempotence' => Securite::uuid(), 'date' => $aujourdhui, 'lignes' => [['livre_id' => $C, 'quantite' => 2, 'cout_unitaire_cents' => 500]], 'creer_depense' => false]);
verifier($r['statut'] === 201 && ($r['json']['alertes_en_file'] ?? 0) === 1, 'arrivage : alerte mise en file');

/* ------------------------------------------------------------------ 7. caisse et comptabilité */

scenario('7. Caisse, paiements idempotents, dépenses et résumé comptable');
$r = $gest->post('receptions/enregistrer', [
    'cle_idempotence' => Securite::uuid(),
    'fournisseur_id' => $fournisseurId,
    'date' => $aujourdhui,
    'lignes' => [['livre_id' => $B, 'quantite' => 10, 'cout_unitaire_cents' => 700]],
    'creer_depense' => true,
    'mode_paiement' => 'interac',
]);
verifier($r['statut'] === 201 && (int) $base->valeur("SELECT montant_cents FROM lib_depenses WHERE categorie = 'achat_livres'") === 7000, 'réception avec dépense d\'achat de 70 $');

$resume = static fn (): array => $admin->get('compta/resume', ['du' => $aujourdhui, 'au' => $aujourdhui])['json'] ?? [];
$avant = $resume();
verifier(isset($avant['ventes'], $avant['encaissements'], $avant['depenses']), 'résumé comptable lisible');

$vente = static fn (array $autres) => array_replace(['cle_idempotence' => Securite::uuid(), 'lignes' => [['livre_id' => $B, 'quantite' => 2]], 'rabais_cents' => 0, 'paiements' => [['mode' => 'comptant', 'montant_cents' => 3000, 'recu_cents' => 5000]], 'envoyer_recu' => false], $autres);
$r = $vendeur->post('caisse/vente', $vente([]));
verifier($r['statut'] === 409 && code($r) === 'caisse_fermee', 'vente caisse fermée : 409 « caisse_fermee »');
$r = $vendeur->post('caisse/ouvrir', ['fond_initial_cents' => 10000]);
verifier($r['statut'] === 200 && ($r['json']['session']['fond_initial_cents'] ?? 0) === 10000 && estNul($r['json'], 'session.fermee_le'), 'caisse ouverte avec un fond de 100 $', $r);
$r = $gest->post('caisse/ouvrir', ['fond_initial_cents' => 0]);
verifier($r['statut'] === 409 && code($r) === 'caisse_ouverte', 'deuxième ouverture : 409');

$corpsVente1 = $vente([]);
$r = $vendeur->post('caisse/vente', $corpsVente1);
$vente1 = $r['json']['commande'] ?? [];
verifier($r['statut'] === 201 && ($r['json']['monnaie_cents'] ?? 0) === 2000 && ($vente1['statut'] ?? '') === Commandes::REMISE && ($vente1['canal'] ?? '') === 'comptoir' && estNul($vente1, 'client.id'), 'vente au comptoir : 201, remise, monnaie de 20 $', $r);
$r = $vendeur->post('caisse/vente', $corpsVente1);
verifier($r['statut'] === 200 && ($r['json']['commande']['id'] ?? 0) === ($vente1['id'] ?? -1) && (int) $base->valeur("SELECT COUNT(*) FROM lib_commandes WHERE canal = 'comptoir'") === 1, 'vente rejouée avec la même clé : une seule vente');
$r = $vendeur->post('caisse/vente', $vente(['rabais_cents' => 1000, 'paiements' => [['mode' => 'carte', 'montant_cents' => 2000]]]));
verifier($r['statut'] === 403 && code($r) === 'rabais', 'rabais du vendeur au-delà de 10 % : 403 « rabais »');
$r = $vendeur->post('caisse/vente', $vente(['paiements' => [['mode' => 'carte', 'montant_cents' => 2500]]]));
verifier($r['statut'] === 422, 'paiements inférieurs au total : 422');
$r = $vendeur->post('caisse/vente', $vente(['lignes' => [['livre_id' => $B, 'quantite' => 50]], 'paiements' => [['mode' => 'carte', 'montant_cents' => 75000]]]));
verifier($r['statut'] === 409 && code($r) === 'stock' && ($r['json']['lignes'][0]['disponible'] ?? -1) === 8, 'quantité au-delà du stock : 409 « stock » avec le disponible');
$r = $vendeur->post('caisse/vente', $vente(['lignes' => [['livre_id' => $B, 'quantite' => 1, 'prix_unitaire_cents' => 1]], 'paiements' => [['mode' => 'carte', 'montant_cents' => 1]]]));
verifier($r['statut'] === 422, 'prix modifié ignoré pour le vendeur (le total attendu reste 15 $) : 422');
$emma = adresse('emma');
$r = $vendeur->post('caisse/vente', $vente(['rabais_cents' => 300, 'paiements' => [['mode' => 'carte', 'montant_cents' => 2700]], 'client' => ['prenom' => 'Emma', 'nom' => 'Essai', 'courriel' => $emma], 'envoyer_recu' => true]));
$vente2 = $r['json']['commande'] ?? [];
verifier($r['statut'] === 201 && ($vente2['total_cents'] ?? 0) === 2700 && ($vente2['client']['id'] ?? null) !== null, 'vente avec rabais de 10 % et client : 201');
verifier(courrielEnFile('recu_caisse', $emma) && (int) $base->valeur('SELECT caisse_session_id FROM lib_paiements WHERE commande_id = ?', [(int) ($vente2['id'] ?? 0)]) > 0, 'reçu en file ; paiement par carte rattaché à la session');


$r = $vendeur->post('caisse/retrait', ['cle_idempotence' => Securite::uuid(), 'commande_id' => $idT2, 'version' => versionCommande($idT2), 'paiements' => [['mode' => 'comptant', 'montant_cents' => 2500, 'recu_cents' => 3000]]]);
verifier($r['statut'] === 422, 'retrait : paiement au-delà du reste à payer, 422');
$r = $vendeur->get('caisse');
verifier($r['statut'] === 200 && ($r['json']['session']['id'] ?? 0) > 0 && in_array($idT2, array_column($r['json']['pretes'] ?? [], 'id'), true), 'écran de caisse : session et commandes prêtes');
$r = $vendeur->post('caisse/retrait', ['cle_idempotence' => Securite::uuid(), 'commande_id' => $idT2, 'version' => versionCommande($idT2), 'paiements' => [['mode' => 'comptant', 'montant_cents' => 1500, 'recu_cents' => 2000]]]);
verifier($r['statut'] === 200 && ($r['json']['monnaie_cents'] ?? 0) === 500 && ($r['json']['commande']['statut'] ?? '') === Commandes::REMISE && ($r['json']['commande']['reste_cents'] ?? 0) === 500, 'retrait en caisse : remise, paiement partiel, monnaie de 5 $');

$clePaiement = Securite::uuid();
$corpsPaiement = ['cle_idempotence' => $clePaiement, 'commande_id' => $idT3, 'type' => 'encaissement', 'mode' => 'interac', 'montant_cents' => 1000, 'reference' => 'INT-1', 'recu_courriel' => false];
$r = $comptable->post('commandes/paiement', $corpsPaiement);
verifier($r['statut'] === 200 && ($r['json']['commande']['paye_cents'] ?? 0) === 1000, 'encaissement Interac de 10 $');
$r = $comptable->post('commandes/paiement', $corpsPaiement);
verifier($r['statut'] === 200 && (int) $base->valeur('SELECT COUNT(*) FROM lib_paiements WHERE commande_id = ?', [$idT3]) === 1, 'paiement rejoué avec la même clé : un seul paiement');
$r = $comptable->post('commandes/paiement', ['montant_cents' => 1100] + $corpsPaiement);
verifier($r['statut'] === 422 && isset($r['json']['erreurs']['cle_idempotence']), 'même clé, autre montant : 422');
$r = $comptable->post('commandes/paiement', ['cle_idempotence' => Securite::uuid(), 'montant_cents' => 3001] + $corpsPaiement);
verifier($r['statut'] === 422 && isset($r['json']['erreurs']['montant_cents']), 'encaissement au-delà du reste : 422');
$r = $vendeur->post('commandes/paiement', ['cle_idempotence' => Securite::uuid(), 'commande_id' => $idT3, 'type' => 'remboursement', 'mode' => 'interac', 'montant_cents' => 500]);
verifier($r['statut'] === 403, 'remboursement par le vendeur : 403');
$r = $vendeur->post('commandes/paiement', ['cle_idempotence' => Securite::uuid(), 'commande_id' => (int) $t4['id'], 'type' => 'encaissement', 'mode' => 'interac', 'montant_cents' => 1500, 'recu_courriel' => true]);
verifier($r['statut'] === 200 && courrielEnFile('paiement', $prenoms['Denis']), 'acompte sur une commande en attente, reçu en file');

$pdf = $temporaire . '/facture.pdf';
file_put_contents($pdf, "%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n");
$champsDepense = [
    'cle_idempotence' => Securite::uuid(),
    'date' => $aujourdhui,
    'categorie' => 'transport',
    'libelle' => '=1+2 timbres',
    'montant_cents' => '2500',
    'mode' => 'interac',
    'fournisseur_id' => (string) $fournisseurId,
    'reference' => 'R-9',
];
$r = $comptable->multipart('compta/depenses/enregistrer', $champsDepense, ['piece' => [$pdf, 'application/pdf', 'facture.pdf']]);
$depense = $r['json']['depense'] ?? [];
verifier($r['statut'] === 201 && ($depense['piece'] ?? false) === true && ($depense['montant_cents'] ?? 0) === 2500, 'dépense avec pièce justificative : 201');
$r = $comptable->multipart('compta/depenses/enregistrer', $champsDepense, ['piece' => [$pdf, 'application/pdf', 'facture.pdf']]);
verifier($r['statut'] === 200 && ($r['json']['depense']['id'] ?? 0) === ($depense['id'] ?? -1) && (int) $base->valeur("SELECT COUNT(*) FROM lib_depenses WHERE categorie = 'transport'") === 1, 'dépense rejouée : 200, aucun doublon');
$fauxPdf = $temporaire . '/faux.pdf';
file_put_contents($fauxPdf, 'Ceci n\'est pas un PDF.');
$r = $comptable->multipart('compta/depenses/enregistrer', ['cle_idempotence' => Securite::uuid()] + $champsDepense, ['piece' => [$fauxPdf, 'application/pdf', 'faux.pdf']]);
verifier($r['statut'] === 422 && isset($r['json']['erreurs']['piece']), 'faux PDF : 422');
$r = $comptable->get('compta/piece', ['id' => (int) ($depense['id'] ?? 0)]);
verifier($r['statut'] === 200 && str_starts_with($r['entetes']['content-type'] ?? '', 'application/pdf') && str_starts_with($r['entetes']['content-disposition'] ?? '', 'attachment') && ($r['entetes']['x-content-type-options'] ?? '') === 'nosniff' && str_starts_with($r['brut'], '%PDF-'), 'pièce téléchargée en pièce jointe, sans interprétation');

$r = $vendeur->post('caisse/fermer', ['comptant_compte_cents' => 14000]);
verifier($r['statut'] === 422 && isset($r['json']['erreurs']['note']), 'clôture avec écart sans explication : 422');
$r = $vendeur->post('caisse/fermer', ['comptant_compte_cents' => 14000, 'note' => 'Erreur de rendu de monnaie']);
$session = $r['json']['session'] ?? [];
verifier($r['statut'] === 200 && ($session['comptant_attendu_cents'] ?? 0) === 14500 && ($session['ecart_cents'] ?? 0) === -500 && ($session['fermee_le'] ?? null) !== null, 'clôture : attendu 145 $, compté 140 $, écart de -5 $');
verifier(($session['encaisse']['comptant'] ?? 0) === 4500 && ($session['encaisse']['carte'] ?? 0) === 2700 && ($session['encaisse']['interac'] ?? -1) === 0 && ($session['ventes_cents'] ?? 0) === 7700 && ($session['nb_ventes'] ?? 0) === 3, 'clôture : encaissé par mode et ventes de la session');
verifier(code($vendeur->post('caisse/fermer', ['comptant_compte_cents' => 0])) === 'caisse_fermee', 'deuxième clôture : 409 « caisse_fermee »');
$r = $vendeur->post('caisse/vente', $vente([]));
verifier($r['statut'] === 409 && code($r) === 'caisse_fermee', 'vente après la clôture : 409');
$r = $comptable->post('commandes/paiement', ['cle_idempotence' => Securite::uuid(), 'commande_id' => $idT3, 'type' => 'encaissement', 'mode' => 'comptant', 'montant_cents' => 500]);
verifier($r['statut'] === 409 && code($r) === 'caisse_fermee', 'paiement comptant sans caisse ouverte : 409');
$r = $comptable->get('caisse/sessions');
verifier($r['statut'] === 200 && ($r['json']['sessions'][0]['ecart_cents'] ?? 0) === -500, 'historique des caisses (comptable)');

$apres = $resume();
$ecart = static function (string $chemin) use ($avant, $apres): int {
    $lire = static function (array $objet) use ($chemin): int {
        foreach (explode('.', $chemin) as $cle) {
            $objet = is_array($objet) ? ($objet[$cle] ?? 0) : 0;
        }

        return (int) $objet;
    };

    return $lire($apres) - $lire($avant);
};
verifier($ecart('ventes.brutes_cents') === 8000 && $ecart('ventes.rabais_cents') === 300 && $ecart('ventes.nettes_cents') === 7700, 'résumé : ventes brutes 80 $, rabais 3 $, nettes 77 $');
verifier($ecart('ventes.cout_cents') === 3600 && $ecart('ventes.marge_brute_cents') === 4100, 'résumé : coût 36 $, marge brute 41 $');
verifier($ecart('ventes.nb_commandes') === 3 && $ecart('ventes.nb_exemplaires') === 5, 'résumé : 3 ventes, 5 exemplaires');
verifier($ecart('encaissements.total_cents') === 9700 && $ecart('encaissements.par_mode.comptant') === 4500 && $ecart('encaissements.par_mode.carte') === 2700 && $ecart('encaissements.par_mode.interac') === 2500, 'résumé : encaissements par mode');
verifier($ecart('depenses.total_cents') === 2500 && $ecart('depenses.par_categorie.transport') === 2500 && $ecart('remboursements_cents') === 0, 'résumé : dépenses par catégorie');
verifier($ecart('resultat_tresorerie_cents') === 7200, 'résumé : résultat de trésorerie 72 $');
verifier($ecart('a_recevoir_cents') === -500 && $ecart('acomptes_cents') === 1500, 'résumé : à recevoir -5 $, acomptes +15 $');
verifier($ecart('valeur_stock_cents') === -3600, 'résumé : valeur du stock -36 $');
verifier(count($apres['clotures'] ?? []) === count($avant['clotures'] ?? []) + 1 && ($apres['taxes'] ?? null) === [], 'résumé : clôture de la période, aucune taxe');
$parLivre = array_column($apres['par_livre'] ?? [], null, 'livre_id');
verifier(($parLivre[$B]['quantite'] ?? 0) === 4 && ($parLivre[$B]['ventes_cents'] ?? 0) === 5700 && ($parLivre[$B]['marge_brute_cents'] ?? 0) === 2900, 'résumé : détail par livre');
verifier($admin->get('compta/resume', ['du' => $aujourdhui, 'au' => '2000-01-01'])['statut'] === 422, 'période à l\'envers : 422');

/* ------------------------------------------------------------------ 8. retours, annulations, corrections */

scenario('8. Retour, annulation avec remboursement, contre-écritures');
$idVente2 = (int) ($vente2['id'] ?? 0);
$ligneVente2 = (int) ($vente2['lignes'][0]['id'] ?? 0);
$r = $vendeur->post('commandes/retour', ['cle_idempotence' => Securite::uuid(), 'id' => $idVente2, 'version' => versionCommande($idVente2), 'lignes' => [['ligne_id' => $ligneVente2, 'quantite' => 1]], 'remettre_en_stock' => true, 'remboursement' => ['mode' => 'carte', 'montant_cents' => 1350]]);
verifier($r['statut'] === 403, 'retour avec remboursement par le vendeur : 403');
$r = $gest->post('commandes/retour', ['cle_idempotence' => Securite::uuid(), 'id' => $idVente2, 'version' => versionCommande($idVente2), 'lignes' => [['ligne_id' => $ligneVente2, 'quantite' => 1]], 'remettre_en_stock' => true]);
verifier($r['statut'] === 200 && (int) livreBase($B)['stock_physique'] === 7 && (int) $base->valeur("SELECT COALESCE(SUM(quantite), 0) FROM lib_ventes WHERE commande_id = ? AND type = 'retour'", [$idVente2]) === -1, 'retour d\'un exemplaire remis en stock');

$idT4 = (int) $t4['id'];
$annulerT4 = static fn (Navigateur $nav, ?array $remboursement) => $nav->post('commandes/annuler', array_filter(['cle_idempotence' => Securite::uuid(), 'id' => $idT4, 'version' => versionCommande($idT4), 'motif' => 'Le client ne peut plus venir.', 'notifier' => true, 'remboursement' => $remboursement], static fn ($v) => $v !== null));
verifier($annulerT4($vendeur, null)['statut'] === 403, 'annuler une commande payée : 403 pour le vendeur');
$r = $annulerT4($gest, ['mode' => 'interac', 'montant_cents' => 1000]);
verifier($r['statut'] === 422 && isset($r['json']['erreurs']['remboursement']), 'remboursement différent du dû : 422');
$r = $annulerT4($gest, ['mode' => 'interac', 'montant_cents' => 1500]);
verifier($r['statut'] === 200 && ($r['json']['commande']['statut'] ?? '') === Commandes::ANNULEE && (int) $base->valeur("SELECT COUNT(*) FROM lib_paiements WHERE commande_id = ? AND type = 'remboursement'", [$idT4]) === 1, 'annulation avec remboursement de l\'acompte');
$avisAnnulation = null;
for ($essai = 0; $essai < 40 && $avisAnnulation === null; $essai++) {
    foreach (courrielsPour($prenoms['Denis']) as $resume) {
        if (str_contains((string) ($resume['Subject'] ?? ''), 'est annulée')) {
            $avisAnnulation = mailpit('GET', '/api/v1/message/' . $resume['ID']);
            break;
        }
    }
    if ($avisAnnulation === null) {
        usleep(200000);
    }
}
verifier(str_contains((string) ($avisAnnulation['Text'] ?? ''), 'Nous vous remboursons 15,00 $ par virement Interac.'), "courriel d'annulation : montant et moyen du remboursement", $avisAnnulation['Text'] ?? null);

$paiementT3 = (int) $base->valeur("SELECT id FROM lib_paiements WHERE commande_id = ? AND type = 'encaissement'", [$idT3]);
$r = $comptable->post('commandes/paiement/annuler', ['cle_idempotence' => Securite::uuid(), 'paiement_id' => $paiementT3, 'motif' => 'Virement saisi deux fois.']);
verifier($r['statut'] === 200 && ($r['json']['commande']['paye_cents'] ?? -1) === 0, 'contre-écriture d\'un paiement');
$r = $comptable->post('commandes/paiement/annuler', ['cle_idempotence' => Securite::uuid(), 'paiement_id' => $paiementT3, 'motif' => 'Encore une fois.']);
verifier($r['statut'] === 409, 'paiement déjà annulé : 409');
$r = $comptable->get('compta/paiements', ['du' => $aujourdhui, 'au' => $aujourdhui]);
$parId = array_column($r['json']['paiements'] ?? [], null, 'id');
verifier($r['statut'] === 200 && ($parId[$paiementT3]['annule'] ?? false) === true && ($parId[$paiementT3]['commande']['reference'] ?? '') === ($t3['reference'] ?? '-'), 'liste des paiements : paiement annulé et sa commande');
// Sommes algébriques : la contre-écriture de 10 $ (encaissement négatif) réduit les encaissements.
verifier(($r['json']['totaux']['encaissements_cents'] ?? 0) === 8700 && ($r['json']['totaux']['remboursements_cents'] ?? 0) === 1500, 'liste des paiements : totaux algébriques du filtre', $r['json']['totaux'] ?? $r);

$r = $comptable->post('compta/depenses/annuler', ['cle_idempotence' => Securite::uuid(), 'id' => (int) ($depense['id'] ?? 0), 'motif' => 'Facture en double.']);
verifier($r['statut'] === 200, 'annulation d\'une dépense (contre-écriture)');
$r = $comptable->post('compta/depenses/annuler', ['cle_idempotence' => Securite::uuid(), 'id' => (int) ($depense['id'] ?? 0), 'motif' => 'Encore une fois.']);
verifier($r['statut'] === 409, 'dépense déjà annulée : 409');
$r = $comptable->get('compta/depenses', ['du' => $aujourdhui, 'au' => $aujourdhui, 'categorie' => 'transport']);
verifier($r['statut'] === 200 && ($r['json']['total_cents'] ?? -1) === 0 && count($r['json']['depenses'] ?? []) === 2, 'dépenses : la contre-écriture annule le montant');

$t5 = $creerCommande($vendeur, 'Fanny', [['livre_id' => $B, 'quantite' => 1]], false)['json']['commande'] ?? [];
$r = $vendeur->post('commandes/preparer-groupe', ['ids' => [(int) ($t5['id'] ?? 0), $idT3], 'notifier' => false]);
verifier($r['statut'] === 200 && ($r['json']['modifiees'] ?? []) === [$t5['reference'] ?? ''] && ($r['json']['refusees'][0]['reference'] ?? '') === ($t3['reference'] ?? '-'), 'préparation groupée : commande complète prête, commande en attente refusée avec la raison', $r);
$r = $vendeur->get('receptions');
verifier($r['statut'] === 200 && ($r['json']['pagination']['total'] ?? 0) === 3, 'liste des réceptions', $r);
verifier($gest->post('fournisseurs/supprimer', ['id' => $fournisseurId])['statut'] === 409, 'fournisseur avec des réceptions : suppression refusée (409)');
verifier($gest->post('categories/supprimer', ['id' => $categorieId])['statut'] === 409, 'catégorie utilisée : suppression refusée (409)');
$temporaireId = (int) ($gest->post('categories/enregistrer', ['nom' => 'Temporaire'])['json']['categorie']['id'] ?? 0);
verifier($gest->post('categories/supprimer', ['id' => $temporaireId])['statut'] === 200, 'catégorie vide supprimée');

/* ------------------------------------------------------------------ 9. exports CSV */

scenario('9. Exports CSV (Excel en français)');
$r = $comptable->get('export', ['type' => 'depenses', 'du' => $aujourdhui, 'au' => $aujourdhui]);
$brut = $r['brut'];
verifier($r['statut'] === 200 && str_starts_with($r['entetes']['content-type'] ?? '', 'text/csv') && ($r['entetes']['content-disposition'] ?? '') === 'attachment; filename="librairie-depenses-' . $aujourdhui . '.csv"', 'export : CSV en pièce jointe, nom daté');
verifier(str_starts_with($brut, "\xEF\xBB\xBF") && str_contains(explode("\r\n", $brut)[0], ';'), 'export : BOM UTF-8 et point-virgule');
verifier(str_contains($brut, "'=1+2 timbres") && !preg_match('/(^|;)=1\+2/m', $brut), 'export : formule neutralisée');
verifier(str_contains($brut, ';25,00') && str_contains($brut, ';-25,00'), 'export : montants avec virgule décimale');
verifier($comptable->get('export', ['type' => 'clients'])['statut'] === 403, 'export des clients sans clients.gerer : 403');
verifier($vendeur->get('export', ['type' => 'ventes'])['statut'] === 403, 'export par le vendeur : 403');
verifier($admin->get('export', ['type' => 'inconnu'])['statut'] === 422, 'type d\'export inconnu : 422');
$r = $gest->get('export', ['type' => 'clients']);
verifier($r['statut'] === 200 && str_contains($r['brut'], $emma), 'export des clients par le gestionnaire');
$tousTypes = true;
foreach (Csv::TYPES as $type) {
    $r = $admin->get('export', ['type' => $type, 'du' => $aujourdhui, 'au' => $aujourdhui]);
    $tousTypes = $tousTypes && $r['statut'] === 200 && str_starts_with($r['brut'], "\xEF\xBB\xBF") && substr_count($r['brut'], "\r\n") >= 2;
}
verifier($tousTypes, 'les ' . count(Csv::TYPES) . ' types d\'export répondent (en-tête et lignes)');
verifier((int) $base->valeur("SELECT COUNT(*) FROM lib_journal WHERE action = 'export'") >= 2, 'exports notés au journal');

/* ------------------------------------------------------------------ 10. clients */

scenario('10. Clients et anonymisation');
$r = $vendeur->get('clients', ['q' => 'Chloe']);
verifier($r['statut'] === 200 && count($r['json']['clients'] ?? []) === 1, 'recherche de clients');
$idChloe = (int) commandeBase($idT3)['client_id'];
$r = $vendeur->get('clients/detail', ['id' => $idChloe]);
verifier($r['statut'] === 200 && count($r['json']['commandes'] ?? []) === 1 && ($r['json']['client']['courriel'] ?? '') === $prenoms['Chloe'], 'fiche d\'un client avec ses commandes');
verifier($gest->post('clients/note', ['id' => $idChloe, 'note_interne' => 'Préfère le dimanche.'])['statut'] === 200, 'note sur un client');
$r = $admin->post('clients/anonymiser', ['id' => $idChloe, 'confirmation' => 'ANONYMISER']);
verifier($r['statut'] === 409 && code($r) === 'commande_active', 'anonymiser avec une commande active : 409');
$idAlice = (int) commandeBase((int) $t1['id'])['client_id'];
verifier($admin->post('clients/anonymiser', ['id' => $idAlice, 'confirmation' => 'oui'])['statut'] === 422, 'confirmation incorrecte : 422');
$r = $admin->post('clients/anonymiser', ['id' => $idAlice, 'confirmation' => 'ANONYMISER']);
$alice = $base->ligne('SELECT * FROM lib_clients WHERE id = ?', [$idAlice]) ?? [];
verifier($r['statut'] === 200 && str_starts_with((string) ($alice['courriel'] ?? ''), 'anonyme-') && commandeBase((int) $t1['id'])['client_courriel'] === null, 'client anonymisé, commandes sans coordonnées');

/* ------------------------------------------------------------------ 11. tableau de bord */

scenario('11. Tableau de bord');
$r = $vendeur->get('tableau');
$chiffres = $r['json']['chiffres'] ?? [];
verifier($r['statut'] === 200 && $chiffres['encaisse_cents'] === null && $chiffres['valeur_stock_cents'] === null && is_int($chiffres['ventes_cents']) && estNul($r['json'], 'serie.0.ventes_cents'), 'vendeur : chiffres financiers masqués sauf les ventes du jour', $r);
$r = $admin->get('tableau', ['periode' => 'mois']);
$chiffres = $r['json']['chiffres'] ?? [];
verifier($r['statut'] === 200 && is_int($chiffres['encaisse_cents'] ?? null) && count($r['json']['serie'] ?? []) === 30 && ($r['json']['meilleurs'][0]['livre_id'] ?? 0) === $B, 'administrateur : chiffres du mois, série de 30 jours, meilleurs livres');
verifier(($chiffres['commandes_en_attente_stock'] ?? 0) === 1 && ($chiffres['livres_stock_faible'] ?? 0) >= 1 && ($r['json']['activite'] ?? []) !== [], 'tableau : commandes, stock faible, activité');

/* ------------------------------------------------------------------ 12. équipe et journal */

scenario('12. Équipe et journal d\'activité');
$r = $admin->get('equipe');
verifier($r['statut'] === 200 && count($r['json']['utilisateurs'] ?? []) === 4, 'liste de l\'équipe');
$nouvelle = adresse('nouvelle');
$r = $admin->post('equipe/inviter', ['nom' => 'Nouvelle Essai', 'courriel' => $nouvelle, 'role' => Permissions::VENDEUR]);
$idNouvelle = (int) ($r['json']['utilisateur']['id'] ?? 0);
verifier($r['statut'] === 201 && ($r['json']['utilisateur']['invitation_en_attente'] ?? false) === true && attendreCourriel($nouvelle) !== null, 'invitation : 201 et courriel reçu');
verifier($admin->post('equipe/renvoyer', ['id' => $idNouvelle])['statut'] === 200 && attendreCourriel($nouvelle, 2) !== null, 'invitation renvoyée');
$moi = $comptes['admin']['id'];
$r = $admin->post('equipe/modifier', ['id' => $moi, 'actif' => false]);
verifier($r['statut'] === 409 && code($r) === 'soi_meme', 'se désactiver soi-même : 409');
$r = $admin->post('equipe/modifier', ['id' => $moi, 'role' => Permissions::GESTIONNAIRE]);
verifier($r['statut'] === 409 && code($r) === 'dernier_admin', 'retirer le dernier administrateur : 409');
// Revue securite-gestion G4 : un administrateur invité qui n'a pas encore choisi son mot de passe ne compte pas.
$r = $admin->post('equipe/inviter', ['nom' => 'Admin Invite', 'courriel' => adresse('admin-invite'), 'role' => Permissions::ADMINISTRATEUR]);
$idAdminInvite = (int) ($r['json']['utilisateur']['id'] ?? 0);
$r = $admin->post('equipe/modifier', ['id' => $moi, 'role' => Permissions::GESTIONNAIRE]);
verifier($idAdminInvite > 0 && $r['statut'] === 409 && code($r) === 'dernier_admin', 'administrateur invité sans mot de passe : il ne compte pas, 409 « dernier_admin »', $r);
$idVendeur = $comptes['vendeur']['id'];
$r = $admin->post('equipe/modifier', ['id' => $idVendeur, 'role' => Permissions::COMPTABLE]);
verifier($r['statut'] === 200 && ($r['json']['utilisateur']['role'] ?? '') === Permissions::COMPTABLE && (int) $base->valeur('SELECT COUNT(*) FROM lib_sessions WHERE utilisateur_id = ?', [$idVendeur]) === 0, 'changement de rôle : sessions fermées');
verifier($vendeur->get('tableau')['statut'] === 401, 'ancienne session refusée : 401');
verifier($admin->post('equipe/sessions/fermer', ['id' => $comptes['comptable']['id']])['statut'] === 200 && $comptable->get('tableau')['statut'] === 401, 'fermeture des sessions d\'une personne');
$r = $admin->get('journal');
$entrees = $r['json']['entrees'] ?? [];
verifier($r['statut'] === 200 && $entrees !== [] && array_filter($entrees, static fn (array $e) => !is_string($e['texte'] ?? null) || $e['texte'] === '') === [], 'journal : chaque entrée a un texte lisible');
$r = $admin->get('journal', ['entite' => 'caisse']);
$entites = array_unique(array_column($r['json']['entrees'] ?? [], 'entite'));
$actions = array_column($r['json']['entrees'] ?? [], 'action');
verifier($r['statut'] === 200 && $entites === ['caisse'] && in_array('caisse.ouvrir', $actions, true) && in_array('caisse.fermer', $actions, true), 'journal filtré sur la caisse (ouverture et clôture)', array_column($r['json']['entrees'] ?? [], 'action'));
verifier(!preg_match('/\x{2014}|\x{2013}|\x{2026}|\x{2019}/u', json_encode($entrees, JSON_UNESCAPED_UNICODE)), 'journal sans tiret long ni apostrophe courbe');

/* ------------------------------------------------------------------ 13. revue de sécurité */

scenario('13. Revue de sécurité de la gestion : courses, caisse, comptabilité, exports, anonymisation');
// Le vendeur est devenu comptable au scénario 12 et les sessions ont été fermées : comptes neufs.
$vendeur2 = navigateurPour($ctx->equipe()->creer('Vendeuse Deux', adresse('vendeuse2'), Permissions::VENDEUR, null));
$comptable = navigateurPour($comptes['comptable']['id']);
$idAdmin = $comptes['admin']['id'];
$livreEssai = static function (string $titre, int $stock) use ($admin, $aujourdhui): int {
    $id = (int) ($admin->post('livres/enregistrer', ['titre' => $titre, 'prix_cents' => 2000, 'statut' => 'publie', 'suivi_stock' => true, 'precommande_ouverte' => true])['json']['livre']['id'] ?? 0);
    if ($stock > 0) {
        $admin->post('receptions/enregistrer', ['cle_idempotence' => Securite::uuid(), 'date' => $aujourdhui, 'lignes' => [['livre_id' => $id, 'quantite' => $stock, 'cout_unitaire_cents' => 1000]], 'creer_depense' => false]);
    }

    return $id;
};
$sommeMouvements = static fn (int $livreId): int => (int) $base->valeur('SELECT COALESCE(SUM(quantite), 0) FROM lib_mouvements_stock WHERE livre_id = ?', [$livreId]);

/**
 * Lance un ou plusieurs processus enfants (enfantCourse) pendant que $verrou
 * tient ses verrous dans une transaction d'une autre connexion, deux secondes,
 * puis valide et renvoie la sortie de chaque enfant.
 *
 * @param list<list<int|string>> $enfants arguments de chaque enfant
 * @return list<array<string, mixed>>
 */
$course = static function (callable $verrou, array $enfants) use ($config): array {
    $ctx2 = new Contexte($config);
    $processus = [];
    $ctx2->base()->transaction(static function () use ($ctx2, $verrou, $enfants, &$processus): void {
        $verrou($ctx2);
        if ($processus === []) {
            foreach ($enfants as $args) {
                $tubes = [];
                $p = proc_open(array_merge([PHP_BINARY, __FILE__, '--course'], array_map('strval', $args)), [1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $tubes);
                $processus[] = [$p, $tubes];
            }
        }
        usleep(2_000_000);
    });
    $sorties = [];
    foreach ($processus as [$p, $tubes]) {
        $brut = (string) stream_get_contents($tubes[1]) . (string) stream_get_contents($tubes[2]);
        proc_close($p);
        $sorties[] = json_decode($brut, true) ?? ['erreur' => substr($brut, 0, 300)];
    }

    return $sorties;
};
$receptionConcurrente = static fn (int $livreId, int $quantite, int $cout): callable => static function (Contexte $c) use ($livreId, $quantite, $cout, $aujourdhui): void {
    $c->receptions()->enregistrer([
        'date' => $aujourdhui, 'fournisseur_id' => null, 'reference_facture' => null, 'note' => 'Réception concurrente',
        'lignes' => [['livre_id' => $livreId, 'quantite' => $quantite, 'cout_unitaire_cents' => $cout]], 'creer_depense' => false, 'mode_paiement' => null,
    ], null);
};
$ligneDe = static fn (int $commandeId): int => (int) $base->valeur('SELECT id FROM lib_commande_lignes WHERE commande_id = ?', [$commandeId]);

$r = $admin->post('caisse/ouvrir', ['fond_initial_cents' => 0]);
verifier($r['statut'] === 200, 'caisse rouverte pour les essais de course', $r);

// G1 : remise, retrait et retour pendant qu'une réception du même livre attend sa validation.
foreach (['remettre' => 'Gilles', 'retrait' => 'Helene'] as $mode => $prenom) {
    $L = $livreEssai('Course ' . $mode, 10);
    $idC = (int) ($creerCommande($admin, $prenom, [['livre_id' => $L, 'quantite' => 2]], false)['json']['commande']['id'] ?? 0);
    [$enfant] = $course($receptionConcurrente($L, 10, 3000), [[$mode, $idC, versionCommande($idC), $ligneDe($idC), $idAdmin, $L]]);
    $livre = livreBase($L);
    verifier(isset($enfant['resultat']) && ($enfant['attente'] ?? 0) >= 0.5 && (int) $livre['stock_physique'] === 18 && $sommeMouvements($L) === 18 && (int) $livre['stock_reserve'] === 0,
        "G1, {$mode} pendant une réception (REPEATABLE READ) : stock 18 = somme des mouvements", [$enfant, $livre, $sommeMouvements($L)]);
}
$L = $livreEssai('Course retour', 10);
$idC = (int) ($creerCommande($admin, 'Ines', [['livre_id' => $L, 'quantite' => 2]], false)['json']['commande']['id'] ?? 0);
$r = $admin->post('commandes/remettre', ['id' => $idC, 'version' => versionCommande($idC)]);
[$enfant] = $course($receptionConcurrente($L, 10, 3000), [['retour', $idC, versionCommande($idC), $ligneDe($idC), $idAdmin, $L]]);
$livre = livreBase($L);
verifier($r['statut'] === 200 && isset($enfant['resultat']) && ($enfant['attente'] ?? 0) >= 0.5 && (int) $livre['stock_physique'] === 20 && $sommeMouvements($L) === 20 && abs((int) $livre['cout_moyen_cents'] - 2000) <= 1,
    'G1, retour pendant une réception : stock 20, coût moyen 20 $ (réception comprise)', [$enfant, $livre]);
// G2 : recalcul du réservé pendant qu'une réception attribue des exemplaires.
$L = $livreEssai('Course recalcul', 0);
$idC = (int) ($creerCommande($admin, 'Jules', [['livre_id' => $L, 'quantite' => 2]], false)['json']['commande']['id'] ?? 0);
[$enfant] = $course($receptionConcurrente($L, 2, 1000), [['recalculer', 0, 0, 0, $idAdmin, $L]]);
$livre = livreBase($L);
verifier(isset($enfant['resultat']) && ($enfant['attente'] ?? 0) >= 0.5 && alloue($idC) === 2 && (int) $livre['stock_reserve'] === 2,
    'G2, recalcul pendant une réception : réservé = alloué (2)', [$enfant, $livre, alloue($idC)]);

// G11 : vente à 0 $ et retrait sans paiement pendant la clôture de la caisse.
$L = $livreEssai('Course clôture', 10);
$idC = (int) ($creerCommande($admin, 'Karine', [['livre_id' => $L, 'quantite' => 1]], false)['json']['commande']['id'] ?? 0);
$comptoirAvant = (int) $base->valeur("SELECT COUNT(*) FROM lib_commandes WHERE canal = 'comptoir'");
$cloture = static function (Contexte $c) use ($idAdmin): void {
    $c->service(Caisse::class)->fermer(0, 'Clôture pendant un essai de course', $idAdmin);
};
$enfants = $course($cloture, [['retrait', $idC, versionCommande($idC), $ligneDe($idC), $idAdmin, $L], ['vente', 0, 0, 0, $idAdmin, $L]]);
verifier(array_column($enfants, 'code') === ['caisse_fermee', 'caisse_fermee'] && min(array_column($enfants, 'attente') ?: [0]) >= 0.5,
    'G11, retrait sans paiement et vente à 0 $ pendant la clôture : 409 « caisse_fermee »', $enfants);
verifier(commandeBase($idC)['statut'] === Commandes::RECUE && (int) livreBase($L)['stock_physique'] === 10 && (int) $base->valeur("SELECT COUNT(*) FROM lib_commandes WHERE canal = 'comptoir'") === $comptoirAvant,
    'G11 : rien n\'est sorti du stock après la clôture');
$r = $admin->post('caisse/vente', ['cle_idempotence' => Securite::uuid(), 'lignes' => [['livre_id' => $L, 'quantite' => 1]], 'rabais_cents' => 2000, 'paiements' => [], 'envoyer_recu' => false]);
$r2 = $admin->post('caisse/retrait', ['cle_idempotence' => Securite::uuid(), 'commande_id' => $idC, 'version' => versionCommande($idC), 'paiements' => []]);
verifier(code($r) === 'caisse_fermee' && code($r2) === 'caisse_fermee', 'G11, après la clôture : vente à 0 $ et retrait sans paiement refusés (409)', [$r, $r2]);

// G5 : sans compta.voir, l'activité du tableau de bord ne montre ni le montant d'une dépense ni l'écart de caisse.
$r = $comptable->multipart('compta/depenses/enregistrer', ['cle_idempotence' => Securite::uuid(), 'date' => $aujourdhui, 'categorie' => 'materiel', 'libelle' => 'Rubans', 'montant_cents' => '1234', 'mode' => 'carte']);
$activite = static fn (Navigateur $nav): array => array_column($nav->get('tableau')['json']['activite'] ?? [], 'texte');
$premier = static fn (array $textes, string $debut): ?string => array_values(array_filter($textes, static fn (string $t) => str_starts_with($t, $debut)))[0] ?? null;
$textesVendeur = $activite($vendeur2);
$textesAdmin = $activite($admin);
verifier($r['statut'] === 201 && $premier($textesVendeur, 'Dépense enregistrée') === 'Dépense enregistrée' && $premier($textesVendeur, 'Caisse fermée') === 'Caisse fermée',
    'G5, vendeur : activité sans montant de dépense ni écart de caisse', $textesVendeur);
verifier(str_contains((string) $premier($textesAdmin, 'Dépense enregistrée'), '12,34') && str_starts_with((string) $premier($textesAdmin, 'Caisse fermée'), 'Caisse fermée, '),
    'G5, administrateur : montant de la dépense et écart visibles', $textesAdmin);

// G7 : après un retour complet sans remboursement, l'argent gardé pour le client compte dans les acomptes.
$acomptes = static fn (): int => (int) ($admin->get('compta/resume', ['du' => $aujourdhui, 'au' => $aujourdhui])['json']['acomptes_cents'] ?? -1);
$acomptesAvant = $acomptes();
$L = $livreEssai('Retour sans remboursement', 5);
$idC = (int) ($creerCommande($admin, 'Laure', [['livre_id' => $L, 'quantite' => 1]], false)['json']['commande']['id'] ?? 0);
$admin->post('commandes/paiement', ['cle_idempotence' => Securite::uuid(), 'commande_id' => $idC, 'type' => 'encaissement', 'mode' => 'interac', 'montant_cents' => 2000, 'recu_courriel' => false]);
$admin->post('commandes/remettre', ['id' => $idC, 'version' => versionCommande($idC)]);
$r = $admin->post('commandes/retour', ['cle_idempotence' => Securite::uuid(), 'id' => $idC, 'version' => versionCommande($idC), 'lignes' => [['ligne_id' => $ligneDe($idC), 'quantite' => 1]], 'remettre_en_stock' => true]);
verifier($r['statut'] === 200 && commandeBase($idC)['statut'] === Commandes::ANNULEE && $acomptes() - $acomptesAvant === 2000,
    'G7, retour complet sans remboursement : les 20 $ gardés comptent dans les acomptes', [$r['statut'], commandeBase($idC)['statut'] ?? null, $acomptes() - $acomptesAvant]);

// G6 : l'export des commandes ne donne courriel et téléphone qu'avec clients.gerer.
$enTete = static fn (array $r): string => explode("\r\n", substr($r['brut'], 3))[0] ?? '';
$r = $comptable->get('export', ['type' => 'commandes', 'du' => $aujourdhui, 'au' => $aujourdhui]);
$r2 = $gest->get('export', ['type' => 'commandes', 'du' => $aujourdhui, 'au' => $aujourdhui]);
verifier($r['statut'] === 200 && !str_contains($enTete($r), 'Courriel') && !str_contains($enTete($r), 'Téléphone') && !str_contains($r['brut'], $prenoms['Bruno']) && str_contains($r['brut'], 'Bruno Essai'),
    'G6, export des commandes sans clients.gerer : le nom du client, sans courriel ni téléphone', $enTete($r));
verifier($r2['statut'] === 200 && str_contains($enTete($r2), 'Courriel') && str_contains($enTete($r2), 'Téléphone') && str_contains($r2['brut'], $prenoms['Bruno']),
    'G6, export des commandes avec clients.gerer : courriel et téléphone', $enTete($r2));

// G8 : au-delà de 50 000 lignes, un export est refusé (422) au lieu d'être coupé.
$chiffres = '(SELECT 0 AS n UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9)';
$base->executer(
    "INSERT INTO lib_depenses (date_depense, categorie, libelle, montant_cents, cree_le)
     SELECT '2001-01-02', 'autre', 'Essai de volume', 1, ? FROM {$chiffres} a CROSS JOIN {$chiffres} b CROSS JOIN {$chiffres} c CROSS JOIN {$chiffres} d CROSS JOIN {$chiffres} e
      LIMIT " . (Csv::MAX_LIGNES + 1),
    [Horloge::maintenant()]
);
$r = $comptable->get('export', ['type' => 'depenses', 'du' => '2001-01-01', 'au' => '2001-01-31']);
$base->executer("DELETE FROM lib_depenses WHERE date_depense = '2001-01-02' AND libelle = 'Essai de volume'");
verifier($r['statut'] === 422 && isset($r['json']['erreurs']['au']) && str_contains((string) ($r['json']['message'] ?? ''), 'période plus courte'),
    'G8, export de plus de 50 000 lignes : 422 qui demande une période plus courte', [$r['statut'], $r['json'] ?? substr($r['brut'], 0, 200)]);

// G9 : la liste des alertes donne les compteurs exacts mais 500 personnes au plus par livre.
$L = $livreEssai('Liste d\'attente nombreuse', 0);
$base->executer(
    "INSERT INTO lib_alertes (livre_id, courriel, prenom, jeton_hash, cree_le)
     SELECT ?, CONCAT('volume-', a.n, b.n, c.n, '-{$suffixe}@gestion-essai.test'), NULL, SHA2(CONCAT('volume-{$suffixe}-', a.n, b.n, c.n), 256), ?
       FROM {$chiffres} a CROSS JOIN {$chiffres} b CROSS JOIN {$chiffres} c LIMIT 501",
    [$L, Horloge::maintenant()]
);
$r = $gest->get('alertes');
$listeL = array_values(array_filter($r['json']['livres'] ?? [], static fn (array $l) => ($l['livre']['id'] ?? 0) === $L))[0] ?? [];
$base->executer('DELETE FROM lib_alertes WHERE livre_id = ?', [$L]);
verifier($r['statut'] === 200 && ($listeL['en_attente'] ?? 0) === 501 && ($listeL['notifiees'] ?? -1) === 0 && count($listeL['personnes'] ?? []) === 500,
    'G9, alertes : 501 en attente comptées, 500 personnes listées', [$listeL['en_attente'] ?? null, count($listeL['personnes'] ?? [])]);

// G3 : l'anonymisation efface aussi les messages de l'équipe, les textes des paiements, le motif
// d'annulation, les courriels en file, les alertes et leurs confirmations.
$L = $livreEssai('Anonymisation complète', 5);
$idC = (int) ($creerCommande($admin, 'Mireille', [['livre_id' => $L, 'quantite' => 1]], false)['json']['commande']['id'] ?? 0);
$courrielMireille = $prenoms['Mireille'];
$idMireille = (int) commandeBase($idC)['client_id'];
$admin->post('commandes/message', ['id' => $idC, 'texte' => 'Bonjour Mireille Essai, on vous rappelle au 418 555 0199.', 'notifier' => false]);
$admin->post('commandes/paiement', ['cle_idempotence' => Securite::uuid(), 'commande_id' => $idC, 'type' => 'encaissement', 'mode' => 'cheque', 'montant_cents' => 1000, 'reference' => 'Chèque Mireille Essai', 'note' => 'Remis par Mireille Essai', 'recu_courriel' => false]);
$paiementMireille = (int) $base->valeur('SELECT id FROM lib_paiements WHERE commande_id = ?', [$idC]);
$admin->post('commandes/paiement/annuler', ['cle_idempotence' => Securite::uuid(), 'paiement_id' => $paiementMireille, 'motif' => 'Mireille Essai a payé deux fois.']);
$r = $admin->post('commandes/annuler', ['cle_idempotence' => Securite::uuid(), 'id' => $idC, 'version' => versionCommande($idC), 'motif' => 'Mireille Essai a déménagé.', 'notifier' => false]);
$maintenant = Horloge::maintenant();
$base->inserer('lib_courriels', ['type' => 'confirmation', 'destinataire' => $courrielMireille, 'commande_id' => $idC, 'parametres' => '{"prenom":"Mireille"}', 'statut' => 'echec', 'tentatives' => 1, 'derniere_erreur' => 'Refus du serveur pour ' . $courrielMireille, 'cree_le' => $maintenant]);
$base->inserer('lib_alertes', ['livre_id' => $L, 'client_id' => $idMireille, 'courriel' => $courrielMireille, 'prenom' => 'Mireille', 'jeton_hash' => Securite::hachage(Securite::jeton()), 'cree_le' => $maintenant]);
$base->inserer('lib_alerte_confirmations', ['livre_id' => $L, 'courriel' => $courrielMireille, 'prenom' => 'Mireille', 'jeton_hash' => Securite::hachage(Securite::jeton()), 'cree_le' => $maintenant, 'expire_le' => Horloge::decale('+7 days')]);
$avant = [
    (int) $base->valeur("SELECT COUNT(*) FROM lib_messages WHERE commande_id = ? AND texte LIKE '%Mireille%'", [$idC]),
    (int) $base->valeur("SELECT COUNT(*) FROM lib_paiements WHERE commande_id = ? AND reference LIKE '%Mireille%'", [$idC]),
];
$r2 = $admin->post('clients/anonymiser', ['id' => $idMireille, 'confirmation' => 'ANONYMISER']);
$restes = [
    'messages' => (int) $base->valeur("SELECT COUNT(*) FROM lib_messages WHERE commande_id = ? AND texte LIKE '%Mireille%'", [$idC]),
    'paiements' => (int) $base->valeur("SELECT COUNT(*) FROM lib_paiements WHERE commande_id = ? AND (reference IS NOT NULL OR note IS NOT NULL OR motif LIKE '%Mireille%')", [$idC]),
    'motif' => (int) $base->valeur('SELECT COUNT(*) FROM lib_commandes WHERE id = ? AND motif_annulation IS NOT NULL', [$idC]),
    'courriels' => (int) $base->valeur("SELECT COUNT(*) FROM lib_courriels WHERE destinataire = ? OR derniere_erreur LIKE '%Mireille%' OR parametres LIKE '%Mireille%' OR (commande_id = ? AND statut IN ('en_attente', 'echec'))", [$courrielMireille, $idC]),
    'alertes' => (int) $base->valeur("SELECT COUNT(*) FROM lib_alertes WHERE courriel = ? OR prenom = 'Mireille'", [$courrielMireille]),
    'confirmations' => (int) $base->valeur('SELECT COUNT(*) FROM lib_alerte_confirmations WHERE courriel = ?', [$courrielMireille]),
];
verifier($r['statut'] === 200 && $avant === [1, 2] && $r2['statut'] === 200 && array_sum($restes) === 0,
    'G3, anonymisation : messages de l\'équipe, référence, note et motif des paiements, motif d\'annulation, courriels, alertes et confirmations', [$avant, $r2['statut'], $restes]);
verifier((int) $base->valeur('SELECT COUNT(*) FROM lib_paiements WHERE commande_id = ?', [$idC]) === 2 && (int) $base->valeur('SELECT SUM(montant_cents) FROM lib_paiements WHERE commande_id = ?', [$idC]) === 0
    && (int) $base->valeur('SELECT COUNT(*) FROM lib_messages WHERE commande_id = ?', [$idC]) === 1,
    'G3 : écritures comptables et fil de messages gardés, sans données personnelles');

// C-006 (constats de bout en bout) : 201 à la création, 200 au rejeu (même clé, même corps, même personne),
// et 200 les deux fois pour les routes qui ne créent rien ; jamais de doublon.
$L = $livreEssai('Rejeux', 10);
$rejeu = static function (Navigateur $nav, string $route, array $corps): array {
    return [$nav->post($route, $corps), $nav->post($route, $corps)];
};
[$r, $r2] = $rejeu($admin, 'commandes/creer', ['cle_idempotence' => Securite::uuid(), 'client' => ['prenom' => 'Noemie', 'nom' => 'Essai', 'courriel' => adresse('noemie'), 'telephone' => '418 555-0102'], 'lignes' => [['livre_id' => $L, 'quantite' => 1]], 'retrait' => 'eglise', 'paiement_prevu' => 'sur_place', 'notifier' => false]);
$idN = (int) ($r['json']['commande']['id'] ?? 0);
verifier($r['statut'] === 201 && $r2['statut'] === 200 && ($r2['json']['commande']['id'] ?? -1) === $idN && (int) $base->valeur("SELECT COUNT(*) FROM lib_commandes WHERE client_prenom = 'Noemie'") === 1,
    'C-006, commandes/creer : 201 puis 200 au rejeu, une seule commande', [$r['statut'], $r2['statut']]);
[$r, $r2] = $rejeu($gest, 'receptions/enregistrer', ['cle_idempotence' => Securite::uuid(), 'date' => $aujourdhui, 'lignes' => [['livre_id' => $L, 'quantite' => 3, 'cout_unitaire_cents' => 1000]], 'creer_depense' => false]);
verifier($r['statut'] === 201 && $r2['statut'] === 200 && ($r2['json']['reception_id'] ?? -1) === ($r['json']['reception_id'] ?? 0) && (int) livreBase($L)['stock_physique'] === 13,
    'C-006, receptions/enregistrer : 201 puis 200 au rejeu, stock reçu une fois', [$r['statut'], $r2['statut'], livreBase($L)['stock_physique'] ?? null]);
$admin->post('caisse/ouvrir', ['fond_initial_cents' => 0]);
[$r, $r2] = $rejeu($admin, 'caisse/vente', ['cle_idempotence' => Securite::uuid(), 'lignes' => [['livre_id' => $L, 'quantite' => 1]], 'rabais_cents' => 0, 'paiements' => [['mode' => 'carte', 'montant_cents' => 2000]], 'envoyer_recu' => false]);
verifier($r['statut'] === 201 && $r2['statut'] === 200 && ($r2['json']['commande']['id'] ?? -1) === ($r['json']['commande']['id'] ?? 0) && (int) livreBase($L)['stock_physique'] === 12,
    'C-006, caisse/vente : 201 puis 200 au rejeu, une seule vente', [$r['statut'], $r2['statut']]);
[$r, $r2] = $rejeu($admin, 'caisse/retrait', ['cle_idempotence' => Securite::uuid(), 'commande_id' => $idN, 'version' => versionCommande($idN), 'paiements' => [['mode' => 'carte', 'montant_cents' => 2000]]]);
verifier($r['statut'] === 200 && $r2['statut'] === 200 && (int) $base->valeur('SELECT COUNT(*) FROM lib_paiements WHERE commande_id = ?', [$idN]) === 1 && (int) livreBase($L)['stock_physique'] === 11,
    'C-006, caisse/retrait : 200 puis 200 au rejeu, un seul paiement', [$r['statut'], $r2['statut']]);
[$r, $r2] = $rejeu($admin, 'commandes/retour', ['cle_idempotence' => Securite::uuid(), 'id' => $idN, 'version' => versionCommande($idN), 'lignes' => [['ligne_id' => $ligneDe($idN), 'quantite' => 1]], 'remettre_en_stock' => true]);
verifier($r['statut'] === 200 && $r2['statut'] === 200 && (int) livreBase($L)['stock_physique'] === 12 && (int) $base->valeur("SELECT COUNT(*) FROM lib_ventes WHERE commande_id = ? AND type = 'retour'", [$idN]) === 1,
    'C-006, commandes/retour : 200 puis 200 au rejeu, un seul retour', [$r['statut'], $r2['statut']]);
verifier($admin->post('caisse/fermer', ['comptant_compte_cents' => 0])['statut'] === 200, 'caisse refermée après les rejeux');

// G4, cas permis : dès que l'invité a choisi son mot de passe, l'administrateur peut se retirer le rôle.
$base->executer('UPDATE lib_utilisateurs SET mot_de_passe_hash = ? WHERE id = ?', [password_hash(bin2hex(random_bytes(16)), PASSWORD_DEFAULT), $idAdminInvite]);
$r = $admin->post('equipe/modifier', ['id' => $moi, 'role' => Permissions::GESTIONNAIRE]);
verifier($r['statut'] === 200, 'G4 : un autre administrateur avec mot de passe, l\'administrateur peut se retirer le rôle', $r);

/* ------------------------------------------------------------------ bilan */

echo "\n{$reussis} vérification(s) réussie(s), {$echecs} échec(s).\n";
exit($echecs === 0 ? 0 : 1);
