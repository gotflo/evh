<?php
declare(strict_types=1);

namespace Evh\Librairie\Compta;

use Evh\Librairie\Caisse\Caisse;
use Evh\Librairie\Commandes\Paiements;
use Evh\Librairie\Socle\Contexte;
use Evh\Librairie\Socle\Horloge;

/**
 * Comptabilité (API 6.8, PLAN 5.7) : résumé d'une période, liste des
 * paiements. Aucune taxe. Les contre-écritures ont le même type que
 * l'écriture annulée et un montant négatif : tous les totaux sont des
 * sommes algébriques.
 */
final class Compta
{
    public const CATEGORIES = ['achat_livres', 'transport', 'impression', 'materiel', 'frais_bancaires', 'autre'];

    public function __construct(private readonly Contexte $ctx)
    {
    }

    /** Réponse de compta/resume (sans le « ok »). @return array<string, mixed> */
    public function resume(string $du, string $au): array
    {
        $base = $this->ctx->base();
        $ventes = $base->ligne(
            "SELECT COALESCE(SUM(v.quantite * l.prix_unitaire_cents), 0) AS brutes,
                    COALESCE(SUM(v.montant_net_cents), 0) AS nettes,
                    COALESCE(SUM(v.cout_cents), 0) AS cout,
                    COALESCE(SUM(v.quantite), 0) AS exemplaires,
                    COUNT(DISTINCT CASE WHEN v.type = 'remise' THEN v.commande_id END) AS commandes
               FROM lib_ventes v JOIN lib_commande_lignes l ON l.id = v.ligne_id
              WHERE v.jour BETWEEN ? AND ?",
            [$du, $au]
        );
        $brutes = (int) $ventes['brutes'];
        $nettes = (int) $ventes['nettes'];
        $cout = (int) $ventes['cout'];

        $parMode = array_fill_keys(Paiements::MODES, 0);
        $encaissements = 0;
        $remboursements = 0;
        foreach ($base->lignes(
            'SELECT type, mode, COALESCE(SUM(montant_cents), 0) AS total FROM lib_paiements WHERE recu_le BETWEEN ? AND ? GROUP BY type, mode',
            [$du, $au]
        ) as $ligne) {
            if ($ligne['type'] === 'encaissement') {
                $encaissements += (int) $ligne['total'];
                if (isset($parMode[$ligne['mode']])) {
                    $parMode[$ligne['mode']] += (int) $ligne['total'];
                }
            } else {
                $remboursements += (int) $ligne['total'];
            }
        }

        $parCategorie = array_fill_keys(self::CATEGORIES, 0);
        $depenses = 0;
        foreach ($base->lignes(
            'SELECT categorie, COALESCE(SUM(montant_cents), 0) AS total FROM lib_depenses WHERE date_depense BETWEEN ? AND ? GROUP BY categorie',
            [$du, $au]
        ) as $ligne) {
            $depenses += (int) $ligne['total'];
            $parCategorie[$ligne['categorie']] = ($parCategorie[$ligne['categorie']] ?? 0) + (int) $ligne['total'];
        }

        $soldes = $this->soldes($au);

        return [
            'periode' => ['du' => $du, 'au' => $au],
            'ventes' => [
                'brutes_cents' => $brutes,
                'rabais_cents' => $brutes - $nettes,
                'nettes_cents' => $nettes,
                'cout_cents' => $cout,
                'marge_brute_cents' => $nettes - $cout,
                'nb_commandes' => (int) $ventes['commandes'],
                'nb_exemplaires' => (int) $ventes['exemplaires'],
            ],
            'encaissements' => ['total_cents' => $encaissements, 'par_mode' => $parMode],
            'remboursements_cents' => $remboursements,
            'depenses' => ['total_cents' => $depenses, 'par_categorie' => $parCategorie],
            'resultat_tresorerie_cents' => $encaissements - $remboursements - $depenses,
            'taxes' => [],
            'a_recevoir_cents' => $soldes['a_recevoir'],
            'acomptes_cents' => $soldes['acomptes'],
            'valeur_stock_cents' => $this->valeurStock(),
            'par_livre' => array_map(static fn (array $l) => [
                'livre_id' => (int) $l['livre_id'],
                'titre' => $l['titre'],
                'collection' => $l['collection'],
                'tome' => $l['tome'] === null ? null : (int) $l['tome'],
                'quantite' => (int) $l['quantite'],
                'ventes_cents' => (int) $l['nettes'],
                'marge_brute_cents' => (int) $l['nettes'] - (int) $l['cout'],
            ], $base->lignes(
                'SELECT v.livre_id, COALESCE(lv.titre, MAX(l.titre)) AS titre, lv.collection, lv.tome, SUM(v.quantite) AS quantite,
                        SUM(v.montant_net_cents) AS nettes, SUM(v.cout_cents) AS cout
                   FROM lib_ventes v
                   JOIN lib_commande_lignes l ON l.id = v.ligne_id
                   LEFT JOIN lib_livres lv ON lv.id = v.livre_id
                  WHERE v.jour BETWEEN ? AND ?
                  GROUP BY v.livre_id, lv.titre, lv.collection, lv.tome
                  ORDER BY nettes DESC, titre
                  LIMIT 500',
                [$du, $au]
            )),
            'clotures' => $this->ctx->service(Caisse::class)->sessions(500, 0, $du, $au)['sessions'],
        ];
    }

    /**
     * À recevoir et acomptes à une date (PLAN 5.7) : ventes remises (journal
     * des ventes, retours déduits) moins net payé, commande par commande.
     *
     * Les commandes annulées restent dans le calcul : rien n'y est remis (à
     * recevoir nul), mais un net payé encore positif, par exemple après un
     * retour complet sans remboursement, est de l'argent détenu pour le client
     * et compte dans les acomptes (revue securite-gestion G7).
     *
     * @return array{a_recevoir: int, acomptes: int}
     */
    public function soldes(string $date): array
    {
        $fin = $date . ' 23:59:59';
        $ligne = $this->ctx->base()->ligne(
            "SELECT COALESCE(SUM(GREATEST(0, s.remis - s.net)), 0) AS a_recevoir,
                    COALESCE(SUM(GREATEST(0, s.net - s.remis)), 0) AS acomptes
               FROM (
                 SELECT c.id,
                        COALESCE((SELECT SUM(v.montant_net_cents) FROM lib_ventes v WHERE v.commande_id = c.id AND v.jour <= ?), 0) AS remis,
                        COALESCE((SELECT SUM(CASE WHEN p.type = 'encaissement' THEN p.montant_cents ELSE -p.montant_cents END)
                                    FROM lib_paiements p WHERE p.commande_id = c.id AND p.recu_le <= ?), 0) AS net
                   FROM lib_commandes c
                  WHERE c.cree_le <= ?
               ) s",
            [$date, $date, $fin]
        );

        return ['a_recevoir' => (int) $ligne['a_recevoir'], 'acomptes' => (int) $ligne['acomptes']];
    }

    /** Valeur du stock aujourd'hui : exemplaires physiques au coût moyen pondéré. */
    public function valeurStock(): int
    {
        return (int) $this->ctx->base()->valeur(
            'SELECT COALESCE(SUM(stock_physique * cout_moyen_cents), 0) FROM lib_livres WHERE suivi_stock = 1 AND stock_physique > 0'
        );
    }

    /**
     * Liste des paiements (compta/paiements) et totaux de tout le filtre.
     *
     * @param array{du: string, au: string, mode: ?string, type: ?string} $filtres
     * @return array{paiements: list<array<string, mixed>>, total: int, totaux: array{encaissements_cents: int, remboursements_cents: int}}
     */
    public function paiements(array $filtres, int $limite, int $decalage): array
    {
        $conditions = ['p.recu_le BETWEEN ? AND ?'];
        $params = [$filtres['du'], $filtres['au']];
        if ($filtres['mode'] !== null) {
            $conditions[] = 'p.mode = ?';
            $params[] = $filtres['mode'];
        }
        if ($filtres['type'] !== null) {
            $conditions[] = 'p.type = ?';
            $params[] = $filtres['type'];
        }
        $where = ' WHERE ' . implode(' AND ', $conditions);
        $base = $this->ctx->base();
        $totaux = $base->ligne(
            "SELECT COUNT(*) AS n,
                    COALESCE(SUM(CASE WHEN p.type = 'encaissement' THEN p.montant_cents ELSE 0 END), 0) AS enc,
                    COALESCE(SUM(CASE WHEN p.type = 'remboursement' THEN p.montant_cents ELSE 0 END), 0) AS remb
               FROM lib_paiements p" . $where,
            $params
        );
        $lignes = $base->lignes(
            'SELECT p.*, c.reference AS commande_reference, c.client_id, c.client_prenom, c.client_nom, c.client_courriel, u.nom AS utilisateur_nom,
                    (SELECT a.id FROM lib_paiements a WHERE a.annulation_de = p.id) AS annule_par
               FROM lib_paiements p
               JOIN lib_commandes c ON c.id = p.commande_id
               LEFT JOIN lib_utilisateurs u ON u.id = p.utilisateur_id' . $where . '
              ORDER BY p.recu_le DESC, p.id DESC
              LIMIT ' . $limite . ' OFFSET ' . $decalage,
            $params
        );

        return [
            'paiements' => array_map(static fn (array $p) => [
                'id' => (int) $p['id'],
                'recu_le' => $p['recu_le'],
                'type' => $p['type'],
                'mode' => $p['mode'],
                'montant_cents' => (int) $p['montant_cents'],
                'reference' => $p['reference'],
                'note' => $p['note'],
                'motif' => $p['motif'],
                'commande' => ['id' => (int) $p['commande_id'], 'reference' => $p['commande_reference']],
                'client' => self::client($p),
                'utilisateur' => $p['utilisateur_nom'],
                'annule' => $p['annule_par'] !== null,
                'annulation_de' => $p['annulation_de'] === null ? null : (int) $p['annulation_de'],
                'caisse_session_id' => $p['caisse_session_id'] === null ? null : (int) $p['caisse_session_id'],
            ], $lignes),
            'total' => (int) $totaux['n'],
            'totaux' => ['encaissements_cents' => (int) $totaux['enc'], 'remboursements_cents' => (int) $totaux['remb']],
        ];
    }

    /**
     * Client d'une commande pour les listes : {id, nom}, ou null pour une vente
     * au comptoir sans client (précision API 8).
     *
     * @param array<string, mixed> $c colonnes client_id, client_prenom, client_nom, client_courriel
     * @return array{id: ?int, nom: string}|null
     */
    public static function client(array $c): ?array
    {
        $nom = trim(trim((string) ($c['client_prenom'] ?? '')) . ' ' . trim((string) ($c['client_nom'] ?? '')));
        $id = $c['client_id'] === null ? null : (int) $c['client_id'];
        if ($nom === '') {
            $nom = (string) ($c['client_courriel'] ?? '');
        }
        if ($nom === '') {
            return $id === null ? null : ['id' => $id, 'nom' => 'Client anonymisé'];
        }

        return ['id' => $id, 'nom' => $nom];
    }
}
