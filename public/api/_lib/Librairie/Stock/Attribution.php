<?php
declare(strict_types=1);

namespace Evh\Librairie\Stock;

use Evh\Librairie\Catalogue\Catalogue;
use Evh\Librairie\Commandes\Commandes;
use Evh\Librairie\Socle\Contexte;
use Evh\Librairie\Socle\Journal;

/**
 * Attribution du stock (PLAN 5.5), un seul service pour toute la librairie.
 *
 * servir() : après toute hausse du disponible d'un livre (réception,
 * annulation, retour, ajustement ou inventaire positif), sert les lignes en
 * attente par ordre d'arrivée, dans la transaction en cours. Une commande
 * dont plus rien n'attend repasse à « reçue » (à préparer). S'il reste du
 * disponible et que le livre se récupère tout de suite, la liste d'attente
 * est prévenue (courriels en file, envoyés par lots).
 *
 * liberer() : baisse du stock physique sous le réservé (avec désallocation) :
 * les réservations des commandes les plus récentes sont retirées.
 *
 * Toutes les méthodes s'appellent dans une transaction.
 */
final class Attribution
{
    public function __construct(private readonly Contexte $ctx)
    {
    }

    /**
     * @return array{completees: list<string>, pretes: list<string>, servies: list<string>, alertes_en_file: int}
     *   completees : commandes dont plus rien n'attend ; pretes : celles d'entre
     *   elles marquées prêtes toutes seules ; servies : toutes celles qui ont reçu du stock
     */
    public function servir(int $livreId, ?int $utilisateurId = null): array
    {
        $base = $this->ctx->base();
        $resultat = ['completees' => [], 'pretes' => [], 'servies' => [], 'alertes_en_file' => 0];
        $livre = $base->ligne('SELECT * FROM lib_livres WHERE id = ? FOR UPDATE', [$livreId]);
        if ($livre === null || (int) $livre['suivi_stock'] === 0) {
            return $resultat;
        }

        $dispo = Catalogue::disponible($livre);
        if ($dispo > 0) {
            $lignes = $base->lignes(
                "SELECT cl.id, cl.commande_id, cl.quantite, cl.quantite_allouee, cl.quantite_remise, cl.quantite_annulee
                   FROM lib_commande_lignes cl
                   JOIN lib_commandes c ON c.id = cl.commande_id
                  WHERE cl.livre_id = ? AND cl.sans_stock = 0 AND c.statut <> 'annulee'
                    AND cl.quantite > cl.quantite_allouee + cl.quantite_remise + cl.quantite_annulee
                  ORDER BY c.cree_le, c.id, cl.id
                  FOR UPDATE",
                [$livreId]
            );
            $servies = [];
            $total = 0;
            foreach ($lignes as $ligne) {
                if ($dispo <= 0) {
                    break;
                }
                $donne = min(Commandes::enAttente($ligne), $dispo);
                if ($donne <= 0) {
                    continue;
                }
                $base->executer('UPDATE lib_commande_lignes SET quantite_allouee = quantite_allouee + ? WHERE id = ?', [$donne, (int) $ligne['id']]);
                $dispo -= $donne;
                $total += $donne;
                $servies[(int) $ligne['commande_id']] = ($servies[(int) $ligne['commande_id']] ?? 0) + $donne;
            }

            if ($total > 0) {
                $base->executer('UPDATE lib_livres SET stock_reserve = stock_reserve + ? WHERE id = ?', [$total, $livreId]);
                $commandes = $this->ctx->commandes();
                foreach ($servies as $commandeId => $quantite) {
                    // Une nouvelle quantité allouée est à préparer : « prête » retombe.
                    $base->executer('UPDATE lib_commandes SET marquee_prete = 0, partie_prete = 0 WHERE id = ?', [$commandeId]);
                    $commande = $commandes->recalculer($commandeId);
                    $resultat['servies'][] = $commande['reference'];
                    $this->ctx->journal()->noter(
                        $utilisateurId !== null ? Journal::EQUIPE : Journal::SYSTEME,
                        $utilisateurId,
                        'commande.attribution',
                        'commande',
                        $commandeId,
                        ['livre_id' => $livreId, 'quantite' => $quantite]
                    );
                    if ($commande['statut'] === Commandes::RECUE) {
                        $resultat['completees'][] = $commande['reference'];
                        if ($commandes->marquerPreteAuto($commandeId)) {
                            $resultat['pretes'][] = $commande['reference'];
                        }
                    }
                }
                $this->ctx->signaler('commandes', 'stock');
            }
        }

        $livre = $base->ligne(Catalogue::SELECT . ' WHERE l.id = ?', [$livreId]);
        if ($livre !== null && $livre['statut'] === 'publie' && in_array(Catalogue::disponibilite($livre), Catalogue::IMMEDIATES, true)) {
            $resultat['alertes_en_file'] = $this->ctx->alertes()->notifierLivre($livreId);
        }

        return $resultat;
    }

    /**
     * Retire des réservations pour que le réservé ne dépasse pas $physiqueApres :
     * commandes les plus récentes d'abord ; elles repassent en attente.
     *
     * @return list<string> références des commandes touchées
     */
    public function liberer(int $livreId, int $physiqueApres, ?int $utilisateurId = null): array
    {
        $base = $this->ctx->base();
        $livre = $base->ligne('SELECT * FROM lib_livres WHERE id = ? FOR UPDATE', [$livreId]);
        if ($livre === null) {
            return [];
        }
        $aRetirer = (int) $livre['stock_reserve'] - max(0, $physiqueApres);
        if ($aRetirer <= 0) {
            return [];
        }

        $lignes = $base->lignes(
            "SELECT cl.id, cl.commande_id, cl.quantite_allouee
               FROM lib_commande_lignes cl
               JOIN lib_commandes c ON c.id = cl.commande_id
              WHERE cl.livre_id = ? AND cl.sans_stock = 0 AND cl.quantite_allouee > 0 AND c.statut <> 'annulee'
              ORDER BY c.cree_le DESC, c.id DESC, cl.id DESC
              FOR UPDATE",
            [$livreId]
        );
        $touchees = [];
        $retire = 0;
        foreach ($lignes as $ligne) {
            if ($aRetirer <= 0) {
                break;
            }
            $part = min((int) $ligne['quantite_allouee'], $aRetirer);
            $base->executer('UPDATE lib_commande_lignes SET quantite_allouee = quantite_allouee - ? WHERE id = ?', [$part, (int) $ligne['id']]);
            $aRetirer -= $part;
            $retire += $part;
            $touchees[(int) $ligne['commande_id']] = ($touchees[(int) $ligne['commande_id']] ?? 0) + $part;
        }
        $base->executer('UPDATE lib_livres SET stock_reserve = GREATEST(0, stock_reserve - ?) WHERE id = ?', [$retire, $livreId]);

        $references = [];
        $commandes = $this->ctx->commandes();
        foreach ($touchees as $commandeId => $quantite) {
            $base->executer('UPDATE lib_commandes SET marquee_prete = 0, partie_prete = 0 WHERE id = ?', [$commandeId]);
            $references[] = $commandes->recalculer($commandeId)['reference'];
            $this->ctx->journal()->noter(Journal::EQUIPE, $utilisateurId, 'commande.desallocation', 'commande', $commandeId, [
                'livre_id' => $livreId, 'quantite' => $quantite,
            ]);
        }
        if ($touchees !== []) {
            $this->ctx->signaler('commandes', 'stock');
        }

        return $references;
    }

    /**
     * Recalcule stock_reserve à partir des lignes (un livre ou tous).
     *
     * @return list<array{livre_id: int, avant: int, apres: int}> corrections faites
     */
    public function recalculerReserve(?int $livreId = null): array
    {
        $base = $this->ctx->base();
        $parametres = $livreId === null ? [] : [$livreId];
        $livres = $base->lignes(
            "SELECT l.id, l.stock_reserve, l.suivi_stock,
                    COALESCE((SELECT SUM(cl.quantite_allouee) FROM lib_commande_lignes cl
                                JOIN lib_commandes c ON c.id = cl.commande_id
                               WHERE cl.livre_id = l.id AND cl.sans_stock = 0 AND c.statut <> 'annulee'), 0) AS calcule
               FROM lib_livres l" . ($livreId === null ? '' : ' WHERE l.id = ?') . ' FOR UPDATE',
            $parametres
        );
        $corrections = [];
        foreach ($livres as $livre) {
            $attendu = (int) $livre['suivi_stock'] === 1 ? (int) $livre['calcule'] : 0;
            if ($attendu !== (int) $livre['stock_reserve']) {
                $base->executer('UPDATE lib_livres SET stock_reserve = ? WHERE id = ?', [$attendu, (int) $livre['id']]);
                $corrections[] = ['livre_id' => (int) $livre['id'], 'avant' => (int) $livre['stock_reserve'], 'apres' => $attendu];
            }
        }
        if ($corrections !== []) {
            $this->ctx->signaler('stock');
        }

        return $corrections;
    }
}
