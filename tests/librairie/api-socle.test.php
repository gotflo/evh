<?php
declare(strict_types=1);

/*
 * Tests d'intégration du socle de la librairie : vraies requêtes HTTP vers
 * public.php, client.php, gestion.php, page-livre.php et couverture.php,
 * vérifications dans MySQL et dans Mailpit (PLAN section 8, tests du socle).
 *
 * Prérequis (voir server/README.md, section « Librairie ») :
 *  - npm run build, puis le site servi par PHP avec le dossier privé de TEST :
 *      EVH_PRIVATE_DIR=<dossier de test> php -S 127.0.0.1:8098 -t dist server/librairie/routeur-dev.php
 *  - MySQL avec une base evh_librairie_test (LIBRAIRIE_URL du .env de test = adresse du serveur)
 *  - Mailpit (SMTP 1025, interface 8025)
 *  - ports 18101 à 18112 libres : le scénario 12 y lance des serveurs PHP de
 *    plus (API du dépôt, même dossier privé) pour envoyer des requêtes
 *    vraiment simultanées, puis les arrête
 *
 * Lancer : EVH_PRIVATE_DIR=<dossier de test> php tests/librairie/api-socle.test.php
 * ATTENTION : recrée toutes les tables lib_* de la base de test. Dans Mailpit,
 * seuls les courriels envoyés aux adresses de l'essai sont retirés à la fin.
 */

if (PHP_SAPI !== 'cli') {
    exit;
}

$prive = rtrim(getenv('EVH_PRIVATE_DIR') ?: exit("EVH_PRIVATE_DIR doit pointer vers le dossier privé de TEST.\n"), '/\\');
$adresseServeur = rtrim(getenv('LIBRAIRIE_TEST_URL') ?: 'http://127.0.0.1:8098', '/');
$mailpit = getenv('LIBRAIRIE_TEST_MAILPIT') ?: 'http://127.0.0.1:8025';
// Couvertures traitées ici publiées hors du site : le serveur les republie lui-même (secours).
putenv('LIBRAIRIE_MEDIAS_DIR=' . $prive . '/medias-librairie');

$config = require __DIR__ . '/../../public/api/_lib/bootstrap.php';
require __DIR__ . '/outils-base.php';
if ($config->get('APP_ENV') !== 'local' || !preg_match('/dbname=evh_librairie_test\b/', $config->get('DB_DSN'))) {
    exit("Refus : APP_ENV=local et la base evh_librairie_test sont exigés.\n");
}

use Evh\Librairie\Socle\Contexte;
use Evh\Librairie\Socle\ErreurHttp;
use Evh\Librairie\Socle\Horloge;
use Evh\Librairie\Socle\Permissions;
use Evh\Librairie\Socle\Requete;
use Evh\Librairie\Socle\Securite;
use Evh\Librairie\Socle\Validateur;

/* ------------------------------------------------------------------ outils */

$reussis = 0;
$echecs = 0;
$adressesEssai = [];
$suffixe = bin2hex(random_bytes(3));

function verifier(bool $condition, string $libelle): void
{
    global $reussis, $echecs;
    if ($condition) {
        $reussis++;
        echo "  ok    {$libelle}\n";
    } else {
        $echecs++;
        echo "  ÉCHEC {$libelle}\n";
    }
}

function scenario(string $titre): void
{
    echo "\n{$titre}\n";
}

/** Adresse propre à cet essai (retirée de Mailpit à la fin). */
function adresse(string $nom): string
{
    global $suffixe, $adressesEssai;
    $adresse = "{$nom}.{$suffixe}@socle-essai.test";
    $adressesEssai[$adresse] = true;

    return $adresse;
}

/** Navigateur minimal : garde ses cookies, envoie l'origine du site. */
final class Navigateur
{
    /** @var array<string, string> */
    public array $cookies = [];

    public function __construct(private readonly string $base, private readonly ?string $origine)
    {
    }

    public function get(string $chemin, array $entetes = []): array
    {
        return $this->appel('GET', $chemin, null, $entetes);
    }

    public function post(string $chemin, mixed $corps = [], array $entetes = []): array
    {
        $brut = is_string($corps) ? $corps : json_encode($corps, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        $entetes += ['Content-Type' => 'application/json'];

        return $this->appel('POST', $chemin, $brut, $entetes);
    }

    public function appel(string $methode, string $chemin, ?string $brut, array $entetes = []): array
    {
        if ($this->origine !== null) {
            $entetes += ['Origin' => $this->origine];
        }
        if ($this->cookies !== []) {
            $entetes['Cookie'] = implode('; ', array_map(static fn ($n, $v) => "{$n}={$v}", array_keys($this->cookies), $this->cookies));
        }
        $lignes = [];
        $recu = [];
        $poses = [];
        $ch = curl_init($this->base . $chemin);
        curl_setopt_array($ch, [
            CURLOPT_CUSTOMREQUEST => $methode,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT => 30,
            CURLOPT_HTTPHEADER => array_map(static fn ($n, $v) => "{$n}: {$v}", array_keys($entetes), $entetes),
            CURLOPT_HEADERFUNCTION => static function ($ch, string $ligne) use (&$recu, &$poses): int {
                if (str_contains($ligne, ':')) {
                    [$nom, $valeur] = array_map('trim', explode(':', $ligne, 2));
                    $recu[strtolower($nom)] = $valeur;
                    if (strtolower($nom) === 'set-cookie') {
                        $poses[] = $valeur;
                    }
                }

                return strlen($ligne);
            },
        ]);
        if ($brut !== null) {
            curl_setopt($ch, CURLOPT_POSTFIELDS, $brut);
        }
        $corps = (string) curl_exec($ch);
        $statut = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        curl_close($ch);

        foreach ($poses as $cookie) {
            [$paire] = explode(';', $cookie, 2);
            [$nom, $valeur] = array_map('trim', explode('=', $paire, 2)) + [1 => ''];
            if (stripos($cookie, 'Max-Age=0') !== false || $valeur === 'deleted') {
                unset($this->cookies[$nom]);
            } else {
                $this->cookies[$nom] = $valeur;
            }
        }

        return ['statut' => $statut, 'entetes' => $recu, 'cookies' => $poses, 'json' => json_decode($corps, true), 'brut' => $corps];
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

/**
 * Attend (8 s au plus : l'envoi a lieu après la réponse HTTP) que l'adresse
 * ait reçu $nombre courriels, puis renvoie le plus récent en entier.
 */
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

/** Attend le $rang-ième courriel de code reçu par l'adresse et renvoie le code (6 chiffres). */
function attendreCode(string $adresse, int $rang = 1): ?string
{
    for ($i = 0; $i < 40; $i++) {
        $codes = array_values(array_filter(courrielsPour($adresse), static fn (array $c) => str_contains(strtolower($c['Subject']), 'code')));
        if (count($codes) >= $rang) {
            $courriel = mailpit('GET', '/api/v1/message/' . $codes[0]['ID']);

            return preg_match('/Votre code : ([0-9]{6})/', (string) ($courriel['Text'] ?? ''), $m) ? $m[1] : null;
        }
        usleep(200000);
    }

    return null;
}

function corpsCommande(string $courriel, array $lignes, array $autres = []): array
{
    return array_replace([
        'cle_idempotence' => Securite::uuid(),
        'client' => ['prenom' => 'Marie', 'nom' => 'Essai', 'courriel' => $courriel, 'telephone' => '418 555-0100'],
        'lignes' => $lignes,
        'retrait' => 'eglise',
        'paiement_prevu' => 'sur_place',
        'note' => '',
        'site_web' => '',
    ], $autres);
}

function jetonDuSuivi(?array $json): ?string
{
    return preg_match('/[#&]t=([A-Za-z0-9_-]{43})$/', (string) ($json['suivi'] ?? ''), $m) ? $m[1] : null;
}

function lancerTaches(): string
{
    // --horaire : les tâches de l'heure à chaque appel (sinon une fois par heure au plus).
    return (string) shell_exec(escapeshellarg(PHP_BINARY) . ' ' . escapeshellarg(__DIR__ . '/../../public/api/_lib/cli/librairie-taches.php') . ' --horaire 2>&1');
}

function oublierTentatives(): void
{
    global $base, $prive;
    $base->executer('DELETE FROM lib_tentatives');
    viderDossier($prive . '/cache/ratelimit');
}

/**
 * Serveurs PHP de plus (le serveur intégré traite une requête à la fois) :
 * même dossier privé et même base, API du dépôt (-t public). Ils servent aux
 * rafales de requêtes simultanées. Renvoie les ports qui répondent.
 *
 * @param list<resource> $processus
 * @return list<int>
 */
function demarrerServeurs(int $nombre, int $premierPort, array &$processus): array
{
    global $prive;
    $racine = (string) realpath(__DIR__ . '/../../public');
    $routeur = (string) realpath(__DIR__ . '/../../server/librairie/routeur-dev.php');
    $vide = DIRECTORY_SEPARATOR === '\\' ? 'NUL' : '/dev/null';
    $env = getenv();
    $env['EVH_PRIVATE_DIR'] = $prive;
    for ($i = 0; $i < $nombre; $i++) {
        $p = proc_open([PHP_BINARY, '-S', '127.0.0.1:' . ($premierPort + $i), '-t', $racine, $routeur], [0 => ['file', $vide, 'r'], 1 => ['file', $vide, 'w'], 2 => ['file', $vide, 'w']], $tubes, null, $env);
        if (is_resource($p)) {
            $processus[] = $p;
        }
    }
    $prets = [];
    for ($i = 0; $i < $nombre; $i++) {
        $port = $premierPort + $i;
        for ($essai = 0; $essai < 50; $essai++) {
            if (@file_get_contents("http://127.0.0.1:{$port}/api/librairie/public.php?r=pouls") !== false) {
                $prets[] = $port;
                break;
            }
            usleep(100000);
        }
    }

    return $prets;
}

/** @param list<resource> $processus */
function arreterServeurs(array $processus): void
{
    foreach ($processus as $p) {
        proc_terminate($p);
        proc_close($p);
    }
}

/**
 * Envoie des POST JSON tous en même temps, chacun à un serveur différent
 * (tour à tour), et renvoie les statuts HTTP dans l'ordre des corps.
 *
 * @param list<int> $ports
 * @param list<array<string, mixed>> $corps
 * @return list<int>
 */
function enRafale(array $ports, string $chemin, array $corps, string $origine): array
{
    $multi = curl_multi_init();
    $poignees = [];
    foreach (array_values($corps) as $i => $c) {
        $ch = curl_init('http://127.0.0.1:' . $ports[$i % count($ports)] . $chemin);
        curl_setopt_array($ch, [
            CURLOPT_CUSTOMREQUEST => 'POST',
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT => 60,
            CURLOPT_POSTFIELDS => json_encode($c, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
            CURLOPT_HTTPHEADER => ['Content-Type: application/json', 'Origin: ' . $origine],
        ]);
        curl_multi_add_handle($multi, $ch);
        $poignees[$i] = $ch;
    }
    do {
        $etat = curl_multi_exec($multi, $actifs);
        if ($actifs) {
            curl_multi_select($multi, 1.0);
        }
    } while ($actifs && $etat === CURLM_OK);
    $statuts = [];
    foreach ($poignees as $i => $ch) {
        $statuts[$i] = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        curl_multi_remove_handle($multi, $ch);
        curl_close($ch);
    }
    curl_multi_close($multi);

    return $statuts;
}

/** Nombre de réponses de chaque statut, par exemple [201 => 5, 429 => 3]. @param list<int> $statuts */
function parStatut(array $statuts): array
{
    $compte = array_count_values($statuts);
    ksort($compte);

    return $compte;
}

/* ------------------------------------------------------------------ préparation */

$ctx = new Contexte($config);
$base = $ctx->base();
recreerTablesLibrairie($base->pdo);
viderDossiersLibrairie($prive);

$sonde = @file_get_contents($adresseServeur . '/api/librairie/public.php?r=pouls');
if ($sonde === false) {
    exit("Le serveur de test ne répond pas sur {$adresseServeur} (voir les prérequis en tête de fichier).\n");
}

$maintenant = Horloge::maintenant();
$auteurId = $base->inserer('lib_auteurs', ['nom' => 'Auteur Essai', 'slug' => 'auteur-essai', 'cree_le' => $maintenant, 'modifie_le' => $maintenant]);
$livre = static function (string $slug, string $titre, int $prix, array $autres = []) use ($base, $auteurId, $maintenant): int {
    return $base->inserer('lib_livres', array_replace([
        'slug' => $slug,
        'titre' => $titre,
        'auteur_id' => $auteurId,
        'prix_cents' => $prix,
        'statut' => 'publie',
        'suivi_stock' => 1,
        'precommande_ouverte' => 1,
        'cree_le' => $maintenant,
        'modifie_le' => $maintenant,
        'publie_le' => $maintenant,
    ], $autres));
};
$enStock = $livre('livre-en-stock', 'Livre en stock', 1500);
$precommande = $livre('livre-en-precommande', 'Livre en précommande', 2000);
$epuise = $livre('livre-epuise', 'Livre épuisé', 1200, ['precommande_ouverte' => 0]);
$limite = $livre('livre-limite', 'Livre limité', 1000, ['limite_par_commande' => 2]);
$brouillon = $livre('livre-brouillon', 'Livre brouillon', 900, ['statut' => 'brouillon']);
$special = $livre('titre-special', 'Essai <script>alert(1)</script> "guillemets" & l\'apostrophe', 2500);

$mdp = static fn (): string => 'essai-' . bin2hex(random_bytes(6)) . '-Socle';
$equipe = $ctx->equipe();
$comptes = [];
foreach (['admin' => Permissions::ADMINISTRATEUR, 'vendeur' => Permissions::VENDEUR] as $nom => $role) {
    $id = $equipe->creer(ucfirst($nom) . ' Essai', adresse($nom), $role, null);
    $comptes[$nom] = ['id' => $id, 'courriel' => adresse($nom), 'mot_de_passe' => $mdp()];
    $equipe->definirMotDePasse($equipe->creerJeton($id, 'invitation'), $comptes[$nom]['mot_de_passe']);
}

$ctx->receptions()->enregistrer([
    'date' => Horloge::aujourdhui(),
    'reference_facture' => 'ESSAI-SOCLE',
    'lignes' => [
        ['livre_id' => $enStock, 'quantite' => 3, 'cout_unitaire_cents' => 700],
        ['livre_id' => $limite, 'quantite' => 10, 'cout_unitaire_cents' => 400],
        ['livre_id' => $special, 'quantite' => 5, 'cout_unitaire_cents' => 900],
    ],
    'creer_depense' => false,
], $comptes['admin']['id'], Securite::uuid(), ['essai' => 'socle']);

// Couverture du livre au titre spécial (image produite par GD).
$image = imagecreatetruecolor(600, 900);
imagefill($image, 0, 0, imagecolorallocate($image, 13, 95, 87));
imagefilledellipse($image, 300, 300, 300, 300, imagecolorallocate($image, 240, 196, 25));
$cheminImage = sys_get_temp_dir() . '/socle-essai-' . $suffixe . '.jpg';
imagejpeg($image, $cheminImage, 90);
$couverture = $ctx->couvertures()->traiter($special, $cheminImage);
unlink($cheminImage);
$base->executer(
    'UPDATE lib_livres SET couverture = ?, couverture_couleur = ?, couverture_ratio = ? WHERE id = ?',
    [$couverture['couverture'], $couverture['couverture_couleur'], $couverture['couverture_ratio'], $special]
);
$ctx->pouls()->incrementer('catalogue', 'stock');
echo "Base de test prête (6 livres, 2 comptes, réception enregistrée).\n";

$origine = rtrim($config->get('LIBRAIRIE_URL'), '/');
$public = static fn (string $route): string => '/api/librairie/public.php?r=' . $route;
$client = static fn (string $route): string => '/api/librairie/client.php?r=' . $route;
$gestion = static fn (string $route): string => '/api/librairie/gestion.php?r=' . $route;
$visiteur = new Navigateur($adresseServeur, $origine);

/* ------------------------------------------------------------------ 1. en-têtes, pouls et catalogue */

scenario('1. En-têtes, pouls et catalogue');
$r = $visiteur->get($public('pouls'));
$etag = $r['entetes']['etag'] ?? '';
verifier($r['statut'] === 200 && ($r['json']['ok'] ?? false) === true && isset($r['json']['stock'], $r['json']['jour']), 'pouls public : 200 avec les compteurs et le jour');
verifier($etag !== '' && ($r['entetes']['cache-control'] ?? '') === 'no-cache', 'pouls : ETag et Cache-Control no-cache');
verifier(($r['entetes']['x-content-type-options'] ?? '') === 'nosniff' && ($r['entetes']['referrer-policy'] ?? '') === 'same-origin', 'en-têtes nosniff et Referrer-Policy');
verifier(str_contains($r['entetes']['content-security-policy'] ?? '', "default-src 'none'") && str_contains($r['entetes']['content-security-policy'] ?? '', "frame-ancestors 'none'"), 'CSP stricte sur le JSON');
$r = $visiteur->get($public('pouls'), ['If-None-Match' => $etag]);
verifier($r['statut'] === 304 && $r['brut'] === '', 'pouls inchangé : 304 sans corps');

$r = $visiteur->get($public('catalogue'));
$slugs = array_column($r['json']['livres'] ?? [], 'slug');
verifier($r['statut'] === 200 && count($slugs) === 5 && !in_array('livre-brouillon', $slugs, true), 'catalogue : 5 livres publiés, brouillon absent');
verifier(is_array($r['json']['reglages'] ?? null) && !array_key_exists('taxes', $r['json']['reglages']) && ($r['json']['taxes'] ?? null) === null, 'réglages publics : aucun objet de taxes (E12)');
$parSlug = array_column($r['json']['livres'] ?? [], null, 'slug');
verifier(($parSlug['livre-en-stock']['disponibilite'] ?? '') === 'stock_limite' && ($parSlug['livre-en-precommande']['disponibilite'] ?? '') === 'precommande' && ($parSlug['livre-epuise']['disponibilite'] ?? '') === 'epuise', 'disponibilités : stock limité, précommande, épuisé');
$r2 = $visiteur->get($public('catalogue'), ['If-None-Match' => $r['entetes']['etag'] ?? '']);
verifier($r2['statut'] === 304, 'catalogue inchangé : 304');
verifier($visiteur->get($public('livre') . '&slug=livre-brouillon')['statut'] === 404, 'fiche d\'un brouillon : 404');
$r = $visiteur->get($public('livre') . '&slug=livre-limite');
verifier($r['statut'] === 200 && ($r['json']['livre']['limite_par_commande'] ?? 0) === 2, 'fiche : limite par commande du livre');

/* ------------------------------------------------------------------ 2. garde des requêtes */

scenario('2. Origine, type de contenu, taille, méthode');
$panier = ['lignes' => [['livre_id' => $enStock, 'quantite' => 1]]];
$sansOrigine = new Navigateur($adresseServeur, null);
verifier($sansOrigine->post($public('panier'), $panier)['statut'] === 403, 'POST sans Origin : 403');
$ailleurs = new Navigateur($adresseServeur, 'https://site-mechant.exemple');
verifier($ailleurs->post($public('panier'), $panier)['statut'] === 403, 'POST depuis une autre origine : 403');
verifier($sansOrigine->post($public('panier'), $panier, ['Sec-Fetch-Site' => 'same-origin'])['statut'] === 200, 'POST sans Origin mais Sec-Fetch-Site same-origin : 200');
verifier($visiteur->post($public('panier'), json_encode($panier), ['Content-Type' => 'text/plain'])['statut'] === 415, 'type text/plain : 415');
verifier($visiteur->post($public('panier'), '{"lignes":')['statut'] === 400, 'JSON illisible : 400');
verifier($visiteur->post($public('panier'), '["liste"]')['statut'] === 400, 'JSON qui n\'est pas un objet : 400');
verifier($visiteur->post($public('panier'), '{"x":"' . str_repeat('a', 70000) . '"}')['statut'] === 413, 'corps de plus de 64 Ko : 413');
$r = $visiteur->get($public('panier'));
verifier($r['statut'] === 405 && ($r['entetes']['allow'] ?? '') === 'POST', 'GET sur une route POST : 405 avec Allow');
verifier($visiteur->get($public('nimporte-quoi'))['statut'] === 404 && $visiteur->get($public('../.env'))['statut'] === 404, 'route inconnue ou invalide : 404');
verifier($visiteur->get('/api/_lib/bootstrap.php')['statut'] === 403, 'code interne de l\'API jamais servi');
$detours = ['/api//_lib/bootstrap.php', '/API/_LIB/bootstrap.php', '/Api/_lib/Librairie/Socle/Base.php', '/api/%5c_lib/bootstrap.php', '/api/./_lib/bootstrap.php'];
verifier(array_map(static fn (string $c) => $visiteur->get($c)['statut'], $detours) === array_fill(0, count($detours), 403), 'code interne : barres doublées, majuscules, barre inverse ou « . » donnent aussi 403 (C-001)');
verifier($visiteur->get('/api/Librairie/public.php?r=pouls')['statut'] === 404 && $visiteur->get('/api/librairie/Public.php?r=pouls')['statut'] === 403, 'point d\'entrée avec une autre casse : refusé comme sur l\'hébergeur');
verifier($visiteur->get('/.env')['statut'] === 403 && $visiteur->get('/.git/config')['statut'] === 403 && $visiteur->get('/schema.sql')['statut'] === 403, 'fichiers en point et extensions sensibles refusés (P11)');

/* ------------------------------------------------------------------ 3. panier */

scenario('3. Panier (prix recalculés, réservation, précommande)');
$r = $visiteur->post($public('panier'), ['lignes' => [
    ['livre_id' => $enStock, 'quantite' => 2, 'prix_unitaire_cents' => 1],
    ['livre_id' => $precommande, 'quantite' => 1],
    ['livre_id' => $epuise, 'quantite' => 1],
    ['livre_id' => $limite, 'quantite' => 5],
]]);
$lignes = array_column($r['json']['lignes'] ?? [], null, 'livre_id');
verifier($r['statut'] === 200 && ($lignes[$enStock]['prix_unitaire_cents'] ?? 0) === 1500 && ($lignes[$enStock]['reservee'] ?? 0) === 2, 'prix du serveur (prix envoyé ignoré), 2 exemplaires réservables');
verifier(($lignes[$precommande]['en_attente'] ?? 0) === 1 && ($lignes[$epuise]['quantite_ok'] ?? 1) === 0 && ($lignes[$epuise]['avertissement'] ?? null) !== null, 'précommande en attente, livre épuisé refusé avec avertissement');
verifier(($lignes[$limite]['quantite_ok'] ?? 0) === 2 && ($lignes[$limite]['avertissement'] ?? null) !== null, 'quantité ramenée à la limite du livre');
verifier(($r['json']['sous_total_cents'] ?? 0) === 7000 && ($r['json']['total_cents'] ?? 0) === 7000 && ($r['json']['taxes'] ?? null) === [] && ($r['json']['mixte'] ?? false) === true, 'total = sous-total (aucune taxe), panier mixte');

/* ------------------------------------------------------------------ 4. commande */

scenario('4. Commande (validation, piège, idempotence, stock, fermeture)');
oublierTentatives();
$marie = adresse('marie');
$r = $visiteur->post($public('commande'), corpsCommande('pas-une-adresse', [['livre_id' => $enStock, 'quantite' => 1]], ['client' => ['prenom' => '', 'nom' => 'Essai', 'courriel' => 'x', 'telephone' => '12']]));
verifier($r['statut'] === 422 && isset($r['json']['erreurs']['prenom'], $r['json']['erreurs']['courriel'], $r['json']['erreurs']['telephone']), 'champs invalides : 422 avec les clés prenom, courriel, telephone');
$r = $visiteur->post($public('commande'), corpsCommande($marie, [['livre_id' => $enStock, 'quantite' => 1]], ['client' => ['prenom' => 'Marie', 'nom' => 'Essai', 'courriel' => $marie, 'telephone' => '418 555 O1OO']]));
verifier($r['statut'] === 422 && ($r['json']['erreurs']['telephone'] ?? '') === 'Le numéro ne peut contenir que des chiffres.', 'téléphone avec des lettres : 422, message clair', $r);
$formes = [
    '4185550100' => '418 555-0100', '(418) 555-0100' => '418 555-0100', '418.555.0100' => '418 555-0100',
    '1-418-555-0100' => '418 555-0100', '+1 418 555 0100' => '418 555-0100', '+33 6 12 34 56 78' => '+33 6 12 34 56 78',
    '0033 6 12 34 56 78' => '+33 6 12 34 56 78', '011 225 07 07 07 07 07' => '+225 07 07 07 07 07',
];
$ecarts = [];
foreach ($formes as $saisie => $attendu) {
    $obtenu = Validateur::telephoneNormalise((string) $saisie)['telephone'] ?? null;
    if ($obtenu !== $attendu) {
        $ecarts[] = $saisie . ' => ' . var_export($obtenu, true);
    }
}
verifier($ecarts === [], 'téléphone : formes courantes reconnues et écrites 418 555-0100 (ou +indicatif)', $ecarts);
$refus = ['418 555 010', '418 555 01001', '018 555 0100', '418 155 0100', '+33 6 12', '418-555-0100 poste 2'];
$acceptes = array_values(array_filter($refus, static fn (string $t) => !isset(Validateur::telephoneNormalise($t)['erreur'])));
verifier($acceptes === [], 'téléphone : incomplet, trop long, indicatif impossible ou texte refusés', $acceptes);
$r = $visiteur->post($public('commande'), corpsCommande($marie, [['livre_id' => $enStock, 'quantite' => 1]], ['client' => ['prenom' => 'Marie<b>', 'nom' => str_repeat('a', 61), 'courriel' => $marie, 'telephone' => '418 555-0100']]));
verifier($r['statut'] === 422 && isset($r['json']['erreurs']['prenom'], $r['json']['erreurs']['nom']), 'prénom avec des signes ou nom de 61 lettres : 422 sur chaque champ');
$avant = (int) $base->valeur('SELECT COUNT(*) FROM lib_commandes');
$r = $visiteur->post($public('commande'), corpsCommande($marie, [['livre_id' => $enStock, 'quantite' => 1]], ['site_web' => 'http://pub.exemple']));
verifier($r['statut'] === 201 && array_key_exists('reference', $r['json'] ?? []) && $r['json']['reference'] === null, 'champ piège rempli : 201 factice, référence nulle');
verifier((int) $base->valeur('SELECT COUNT(*) FROM lib_commandes') === $avant, 'champ piège : aucune commande créée');

$poulsAvant = $visiteur->get($public('pouls'))['json']['stock'] ?? 0;
$corps = corpsCommande($marie, [['livre_id' => $enStock, 'quantite' => 2], ['livre_id' => $precommande, 'quantite' => 1]], [
    'note' => 'Je passerai dimanche.',
    'client' => ['prenom' => 'Marie-Ève', 'nom' => "O\u{2019}Neil", 'courriel' => $marie, 'telephone' => '+1 (418) 555.0100'],
]);
$r = $visiteur->post($public('commande'), $corps);
$reference = (string) ($r['json']['reference'] ?? '');
$jeton = jetonDuSuivi($r['json']);
$commande = $base->ligne('SELECT * FROM lib_commandes WHERE reference = ?', [$reference]);
verifier($r['statut'] === 201 && preg_match('/^LIB-[0-9]{4}-[0-9]{4,7}$/', $reference) === 1 && $jeton !== null, 'commande créée : 201, référence LIB-AAAA-NNNN, lien de suivi avec jeton');
verifier(($r['json']['commande']['statut'] ?? '') === 'en_attente_stock' && ($r['json']['commande']['total_cents'] ?? 0) === 5000, 'statut en attente (précommande), total 50,00 $ recalculé');
verifier($commande !== null && (int) $commande['taxes_cents'] === 0 && (int) $commande['total_cents'] === 5000 && ($r['json']['commande']['taxes'] ?? null) === [], 'aucune taxe en base ni dans la réponse');
verifier($commande !== null && preg_match('/^[a-f0-9]{64}$/', (string) $commande['ip_hmac']) === 1, 'adresse IP gardée en HMAC seulement');
verifier($commande !== null && $commande['client_prenom'] === 'Marie-Ève' && $commande['client_nom'] === "O'Neil", 'nom composé accepté, apostrophe courbe changée en apostrophe droite');
verifier($commande !== null && $commande['client_telephone'] === '418 555-0100', 'téléphone +1 (418) 555.0100 enregistré sous la forme 418 555-0100', $commande['client_telephone'] ?? null);
verifier((int) $base->valeur('SELECT stock_reserve FROM lib_livres WHERE id = ?', [$enStock]) === 2, 'stock réservé du livre en stock : 2');
verifier(($visiteur->get($public('pouls'))['json']['stock'] ?? 0) > $poulsAvant, 'pouls : compteur du stock incrémenté');
$courriel = attendreCourriel($marie);
verifier($courriel !== null && str_contains($courriel['Subject'], $reference) && str_contains($courriel['Text'], '50,00 $'), 'courriel de confirmation reçu, avec la référence et le total');
verifier($courriel !== null && $courriel['From']['Address'] === $config->get('LIBRAIRIE_MAIL_FROM') && stripos($courriel['Text'], 'taxe') === false, 'expéditeur de la librairie, aucune mention de taxe');
verifier($courriel !== null && str_contains($courriel['Text'], '/librairie-suivi.html#ref=' . $reference . '&t='), 'lien de suivi absolu dans le courriel');
$htmlCourriel = (string) ($courriel['HTML'] ?? '');
verifier(str_contains($htmlCourriel, 'l&#039;') && !str_contains($htmlCourriel, '&apos;'), 'courriel HTML : apostrophes en &#039;, jamais &apos; (E13)');

$r = $visiteur->post($public('commande'), $corps);
verifier($r['statut'] === 200 && ($r['json']['reference'] ?? '') === $reference && jetonDuSuivi($r['json']) !== $jeton, 'même clé, même corps : 200, même commande, jeton de suivi neuf');
verifier((int) $base->valeur('SELECT COUNT(*) FROM lib_commandes WHERE reference = ?', [$reference]) === 1 && (int) $base->valeur('SELECT stock_reserve FROM lib_livres WHERE id = ?', [$enStock]) === 2, 'rejeu : rien n\'est refait');
$r = $visiteur->post($public('commande'), array_replace($corps, ['note' => 'Autre note']));
verifier($r['statut'] === 422 && isset($r['json']['erreurs']['cle_idempotence']), 'même clé, corps différent : 422');

$r = $visiteur->post($public('commande'), corpsCommande($marie, [['livre_id' => $limite, 'quantite' => 3]]));
verifier($r['statut'] === 422 && isset($r['json']['erreurs']['lignes']), 'quantité au-delà de la limite du livre : 422');
$r = $visiteur->post($public('commande'), corpsCommande($marie, [['livre_id' => $epuise, 'quantite' => 1]]));
verifier($r['statut'] === 409 && ($r['json']['code'] ?? '') === 'stock' && ($r['json']['lignes'][0]['livre_id'] ?? 0) === $epuise, 'livre épuisé : 409 stock avec la ligne en cause');
$r = $visiteur->post($public('commande'), corpsCommande($marie, [['livre_id' => $brouillon, 'quantite' => 1]]));
verifier($r['statut'] === 409 && ($r['json']['code'] ?? '') === 'stock', 'livre non publié : 409 stock');

$ctx->reglages()->enregistrer(['boutique_ouverte' => false, 'taxes' => ['lignes' => [['nom' => 'TPS', 'taux_bp' => 500]]]], $comptes['admin']['id']);
verifier(!array_key_exists('taxes', $ctx->reglages()->tous()) && $ctx->reglages()->tous()['boutique_ouverte'] === false, 'réglages : un champ taxes reçu est ignoré, aucun réglage de taxe');
$r = $visiteur->post($public('commande'), corpsCommande($marie, [['livre_id' => $limite, 'quantite' => 1]]));
verifier($r['statut'] === 409 && ($r['json']['code'] ?? '') === 'fermee', 'boutique fermée : 409 fermee');
$r = $visiteur->post($public('commande'), $corps);
verifier($r['statut'] === 200 && ($r['json']['reference'] ?? '') === $reference, 'boutique fermée : un rejeu reste accepté');
$ctx->reglages()->enregistrer(['boutique_ouverte' => true], $comptes['admin']['id']);

/* ------------------------------------------------------------------ 5. suivi par jeton */

scenario('5. Suivi par jeton, message, annulation');
$r = $visiteur->post($public('suivi'), ['reference' => $reference, 'jeton' => $jeton]);
$version = (int) ($r['json']['commande']['version'] ?? 0);
verifier($r['statut'] === 200 && ($r['json']['commande']['reference'] ?? '') === $reference && ($r['json']['commande']['annulable'] ?? false) === true, 'suivi : 200, commande annulable');
verifier($visiteur->post($public('suivi'), ['reference' => $reference, 'jeton' => $jeton, 'version' => $version])['json'] === ['ok' => true, 'inchange' => true], 'suivi avec la version actuelle : inchange');
$faux = $visiteur->post($public('suivi'), ['reference' => $reference, 'jeton' => str_repeat('A', 43)]);
$autre = $visiteur->post($public('suivi'), ['reference' => 'LIB-2000-0001', 'jeton' => $jeton]);
verifier($faux['statut'] === 404 && $autre['statut'] === 404 && $faux['json']['message'] === $autre['json']['message'], 'jeton ou référence faux : même 404');
$r = $visiteur->post($public('suivi/message'), ['reference' => $reference, 'jeton' => $jeton, 'texte' => 'Puis-je passer samedi ?']);
verifier($r['statut'] === 201 && ($r['json']['commande']['messages'][0]['texte'] ?? '') === 'Puis-je passer samedi ?' && ($r['json']['commande']['version'] ?? 0) > $version, 'message du client : 201, version changée');
verifier($visiteur->post($public('suivi/message'), ['reference' => $reference, 'jeton' => $jeton, 'texte' => ''])['statut'] === 422, 'message vide : 422');
$equipe = adresse('equipe');
$base->executer('INSERT INTO lib_reglages (cle, valeur, modifie_le) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE valeur = VALUES(valeur)', ['notifications_equipe', json_encode([$equipe]), Horloge::maintenant()]);
$r = $visiteur->post($public('suivi/annuler'), ['reference' => $reference, 'jeton' => $jeton]);
verifier($r['statut'] === 200 && ($r['json']['commande']['statut'] ?? '') === 'annulee', 'annulation par le client : commande annulée');
$avisEquipe = attendreCourriel($equipe);
verifier($avisEquipe !== null && str_contains($avisEquipe['Subject'], 'annulée par le client'), 'annulation par le client : équipe prévenue par courriel', $avisEquipe['Subject'] ?? null);
$base->executer("DELETE FROM lib_reglages WHERE cle = 'notifications_equipe'");
verifier((int) $base->valeur('SELECT stock_reserve FROM lib_livres WHERE id = ?', [$enStock]) === 0, 'réservation libérée');
$courriel = attendreCourriel($marie, 2);
verifier($courriel !== null && str_contains($courriel['Subject'], 'annulée'), 'courriel d\'annulation reçu');
verifier($visiteur->post($public('suivi/annuler'), ['reference' => $reference, 'jeton' => $jeton])['statut'] === 409, 'deuxième annulation : 409');
for ($i = 0; $i < 30; $i++) {
    $visiteur->post($public('suivi'), ['reference' => $reference, 'jeton' => str_repeat(chr(65 + $i % 26), 43)]);
}
$bloque = $visiteur->post($public('suivi'), ['reference' => $reference, 'jeton' => str_repeat('Z', 42) . 'Y']);
$valide = $visiteur->post($public('suivi'), ['reference' => $reference, 'jeton' => $jeton]);
verifier($bloque['statut'] === 429 && $valide['statut'] === 200, 'plus de 30 liens faux depuis une IP : 429 pour les faux, le vrai lien passe toujours (C-002)');

/* ------------------------------------------------------------------ 6. attribution à l'annulation */

scenario('6. Attribution du stock libéré (ordre d\'arrivée)');
oublierTentatives();
$paul = adresse('paul');
$jeanne = adresse('jeanne');
$r1 = $visiteur->post($public('commande'), corpsCommande($paul, [['livre_id' => $enStock, 'quantite' => 3]]));
$r2 = $visiteur->post($public('commande'), corpsCommande($jeanne, [['livre_id' => $enStock, 'quantite' => 1]]));
// Préparation automatique (réglage par défaut) : une commande servie en entier est prête tout de suite.
verifier(($r1['json']['commande']['statut'] ?? '') === 'prete' && ($r2['json']['commande']['statut'] ?? '') === 'en_attente_stock', 'les 3 exemplaires vont à la première commande (prête tout de suite), la seconde attend');
verifier(($r1['json']['commande']['annulable'] ?? null) === true, 'prête toute seule : le client peut encore l\'annuler lui-même');
$visiteur->post($public('suivi/annuler'), ['reference' => $r1['json']['reference'] ?? '', 'jeton' => jetonDuSuivi($r1['json'])]);
$attente = $base->ligne('SELECT c.statut, l.quantite_allouee FROM lib_commandes c JOIN lib_commande_lignes l ON l.commande_id = c.id WHERE c.reference = ?', [$r2['json']['reference'] ?? '']);
verifier(($attente['statut'] ?? '') === 'prete' && (int) ($attente['quantite_allouee'] ?? 0) === 1, 'après l\'annulation, la commande en attente est servie (et prête)');
$referenceJeanne = (string) ($r2['json']['reference'] ?? '');

/* ------------------------------------------------------------------ 7. « Mes commandes » */

scenario('7. « Mes commandes » : codes, session, CSRF');
oublierTentatives();
$navJeanne = new Navigateur($adresseServeur, $origine);
$r = $navJeanne->post($client('code'), ['courriel' => $jeanne]);
$inconnu = $visiteur->post($client('code'), ['courriel' => adresse('inconnue')]);
verifier($r['statut'] === 200 && $r['json'] === ['ok' => true] && $inconnu['json'] === ['ok' => true], 'demande de code : même réponse pour une adresse connue ou inconnue');
verifier($navJeanne->post($client('code'), ['courriel' => $jeanne])['statut'] === 429, 'deuxième demande dans la minute : 429');
$code = attendreCode($jeanne);
verifier($code !== null, 'code à 6 chiffres reçu par courriel');
$sujet = (string) (courrielsPour($jeanne)[0]['Subject'] ?? '');
verifier($code !== null && $sujet !== '' && !str_contains($sujet, (string) $code), 'le code n\'est pas dans le sujet du courriel');
verifier((int) $base->valeur("SELECT COUNT(*) FROM lib_codes WHERE type = 'client' AND code_hash = ?", [(string) $code]) === 0, 'code jamais stocké en clair');
$r = $navJeanne->post($client('connexion'), ['courriel' => $jeanne, 'code' => $code === '000000' ? '111111' : '000000']);
verifier($r['statut'] === 422 && isset($r['json']['erreurs']['code']), 'mauvais code : 422');
$r = $navJeanne->post($client('connexion'), ['courriel' => $jeanne, 'code' => (string) $code]);
$csrf = (string) ($r['json']['csrf'] ?? '');
$cookie = implode(' ', $r['cookies']);
verifier($r['statut'] === 200 && preg_match('/^[a-f0-9]{64}$/', $csrf) === 1 && isset($navJeanne->cookies['evh_lib_client']), 'bon code : session ouverte, jeton CSRF');
verifier(stripos($cookie, 'HttpOnly') !== false && stripos($cookie, 'SameSite=Strict') !== false, 'cookie de session HttpOnly et SameSite=Strict');
verifier((int) $base->valeur("SELECT COUNT(*) FROM lib_sessions WHERE type = 'client' AND jeton_hash = ?", [hash('sha256', $navJeanne->cookies['evh_lib_client'] ?? '')]) === 1, 'seul le hachage du jeton de session est en base');
verifier((new Navigateur($adresseServeur, $origine))->post($client('connexion'), ['courriel' => $jeanne, 'code' => (string) $code])['statut'] === 422, 'code déjà utilisé : refusé');
$r = $navJeanne->get($client('commandes'));
verifier($r['statut'] === 200 && array_column($r['json']['commandes'] ?? [], 'reference') === [$referenceJeanne], 'mes commandes : seulement celles de la personne');
verifier($navJeanne->get($client('commandes') . '&version=' . rawurlencode((string) ($r['json']['version'] ?? '')))['json'] === ['ok' => true, 'inchange' => true], 'liste inchangée : inchange');
$r = $navJeanne->post($client('commandes/message'), ['reference' => $referenceJeanne, 'texte' => 'Bonjour']);
verifier($r['statut'] === 403 && ($r['json']['code'] ?? '') === 'csrf', 'POST sans jeton CSRF : 403');
verifier($navJeanne->post($client('commandes/message'), ['reference' => $referenceJeanne, 'texte' => 'Bonjour'], ['X-CSRF-Token' => str_repeat('0', 64)])['statut'] === 403, 'jeton CSRF faux : 403');
verifier($navJeanne->post($client('commandes/message'), ['reference' => $referenceJeanne, 'texte' => 'Bonjour'], ['X-CSRF-Token' => $csrf])['statut'] === 201, 'avec le jeton CSRF : 201');
verifier($navJeanne->post($client('commandes/annuler'), ['reference' => $reference], ['X-CSRF-Token' => $csrf])['statut'] === 404, 'commande d\'une autre personne : 404');
verifier($navJeanne->post($client('deconnexion'), [], ['X-CSRF-Token' => $csrf])['statut'] === 200 && $navJeanne->get($client('moi'))['statut'] === 401, 'déconnexion : session fermée');

// Une minute passée entre deux demandes (tentatives vieillies en base) : 3 codes par heure au plus.
for ($i = 0; $i < 3; $i++) {
    $base->executer("UPDATE lib_tentatives SET cree_le = ? WHERE type = 'code_demande'", [Horloge::decale('-2 minutes')]);
    $r = $navJeanne->post($client('code'), ['courriel' => $jeanne]);
}
verifier($r['statut'] === 429 && str_contains($r['json']['message'] ?? '', 'heure'), 'quatrième code dans l\'heure pour la même adresse : 429');
oublierTentatives();
$navJeanne->post($client('code'), ['courriel' => $jeanne]);
$code = attendreCode($jeanne, 4);
for ($i = 0; $i < 5; $i++) {
    $navJeanne->post($client('connexion'), ['courriel' => $jeanne, 'code' => sprintf('%06d', ((int) $code + 1 + $i) % 1000000)]);
}
verifier($navJeanne->post($client('connexion'), ['courriel' => $jeanne, 'code' => (string) $code])['statut'] === 422, 'après 5 essais faux, même le bon code est refusé');

/* ------------------------------------------------------------------ 8. gestion : connexion en deux étapes */

scenario('8. Gestion : connexion en deux étapes');
oublierTentatives();
$admin = $comptes['admin'];
$navAdmin = new Navigateur($adresseServeur, $origine);
$faux = $navAdmin->post($gestion('auth/connexion'), ['courriel' => $admin['courriel'], 'mot_de_passe' => 'pas-le-bon-mot-de-passe']);
$inconnu = $navAdmin->post($gestion('auth/connexion'), ['courriel' => adresse('personne'), 'mot_de_passe' => 'pas-le-bon-mot-de-passe']);
verifier($faux['statut'] === 422 && $faux['brut'] === $inconnu['brut'], 'mot de passe faux ou compte inconnu : même réponse 422');
$r = $navAdmin->post($gestion('auth/connexion'), ['courriel' => $admin['courriel'], 'mot_de_passe' => $admin['mot_de_passe']]);
$csrfPre = (string) ($r['json']['csrf'] ?? '');
verifier($r['statut'] === 200 && ($r['json']['etape'] ?? '') === 'code' && str_contains((string) ($r['json']['courriel_masque'] ?? ''), '***'), 'bon mot de passe : étape du code, adresse masquée');
verifier(preg_match('/^[a-f0-9]{64}$/', $csrfPre) === 1, 'étape du code : jeton CSRF de la pré-session renvoyé (P13)');
verifier(isset($navAdmin->cookies['evh_lib_pre']) && !isset($navAdmin->cookies['evh_lib_admin']), 'pré-session seulement, pas encore de session');
verifier($navAdmin->get($gestion('auth/moi'))['statut'] === 401, 'auth/moi avec la seule pré-session : 401');
verifier((new Navigateur($adresseServeur, $origine))->post($gestion('auth/code'), ['code' => '123456'], ['X-CSRF-Token' => $csrfPre])['statut'] === 401, 'auth/code sans pré-session : 401');
$code = attendreCode($admin['courriel']);
verifier($code !== null, 'code de connexion reçu par courriel');
$sujet = (string) (courrielsPour($admin['courriel'])[0]['Subject'] ?? '');
verifier($code !== null && $sujet !== '' && !str_contains($sujet, (string) $code), 'gestion : le code n\'est pas dans le sujet du courriel');
$sansJeton = $navAdmin->post($gestion('auth/code'), ['code' => (string) $code]);
$jetonFaux = $navAdmin->post($gestion('auth/code'), ['code' => (string) $code], ['X-CSRF-Token' => str_repeat('0', 64)]);
verifier($sansJeton['statut'] === 403 && ($sansJeton['json']['code'] ?? '') === 'csrf' && $jetonFaux['statut'] === 403 && !isset($navAdmin->cookies['evh_lib_admin']), 'auth/code sans jeton CSRF ou avec un faux : 403 csrf, aucune session (P13)');
verifier($navAdmin->post($gestion('auth/code/renvoyer'), [])['statut'] === 403, 'auth/code/renvoyer sans jeton CSRF : 403');
verifier($navAdmin->post($gestion('auth/code'), ['code' => $code === '000000' ? '111111' : '000000'], ['X-CSRF-Token' => $csrfPre])['statut'] === 422, 'mauvais code : 422');
$r = $navAdmin->post($gestion('auth/code'), ['code' => (string) $code, 'se_souvenir' => true], ['X-CSRF-Token' => $csrfPre]);
$csrfAdmin = (string) ($r['json']['csrf'] ?? '');
$cookie = implode(' ', $r['cookies']);
verifier($r['statut'] === 200 && ($r['json']['utilisateur']['role'] ?? '') === 'administrateur' && in_array('reglages.gerer', $r['json']['utilisateur']['permissions'] ?? [], true), 'bon code : session ouverte avec les permissions du rôle');
verifier(isset($navAdmin->cookies['evh_lib_admin'], $navAdmin->cookies['evh_lib_appareil']) && !isset($navAdmin->cookies['evh_lib_pre']), 'cookies de session et d\'appareil posés, pré-session retirée');
verifier(stripos($cookie, 'HttpOnly') !== false && stripos($cookie, 'SameSite=Strict') !== false && str_contains($cookie, 'Max-Age=43200'), 'cookies HttpOnly, SameSite=Strict, 12 heures au plus');
$r = $navAdmin->get($gestion('auth/moi'));
verifier($r['statut'] === 200 && ($r['json']['csrf'] ?? '') === $csrfAdmin, 'auth/moi : 200 avec le même jeton CSRF');
$r = $navAdmin->get($gestion('pouls'));
verifier($r['statut'] === 200 && isset($r['json']['commandes'], $r['json']['non_vues'], $r['json']['a_preparer']), 'pouls de la gestion : compteurs et activité');
verifier($navAdmin->get($gestion('pouls'), ['If-None-Match' => $r['entetes']['etag'] ?? ''])['statut'] === 304, 'pouls de la gestion inchangé : 304');
verifier((new Navigateur($adresseServeur, $origine))->get($gestion('pouls'))['statut'] === 401, 'pouls de la gestion sans session : 401');
$r = $navAdmin->get($gestion('reglages/publics'));
verifier($r['statut'] === 200 && is_array($r['json']['reglages'] ?? null) && !array_key_exists('taxes', $r['json']['reglages']), 'reglages/publics : 200, aucun objet de taxes (E12)');
verifier($navAdmin->post($gestion('auth/deconnexion'), [])['statut'] === 403, 'déconnexion sans jeton CSRF : 403');
verifier($navAdmin->post($gestion('auth/deconnexion'), [], ['X-CSRF-Token' => $csrfAdmin])['statut'] === 200 && $navAdmin->get($gestion('auth/moi'))['statut'] === 401, 'déconnexion : session fermée');
$r = $navAdmin->post($gestion('auth/connexion'), ['courriel' => $admin['courriel'], 'mot_de_passe' => $admin['mot_de_passe']]);
verifier($r['statut'] === 200 && isset($r['json']['utilisateur'], $r['json']['csrf']) && !isset($r['json']['etape']), 'appareil de confiance : session ouverte sans code');

// Mot de passe oublié : la recherche du compte se fait après la réponse (P5).
$avantOubli = count(courrielsPour($admin['courriel']));
$oubliConnu = (new Navigateur($adresseServeur, $origine))->post($gestion('auth/oubli'), ['courriel' => $admin['courriel']]);
$oubliInconnu = (new Navigateur($adresseServeur, $origine))->post($gestion('auth/oubli'), ['courriel' => adresse('personne-oubli')]);
$entetesOubli = static fn (array $r): array => array_diff_key($r['entetes'], ['date' => true]);
verifier($oubliConnu['statut'] === 200 && $oubliConnu['brut'] === $oubliInconnu['brut'] && $entetesOubli($oubliConnu) === $entetesOubli($oubliInconnu), 'mot de passe oublié : même réponse et mêmes en-têtes, que le compte existe ou non (P5)');
verifier(attendreCourriel($admin['courriel'], $avantOubli + 1) !== null, 'mot de passe oublié : le lien part quand même, après la réponse');

/* ------------------------------------------------------------------ 9. blocages */

scenario('9. Blocages de la connexion');
oublierTentatives();
$pirate = new Navigateur($adresseServeur, $origine);
for ($i = 0; $i < 5; $i++) {
    $pirate->post($gestion('auth/connexion'), ['courriel' => $admin['courriel'], 'mot_de_passe' => 'essai-pirate-' . $i]);
}
verifier($pirate->post($gestion('auth/connexion'), ['courriel' => $admin['courriel'], 'mot_de_passe' => $admin['mot_de_passe']])['statut'] === 423, '5 échecs : 423, même avec le bon mot de passe');
verifier($navAdmin->post($gestion('auth/connexion'), ['courriel' => $admin['courriel'], 'mot_de_passe' => $admin['mot_de_passe']])['statut'] === 200, 'l\'appareil de confiance n\'est pas bloqué');
$fantome = adresse('fantome');
for ($i = 0; $i < 5; $i++) {
    $pirate->post($gestion('auth/connexion'), ['courriel' => $fantome, 'mot_de_passe' => 'essai-pirate-' . $i]);
}
verifier($pirate->post($gestion('auth/connexion'), ['courriel' => $fantome, 'mot_de_passe' => 'essai-pirate'])['statut'] === 423, 'adresse inconnue bloquée de la même façon');

// P2 : 30 échecs par IP seule, quelle que soit l'adresse essayée.
oublierTentatives();
for ($i = 0; $i < 30; $i++) {
    $pirate->post($gestion('auth/connexion'), ['courriel' => adresse('inconnue-' . $i), 'mot_de_passe' => 'essai-pirate']);
}
verifier($pirate->post($gestion('auth/connexion'), ['courriel' => $admin['courriel'], 'mot_de_passe' => $admin['mot_de_passe']])['statut'] === 423, '30 échecs depuis une IP sur 30 adresses : 423 ensuite, même avec un bon mot de passe (P2)');
verifier($navAdmin->post($gestion('auth/connexion'), ['courriel' => $admin['courriel'], 'mot_de_passe' => $admin['mot_de_passe']])['statut'] === 200, 'l\'appareil de confiance passe toujours');

// P2 : 3 calculs Argon2id au plus en même temps pour une adresse sans compte.
oublierTentatives();
@mkdir($prive . '/cache/argon2', 0700, true);
$jetonsPris = [];
for ($i = 0; $i < 3; $i++) {
    $f = fopen($prive . '/cache/argon2/jeton-' . $i . '.lock', 'c');
    flock($f, LOCK_EX);
    $jetonsPris[] = $f;
}
$debut = microtime(true);
$sature = (new Navigateur($adresseServeur, $origine))->post($gestion('auth/connexion'), ['courriel' => adresse('sans-compte'), 'mot_de_passe' => 'essai-pirate']);
$attente = microtime(true) - $debut;
$confiance = $navAdmin->post($gestion('auth/connexion'), ['courriel' => $admin['courriel'], 'mot_de_passe' => $admin['mot_de_passe']]);
foreach ($jetonsPris as $f) {
    flock($f, LOCK_UN);
    fclose($f);
}
verifier($sature['statut'] === 429 && $attente >= 0.9, '3 calculs déjà en cours : adresse sans compte refusée en 429 après 1 s d\'attente');
verifier($confiance['statut'] === 200, 'compte actif sur un appareil de confiance : non concerné par cette limite');

oublierTentatives();
$vendeur = $comptes['vendeur'];
$navVendeur = new Navigateur($adresseServeur, $origine);
for ($tour = 0; $tour < 2; $tour++) {
    $pre = $navVendeur->post($gestion('auth/connexion'), ['courriel' => $vendeur['courriel'], 'mot_de_passe' => $vendeur['mot_de_passe']]);
    for ($i = 0; $i < 5; $i++) {
        $navVendeur->post($gestion('auth/code'), ['code' => sprintf('%06d', random_int(0, 999999))], ['X-CSRF-Token' => (string) ($pre['json']['csrf'] ?? '')]);
    }
}
$avertissement = null;
for ($i = 0; $i < 40 && $avertissement === null; $i++) {
    foreach (courrielsPour($vendeur['courriel']) as $resume) {
        if (str_contains($resume['Subject'], 'suspendue')) {
            $avertissement = $resume;
        }
    }
    usleep(200000);
}
verifier($avertissement !== null, '10 codes faux : courriel d\'avertissement envoyé');
$r = $navVendeur->post($gestion('auth/connexion'), ['courriel' => $vendeur['courriel'], 'mot_de_passe' => $vendeur['mot_de_passe']]);
verifier($r['statut'] === 423 && !isset($navVendeur->cookies['evh_lib_admin']), 'compte suspendu : 423, aucune session');

/* ------------------------------------------------------------------ 10. alertes et tâches */

scenario('10. Alertes « Prévenez-moi » et tâches Cron');
oublierTentatives();
$lucie = adresse('lucie');
$actives = static fn (): int => (int) $base->valeur('SELECT COUNT(*) FROM lib_alertes WHERE notifiee_le IS NULL AND retiree_le IS NULL');
$r = $visiteur->post($public('alerte'), ['livre_id' => $precommande, 'courriel' => $lucie, 'prenom' => 'Lucie', 'site_web' => '']);
verifier($r['statut'] === 200 && $r['json'] === ['ok' => true, 'confirmation' => true], 'demande d\'alerte : 200, confirmation demandée');
verifier((int) $base->valeur('SELECT COUNT(*) FROM lib_alertes') === 0 && (int) $base->valeur('SELECT COUNT(*) FROM lib_alerte_confirmations') === 1, 'rien d\'actif avant la confirmation, une demande en attente');
$confirmation = attendreCourriel($lucie);
$texte = (string) ($confirmation['Text'] ?? '');
verifier($confirmation !== null && str_contains($confirmation['Subject'], 'Confirmez') && preg_match('/#alerte-confirmer=([A-Za-z0-9_-]{43})/', $texte, $mc) === 1, 'courriel de confirmation avec son lien');
verifier(str_contains($texte, 'Bonjour,') && !str_contains($texte, 'Lucie'), 'courriel d\'alerte : « Bonjour, », sans le prénom saisi');
$r = $visiteur->post($public('alerte'), ['livre_id' => $precommande, 'courriel' => strtoupper($lucie), 'site_web' => '']);
verifier($r['json'] === ['ok' => true, 'confirmation' => true] && $actives() === 0, 'nouvelle demande (majuscules) : même réponse, toujours rien d\'actif');
$r = $visiteur->post($public('alerte/confirmer'), ['jeton' => $mc[1] ?? '']);
verifier($r['statut'] === 200 && ($r['json']['livre']['titre'] ?? '') === 'Livre en précommande' && $actives() === 1, 'lien de confirmation : 200 avec le titre, alerte active');
$deja = $visiteur->post($public('alerte/confirmer'), ['jeton' => $mc[1] ?? '']);
$faux = $visiteur->post($public('alerte/confirmer'), ['jeton' => str_repeat('C', 43)]);
verifier($deja['statut'] === 404 && $faux['statut'] === 404 && $deja['json']['message'] === $faux['json']['message'] && (int) $base->valeur('SELECT COUNT(*) FROM lib_alertes') === 1, 'lien déjà utilisé ou inconnu : même 404, alerte toujours active une seule fois (usage unique)');
attendreCourriel($lucie, 2);
$avantLucie = count(courrielsPour($lucie));
$r = $visiteur->post($public('alerte'), ['livre_id' => $precommande, 'courriel' => $lucie, 'site_web' => '']);
usleep(800000);
verifier($r['json'] === ['ok' => true, 'confirmation' => true] && count(courrielsPour($lucie)) === $avantLucie, 'alerte déjà active : même réponse, aucun courriel de plus');
verifier($visiteur->post($public('alerte'), ['livre_id' => $special, 'courriel' => $lucie, 'site_web' => ''])['statut'] === 409, 'livre disponible : 409');
$r = $visiteur->post($public('alerte'), ['livre_id' => $precommande, 'courriel' => adresse('robot'), 'site_web' => 'http://pub.exemple']);
verifier($r['json'] === ['ok' => true, 'confirmation' => true] && (int) $base->valeur('SELECT COUNT(*) FROM lib_alerte_confirmations WHERE courriel = ?', [adresse('robot')]) === 0, 'champ piège : réponse normale, rien d\'enregistré');
$insistant = adresse('insistant');
for ($i = 0; $i < 4; $i++) {
    $r = $visiteur->post($public('alerte'), ['livre_id' => $precommande, 'courriel' => $insistant, 'site_web' => '']);
}
verifier($r['json'] === ['ok' => true, 'confirmation' => true] && (int) $base->valeur('SELECT COUNT(*) FROM lib_alerte_confirmations WHERE courriel = ?', [$insistant]) === 3, '4 demandes pour la même adresse : 3 courriels de confirmation au plus par 24 h, même réponse');
$r = $visiteur->post($public('alerte'), ['livre_id' => $precommande, 'courriel' => $lucie, 'prenom' => 'Lucie<b>', 'site_web' => '']);
verifier($r['statut'] === 422 && isset($r['json']['erreurs']['prenom']), 'prénom avec des signes : 422');

// Personne connectée à « Mes commandes » avec la même adresse : inscrite tout de suite.
oublierTentatives();
$navJeanne->post($client('code'), ['courriel' => $jeanne]);
$code = attendreCode($jeanne, 5);
$navJeanne->post($client('connexion'), ['courriel' => $jeanne, 'code' => (string) $code]);
$r = $navJeanne->post($public('alerte'), ['livre_id' => $precommande, 'courriel' => $jeanne, 'site_web' => '']);
verifier($r['json'] === ['ok' => true, 'confirmation' => false] && $actives() === 2, 'connectée avec la même adresse : alerte active sans courriel de confirmation');
$r = $navJeanne->post($public('alerte'), ['livre_id' => $precommande, 'courriel' => adresse('autre-adresse'), 'site_web' => '']);
verifier($r['json'] === ['ok' => true, 'confirmation' => true] && $actives() === 2, 'connectée mais avec une autre adresse : confirmation demandée');

// Alerte retirée : une nouvelle demande ne la réactive qu'après confirmation.
$base->inserer('lib_alertes', ['livre_id' => $epuise, 'courriel' => $lucie, 'jeton_hash' => Securite::hachage(Securite::jeton()), 'cree_le' => Horloge::decale('-2 days'), 'retiree_le' => Horloge::decale('-1 day')]);
$avantLucie = count(courrielsPour($lucie));
$r = $visiteur->post($public('alerte'), ['livre_id' => $epuise, 'courriel' => $lucie, 'site_web' => '']);
verifier($r['json'] === ['ok' => true, 'confirmation' => true] && $base->valeur('SELECT retiree_le FROM lib_alertes WHERE livre_id = ? AND courriel = ?', [$epuise, $lucie]) !== null, 'alerte retirée : une nouvelle demande seule ne la réactive pas');
$reconfirmation = attendreCourriel($lucie, $avantLucie + 1);
preg_match('/#alerte-confirmer=([A-Za-z0-9_-]{43})/', (string) ($reconfirmation['Text'] ?? ''), $mc);
$visiteur->post($public('alerte/confirmer'), ['jeton' => $mc[1] ?? '']);
verifier($base->valeur('SELECT retiree_le FROM lib_alertes WHERE livre_id = ? AND courriel = ?', [$epuise, $lucie]) === null, 'après confirmation : l\'alerte retirée est réactivée');

$avantLucie = count(courrielsPour($lucie));
$avantJeanne = count(courrielsPour($jeanne));
$bilan = $ctx->receptions()->enregistrer([
    'date' => Horloge::aujourdhui(),
    'lignes' => [['livre_id' => $precommande, 'quantite' => 4, 'cout_unitaire_cents' => 1000]],
    'creer_depense' => false,
], $admin['id'], Securite::uuid(), ['essai' => 'arrivage']);
verifier($bilan['alertes_en_file'] === 2, 'arrivage : les deux alertes actives mises en file');
$sortie = lancerTaches();
attendreCourriel($jeanne, $avantJeanne + 1);
$courriel = attendreCourriel($lucie, $avantLucie + 1);
$entetes = $courriel !== null ? mailpit('GET', '/api/v1/message/' . $courriel['ID'] . '/headers') : [];
verifier(str_contains($sortie, 'courriel(s) envoyé(s)') && $courriel !== null && str_contains($courriel['Subject'], 'est disponible'), 'tâches : courriel « le livre est arrivé » envoyé');
verifier(isset($entetes['List-Unsubscribe']) && preg_match('/#alerte-retirer=([A-Za-z0-9_-]{43})/', (string) $courriel['Text'], $m) === 1, 'lien de retrait et en-tête List-Unsubscribe');
$r = $visiteur->post($public('alerte/retirer'), ['jeton' => $m[1] ?? '']);
verifier($r['statut'] === 200 && ($r['json']['livre']['titre'] ?? '') === 'Livre en précommande', 'retrait de l\'alerte par le lien : 200 avec le titre');
verifier($visiteur->post($public('alerte/retirer'), ['jeton' => str_repeat('B', 43)])['statut'] === 404, 'jeton inconnu : 404');

$idJeanne = (int) $base->valeur('SELECT id FROM lib_commandes WHERE reference = ?', [$referenceJeanne]);
$base->executer("UPDATE lib_commandes SET statut = 'prete', marquee_prete = 1, prete_le = ? WHERE id = ?", [Horloge::decale('-11 days'), $idJeanne]);
$base->executer('UPDATE lib_codes SET expire_le = ?', [Horloge::decale('-1 minute')]);
// Durées de conservation (API.md section 8) : on vieillit des lignes à la main.
$base->executer('INSERT INTO lib_tentatives (type, cle_hmac, cree_le) VALUES (?, ?, ?)', ['essai', str_repeat('0', 64), Horloge::decale('-31 days')]);
$base->executer('INSERT INTO lib_tentatives (type, cle_hmac, cree_le) VALUES (?, ?, ?)', ['essai_recent', str_repeat('0', 64), Horloge::decale('-29 days')]);
$base->executer('UPDATE lib_alerte_confirmations SET cree_le = ? WHERE courriel = ?', [Horloge::decale('-8 days'), $insistant]);
$alerteLucie = (int) $base->valeur('SELECT id FROM lib_alertes WHERE livre_id = ? AND courriel = ?', [$precommande, $lucie]);
$base->executer('UPDATE lib_alertes SET retiree_le = ? WHERE id = ?', [Horloge::decale('-13 months'), $alerteLucie]);
$courrielAlerte = (int) $base->valeur('SELECT id FROM lib_courriels WHERE alerte_id = ?', [$alerteLucie]);
$base->executer('UPDATE lib_courriels SET envoye_le = ? WHERE id = ?', [Horloge::decale('-91 days'), $courrielAlerte]);
$base->executer('UPDATE lib_commandes SET cree_le = ? WHERE reference = ?', [Horloge::decale('-13 months'), $reference]);
$avantRappel = count(courrielsPour($jeanne));
$sortie = lancerTaches();
$rappel = attendreCourriel($jeanne, $avantRappel + 1);
verifier(str_contains($sortie, '1 rappel(s)') && $rappel !== null && str_contains($rappel['Subject'], 'vous attendent'), 'rappel de retrait envoyé après la moitié du délai');
verifier($base->valeur('SELECT rappel_retrait_le FROM lib_commandes WHERE id = ?', [$idJeanne]) !== null, 'rappel noté sur la commande');
verifier((int) $base->valeur('SELECT COUNT(*) FROM lib_codes') === 0 && (int) $base->valeur("SELECT COUNT(*) FROM lib_tentatives WHERE type = 'essai'") === 0, 'purge des codes expirés et des tentatives de plus de 30 jours');
verifier((int) $base->valeur("SELECT COUNT(*) FROM lib_tentatives WHERE type = 'essai_recent'") === 1, 'tentative de 29 jours gardée');
verifier((int) $base->valeur('SELECT COUNT(*) FROM lib_alerte_confirmations WHERE courriel = ?', [$insistant]) === 0 && (int) $base->valeur('SELECT COUNT(*) FROM lib_alerte_confirmations') > 0, 'demandes d\'alerte non confirmées de plus de 7 jours supprimées, les récentes gardées');
$vide = $base->ligne('SELECT destinataire, parametres, alerte_id FROM lib_courriels WHERE id = ?', [$courrielAlerte]);
verifier($vide !== null && $vide['destinataire'] === '' && $vide['parametres'] === null && $vide['alerte_id'] === null, 'courriel envoyé il y a plus de 90 jours : adresse et contenu vidés, la ligne reste');
verifier((int) $base->valeur('SELECT COUNT(*) FROM lib_alertes WHERE id = ?', [$alerteLucie]) === 0 && (int) $base->valeur('SELECT COUNT(*) FROM lib_alertes WHERE livre_id = ? AND courriel = ?', [$epuise, $lucie]) === 1, 'alerte retirée depuis plus de 12 mois supprimée, alerte active gardée');
verifier($base->valeur('SELECT ip_hmac FROM lib_commandes WHERE reference = ?', [$reference]) === null && $base->valeur('SELECT ip_hmac FROM lib_commandes WHERE reference = ?', [$referenceJeanne]) !== null, 'empreinte d\'IP effacée après 12 mois, gardée avant');
verifier(str_contains($sortie, 'Conservation : '), 'tâches : bilan des durées de conservation');
verifier(str_contains(lancerTaches(), '0 rappel(s)'), 'un seul rappel par commande');

/* ------------------------------------------------------------------ 11. couvertures et page livre */

scenario('11. Couvertures et page d\'un livre');
$nom = $couverture['couverture'];
$r = $visiteur->get('/medias/librairie/' . $nom . '-360.webp');
verifier($r['statut'] === 200 && ($r['entetes']['content-type'] ?? '') === 'image/webp' && str_contains($r['entetes']['cache-control'] ?? '', 'immutable'), 'couverture absente du dossier public : servie et republiée (secours)');
verifier($visiteur->get('/api/librairie/couverture.php?f=' . rawurlencode('../../.env'))['statut'] === 404 && $visiteur->get('/api/librairie/couverture.php?f=1-00000000-360.webp')['statut'] === 404, 'nom invalide ou inconnu : 404');
$r = $visiteur->get('/librairie/titre-special');
$html = $r['brut'];
verifier($r['statut'] === 200 && str_starts_with($r['entetes']['content-type'] ?? '', 'text/html') && str_contains($html, 'data-slug="titre-special"'), 'page du livre : 200 avec data-slug');
verifier(!str_contains($html, '<script>alert(1)</script>') && str_contains($html, '&lt;script&gt;alert(1)&lt;/script&gt;') && str_contains($html, trim((string) json_encode('<script>', JSON_HEX_TAG), '"')), 'titre échappé dans le HTML et dans le JSON-LD');
verifier(str_contains($html, '<link rel="canonical" href="' . $origine . '/librairie/titre-special"') && str_contains($html, $origine . '/medias/librairie/' . $nom . '-partage.jpg'), 'adresse canonique et image de partage absolues');
verifier(str_contains($r['entetes']['content-security-policy'] ?? '', "frame-ancestors 'none'") && ($r['entetes']['permissions-policy'] ?? '') === 'camera=()', 'en-têtes de sécurité de la page');
verifier($visiteur->get('/librairie/titre-special', ['If-None-Match' => $r['entetes']['etag'] ?? ''])['statut'] === 304, 'page inchangée : 304');
$fiche = $r;
verifier(!str_contains($fiche['entetes']['content-security-policy'] ?? '', 'unsafe-inline') && str_contains($fiche['entetes']['content-security-policy'] ?? '', "style-src 'self' https://fonts.googleapis.com"), 'CSP de la fiche sans unsafe-inline (P14)');
verifier(!preg_match('/<style\b|\sstyle=/i', $html), 'fiche servie par PHP : aucun style en ligne');
$r404 = $visiteur->get('/librairie/livre-brouillon');
$memes = static fn (string $nom): bool => ($r404['entetes'][$nom] ?? null) !== null && ($r404['entetes'][$nom] ?? null) === ($fiche['entetes'][$nom] ?? null);
verifier($r404['statut'] === 404 && str_starts_with($r404['entetes']['content-type'] ?? '', 'text/html'), 'page d\'un brouillon : 404 en HTML');
// E8 : page « livre introuvable » de la librairie si elle est construite, sinon la 404 du site.
$pageIntrouvable = $visiteur->get('/librairie-introuvable.html');
$attendue = $pageIntrouvable['statut'] === 200 ? $pageIntrouvable : $visiteur->get('/404.html');
verifier($r404['brut'] === $attendue['brut'] && $visiteur->get('/librairie/nexiste-pas-du-tout')['brut'] === $attendue['brut'], 'fiche introuvable : ' . ($pageIntrouvable['statut'] === 200 ? 'librairie-introuvable.html' : '404.html (librairie-introuvable.html absente)') . ' servie (E8)');
verifier($memes('content-security-policy') && $memes('x-content-type-options') && $memes('referrer-policy') && $memes('permissions-policy') && ($r404['entetes']['x-robots-tag'] ?? '') === 'noindex', 'page 404 d\'une fiche : mêmes en-têtes de sécurité que la fiche, et noindex (P15)');
$vitrine = $visiteur->get('/librairie.html');
verifier(($vitrine['entetes']['content-security-policy'] ?? '') === ($fiche['entetes']['content-security-policy'] ?? 'x'), 'pages construites de la librairie : même CSP que la fiche (routeur de développement)');
$r = $visiteur->get($public('sitemap'));
verifier($r['statut'] === 200 && str_contains($r['brut'], $origine . '/librairie/titre-special</loc>') && !str_contains($r['brut'], 'livre-brouillon'), 'plan du site : fiches publiées seulement');

// Livre sans prix : « Prix à confirmer », réservable, jamais 0,00 $.
$sansPrix = $base->inserer('lib_livres', ['slug' => 'livre-sans-prix', 'titre' => 'Livre sans prix', 'auteur_id' => $auteurId, 'prix_cents' => null, 'statut' => 'publie', 'suivi_stock' => 1, 'precommande_ouverte' => 1, 'cree_le' => $maintenant, 'modifie_le' => $maintenant, 'publie_le' => $maintenant]);
$r = $visiteur->get('/librairie/livre-sans-prix');
verifier($r['statut'] === 200 && !str_contains($r['brut'], '"offers"') && str_contains($fiche['brut'], '"offers"'), 'fiche sans prix : pas d\'offre dans les données pour Google');
$r = $visiteur->post($public('panier'), ['lignes' => [['livre_id' => $sansPrix, 'quantite' => 2], ['livre_id' => $special, 'quantite' => 1]]]);
$lignes = array_column($r['json']['lignes'] ?? [], null, 'livre_id');
verifier($r['statut'] === 200 && array_key_exists('prix_unitaire_cents', $lignes[$sansPrix] ?? []) && $lignes[$sansPrix]['prix_unitaire_cents'] === null && $lignes[$sansPrix]['total_cents'] === null
    && $lignes[$sansPrix]['quantite_ok'] === 2 && $lignes[$sansPrix]['livre']['prix_cents'] === null && $r['json']['prix_a_confirmer'] === true && $r['json']['total_cents'] === 2500,
    'panier : prix à confirmer, réservation possible, total des seuls prix connus', $r['json'] ?? null);
oublierTentatives();
$r = $visiteur->post($public('commande'), corpsCommande(adresse('sansprix'), [['livre_id' => $sansPrix, 'quantite' => 1]]));
verifier($r['statut'] === 201 && ($r['json']['commande']['prix_a_confirmer'] ?? false) === true && ($r['json']['commande']['lignes'][0]['prix_unitaire_cents'] ?? 'x') === 'x',
    'réservation en ligne d\'un livre sans prix : 201', $r['json'] ?? null);

/* ------------------------------------------------------------------ 12. rafales et protections du socle */

scenario('12. Requêtes simultanées, verrous et protections du socle');
$processus = [];
$ports = demarrerServeurs(12, 18101, $processus);
verifier(count($ports) === 12, '12 serveurs de plus démarrés pour les rafales');
if ($ports !== []) {
    // P1 : 12 demandes de code en même temps pour la même adresse.
    oublierTentatives();
    $rafaleCode = adresse('rafale-code');
    $statuts = enRafale($ports, $client('code'), array_fill(0, 12, ['courriel' => $rafaleCode]), $origine);
    verifier(parStatut($statuts) === [200 => 1, 429 => 11] && (int) $base->valeur("SELECT COUNT(*) FROM lib_codes WHERE type = 'client' AND cible = ?", [$rafaleCode]) === 1, '12 demandes de code simultanées : 1 code, 11 refus 429 (P1)');

    // P1 : 15 mots de passe faux en même temps pour un compte.
    oublierTentatives();
    $statuts = enRafale($ports, $gestion('auth/connexion'), array_map(static fn (int $i) => ['courriel' => $admin['courriel'], 'mot_de_passe' => 'rafale-' . $i], range(1, 15)), $origine);
    $compte = parStatut($statuts);
    verifier(($compte[422] ?? 0) <= 5 && ($compte[422] ?? 0) + ($compte[423] ?? 0) === 15, '15 mots de passe faux simultanés : 5 vérifiés au plus, les autres 423 (P1)');

    // P1 : 8 commandes en même temps avec la même adresse.
    oublierTentatives();
    $rafaleCommande = adresse('rafale-commande');
    $statuts = enRafale($ports, $public('commande'), array_map(static fn () => corpsCommande($rafaleCommande, [['livre_id' => $precommande, 'quantite' => 1]]), range(1, 8)), $origine);
    $compte = parStatut($statuts);
    verifier(($compte[201] ?? 0) <= 5 && ($compte[201] ?? 0) + ($compte[429] ?? 0) === 8 && (int) $base->valeur('SELECT COUNT(*) FROM lib_commandes WHERE client_courriel = ?', [$rafaleCommande]) === ($compte[201] ?? 0), '8 commandes simultanées pour une adresse : 5 au plus, les autres 429 (P1)');

    // P3 et G1 : 20 commandes en même temps, deux livres pris dans les deux ordres.
    oublierTentatives();
    $corpsRafale = array_map(static fn (int $i) => corpsCommande(adresse('rafale-' . $i), $i % 2 === 0
        ? [['livre_id' => $enStock, 'quantite' => 1], ['livre_id' => $limite, 'quantite' => 1]]
        : [['livre_id' => $limite, 'quantite' => 1], ['livre_id' => $enStock, 'quantite' => 1]]), range(1, 20));
    $statuts = enRafale($ports, $public('commande'), $corpsRafale, $origine);
    verifier(parStatut($statuts) === [201 => 20], '20 commandes simultanées : 20 réponses 201, aucune erreur 500 (P3)');
    $coherent = static function (int $livreId) use ($base): bool {
        $livre = $base->ligne('SELECT stock_physique, stock_reserve FROM lib_livres WHERE id = ?', [$livreId]);
        $attribue = (int) $base->valeur('SELECT COALESCE(SUM(quantite_allouee), 0) FROM lib_commande_lignes WHERE livre_id = ?', [$livreId]);

        return $livre !== null && (int) $livre['stock_reserve'] === $attribue && $attribue <= (int) $livre['stock_physique'];
    };
    verifier($coherent($enStock) && $coherent($limite), 'stock réservé égal aux exemplaires attribués, jamais plus que le stock (deux livres)');

    // P7 : limiteur par fichier impossible à ouvrir (dossier remplacé par un
    // fichier) : refus, jamais de passage libre. Demande envoyée à un serveur
    // de rafale, arrêté ensuite : PHP garde en cache pendant 2 minutes qu'un
    // chemin n'est pas un dossier, le serveur principal n'en souffre pas.
    viderDossier($prive . '/cache/ratelimit');
    @rmdir($prive . '/cache/ratelimit');
    file_put_contents($prive . '/cache/ratelimit', 'panne simulée');
    $r = (new Navigateur('http://127.0.0.1:' . $ports[0], $origine))->post($public('alerte'), ['livre_id' => $epuise, 'courriel' => adresse('panne'), 'site_web' => '']);
    unlink($prive . '/cache/ratelimit');
    @mkdir($prive . '/cache/ratelimit', 0700, true);
    verifier($r['statut'] === 503 && ($r['entetes']['retry-after'] ?? '') === '120', 'limiteur illisible : 503 avec Retry-After (P7)');
}
arreterServeurs($processus);

// P6 : le même paiement annulé deux fois en même temps (deux processus).
oublierTentatives();
$r = $visiteur->post($public('commande'), corpsCommande(adresse('paiement'), [['livre_id' => $precommande, 'quantite' => 1]]));
$commandePayee = (int) $base->valeur('SELECT id FROM lib_commandes WHERE reference = ?', [(string) ($r['json']['reference'] ?? '')]);
$paiement = $ctx->paiements()->enregistrer($commandePayee, 'encaissement', 'carte', 1000);
$script = sys_get_temp_dir() . '/socle-annuler-' . $suffixe . '.php';
file_put_contents($script, <<<'PHP'
<?php
$config = require $argv[1];
$ctx = new Evh\Librairie\Socle\Contexte($config);
while (microtime(true) < (float) $argv[3]) {
    usleep(500);
}
try {
    $ctx->paiements()->annuler((int) $argv[2], 'Essai simultané', null);
    echo 'ok';
} catch (Evh\Librairie\Socle\ErreurHttp $e) {
    echo $e->statut;
} catch (Throwable $e) {
    echo 'erreur : ' . $e->getMessage();
}
PHP);
$depart = sprintf('%.3f', microtime(true) + 1.5);
$annulations = [];
$fluxAnnulations = [];
foreach ([0, 1] as $n) {
    $annulations[$n] = proc_open([PHP_BINARY, $script, (string) realpath(__DIR__ . '/../../public/api/_lib/bootstrap.php'), (string) $paiement, $depart], [1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $tubes);
    $fluxAnnulations[$n] = $tubes;
}
$sorties = [];
foreach ($annulations as $n => $p) {
    $sorties[] = trim(stream_get_contents($fluxAnnulations[$n][1]) . stream_get_contents($fluxAnnulations[$n][2]));
    proc_close($p);
}
unlink($script);
sort($sorties);
verifier($sorties === ['409', 'ok'] && (int) $base->valeur('SELECT COUNT(*) FROM lib_paiements WHERE annulation_de = ?', [$paiement]) === 1, 'même paiement annulé deux fois en même temps : une contre-écriture, l\'autre appel reçoit 409 (P6)');
try {
    $ctx->paiements()->annuler($paiement, 'Encore', null);
    $troisieme = 0;
} catch (ErreurHttp $e) {
    $troisieme = $e->statut;
}
verifier($troisieme === 409, 'annulation suivante du même paiement : 409');

// P8 et P9 : clé d'IP et journal sans adresse courriel.
verifier(
    Requete::cleIp('2001:db8:1:2:3:4:5:6') === '2001:db8:1:2::/64' && Requete::cleIp('2001:db8:1:2:ffff::1') === '2001:db8:1:2::/64'
        && Requete::cleIp('::ffff:192.0.2.1') === '192.0.2.1' && Requete::cleIp('192.0.2.1') === '192.0.2.1',
    'IPv6 ramenée à son préfixe /64, IPv4 inchangée (P8)'
);
verifier(Securite::sansAdresses('Refus pour marie.essai@exemple.ca : boîte pleine') === 'Refus pour [adresse] : boîte pleine', 'adresse courriel masquée dans un message d\'erreur (P9)');


// R2 (revue securite-gestion) : une clé d'idempotence est liée à sa route et à la personne.
$cleR2 = Securite::uuid();
$receptionR2 = ['date' => Horloge::aujourdhui(), 'lignes' => [['livre_id' => $precommande, 'quantite' => 1, 'cout_unitaire_cents' => 500]], 'creer_depense' => false];
$corpsR2 = ['cle_idempotence' => $cleR2, 'lignes' => [['livre_id' => $precommande, 'quantite' => 1]]];
$refus = static function (callable $appel): ?ErreurHttp {
    try {
        $appel();
    } catch (ErreurHttp $e) {
        return $e;
    }

    return null;
};
$premiere = $ctx->receptions()->enregistrer($receptionR2, $comptes['admin']['id'], $cleR2, $corpsR2);
$memePersonne = $ctx->receptions()->enregistrer($receptionR2, $comptes['admin']['id'], $cleR2, $corpsR2);
verifier($memePersonne['rejeu'] === true && $memePersonne['reception_id'] === $premiere['reception_id'], 'même clé, même route, même personne : rejeu sans nouvelle écriture');
$autrePersonne = $refus(fn () => $ctx->receptions()->enregistrer($receptionR2, $comptes['vendeur']['id'], $cleR2, $corpsR2));
$sansPersonne = $refus(fn () => $ctx->receptions()->enregistrer($receptionR2, null, $cleR2, $corpsR2));
$autreRoute = $refus(fn () => $ctx->idempotence()->executer($cleR2, 'commandes/paiement', $corpsR2, $comptes['admin']['id'], 'paiement', static fn (): int => 1));
$contenuDifferent = $refus(fn () => $ctx->receptions()->enregistrer($receptionR2, $comptes['admin']['id'], $cleR2, ['autre' => true]));
verifier(
    $autrePersonne?->statut === 422 && $sansPersonne?->statut === 422 && $autreRoute?->statut === 422
        && isset($autrePersonne->erreurs['cle_idempotence']) && $autrePersonne->getMessage() === $contenuDifferent?->getMessage() && $autreRoute->getMessage() === $contenuDifferent->getMessage()
        && $autrePersonne->donnees === [],
    'clé rejouée par une autre personne ou sur une autre route : 422, même message qu\'un contenu différent, rien de l\'opération d\'origine (R2)'
);
verifier((int) $base->valeur('SELECT COUNT(*) FROM lib_receptions WHERE id >= ?', [$premiere['reception_id']]) === 1, 'aucune réception de plus après ces refus');
$r = $visiteur->post($public('commande'), corpsCommande(adresse('cle-reprise'), [['livre_id' => $precommande, 'quantite' => 1]], ['cle_idempotence' => $cleR2]));
verifier($r['statut'] === 422 && isset($r['json']['erreurs']['cle_idempotence']) && array_diff(array_keys($r['json'] ?? []), ['ok', 'message', 'erreurs', 'code']) === [], 'clé d\'une opération de la gestion reprise sur la commande en ligne : 422 sans rien de l\'opération d\'origine');

/* ------------------------------------------------------------------ bilan */

foreach (array_keys($adressesEssai) as $adresseEssai) {
    mailpit('DELETE', '/api/v1/search?query=' . rawurlencode('to:' . $adresseEssai));
}
echo "\n{$reussis} vérification(s) réussie(s), {$echecs} échec(s).\n";
exit($echecs === 0 ? 0 : 1);
