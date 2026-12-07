<?php
declare(strict_types=1);

// Importe le catalogue initial de la librairie : catalogue-reference.json et
// les couvertures couvertures-reference/<slug>.jpg (relevés sur l'ancien site).
// Ligne de commande uniquement :
//   php api/_lib/cli/librairie-importer.php [dossier contenant catalogue-reference.json]
// Par défaut : server/librairie du dépôt. Rejouable : un livre déjà présent
// (même slug) n'est jamais modifié ni dupliqué.
//
// Normalisations : auteurs (toutes les formes de Mohamed ou Mohammed Sanogo
// deviennent « Apôtre Mohammed Sanogo », Pasteur(e) Lilliane Sanogo devient
// « Pasteure Lilliane Sanogo »), apostrophes droites, éditeurs sans point
// final, « BOOST » en « Boost », collection « Boost » et tome repérés dans
// le titre, doublon de « La fidélité pour réaliser de grandes choses avec
// Dieu » fusionné (la plus grande couverture est gardée). Aucune description
// ni catégorie n'est inventée. Livres publiés, stock suivi à 0, précommandes ouvertes.

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

ini_set('memory_limit', '512M');
$config = require dirname(__DIR__) . '/bootstrap.php';

use Evh\Librairie\Catalogue\Catalogue;
use Evh\Librairie\Socle\Contexte;
use Evh\Librairie\Socle\Horloge;
use Evh\Librairie\Socle\Journal;

$dossier = rtrim($argv[1] ?? dirname(__DIR__, 4) . '/server/librairie', '/\\');
$fichier = $dossier . '/catalogue-reference.json';
$donnees = is_file($fichier) ? json_decode((string) file_get_contents($fichier), true) : null;
if (!is_array($donnees) || !is_array($donnees['livres'] ?? null)) {
    fwrite(STDERR, "Catalogue introuvable ou illisible : {$fichier}\n");
    exit(1);
}

/** Apostrophes et guillemets courbes remplacés par leurs équivalents droits. */
function librairie_apostrophes(string $texte): string
{
    return trim(str_replace(["\u{2019}", "\u{2018}", "\u{02BC}"], "'", $texte));
}

function librairie_auteur(string $auteur): string
{
    $auteur = librairie_apostrophes($auteur);
    if (preg_match('/moham+ed\s+sanogo/i', $auteur)) {
        return 'Apôtre Mohammed Sanogo';
    }
    if (preg_match('/lilliane\s+sanogo/i', $auteur)) {
        return 'Pasteure Lilliane Sanogo';
    }

    return $auteur;
}

/** Retire un point final isolé (pas des points de suspension écrits « ... »). */
function librairie_sans_point(string $texte): string
{
    $texte = trim($texte);

    return str_ends_with($texte, '.') && !str_ends_with($texte, '...') ? rtrim(substr($texte, 0, -1)) : $texte;
}

/** @return array{titre: string, sous_titre: ?string, collection: ?string, tome: ?int} */
function librairie_titre(string $titre): array
{
    $titre = librairie_sans_point(librairie_apostrophes($titre));
    if (!preg_match('/^boost\s+([0-9]{1,3})\s*[:-]\s*(.+)$/iu', $titre, $m)) {
        return ['titre' => $titre, 'sous_titre' => null, 'collection' => null, 'tome' => null];
    }
    $reste = trim($m[2]);
    $sousTitre = null;
    if (preg_match('/^(.+?)\s*(?::|\s-\s)\s*(.+)$/u', $reste, $s)) {
        $reste = trim($s[1]);
        $sousTitre = librairie_sans_point($s[2]);
    }

    return ['titre' => $reste, 'sous_titre' => $sousTitre, 'collection' => 'Boost', 'tome' => (int) $m[1]];
}

$ctx = new Contexte($config);
$base = $ctx->base();

// Regroupe les doublons (même titre et même auteur normalisés) : la plus grande couverture gagne.
$livres = [];
foreach ($donnees['livres'] as $brut) {
    $titre = librairie_titre((string) $brut['titre']);
    $auteur = librairie_auteur((string) ($brut['auteur'] ?? ''));
    $cle = mb_strtolower($titre['titre'] . '|' . ($titre['tome'] ?? '') . '|' . $auteur);
    $image = $dossier . '/couvertures-reference/' . $brut['slug'] . '.jpg';
    $taille = is_file($image) && ($infos = @getimagesize($image)) ? $infos[0] * $infos[1] : 0;
    if (isset($livres[$cle])) {
        echo "Doublon fusionné : {$titre['titre']}\n";
        if ($taille > $livres[$cle]['taille']) {
            $livres[$cle]['image'] = $image;
            $livres[$cle]['taille'] = $taille;
        }
        continue;
    }
    $editeur = isset($brut['editeur']) && $brut['editeur'] !== null ? librairie_sans_point(librairie_apostrophes((string) $brut['editeur'])) : null;
    $creeLe = (new DateTimeImmutable((string) $brut['cree_le']))->setTimezone(new DateTimeZone(Horloge::FUSEAU))->format('Y-m-d H:i:s');
    $livres[$cle] = $titre + [
        'auteur' => $auteur,
        'editeur' => $editeur !== '' ? $editeur : null,
        'prix_cents' => (int) round(((float) $brut['prix']) * 100),
        'date_sortie' => $brut['date_sortie'] ?? null,
        'pages' => isset($brut['pages']) ? (int) $brut['pages'] : null,
        'cree_le' => $creeLe,
        'image' => $taille > 0 ? $image : null,
        'taille' => $taille,
    ];
}

$crees = 0;
$presents = 0;
foreach ($livres as $livre) {
    $slug = Catalogue::slug(($livre['collection'] !== null ? $livre['collection'] . ' ' . $livre['tome'] . ' ' : '') . $livre['titre']);
    if ($base->valeur('SELECT id FROM lib_livres WHERE slug = ?', [$slug]) !== null) {
        $presents++;
        continue;
    }

    $id = $base->transaction(function () use ($base, $ctx, $livre, $slug): int {
        $maintenant = Horloge::maintenant();
        $auteurSlug = Catalogue::slug($livre['auteur']);
        $auteurId = $base->valeur('SELECT id FROM lib_auteurs WHERE slug = ?', [$auteurSlug]);
        if ($auteurId === null) {
            $auteurId = $base->inserer('lib_auteurs', ['nom' => $livre['auteur'], 'slug' => $auteurSlug, 'cree_le' => $maintenant, 'modifie_le' => $maintenant]);
        }
        $id = $base->inserer('lib_livres', [
            'slug' => $slug,
            'titre' => $livre['titre'],
            'sous_titre' => $livre['sous_titre'],
            'auteur_id' => (int) $auteurId,
            'collection' => $livre['collection'],
            'tome' => $livre['tome'],
            'editeur' => $livre['editeur'],
            'pages' => $livre['pages'],
            'langue' => 'fr',
            'date_sortie' => $livre['date_sortie'],
            'prix_cents' => $livre['prix_cents'],
            'stock_physique' => 0,
            'stock_reserve' => 0,
            'suivi_stock' => 1,
            'precommande_ouverte' => 1,
            'statut' => 'publie',
            'cree_le' => $livre['cree_le'],
            'modifie_le' => $maintenant,
            'publie_le' => $livre['cree_le'],
        ]);
        $ctx->journal()->noter(Journal::SYSTEME, null, 'catalogue.import', 'livre', $id);

        return $id;
    });

    if ($livre['image'] !== null) {
        try {
            $couverture = $ctx->couvertures()->traiter($id, $livre['image']);
            $base->executer(
                'UPDATE lib_livres SET couverture = ?, couverture_couleur = ?, couverture_ratio = ? WHERE id = ?',
                [$couverture['couverture'], $couverture['couverture_couleur'], $couverture['couverture_ratio'], $id]
            );
        } catch (Throwable $e) {
            echo "Couverture non traitée pour {$slug} : {$e->getMessage()}\n";
        }
    }
    $crees++;
    echo "Ajouté : {$slug}\n";
}

$ctx->pouls()->incrementer('catalogue', 'stock');
printf("%d livre(s) ajouté(s), %d déjà présent(s).\n", $crees, $presents);
