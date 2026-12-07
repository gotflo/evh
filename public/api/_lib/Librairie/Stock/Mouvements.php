<?php
declare(strict_types=1);

namespace Evh\Librairie\Stock;

use Evh\Librairie\Socle\Contexte;
use Evh\Librairie\Socle\Horloge;

/**
 * Mouvements de stock (lib_mouvements_stock) : écriture et objet
 * « Mouvement » de l'API (6.4). Types et signe (PLAN 5.5) : reception (+),
 * vente (-), retour_client (+), retour_fournisseur (-), ajustement (+ ou -),
 * perte (-), don (-), inventaire (+ ou -).
 */
final class Mouvements
{
    public const TYPES = ['reception', 'vente', 'retour_client', 'retour_fournisseur', 'ajustement', 'perte', 'don', 'inventaire'];

    private const SELECT = 'SELECT m.*, c.reference AS commande_reference, u.nom AS utilisateur_nom, l.titre AS livre_titre
        FROM lib_mouvements_stock m
        LEFT JOIN lib_commandes c ON c.id = m.commande_id
        LEFT JOIN lib_utilisateurs u ON u.id = m.utilisateur_id
        JOIN lib_livres l ON l.id = m.livre_id';

    public function __construct(private readonly Contexte $ctx)
    {
    }

    /** Écrit un mouvement (dans la transaction en cours). */
    public function noter(int $livreId, string $type, int $quantite, int $stockApres, ?int $coutUnitaire, ?int $utilisateurId, ?string $note = null, ?int $commandeId = null): int
    {
        return $this->ctx->base()->inserer('lib_mouvements_stock', [
            'livre_id' => $livreId,
            'type' => $type,
            'quantite' => $quantite,
            'stock_apres' => $stockApres,
            'cout_unitaire_cents' => $coutUnitaire,
            'commande_id' => $commandeId,
            'note' => $note,
            'utilisateur_id' => $utilisateurId,
            'cree_le' => Horloge::maintenant(),
        ]);
    }

    /** Derniers mouvements d'un livre. @return list<array<string, mixed>> */
    public function derniers(int $livreId, int $nombre, bool $couts): array
    {
        $lignes = $this->ctx->base()->lignes(self::SELECT . ' WHERE m.livre_id = ? ORDER BY m.id DESC LIMIT ' . max(1, min(100, $nombre)), [$livreId]);

        return array_map(fn (array $m) => self::objet($m, $couts), $lignes);
    }

    /**
     * Liste filtrée et paginée.
     *
     * @param array{livre_id?: ?int, type?: ?string, du?: ?string, au?: ?string} $filtres
     * @return array{lignes: list<array<string, mixed>>, total: int}
     */
    public function liste(array $filtres, int $limite, int $decalage, bool $couts): array
    {
        $conditions = [];
        $params = [];
        if (!empty($filtres['livre_id'])) {
            $conditions[] = 'm.livre_id = ?';
            $params[] = (int) $filtres['livre_id'];
        }
        if (!empty($filtres['type'])) {
            $conditions[] = 'm.type = ?';
            $params[] = $filtres['type'];
        }
        if (!empty($filtres['du'])) {
            $conditions[] = 'm.cree_le >= ?';
            $params[] = $filtres['du'] . ' 00:00:00';
        }
        if (!empty($filtres['au'])) {
            $conditions[] = 'm.cree_le <= ?';
            $params[] = $filtres['au'] . ' 23:59:59';
        }
        $where = $conditions === [] ? '' : ' WHERE ' . implode(' AND ', $conditions);
        $base = $this->ctx->base();
        $total = (int) $base->valeur('SELECT COUNT(*) FROM lib_mouvements_stock m' . $where, $params);
        $lignes = $base->lignes(self::SELECT . $where . ' ORDER BY m.id DESC LIMIT ' . $limite . ' OFFSET ' . $decalage, $params);

        return ['lignes' => array_map(fn (array $m) => self::objet($m, $couts), $lignes), 'total' => $total];
    }

    /** Objet Mouvement (API 6.4). @return array<string, mixed> */
    public static function objet(array $m, bool $couts): array
    {
        return [
            'id' => (int) $m['id'],
            'date' => Horloge::iso($m['cree_le']),
            'type' => $m['type'],
            'quantite' => (int) $m['quantite'],
            'stock_apres' => (int) $m['stock_apres'],
            'cout_unitaire_cents' => $couts && $m['cout_unitaire_cents'] !== null ? (int) $m['cout_unitaire_cents'] : null,
            'note' => $m['note'],
            'commande' => $m['commande_id'] === null ? null : ['id' => (int) $m['commande_id'], 'reference' => $m['commande_reference']],
            'reception_id' => $m['reception_id'] === null ? null : (int) $m['reception_id'],
            'utilisateur' => $m['utilisateur_nom'],
            'livre' => ['id' => (int) $m['livre_id'], 'titre' => $m['livre_titre']],
        ];
    }
}
