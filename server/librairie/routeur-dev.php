<?php
declare(strict_types=1);

/*
 * Routeur pour le serveur PHP intégré, en développement seulement.
 * Il reproduit les règles .htaccess du site (Apache/LiteSpeed chez Hostinger) :
 *
 *   EVH_PRIVATE_DIR=D:/projets/evh_private_dev php -S 127.0.0.1:8099 -t dist server/librairie/routeur-dev.php
 *
 * -t dist   : site construit (npm run build) + API
 * -t public : API seule, pour « astro dev » qui relaie /api vers ce serveur
 *
 * Windows ouvre un fichier quelle que soit la casse et ignore les barres
 * doublées, alors que l'hébergeur (Linux) les distingue. Le chemin est donc
 * normalisé avant toute règle, et un fichier n'est servi que si l'adresse
 * donne exactement son nom réel, majuscules comprises (constat C-001).
 */

const ENTREES_LIBRAIRIE = ['public.php', 'client.php', 'gestion.php', 'page-livre.php', 'couverture.php'];

$racineReelle = realpath((string) $_SERVER['DOCUMENT_ROOT']);
if ($racineReelle === false) {
    http_response_code(500);
    return true;
}
$racine = str_replace('\\', '/', $racineReelle);

// Chemin de l'adresse, sans la requête : parse_url() lirait « //x » comme un nom d'hôte.
$brut = (string) ($_SERVER['REQUEST_URI'] ?? '/');
$brut = explode('#', explode('?', $brut, 2)[0], 2)[0];
$chemin = rawurldecode($brut);

if (str_contains($chemin, "\0") || str_contains($chemin, '..') || str_contains($chemin, ':')) {
    http_response_code(400);
    return true;
}

// Barres inverses, barres doublées et segments « . » ramenés à un chemin simple.
$chemin = str_replace('\\', '/', $chemin);
$chemin = (string) preg_replace('#/+#', '/', '/' . $chemin);
do {
    $avant = $chemin;
    $chemin = (string) preg_replace('#/\.(/|$)#', '/', $chemin);
} while ($chemin !== $avant);

// Code interne de l'API : jamais servi, quelle que soit la casse.
if (preg_match('#^/api/_lib(/|$)#i', $chemin)) {
    interdit();
    return true;
}

// Comme le .htaccess racine : fichiers et dossiers en point refusés (sauf
// /.well-known/), extensions sensibles refusées.
if (preg_match('#(^|/)\.(?!well-known(/|$))#i', $chemin) || preg_match('#\.(sql|env|ini|log|bak|swp|dist|example)$#i', $chemin)) {
    interdit();
    return true;
}

// Dans api/librairie, seuls les points d'entrée prévus sont accessibles.
if (preg_match('#^/api/librairie/(.*)$#i', $chemin, $m)) {
    if (!str_starts_with($chemin, '/api/librairie/')) {
        introuvable($racine);
        return true;
    }
    if (!in_array($m[1], ENTREES_LIBRAIRIE, true)) {
        interdit();
        return true;
    }
    return executer($racine . '/api/librairie/' . $m[1]);
}

// Fiche d'un livre : /librairie/<slug>
if (preg_match('#^/librairie/([a-z0-9-]{1,190})/?$#', $chemin, $m)) {
    $_GET['slug'] = $m[1];
    return executer($racine . '/api/librairie/page-livre.php');
}

// Couvertures publiées : le build vide dist/, couverture.php les republie
// (même renvoi que le .htaccess du dossier medias/librairie en production).
if (preg_match('#^/medias/librairie/([^/]+)$#', $chemin, $m)) {
    if (fichierExact($racine . $chemin)) {
        return servirStatique($racine . $chemin);
    }
    $_GET['f'] = $m[1];
    return executer($racine . '/api/librairie/couverture.php');
}

if ($chemin === '/') {
    $chemin = '/index.html';
}

$fichier = $racine . $chemin;
if (fichierExact($fichier)) {
    if (interne($fichier, $racine)) {
        interdit();
        return true;
    }
    if (str_ends_with(strtolower($fichier), '.php')) {
        return executer($fichier);
    }
    if (str_ends_with(strtolower($fichier), '.html')) {
        servirHtml($fichier, 200);
        return true;
    }
    return servirStatique($fichier);
}

// Adresses sans extension : /librairie sert librairie.html
$sansBarre = rtrim($chemin, '/');
if ($sansBarre !== '' && fichierExact($racine . $sansBarre . '.html')) {
    servirHtml($racine . $sansBarre . '.html', 200);
    return true;
}

introuvable($racine);
return true;

/**
 * Le fichier existe et l'adresse donne son nom réel, casse comprise : sur
 * l'hébergeur, /API/x.php ou /Librairie.html n'existent pas.
 */
function fichierExact(string $fichier): bool
{
    if (!is_file($fichier)) {
        return false;
    }
    $reel = realpath($fichier);

    return $reel !== false && str_replace('\\', '/', $reel) === $fichier;
}

/** Fichier sous api/_lib, ou sous api/librairie hors des points d'entrée (contrôle sur le nom réel). */
function interne(string $fichier, string $racine): bool
{
    $reel = str_replace('\\', '/', (string) realpath($fichier));
    if (str_starts_with(strtolower($reel), strtolower($racine . '/api/_lib/'))) {
        return true;
    }
    $dossier = $racine . '/api/librairie/';
    if (str_starts_with(strtolower($reel), strtolower($dossier))) {
        return !in_array(substr($reel, strlen($dossier)), ENTREES_LIBRAIRIE, true);
    }

    return false;
}

function interdit(): void
{
    http_response_code(403);
    header('Content-Type: text/plain; charset=utf-8');
    echo 'Interdit';
}

function introuvable(string $racine): void
{
    if (is_file($racine . '/404.html')) {
        servirHtml($racine . '/404.html', 404);
        return;
    }
    http_response_code(404);
}

/**
 * Laisse le serveur intégré envoyer le fichier tel quel. Il relit l'adresse
 * d'origine : on ne le fait donc que si elle donne déjà le bon fichier.
 */
function servirStatique(string $fichier): bool
{
    if (str_ends_with(strtolower($fichier), '.php')) {
        interdit();
        return true;
    }

    return false;
}

function executer(string $script): bool
{
    if (!is_file($script)) {
        http_response_code(404);
        return true;
    }
    $_SERVER['SCRIPT_FILENAME'] = $script;
    $_SERVER['SCRIPT_NAME'] = substr($script, strlen(str_replace('\\', '/', (string) realpath((string) $_SERVER['DOCUMENT_ROOT']))));
    chdir(dirname($script));
    require $script;
    return true;
}

function servirHtml(string $fichier, int $statut): void
{
    http_response_code($statut);
    header('Content-Type: text/html; charset=utf-8');

    // En-têtes des pages de la librairie (PLAN 6), comme le .htaccess racine.
    $nom = basename($fichier);
    if (preg_match('/^librairie[a-z-]*\.html$/', $nom)) {
        header("Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
        header('X-Content-Type-Options: nosniff');
        header('Referrer-Policy: same-origin');
        header('Permissions-Policy: ' . ($nom === 'librairie-gestion.html' ? 'camera=(self)' : 'camera=()'));
    }

    readfile($fichier);
}
