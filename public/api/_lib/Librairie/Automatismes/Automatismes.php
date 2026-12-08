<?php
declare(strict_types=1);

namespace Evh\Librairie\Automatismes;

use Evh\Librairie\Catalogue\Catalogue;
use Evh\Librairie\Commandes\Commandes;
use Evh\Librairie\Compta\Compta;
use Evh\Librairie\Socle\Contexte;
use Evh\Librairie\Socle\Horloge;
use Evh\Librairie\Socle\Journal;

/**
 * Ce que la librairie fait toute seule, lancé par la tâche automatique
 * (librairie-taches.php), chaque réglage pouvant être coupé dans Réglages :
 *
 *  - commandes oubliées : prête depuis le délai de retrait, rien de payé ni
 *    remis, client joignable par courriel : dernier avis, puis annulation
 *    une semaine plus tard si personne ne s'est manifesté ;
 *  - résumé du matin (vers 7 h) aux membres avertis, seulement s'il y a
 *    quelque chose à faire ;
 *  - bilan du mois passé (à partir du 1er, 7 h) aux comptables.
 */
final class Automatismes
{
    public const JOURS_AVANT_ANNULATION = 7;
    public const HEURE_DU_MATIN = 7;

    public function __construct(private readonly Contexte $ctx)
    {
    }

    // ---------------------------------------------------------------- commandes oubliées

    /** Dernier avis aux clients qui n'ont pas récupéré leur commande. @return int avis envoyés */
    public function derniersAvis(): int
    {
        $reglages = $this->ctx->reglages();
        if (!$reglages->automatisme('annulation_oubli')) {
            return 0;
        }
        $base = $this->ctx->base();
        $delai = max(1, (int) $reglages->valeur('delai_retrait_jours'));
        $ids = $base->colonne(
            "SELECT c.id FROM lib_commandes c
              WHERE c.statut = ? AND c.client_courriel IS NOT NULL AND c.paye_cents = 0 AND c.prete_le <= ?
                AND (c.rappel_retrait_le IS NULL OR c.rappel_retrait_le <= ?)
                AND NOT EXISTS (SELECT 1 FROM lib_commande_lignes l WHERE l.commande_id = c.id AND l.quantite_remise > 0)
                AND NOT EXISTS (SELECT 1 FROM lib_courriels co WHERE co.commande_id = c.id AND co.type = 'dernier_avis')
                AND NOT EXISTS (SELECT 1 FROM lib_messages m WHERE m.commande_id = c.id AND m.cree_le >= ?)
              ORDER BY c.id LIMIT 50",
            // Jamais le même jour que le rappel habituel : deux jours d'écart au moins.
            [Commandes::PRETE, Horloge::decale('-' . $delai . ' days'), Horloge::decale('-2 days'), Horloge::decale('-' . self::JOURS_AVANT_ANNULATION . ' days')]
        );
        $envoyes = 0;
        foreach ($ids as $id) {
            $id = (int) $id;
            $fileId = $base->transaction(function () use ($base, $id): ?int {
                $commande = $this->ctx->commandes()->charger($id, true);
                if ($commande === null || $commande['statut'] !== Commandes::PRETE
                    || $base->valeur("SELECT id FROM lib_courriels WHERE commande_id = ? AND type = 'dernier_avis' LIMIT 1", [$id]) !== null) {
                    return null;
                }
                $limite = substr(Horloge::decale('+' . self::JOURS_AVANT_ANNULATION . ' days'), 0, 10);
                $this->ctx->journal()->noter(Journal::SYSTEME, null, 'commande.dernier_avis', 'commande', $id, ['limite' => $limite]);

                return $this->ctx->courriels()->mettreEnFile('dernier_avis', (string) $commande['client_courriel'], ['commande_id' => $id], ['limite' => $limite], false);
            });
            if ($fileId !== null) {
                $this->ctx->courriels()->envoyerDeLaFile($fileId);
                $envoyes++;
            }
        }
        if ($envoyes > 0) {
            $this->ctx->signaler('commandes');
        }

        return $envoyes;
    }

    /**
     * Annule les commandes dont le dernier avis est resté sans réponse une
     * semaine : toujours prêtes, rien de payé ni remis, aucun message depuis.
     *
     * @return list<string> références annulées
     */
    public function annulerOubliees(): array
    {
        if (!$this->ctx->reglages()->automatisme('annulation_oubli')) {
            return [];
        }
        $base = $this->ctx->base();
        $lignes = $base->lignes(
            "SELECT c.id, c.reference, MIN(co.cree_le) AS avis_le
               FROM lib_commandes c
               JOIN lib_courriels co ON co.commande_id = c.id AND co.type = 'dernier_avis' AND co.statut = 'envoye'
              WHERE c.statut = ? AND c.paye_cents = 0
              GROUP BY c.id, c.reference
             HAVING MIN(co.cree_le) <= ?
              ORDER BY c.id LIMIT 50",
            [Commandes::PRETE, Horloge::decale('-' . self::JOURS_AVANT_ANNULATION . ' days')]
        );
        $annulees = [];
        foreach ($lignes as $ligne) {
            $id = (int) $ligne['id'];
            $remis = (int) $base->valeur('SELECT COALESCE(SUM(quantite_remise), 0) FROM lib_commande_lignes WHERE commande_id = ?', [$id]);
            $nouvelles = (int) $base->valeur('SELECT COUNT(*) FROM lib_messages WHERE commande_id = ? AND cree_le >= ?', [$id, $ligne['avis_le']]);
            if ($remis > 0 || $nouvelles > 0) {
                continue;
            }
            try {
                $this->ctx->annulation()->annuler($id, [
                    'acteur' => Journal::SYSTEME,
                    'utilisateur_id' => null,
                    'motif' => 'Commande non récupérée après le dernier avis (annulation automatique)',
                    'notifier' => true,
                ]);
                $annulees[] = (string) $ligne['reference'];
            } catch (\Throwable $e) {
                $this->ctx->logger()->error('Librairie : annulation automatique impossible', ['commande_id' => $id, 'erreur' => $e->getMessage()]);
            }
        }

        return $annulees;
    }

    // ---------------------------------------------------------------- résumé du matin

    /**
     * Résumé du matin, une fois par jour à partir de 7 h, s'il y a quelque
     * chose à faire. $forcer : tout de suite, même déjà envoyé (essais).
     *
     * @return int courriels envoyés
     */
    public function resumeDuMatin(bool $forcer = false): int
    {
        $reglages = $this->ctx->reglages();
        if (!$forcer && (!$reglages->automatisme('resume_matin') || (int) date('G') < self::HEURE_DU_MATIN)) {
            return 0;
        }
        $jour = Horloge::aujourdhui();
        $dernier = $reglages->etat('resume_matin');
        if (!$forcer && ($dernier === $jour || !$reglages->poserEtat('resume_matin', $jour, $dernier))) {
            return 0;
        }
        $destinataires = $reglages->destinatairesEquipe();
        if ($destinataires === [] || $this->donneesResume()['a_faire'] === 0) {
            return 0;
        }

        return $this->mettreEnFileEtEnvoyer('equipe_resume', $destinataires, ['jour' => $jour]);
    }

    /**
     * Tout ce que montre le résumé du matin.
     *
     * @return array<string, mixed>
     */
    public function donneesResume(): array
    {
        $base = $this->ctx->base();
        $reglages = $this->ctx->reglages();
        $delai = max(1, (int) $reglages->valeur('delai_retrait_jours'));
        $hier = Horloge::decale('-24 hours');
        $nom = static fn (array $c): string => trim(($c['client_prenom'] ?? '') . ' ' . ($c['client_nom'] ?? '')) ?: 'Client sans nom';

        $messages = array_map(static fn (array $m) => [
            'commande_id' => (int) $m['commande_id'],
            'reference' => (string) $m['reference'],
            'nom' => $nom($m),
            'depuis' => (string) $m['cree_le'],
            'extrait' => mb_strimwidth(preg_replace('/\s+/', ' ', (string) $m['texte']) ?? '', 0, 90, ' (...)'),
        ], $base->lignes(
            "SELECT m.commande_id, m.texte, m.cree_le, c.reference, c.client_prenom, c.client_nom
               FROM lib_messages m JOIN lib_commandes c ON c.id = m.commande_id
              WHERE m.auteur = 'client' AND m.cree_le >= ?
                AND m.id = (SELECT MAX(m2.id) FROM lib_messages m2 WHERE m2.commande_id = m.commande_id)
              ORDER BY m.cree_le LIMIT 20",
            [Horloge::decale('-60 days')]
        ));

        $aPreparer = array_map(static fn (array $c) => [
            'commande_id' => (int) $c['id'], 'reference' => (string) $c['reference'], 'nom' => $nom($c), 'depuis' => (string) $c['cree_le'],
        ], $base->lignes(
            'SELECT id, reference, client_prenom, client_nom, cree_le FROM lib_commandes WHERE statut = ? ORDER BY cree_le LIMIT 20',
            [Commandes::RECUE]
        ));

        $virements = [];
        foreach ($base->lignes(
            "SELECT * FROM lib_commandes
              WHERE paiement_prevu = 'interac' AND statut <> 'annulee' AND statut_paiement <> 'payee' AND cree_le <= ?
              ORDER BY cree_le LIMIT 20",
            [Horloge::decale('-2 days')]
        ) as $c) {
            $reste = max(0, Commandes::du($c, $this->ctx->commandes()->lignes((int) $c['id'])) - (int) $c['paye_cents']);
            if ($reste > 0) {
                $virements[] = ['commande_id' => (int) $c['id'], 'reference' => (string) $c['reference'], 'nom' => $nom($c), 'depuis' => (string) $c['cree_le'], 'reste_cents' => $reste];
            }
        }

        // Clients à appeler : pas de courriel, ou payé sans être venu, ou
        // annulation automatique coupée.
        $aAppeler = [];
        $sansAnnulation = !$reglages->automatisme('annulation_oubli');
        foreach ($base->lignes(
            'SELECT c.*, (SELECT COALESCE(SUM(l.quantite_remise), 0) FROM lib_commande_lignes l WHERE l.commande_id = c.id) AS remis
               FROM lib_commandes c WHERE c.statut = ? AND c.prete_le <= ? ORDER BY c.prete_le LIMIT 30',
            [Commandes::PRETE, Horloge::decale('-' . intdiv($delai * 24, 2) . ' hours')]
        ) as $c) {
            $enRetard = $c['prete_le'] <= Horloge::decale('-' . $delai . ' days');
            $raison = null;
            if ($c['client_courriel'] === null) {
                $raison = 'prête depuis le ' . self::jour((string) $c['prete_le']) . ', pas de courriel pour le prévenir';
            } elseif ($enRetard && ((int) $c['paye_cents'] > 0 || (int) $c['remis'] > 0)) {
                $raison = ((int) $c['paye_cents'] > 0 ? 'payée' : 'en partie remise') . ', prête depuis le ' . self::jour((string) $c['prete_le']) . ' et pas encore récupérée';
            } elseif ($enRetard && $sansAnnulation) {
                $raison = 'prête depuis le ' . self::jour((string) $c['prete_le']) . ' et pas encore récupérée';
            }
            if ($raison !== null) {
                $aAppeler[] = [
                    'commande_id' => (int) $c['id'], 'reference' => (string) $c['reference'], 'nom' => $nom($c),
                    'telephone' => $c['client_telephone'] !== null && $c['client_telephone'] !== '' ? (string) $c['client_telephone'] : null,
                    'raison' => $raison,
                ];
            }
        }

        $annulationsPrevues = [];
        foreach ($base->lignes(
            "SELECT c.id, c.reference, c.client_prenom, c.client_nom, co.parametres, co.cree_le AS avis_le
               FROM lib_courriels co JOIN lib_commandes c ON c.id = co.commande_id
              WHERE co.type = 'dernier_avis' AND c.statut = ?
              ORDER BY co.cree_le LIMIT 20",
            [Commandes::PRETE]
        ) as $c) {
            $p = json_decode((string) ($c['parametres'] ?? ''), true);
            $limite = is_array($p) && isset($p['limite']) ? (string) $p['limite'] : substr(Horloge::decale('+' . self::JOURS_AVANT_ANNULATION . ' days', (string) $c['avis_le']), 0, 10);
            $annulationsPrevues[] = ['commande_id' => (int) $c['id'], 'reference' => (string) $c['reference'], 'nom' => $nom($c), 'limite' => $limite];
        }

        $caisse = $base->valeur('SELECT ouverte_le FROM lib_caisse_sessions WHERE fermee_le IS NULL AND ouverte_le < ? ORDER BY id DESC LIMIT 1', [Horloge::aujourdhui() . ' 00:00:00']);

        $livres = array_map(static fn (array $l) => [
            'livre_id' => (int) $l['livre_id'],
            'titre' => Catalogue::titreAvecSerie($l),
            'quantite' => (int) $l['quantite'],
            'commandes' => (int) $l['commandes'],
        ], $base->lignes(
            "SELECT l.livre_id, lv.titre, lv.collection, lv.tome,
                    SUM(l.quantite - l.quantite_allouee - l.quantite_remise - l.quantite_annulee) AS quantite,
                    COUNT(DISTINCT l.commande_id) AS commandes
               FROM lib_commande_lignes l
               JOIN lib_commandes c ON c.id = l.commande_id
               JOIN lib_livres lv ON lv.id = l.livre_id
              WHERE c.statut <> 'annulee' AND l.sans_stock = 0 AND l.quantite > l.quantite_allouee + l.quantite_remise + l.quantite_annulee
              GROUP BY l.livre_id, lv.titre, lv.collection, lv.tome
              ORDER BY quantite DESC, lv.titre LIMIT 10"
        ));

        // Fait tout seul depuis 24 heures.
        $fait = ['pretes' => 0, 'annulees' => [], 'virements' => [], 'avis' => 0, 'rappels' => 0];
        foreach ($base->lignes(
            "SELECT j.action, j.details, c.reference FROM lib_journal j LEFT JOIN lib_commandes c ON c.id = j.entite_id AND j.entite = 'commande'
              WHERE j.acteur = 'systeme' AND j.cree_le >= ? AND j.action IN ('commande.preparer', 'commande.annuler', 'paiement.enregistrer', 'commande.dernier_avis')
              ORDER BY j.id",
            [$hier]
        ) as $j) {
            $d = json_decode((string) ($j['details'] ?? ''), true) ?: [];
            match ($j['action']) {
                'commande.preparer' => $fait['pretes']++,
                'commande.annuler' => $fait['annulees'][] = (string) $j['reference'],
                'paiement.enregistrer' => $fait['virements'][] = ['reference' => (string) $j['reference'], 'montant_cents' => (int) ($d['montant_cents'] ?? 0)],
                'commande.dernier_avis' => $fait['avis']++,
                default => null,
            };
        }
        $fait['rappels'] = (int) $base->valeur("SELECT COUNT(*) FROM lib_courriels WHERE type = 'rappel_retrait' AND cree_le >= ?", [$hier]);

        return [
            'messages' => $messages,
            'a_preparer' => $aPreparer,
            'virements' => $virements,
            'a_appeler' => $aAppeler,
            'annulations_prevues' => $annulationsPrevues,
            'caisse' => is_string($caisse) ? $caisse : null,
            'livres_attendus' => $livres,
            'fait' => $fait,
            'a_faire' => count($messages) + count($aPreparer) + count($virements) + count($aAppeler) + (is_string($caisse) ? 1 : 0),
        ];
    }

    // ---------------------------------------------------------------- bilan du mois

    /**
     * Bilan du mois passé, une fois, à partir du 1er à 7 h. Un mois sans
     * aucune activité n'est pas envoyé. $forcer : tout de suite, pour le mois
     * $mois (« AAAA-MM ») s'il est donné, sinon le mois passé.
     *
     * @return int courriels envoyés
     */
    public function bilanDuMois(bool $forcer = false, ?string $mois = null): int
    {
        $reglages = $this->ctx->reglages();
        if (!$forcer && (!$reglages->automatisme('bilan_mensuel') || (int) date('G') < self::HEURE_DU_MATIN)) {
            return 0;
        }
        if (!$forcer || $mois === null || !preg_match('/^20\d{2}-(0[1-9]|1[0-2])$/', $mois)) {
            $mois = (new \DateTimeImmutable('first day of last month', new \DateTimeZone(Horloge::FUSEAU)))->format('Y-m');
        }
        $dernier = $reglages->etat('bilan_mensuel');
        if (!$forcer && ($dernier === $mois || !$reglages->poserEtat('bilan_mensuel', $mois, $dernier))) {
            return 0;
        }
        [$du, $au] = self::bornesMois($mois);
        $resume = $this->ctx->service(Compta::class)->resume($du, $au);
        $activite = $resume['ventes']['nb_exemplaires'] + $resume['encaissements']['total_cents'] + $resume['remboursements_cents'] + $resume['depenses']['total_cents'];
        $destinataires = $reglages->destinatairesBilan();
        if ($activite === 0 || $destinataires === []) {
            return 0;
        }
        $this->ctx->journal()->noter(Journal::SYSTEME, null, 'bilan.envoyer', null, null, ['mois' => $mois, 'destinataires' => count($destinataires)]);

        return $this->mettreEnFileEtEnvoyer('equipe_bilan', $destinataires, ['mois' => $mois]);
    }

    /** @return array{0: string, 1: string} premier et dernier jour du mois « AAAA-MM » */
    public static function bornesMois(string $mois): array
    {
        $debut = new \DateTimeImmutable($mois . '-01');

        return [$debut->format('Y-m-d'), $debut->modify('last day of this month')->format('Y-m-d')];
    }

    // ---------------------------------------------------------------- outils

    /**
     * @param list<string> $destinataires
     * @param array<string, scalar|null> $parametres
     */
    private function mettreEnFileEtEnvoyer(string $type, array $destinataires, array $parametres): int
    {
        $ids = [];
        foreach ($destinataires as $adresse) {
            $ids[] = $this->ctx->courriels()->mettreEnFile($type, $adresse, [], $parametres, false);
        }
        $envoyes = 0;
        foreach ($ids as $id) {
            if ($this->ctx->courriels()->envoyerDeLaFile($id) === true) {
                $envoyes++;
            }
        }

        return $envoyes;
    }

    private static function jour(string $date): string
    {
        return \Evh\Librairie\Courriels\Gabarits::date($date);
    }
}
