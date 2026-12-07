<?php
declare(strict_types=1);

// Refait les couvertures déjà enregistrées avec le traitement actuel : les
// marges unies autour du livre (fond blanc, d'une seule couleur ou
// transparent) sont retirées (API.md section 8, 2026-12-05). Ligne de
// commande uniquement, avec le même PHP que le site :
//   php api/_lib/cli/librairie-couvertures.php            (refait ce qui doit l'être)
//   php api/_lib/cli/librairie-couvertures.php --essai    (affiche seulement)
//   php api/_lib/cli/librairie-couvertures.php --livre=12 (un seul livre)
//
// Rejouable : une couverture sans marge unie, ou déjà refaite (même ratio et
// même couleur que le résultat attendu), n'est pas touchée. Le travail part
// de l'original gardé entier dans le dossier privé ; un livre sans original
// est signalé et laissé tel quel. Pour chaque couverture refaite : nouveaux
// fichiers publiés, livre mis à jour (version + 1, noté au journal), puis
// fichiers de l'ancienne couverture supprimés.

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

ini_set('memory_limit', '512M');
$config = require dirname(__DIR__) . '/bootstrap.php';

use Evh\Librairie\Socle\Contexte;
use Evh\Librairie\Socle\Horloge;
use Evh\Librairie\Socle\Journal;

$essai = in_array('--essai', $argv, true);
$seul = null;
foreach ($argv as $argument) {
    if (preg_match('/^--livre=([0-9]+)$/', $argument, $m)) {
        $seul = (int) $m[1];
    }
}

$ctx = new Contexte($config);
$base = $ctx->base();
$couvertures = $ctx->couvertures();

echo 'Base : ' . $base->valeur('SELECT DATABASE()') . "\n";
echo 'Dossier privé : ' . $couvertures->dossierPrive() . "\n";
echo 'Dossier public : ' . ($couvertures->dossierPublic(false) ?? '(absent, créé au besoin)') . "\n";
if ($essai) {
    echo "Essai : rien n'est écrit.\n";
}

$livres = $base->lignes(
    'SELECT id, slug, couverture, couverture_couleur, couverture_ratio FROM lib_livres
      WHERE couverture IS NOT NULL' . ($seul === null ? '' : ' AND id = ?') . ' ORDER BY id',
    $seul === null ? [] : [$seul]
);

$compte = ['refaite' => 0, 'a_jour' => 0, 'sans_original' => 0, 'echec' => 0];
foreach ($livres as $livre) {
    $id = (int) $livre['id'];
    $ancienne = (string) $livre['couverture'];
    $nom = "livre {$id} ({$livre['slug']})";

    $apercu = $couvertures->apercu($ancienne);
    if ($apercu === null) {
        echo "{$nom} : original absent, couverture laissée telle quelle.\n";
        $compte['sans_original']++;
        continue;
    }
    $ratioActuel = $livre['couverture_ratio'] === null ? null : round((float) $livre['couverture_ratio'], 3);
    $dejaFaite = $ratioActuel === $apercu['couverture_ratio'] && $livre['couverture_couleur'] === $apercu['couverture_couleur'];
    if (!$apercu['rognee'] || $dejaFaite) {
        $compte['a_jour']++;
        continue;
    }
    if ($essai) {
        echo "{$nom} : à refaire (ratio {$ratioActuel} devient {$apercu['couverture_ratio']}).\n";
        $compte['refaite']++;
        continue;
    }

    $produit = null;
    try {
        $produit = $couvertures->retraiter($id, $ancienne);
        if ($produit === null) {
            echo "{$nom} : original illisible, couverture laissée telle quelle.\n";
            $compte['sans_original']++;
            continue;
        }
        $enregistree = $base->transaction(function () use ($ctx, $base, $id, $ancienne, $produit): bool {
            $actuelle = $base->valeur('SELECT couverture FROM lib_livres WHERE id = ? FOR UPDATE', [$id]);
            if ($actuelle !== $ancienne) {
                return false;
            }
            $base->executer(
                'UPDATE lib_livres SET couverture = ?, couverture_couleur = ?, couverture_ratio = ?, version = version + 1, modifie_le = ? WHERE id = ?',
                [$produit['couverture'], $produit['couverture_couleur'], number_format($produit['couverture_ratio'], 3, '.', ''), Horloge::maintenant(), $id]
            );
            $ctx->journal()->noter(Journal::SYSTEME, null, 'livre.couverture_refaite', 'livre', $id, ['ancienne' => $ancienne, 'nouvelle' => $produit['couverture']]);
            $ctx->signaler('catalogue');

            return true;
        });
    } catch (Throwable $e) {
        if (isset($produit['couverture'])) {
            $couvertures->supprimerFichiers($produit['couverture']);
        }
        echo "{$nom} : échec ({$e->getMessage()}), couverture laissée telle quelle.\n";
        $compte['echec']++;
        unset($produit);
        continue;
    }

    if (!$enregistree) {
        // La couverture a changé pendant le traitement (envoi depuis la gestion) : on garde la nouvelle.
        $couvertures->supprimerFichiers($produit['couverture']);
        echo "{$nom} : couverture changée entre-temps, laissée telle quelle.\n";
        $compte['echec']++;
        unset($produit);
        continue;
    }
    $couvertures->supprimerFichiers($ancienne);
    echo "{$nom} : refaite (ratio {$ratioActuel} devient {$produit['couverture_ratio']}).\n";
    $compte['refaite']++;
    unset($produit);
}

printf(
    "%s : %d, déjà à jour ou sans marge : %d, sans original : %d, échecs : %d.\n",
    $essai ? 'À refaire' : 'Refaites',
    $compte['refaite'],
    $compte['a_jour'],
    $compte['sans_original'],
    $compte['echec']
);
exit($compte['echec'] > 0 ? 1 : 0);
