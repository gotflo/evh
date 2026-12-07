<?php
declare(strict_types=1);

// Tâches régulières de la librairie, à lancer chaque heure par Cron
// (avec le même PHP que le site) :
//   php /home/<compte>/domains/<domaine>/public_html/api/_lib/cli/librairie-taches.php
//
//  1. Rappel de retrait : commandes prêtes depuis plus de la moitié du délai
//     de retrait (réglage delai_retrait_jours), un seul rappel par commande.
//  2. Livres attendus devenus disponibles (date de sortie passée, stock
//     rentré) : les personnes inscrites sont prévenues.
//  3. File de courriels : envois en retard, nouveaux essais, alertes par lots.
//  4. Purges : codes, sessions, jetons et appareils expirés, fichiers de
//     limitation de plus de 2 jours, puis durées de conservation (API.md
//     section 8, 2026-12-05) : demandes d'alerte non confirmées après 7 jours,
//     contenu des courriels envoyés ou abandonnés vidé après 90 jours,
//     alertes envoyées ou retirées supprimées après 12 mois, empreinte d'IP
//     des commandes et du journal effacée après 12 mois, tentatives et clés
//     d'idempotence après 30 jours.

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

$config = require dirname(__DIR__) . '/bootstrap.php';

use Evh\Librairie\Commandes\Commandes;
use Evh\Librairie\Socle\Base;
use Evh\Librairie\Socle\Contexte;
use Evh\Librairie\Socle\Horloge;

$ctx = new Contexte($config);
$base = $ctx->base();
$maintenant = Horloge::maintenant();

/* ------------------------------------------------------------------ 1. rappels de retrait */

$heures = intdiv(max(1, (int) $ctx->reglages()->valeur('delai_retrait_jours')) * 24, 2);
$aRappeler = $base->colonne(
    'SELECT id FROM lib_commandes
      WHERE statut = ? AND rappel_retrait_le IS NULL AND client_courriel IS NOT NULL AND prete_le <= ?
      ORDER BY id',
    [Commandes::PRETE, Horloge::decale('-' . $heures . ' hours')]
);
$rappels = 0;
foreach ($aRappeler as $id) {
    $fileId = $base->transaction(function () use ($base, $ctx, $id, $maintenant): ?int {
        // Condition sur rappel_retrait_le : deux Cron simultanés n'envoient qu'un rappel.
        $pris = $base->executer('UPDATE lib_commandes SET rappel_retrait_le = ? WHERE id = ? AND rappel_retrait_le IS NULL', [$maintenant, (int) $id]);
        if ($pris !== 1) {
            return null;
        }
        $courriel = (string) $base->valeur('SELECT client_courriel FROM lib_commandes WHERE id = ?', [(int) $id]);

        return $ctx->courriels()->mettreEnFile('rappel_retrait', $courriel, ['commande_id' => (int) $id], [], false);
    });
    if ($fileId !== null) {
        $ctx->courriels()->envoyerDeLaFile($fileId);
        $rappels++;
    }
}
if ($rappels > 0) {
    $ctx->signaler('commandes');
}

/* ------------------------------------------------------------------ 2. livres attendus */

$alertes = $ctx->alertes()->verifierLivresAttendus();

/* ------------------------------------------------------------------ 3. file de courriels */

$file = $ctx->courriels()->traiterFile();

/* ------------------------------------------------------------------ 4. purges */

$purges = [
    'codes' => $base->executer('DELETE FROM lib_codes WHERE expire_le < ?', [$maintenant]),
    'sessions' => $base->executer(
        'DELETE FROM lib_sessions WHERE expire_le < ? OR (expire_absolu_le IS NOT NULL AND expire_absolu_le < ?)',
        [$maintenant, $maintenant]
    ),
    'jetons' => $base->executer('DELETE FROM lib_jetons WHERE expire_le < ?', [$maintenant])
        + $base->executer('DELETE FROM lib_commande_jetons WHERE expire_le < ?', [$maintenant]),
    'appareils' => $base->executer('DELETE FROM lib_appareils WHERE expire_le < ? OR revoque_le IS NOT NULL', [$maintenant]),
    'tentatives' => $base->executer('DELETE FROM lib_tentatives WHERE cree_le < ?', [Horloge::decale('-30 days')]),
    'idempotence' => $base->executer('DELETE FROM lib_idempotence WHERE cree_le < ?', [Horloge::decale('-30 days')]),
    'confirmations' => $base->executer('DELETE FROM lib_alerte_confirmations WHERE cree_le < ?', [Horloge::decale('-7 days')]),
    // Courriels partis ou abandonnés : la ligne reste (type, dates, statut), sans adresse ni paramètres.
    'courriels' => $base->executer(
        "UPDATE lib_courriels SET destinataire = '', parametres = NULL, derniere_erreur = NULL
          WHERE statut IN ('envoye', 'abandonne') AND COALESCE(envoye_le, cree_le) < ?
            AND (destinataire <> '' OR parametres IS NOT NULL OR derniere_erreur IS NOT NULL)",
        [Horloge::decale('-90 days')]
    ),
    'ip' => $base->executer('UPDATE lib_commandes SET ip_hmac = NULL WHERE ip_hmac IS NOT NULL AND cree_le < ?', [Horloge::decale('-12 months')])
        + $base->executer('UPDATE lib_journal SET ip_hmac = NULL WHERE ip_hmac IS NOT NULL AND cree_le < ?', [Horloge::decale('-12 months')]),
];

// Alertes envoyées ou retirées depuis 12 mois : supprimées. Leurs courriels
// (déjà vidés après 90 jours) perdent d'abord le lien vers elles (clé RESTRICT).
$purges['alertes'] = (int) $base->transaction(function () use ($base): int {
    $ids = array_map('intval', $base->colonne(
        'SELECT id FROM lib_alertes
          WHERE (notifiee_le IS NOT NULL OR retiree_le IS NOT NULL) AND COALESCE(retiree_le, notifiee_le) < ?
          ORDER BY id LIMIT 1000 FOR UPDATE',
        [Horloge::decale('-12 months')]
    ));
    if ($ids === []) {
        return 0;
    }
    $marques = Base::marques(count($ids));
    $base->executer("UPDATE lib_courriels SET alerte_id = NULL WHERE alerte_id IN ({$marques})", $ids);

    return $base->executer("DELETE FROM lib_alertes WHERE id IN ({$marques})", $ids);
});

$fichiers = 0;
$limite = time() - 2 * 86400;
foreach (glob($config->privatePath('cache/ratelimit') . '/*.json') ?: [] as $chemin) {
    if (is_file($chemin) && filemtime($chemin) < $limite && @unlink($chemin)) {
        $fichiers++;
    }
}

printf(
    "%s : %d rappel(s) de retrait, %d alerte(s) mise(s) en file, %d courriel(s) envoyé(s), %d échec(s).\n",
    $maintenant,
    $rappels,
    $alertes,
    $file['envoyes'],
    $file['echecs']
);
printf(
    "Purges : %d code(s), %d session(s), %d jeton(s), %d appareil(s), %d tentative(s), %d clé(s) d'idempotence, %d fichier(s) de limitation.\n",
    $purges['codes'],
    $purges['sessions'],
    $purges['jetons'],
    $purges['appareils'],
    $purges['tentatives'],
    $purges['idempotence'],
    $fichiers
);
printf(
    "Conservation : %d demande(s) d'alerte non confirmée(s), %d courriel(s) vidé(s), %d alerte(s) supprimée(s), %d empreinte(s) d'IP effacée(s).\n",
    $purges['confirmations'],
    $purges['courriels'],
    $purges['alertes'],
    $purges['ip']
);
