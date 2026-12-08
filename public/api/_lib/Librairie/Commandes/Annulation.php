<?php
declare(strict_types=1);

namespace Evh\Librairie\Commandes;

use Evh\Librairie\Socle\Contexte;
use Evh\Librairie\Socle\ErreurHttp;
use Evh\Librairie\Socle\Horloge;
use Evh\Librairie\Socle\Journal;

/**
 * Annulation d'une commande (PLAN 5.4), par le client ou par l'équipe.
 *
 * Tout ce qui n'est pas remis est annulé ; les réservations sont libérées et
 * l'attribution est relancée (les précommandes plus anciennes en profitent).
 * Remboursement dû = max(0, net payé - montant TTC des quantités remises).
 * S'il est positif, il faut la permission commandes.annuler_payee et le
 * remboursement exact dans la même opération.
 */
final class Annulation
{
    public function __construct(private readonly Contexte $ctx)
    {
    }

    /**
     * @param array{
     *   acteur: string,
     *   utilisateur_id?: ?int,
     *   motif?: ?string,
     *   notifier?: bool,
     *   version?: ?int,
     *   peut_rembourser?: bool,
     *   remboursement?: ?array{mode: string, montant_cents: int, reference?: ?string},
     *   cle_idempotence?: ?string,
     *   corps?: array<string, mixed>,
     *   route?: string
     * } $options
     * @return array<string, mixed> la commande à jour
     */
    public function annuler(int $commandeId, array $options): array
    {
        $commandes = $this->ctx->commandes();
        $commande = $commandes->charger($commandeId) ?? throw ErreurHttp::introuvable('Cette commande est introuvable.');
        $livreIds = array_map('intval', array_column($commandes->lignes($commandeId), 'livre_id'));

        $this->ctx->idempotence()->executer(
            $options['cle_idempotence'] ?? null,
            $options['route'] ?? 'commandes/annuler',
            $options['corps'] ?? [],
            $options['utilisateur_id'] ?? null,
            'commande',
            fn (): int => $this->ecrire($commandeId, $livreIds, $options)
        );

        return $commandes->charger($commandeId) ?? throw ErreurHttp::introuvable();
    }

    /** @param list<int> $livreIds */
    private function ecrire(int $commandeId, array $livreIds, array $options): int
    {
        $base = $this->ctx->base();
        $commandes = $this->ctx->commandes();
        $acteur = $options['acteur'];
        $utilisateurId = $options['utilisateur_id'] ?? null;

        // Verrous toujours dans le même ordre : livres (id croissant), puis commande.
        $this->ctx->catalogue()->livresParIds($livreIds, true);
        $commande = $commandes->charger($commandeId, true) ?? throw ErreurHttp::introuvable();
        if (isset($options['version']) && (int) $options['version'] !== (int) $commande['version']) {
            throw ErreurHttp::conflit("Cette commande vient d'être modifiée par quelqu'un d'autre.", 'version', ['actuel' => ['version' => (int) $commande['version'], 'statut' => $commande['statut']]]);
        }
        if (in_array($commande['statut'], [Commandes::ANNULEE, Commandes::REMISE], true)) {
            throw ErreurHttp::conflit($commande['statut'] === Commandes::ANNULEE ? 'Cette commande est déjà annulée.' : 'Cette commande a déjà été remise : elle ne peut plus être annulée.', 'etat');
        }

        $lignes = $commandes->lignes($commandeId, true);
        if ($acteur === Journal::CLIENT && !$commandes->annulableParClient($commande, $lignes)) {
            throw ErreurHttp::conflit("Cette commande ne peut plus être annulée en ligne. Écrivez-nous dans le fil de messages, nous verrons ensemble ce qui est possible.", 'etat');
        }

        $du = $commandes->remboursementDu($commande, $lignes);
        $remboursement = $options['remboursement'] ?? null;
        if ($du > 0) {
            if (!($options['peut_rembourser'] ?? false)) {
                throw ErreurHttp::interdit("Cette commande a déjà été payée : son annulation demande l'accord d'un gestionnaire.");
            }
            if ($remboursement === null || (int) $remboursement['montant_cents'] !== $du) {
                throw ErreurHttp::validation(['remboursement' => 'Le remboursement doit être de ' . Paiements::dollars($du) . '.']);
            }
        } elseif ($remboursement !== null && (int) $remboursement['montant_cents'] > 0) {
            throw ErreurHttp::validation(['remboursement' => "Aucun remboursement n'est dû pour cette commande."]);
        }

        $liberes = [];
        foreach ($lignes as $ligne) {
            if ((int) $ligne['sans_stock'] === 0 && (int) $ligne['quantite_allouee'] > 0) {
                $liberes[(int) $ligne['livre_id']] = ($liberes[(int) $ligne['livre_id']] ?? 0) + (int) $ligne['quantite_allouee'];
            }
            $base->executer(
                'UPDATE lib_commande_lignes SET quantite_annulee = quantite - quantite_remise, quantite_allouee = 0 WHERE id = ?',
                [(int) $ligne['id']]
            );
        }
        $commandes->libererReserve($liberes);

        $base->executer(
            'UPDATE lib_commandes SET marquee_prete = 0, partie_prete = 0, annulee_le = ?, motif_annulation = ? WHERE id = ?',
            [Horloge::maintenant(), $options['motif'] ?? null, $commandeId]
        );
        if ($du > 0) {
            $this->ctx->paiements()->enregistrer($commandeId, 'remboursement', (string) $remboursement['mode'], $du, [
                'reference' => $remboursement['reference'] ?? null,
                'note' => 'Annulation de la commande',
                'utilisateur_id' => $utilisateurId,
            ]);
        }
        $commande = $commandes->recalculer($commandeId);

        $this->ctx->journal()->noter($acteur, $utilisateurId, 'commande.annuler', 'commande', $commandeId, [
            'rembourse_cents' => $du,
            'liberes' => $liberes,
        ]);

        // Les exemplaires libérés servent les précommandes en attente (PLAN 5.5).
        foreach (array_keys($liberes) as $livreId) {
            $this->ctx->attribution()->servir($livreId, $utilisateurId);
        }

        if (($options['notifier'] ?? true) && $commande['client_courriel'] !== null) {
            $this->ctx->courriels()->mettreEnFile('annulee', (string) $commande['client_courriel'], ['commande_id' => $commandeId], [
                'par' => $acteur,
                'rembourse_cents' => $du,
                'rembourse_mode' => $du > 0 ? (string) $remboursement['mode'] : null,
            ]);
        }
        // Annulée par le client lui-même : l'équipe l'apprend sans ouvrir la gestion.
        if ($acteur === Journal::CLIENT) {
            foreach ($this->ctx->reglages()->valeur('notifications_equipe') as $adresse) {
                $this->ctx->courriels()->mettreEnFile('equipe_annulee', (string) $adresse, ['commande_id' => $commandeId]);
            }
        }
        $this->ctx->signaler('commandes', 'stock');

        return $commandeId;
    }
}
