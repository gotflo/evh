<?php
declare(strict_types=1);

namespace Evh\Librairie\Stock;

use Evh\Librairie\Commandes\Commandes;
use Evh\Librairie\Commandes\Paiements;
use Evh\Librairie\Socle\Contexte;
use Evh\Librairie\Socle\ErreurHttp;
use Evh\Librairie\Socle\Horloge;
use Evh\Librairie\Socle\Journal;

/**
 * Remise des livres au client et retour après remise (PLAN 5.4 et 5.7).
 *
 * Remise : sort les quantités allouées du stock (mouvement « vente »), fige
 * le coût moyen pondéré sur la ligne et écrit le journal des ventes
 * (lib_ventes : montant net, rabais réparti au prorata des lignes, le reste
 * sur la plus grande ligne, sans taxe). Retour : écriture négative au journal
 * des ventes, remise en stock facultative (mouvement « retour_client » et
 * attribution aux précommandes), remboursement facultatif.
 *
 * Ordre des verrous, comme partout : livres (id croissant), puis commande,
 * puis session de caisse.
 *
 * Tout ce qui sert à écrire (stock, coût moyen, quantités des lignes, ventes
 * déjà inscrites) est relu sous verrou (FOR UPDATE) ou écrit en relatif :
 * jamais une lecture ordinaire qui pourrait dater d'avant les verrous, quel
 * que soit le niveau d'isolation de la connexion (revue securite-gestion G1).
 */
final class Remises
{
    public function __construct(private readonly Contexte $ctx)
    {
    }

    /**
     * Livres d'une commande, à lire AVANT d'ouvrir la transaction (comme
     * Annulation) : une ligne ne change jamais de livre, et aucune lecture
     * ordinaire ne précède ainsi les verrous dans la transaction.
     *
     * @return list<int>
     */
    public function livresDe(int $commandeId): array
    {
        return array_map('intval', $this->ctx->base()->colonne(
            'SELECT DISTINCT livre_id FROM lib_commande_lignes WHERE commande_id = ? ORDER BY livre_id',
            [$commandeId]
        ));
    }

    /**
     * Verrouille les livres d'une commande (id croissant) puis la commande.
     *
     * @param list<int>|null $livreIds livres lus avant la transaction (livresDe) ; null : lus ici
     * @return array<string, mixed> la commande verrouillée
     */
    public function verrouiller(int $commandeId, ?array $livreIds = null): array
    {
        $this->ctx->catalogue()->livresParIds($livreIds ?? $this->livresDe($commandeId), true);

        return $this->ctx->commandes()->charger($commandeId, true) ?? throw ErreurHttp::introuvable('Cette commande est introuvable.');
    }

    /** Stock et coût moyen d'un livre déjà verrouillé, relus sous verrou (dernier état validé). @return array{stock_physique: int, cout_moyen_cents: int} */
    private function livreVerrouille(int $livreId): array
    {
        $livre = $this->ctx->base()->ligne('SELECT stock_physique, cout_moyen_cents FROM lib_livres WHERE id = ? FOR UPDATE', [$livreId])
            ?? throw new \RuntimeException('Livre introuvable : ' . $livreId);

        return ['stock_physique' => (int) $livre['stock_physique'], 'cout_moyen_cents' => (int) $livre['cout_moyen_cents']];
    }

    /** 409 si la version envoyée n'est plus celle de la commande. */
    public static function verifierVersion(array $commande, ?int $version): void
    {
        if ($version !== null && $version !== (int) $commande['version']) {
            throw ErreurHttp::conflit("Cette commande vient d'être modifiée par quelqu'un d'autre.", 'version', [
                'actuel' => ['version' => (int) $commande['version'], 'statut' => $commande['statut']],
            ]);
        }
    }

    /**
     * Remet tout l'alloué, ou les quantités demandées (route commandes/remettre).
     *
     * @param array<int, int>|null $demandes ligne_id => quantité
     */
    public function remettre(int $commandeId, int $version, ?array $demandes, ?int $utilisateurId): int
    {
        $livreIds = $this->livresDe($commandeId);

        return (int) $this->ctx->base()->transaction(function () use ($commandeId, $livreIds, $version, $demandes, $utilisateurId): int {
            $commande = $this->verrouiller($commandeId, $livreIds);
            self::verifierVersion($commande, $version);

            return $this->remettreVerrouille($commande, $demandes, $utilisateurId);
        });
    }

    /**
     * Remise dans la transaction en cours ; livres et commande déjà verrouillés.
     *
     * @param array<int, int>|null $demandes ligne_id => quantité (null : tout l'alloué)
     * @return int nombre d'exemplaires remis
     */
    public function remettreVerrouille(array $commande, ?array $demandes, ?int $utilisateurId): int
    {
        $base = $this->ctx->base();
        $commandes = $this->ctx->commandes();
        $commandeId = (int) $commande['id'];
        if (!in_array($commande['statut'], [Commandes::RECUE, Commandes::PRETE, Commandes::EN_ATTENTE], true)) {
            throw ErreurHttp::conflit($commande['statut'] === Commandes::ANNULEE
                ? 'Cette commande est annulée : rien ne peut être remis.'
                : 'Cette commande a déjà été entièrement remise.', 'etat');
        }

        $lignes = $commandes->lignes($commandeId, true);
        $aRemettre = [];
        if ($demandes === null) {
            foreach ($lignes as $ligne) {
                if ((int) $ligne['quantite_allouee'] > 0) {
                    $aRemettre[(int) $ligne['id']] = (int) $ligne['quantite_allouee'];
                }
            }
        } else {
            $parId = array_column($lignes, null, 'id');
            foreach ($demandes as $ligneId => $quantite) {
                $ligne = $parId[$ligneId] ?? null;
                if ($ligne === null) {
                    throw ErreurHttp::validation(['lignes' => "Un des livres indiqués ne fait pas partie de cette commande."]);
                }
                if ($quantite > (int) $ligne['quantite_allouee']) {
                    $prets = (int) $ligne['quantite_allouee'];
                    throw ErreurHttp::conflit(
                        ($prets === 0 ? 'Aucun exemplaire n\'est prêt' : ($prets === 1 ? 'Un seul exemplaire est prêt' : "Seulement {$prets} exemplaires sont prêts"))
                        . ' pour « ' . $ligne['titre'] . ' ».',
                        'etat'
                    );
                }
                if ($quantite > 0) {
                    $aRemettre[$ligneId] = $quantite;
                }
            }
        }
        if ($aRemettre === []) {
            throw ErreurHttp::conflit("Aucun livre n'est prêt à remettre pour cette commande.", 'etat');
        }

        // Une vente ne s'inscrit jamais sans prix : la comptabilité la compterait à 0 $.
        foreach ($lignes as $ligne) {
            if (isset($aRemettre[(int) $ligne['id']]) && $ligne['prix_unitaire_cents'] === null) {
                throw ErreurHttp::conflit('« ' . $ligne['titre'] . ' » n\'a pas encore de prix : entrez-le dans la fiche du livre, puis remettez la commande.', 'prix');
            }
        }

        $parts = self::partsRabais($commande, $lignes);
        $maintenant = Horloge::maintenant();
        $total = 0;
        foreach ($lignes as $ligne) {
            $ligneId = (int) $ligne['id'];
            $quantite = $aRemettre[$ligneId] ?? 0;
            if ($quantite === 0) {
                continue;
            }
            $livreId = (int) $ligne['livre_id'];
            $livre = $this->livreVerrouille($livreId);
            $cout = $livre['cout_moyen_cents'];
            if ((int) $ligne['sans_stock'] === 0) {
                // Écriture relative ; le stock après vient de la lecture sous verrou.
                $apres = $livre['stock_physique'] - $quantite;
                $base->executer(
                    'UPDATE lib_livres SET stock_physique = stock_physique - ?, stock_reserve = GREATEST(0, stock_reserve - ?) WHERE id = ?',
                    [$quantite, $quantite, $livreId]
                );
                $this->ctx->service(Mouvements::class)->noter($livreId, 'vente', -$quantite, $apres, $cout, $utilisateurId, null, $commandeId);
            }

            $avant = (int) $ligne['quantite_remise'];
            $part = $parts[$ligneId] ?? 0;
            $net = self::netCumule($ligne, $part, $avant + $quantite) - self::netCumule($ligne, $part, $avant);
            $coutLigne = $avant > 0 && $ligne['cout_unitaire_cents'] !== null
                ? self::arrondi($avant * (int) $ligne['cout_unitaire_cents'] + $quantite * $cout, $avant + $quantite)
                : $cout;
            $base->executer(
                'UPDATE lib_commande_lignes SET quantite_allouee = quantite_allouee - ?, quantite_remise = quantite_remise + ?, cout_unitaire_cents = ? WHERE id = ?',
                [$quantite, $quantite, $coutLigne, $ligneId]
            );
            $base->inserer('lib_ventes', [
                'jour' => Horloge::aujourdhui(),
                'cree_le' => $maintenant,
                'commande_id' => $commandeId,
                'ligne_id' => $ligneId,
                'livre_id' => $livreId,
                'type' => 'remise',
                'quantite' => $quantite,
                'montant_net_cents' => $net,
                'taxes_cents' => 0,
                'cout_cents' => $quantite * $cout,
                'utilisateur_id' => $utilisateurId,
            ]);
            $total += $quantite;
        }

        // Plus rien d'alloué : « partie prête » n'a plus de sens.
        $base->executer(
            'UPDATE lib_commandes SET partie_prete = 0
              WHERE id = ? AND NOT EXISTS (SELECT 1 FROM lib_commande_lignes WHERE commande_id = ? AND quantite_allouee > 0)',
            [$commandeId, $commandeId]
        );
        $commandes->recalculer($commandeId);
        $this->ctx->journal()->noter(Journal::EQUIPE, $utilisateurId, 'commande.remettre', 'commande', $commandeId, [
            'quantite' => $total,
            'lignes' => $aRemettre,
        ]);
        $this->ctx->signaler('commandes', 'stock', 'compta');

        return $total;
    }

    /**
     * Retour de livres déjà remis (route commandes/retour), dans la
     * transaction ouverte par l'idempotence.
     *
     * @param array<int, int> $demandes ligne_id => quantité rapportée
     * @param array{mode: string, montant_cents: int}|null $remboursement
     * @param list<int>|null $livreIds livres lus avant la transaction (livresDe)
     * @return array{quantite: int, valeur_cents: int}
     */
    public function retourner(int $commandeId, int $version, array $demandes, bool $remettreEnStock, ?array $remboursement, ?int $utilisateurId, ?array $livreIds = null): array
    {
        $base = $this->ctx->base();
        $commandes = $this->ctx->commandes();
        $commande = $this->verrouiller($commandeId, $livreIds);
        self::verifierVersion($commande, $version);

        $lignes = array_column($commandes->lignes($commandeId, true), null, 'id');
        foreach ($demandes as $ligneId => $quantite) {
            $ligne = $lignes[$ligneId] ?? null;
            if ($ligne === null) {
                throw ErreurHttp::validation(['lignes' => 'Un des livres indiqués ne fait pas partie de cette commande.']);
            }
            if ($quantite > (int) $ligne['quantite_remise']) {
                throw ErreurHttp::validation(['lignes' => 'On ne peut pas rapporter plus d\'exemplaires que ceux remis pour « ' . $ligne['titre'] . ' ».']);
            }
        }

        $maintenant = Horloge::maintenant();
        $valeur = 0;
        $total = 0;
        $enStock = [];
        foreach ($demandes as $ligneId => $quantite) {
            $ligne = $lignes[$ligneId];
            $livreId = (int) $ligne['livre_id'];
            // Ventes déjà inscrites pour cette ligne, sous verrou (dernier état validé).
            $ventes = $base->ligne(
                'SELECT COALESCE(SUM(quantite), 0) AS q, COALESCE(SUM(montant_net_cents), 0) AS net, COALESCE(SUM(cout_cents), 0) AS cout
                   FROM lib_ventes WHERE ligne_id = ? FOR UPDATE',
                [$ligneId]
            );
            $vendus = (int) $ventes['q'];
            $net = $vendus > 0 ? self::arrondi((int) $ventes['net'] * $quantite, $vendus) : $quantite * (int) $ligne['prix_unitaire_cents'];
            $cout = $vendus > 0 ? self::arrondi((int) $ventes['cout'] * $quantite, $vendus) : $quantite * (int) ($ligne['cout_unitaire_cents'] ?? 0);
            $coutUnitaire = self::arrondi($cout, $quantite);

            $base->inserer('lib_ventes', [
                'jour' => Horloge::aujourdhui(),
                'cree_le' => $maintenant,
                'commande_id' => $commandeId,
                'ligne_id' => $ligneId,
                'livre_id' => $livreId,
                'type' => 'retour',
                'quantite' => -$quantite,
                'montant_net_cents' => -$net,
                'taxes_cents' => 0,
                'cout_cents' => -$cout,
                'utilisateur_id' => $utilisateurId,
            ]);
            $base->executer(
                'UPDATE lib_commande_lignes SET quantite_remise = quantite_remise - ?, quantite_annulee = quantite_annulee + ? WHERE id = ?',
                [$quantite, $quantite, $ligneId]
            );

            if ($remettreEnStock && (int) $ligne['sans_stock'] === 0) {
                // Stock et coût relus sous verrou : le coût moyen se calcule sur le dernier état validé.
                $livre = $this->livreVerrouille($livreId);
                $physique = $livre['stock_physique'];
                // Coût moyen pondéré : les exemplaires revenus rentrent à leur coût de vente.
                $compte = max(0, $physique);
                $moyen = self::arrondi($compte * $livre['cout_moyen_cents'] + $quantite * $coutUnitaire, $compte + $quantite);
                $base->executer('UPDATE lib_livres SET stock_physique = stock_physique + ?, cout_moyen_cents = ? WHERE id = ?', [$quantite, $moyen, $livreId]);
                $this->ctx->service(Mouvements::class)->noter($livreId, 'retour_client', $quantite, $physique + $quantite, $coutUnitaire, $utilisateurId, 'Retour du client', $commandeId);
                $enStock[$livreId] = true;
            }
            $valeur += $net;
            $total += $quantite;
        }

        $commande = $commandes->recalculer($commandeId);
        if ($commande['statut'] === Commandes::ANNULEE && $commande['annulee_le'] === null) {
            $base->executer('UPDATE lib_commandes SET annulee_le = ?, motif_annulation = ? WHERE id = ?', [$maintenant, 'Tous les livres ont été rapportés.', $commandeId]);
        }

        $rembourse = 0;
        if ($remboursement !== null && $remboursement['montant_cents'] > 0) {
            if ($remboursement['montant_cents'] > $valeur) {
                throw ErreurHttp::validation(['montant_cents' => 'Le remboursement ne peut pas dépasser la valeur des livres rapportés (' . Paiements::dollars($valeur) . ').']);
            }
            $this->ctx->paiements()->enregistrer($commandeId, 'remboursement', $remboursement['mode'], $remboursement['montant_cents'], [
                'note' => 'Retour de livres',
                'utilisateur_id' => $utilisateurId,
            ]);
            $rembourse = $remboursement['montant_cents'];
        }

        $this->ctx->journal()->noter(Journal::EQUIPE, $utilisateurId, 'commande.retour', 'commande', $commandeId, [
            'quantite' => $total,
            'lignes' => $demandes,
            'remis_en_stock' => $remettreEnStock,
            'rembourse_cents' => $rembourse,
        ]);

        // Les exemplaires revenus servent d'abord les précommandes (PLAN 5.5).
        foreach (array_keys($enStock) as $livreId) {
            $this->ctx->attribution()->servir($livreId, $utilisateurId);
        }
        $this->ctx->signaler('commandes', 'stock', 'compta', 'catalogue');

        return ['quantite' => $total, 'valeur_cents' => $valeur];
    }

    /**
     * Part du rabais de chaque ligne : au prorata du montant commandé, arrondie
     * au cent inférieur, le reste sur la plus grande ligne.
     *
     * @param list<array<string, mixed>> $lignes
     * @return array<int, int> ligne_id => part du rabais
     */
    public static function partsRabais(array $commande, array $lignes): array
    {
        $rabais = (int) $commande['rabais_cents'];
        $sousTotal = (int) $commande['sous_total_cents'];
        if ($rabais <= 0 || $sousTotal <= 0 || $lignes === []) {
            return [];
        }
        $parts = [];
        $reparti = 0;
        $plusGrande = null;
        $max = -1;
        foreach ($lignes as $ligne) {
            $brut = (int) $ligne['quantite'] * (int) $ligne['prix_unitaire_cents'];
            $part = intdiv($rabais * $brut, $sousTotal);
            $parts[(int) $ligne['id']] = $part;
            $reparti += $part;
            if ($brut > $max) {
                $max = $brut;
                $plusGrande = (int) $ligne['id'];
            }
        }
        $parts[$plusGrande] += $rabais - $reparti;

        return $parts;
    }

    /** Montant net des $n premiers exemplaires d'une ligne (rabais de la ligne au prorata). */
    private static function netCumule(array $ligne, int $partRabais, int $n): int
    {
        $quantite = max(1, (int) $ligne['quantite']);

        return $n * (int) $ligne['prix_unitaire_cents'] - self::arrondi($partRabais * $n, $quantite);
    }

    /** Division entière arrondie au plus proche (demi vers le haut), pour des valeurs positives ou négatives. */
    public static function arrondi(int $numerateur, int $denominateur): int
    {
        if ($denominateur <= 0) {
            return 0;
        }
        $signe = $numerateur < 0 ? -1 : 1;

        return $signe * intdiv(2 * abs($numerateur) + $denominateur, 2 * $denominateur);
    }
}
