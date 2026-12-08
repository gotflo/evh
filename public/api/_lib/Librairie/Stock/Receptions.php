<?php
declare(strict_types=1);

namespace Evh\Librairie\Stock;

use Evh\Librairie\Socle\Contexte;
use Evh\Librairie\Socle\ErreurHttp;
use Evh\Librairie\Socle\Horloge;
use Evh\Librairie\Socle\Journal;

/**
 * Réception de livres (API 6.4 « receptions/enregistrer ») : entrée en stock,
 * coût moyen pondéré, mouvements, dépense facultative, puis attribution aux
 * précommandes par ordre d'arrivée et alertes de la liste d'attente.
 */
final class Receptions
{
    public function __construct(private readonly Contexte $ctx)
    {
    }

    /**
     * @param array{
     *   date: string,
     *   fournisseur_id?: ?int,
     *   reference_facture?: ?string,
     *   note?: ?string,
     *   lignes: list<array{livre_id: int, quantite: int, cout_unitaire_cents: int}>,
     *   creer_depense?: bool,
     *   mode_paiement?: ?string
     * } $donnees données déjà validées
     * @param array<string, mixed> $corps corps brut (empreinte d'idempotence)
     * @return array{reception_id: int, commandes_completees: list<string>, commandes_pretes: list<string>, alertes_en_file: int, rejeu: bool}
     */
    public function enregistrer(array $donnees, ?int $utilisateurId, ?string $cleIdempotence = null, array $corps = []): array
    {
        $bilan = ['completees' => [], 'pretes' => [], 'alertes' => 0];
        $resultat = $this->ctx->idempotence()->executer(
            $cleIdempotence,
            'receptions/enregistrer',
            $corps,
            $utilisateurId,
            'reception',
            function () use ($donnees, $utilisateurId, &$bilan): int {
                return $this->ecrire($donnees, $utilisateurId, $bilan);
            }
        );

        return [
            'reception_id' => $resultat['entite_id'],
            'commandes_completees' => array_values(array_unique($bilan['completees'])),
            // Complètes et marquées prêtes toutes seules : le client est déjà prévenu.
            'commandes_pretes' => array_values(array_unique($bilan['pretes'])),
            'alertes_en_file' => $bilan['alertes'],
            'rejeu' => $resultat['rejeu'],
        ];
    }

    /** @param array{completees: list<string>, pretes: list<string>, alertes: int} $bilan */
    private function ecrire(array $donnees, ?int $utilisateurId, array &$bilan): int
    {
        // Remis à zéro à chaque essai : la transaction peut être rejouée après un interblocage.
        $bilan = ['completees' => [], 'pretes' => [], 'alertes' => 0];
        $base = $this->ctx->base();
        $lignes = $donnees['lignes'];
        if ($lignes === []) {
            throw ErreurHttp::validation(['lignes' => 'Ajoutez au moins un livre à la réception.']);
        }
        // Le fournisseur est lu sous verrou partagé : il ne peut pas être supprimé avant la fin.
        $fournisseurId = $donnees['fournisseur_id'] ?? null;
        if ($fournisseurId !== null && $base->valeur('SELECT id FROM lib_fournisseurs WHERE id = ? LOCK IN SHARE MODE', [(int) $fournisseurId]) === null) {
            throw ErreurHttp::validation(['fournisseur_id' => "Ce fournisseur n'existe plus. Choisissez-en un autre dans la liste."]);
        }
        $livres = $this->ctx->catalogue()->livresParIds(array_column($lignes, 'livre_id'), true);
        $total = 0;
        foreach ($lignes as $ligne) {
            if (!isset($livres[$ligne['livre_id']])) {
                throw ErreurHttp::validation(['lignes' => 'Un des livres de la réception est introuvable.']);
            }
            $total += $ligne['quantite'] * $ligne['cout_unitaire_cents'];
        }

        $maintenant = Horloge::maintenant();
        $receptionId = $base->inserer('lib_receptions', [
            'fournisseur_id' => $donnees['fournisseur_id'] ?? null,
            'date_reception' => $donnees['date'],
            'reference_facture' => $donnees['reference_facture'] ?? null,
            'note' => $donnees['note'] ?? null,
            'total_cents' => $total,
            'utilisateur_id' => $utilisateurId,
            'cree_le' => $maintenant,
        ]);

        foreach ($lignes as $ligne) {
            $livre = $livres[$ligne['livre_id']];
            $base->inserer('lib_reception_lignes', [
                'reception_id' => $receptionId,
                'livre_id' => $ligne['livre_id'],
                'quantite' => $ligne['quantite'],
                'cout_unitaire_cents' => $ligne['cout_unitaire_cents'],
            ]);
            if ((int) $livre['suivi_stock'] === 0) {
                // Livre sans suivi du stock : seul le coût moyen est mis à jour.
                $base->executer('UPDATE lib_livres SET cout_moyen_cents = ? WHERE id = ?', [$ligne['cout_unitaire_cents'], $ligne['livre_id']]);
                continue;
            }
            $avant = max(0, (int) $livre['stock_physique']);
            $apres = (int) $livre['stock_physique'] + $ligne['quantite'];
            $cout = $avant + $ligne['quantite'] > 0
                ? intdiv($avant * (int) $livre['cout_moyen_cents'] + $ligne['quantite'] * $ligne['cout_unitaire_cents'] + intdiv($avant + $ligne['quantite'], 2), $avant + $ligne['quantite'])
                : $ligne['cout_unitaire_cents'];
            $base->executer('UPDATE lib_livres SET stock_physique = ?, cout_moyen_cents = ? WHERE id = ?', [$apres, $cout, $ligne['livre_id']]);
            $base->inserer('lib_mouvements_stock', [
                'livre_id' => $ligne['livre_id'],
                'type' => 'reception',
                'quantite' => $ligne['quantite'],
                'stock_apres' => $apres,
                'cout_unitaire_cents' => $ligne['cout_unitaire_cents'],
                'reception_id' => $receptionId,
                'note' => $donnees['note'] ?? null,
                'utilisateur_id' => $utilisateurId,
                'cree_le' => $maintenant,
            ]);
        }

        if (($donnees['creer_depense'] ?? false) && $total > 0) {
            $depenseId = $base->inserer('lib_depenses', [
                'date_depense' => $donnees['date'],
                'categorie' => 'achat_livres',
                'libelle' => 'Réception de livres' . (($donnees['reference_facture'] ?? null) ? ' (facture ' . $donnees['reference_facture'] . ')' : ''),
                'fournisseur_id' => $donnees['fournisseur_id'] ?? null,
                'montant_cents' => $total,
                'mode' => $donnees['mode_paiement'] ?? null,
                'reference' => $donnees['reference_facture'] ?? null,
                'reception_id' => $receptionId,
                'utilisateur_id' => $utilisateurId,
                'cree_le' => $maintenant,
            ]);
            $base->executer('UPDATE lib_receptions SET depense_id = ? WHERE id = ?', [$depenseId, $receptionId]);
            $this->ctx->signaler('compta');
        }

        $this->ctx->journal()->noter(
            $utilisateurId !== null ? Journal::EQUIPE : Journal::SYSTEME,
            $utilisateurId,
            'stock.reception',
            'reception',
            $receptionId,
            ['lignes' => count($lignes), 'total_cents' => $total]
        );

        foreach (array_keys($livres) as $livreId) {
            $servi = $this->ctx->attribution()->servir($livreId, $utilisateurId);
            array_push($bilan['completees'], ...$servi['completees']);
            array_push($bilan['pretes'], ...$servi['pretes']);
            $bilan['alertes'] += $servi['alertes_en_file'];
        }
        $this->ctx->signaler('stock', 'catalogue');

        return $receptionId;
    }
}
