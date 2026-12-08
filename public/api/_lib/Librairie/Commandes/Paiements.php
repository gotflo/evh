<?php
declare(strict_types=1);

namespace Evh\Librairie\Commandes;

use Evh\Librairie\Socle\Base;
use Evh\Librairie\Socle\Contexte;
use Evh\Librairie\Socle\ErreurHttp;
use Evh\Librairie\Socle\Horloge;
use Evh\Librairie\Socle\Journal;

/**
 * Encaissements, remboursements et contre-écritures (PLAN 5.6 et 5.7).
 * Un seul service pour tous les chemins (détail d'une commande, caisse,
 * annulation avec remboursement, retour). Rien n'est modifié ni supprimé :
 * une correction est une ligne de montant négatif qui pointe vers l'originale.
 *
 * Tout paiement en comptant exige une session de caisse ouverte et y est
 * rattaché ; la contre-écriture d'un comptant va à la session ouverte au
 * moment de la correction (une session close est immuable).
 *
 * Les méthodes s'appellent dans une transaction ; elles recalculent la
 * commande et signalent le pouls (commandes, compta).
 */
final class Paiements
{
    public const MODES = ['comptant', 'carte', 'interac', 'cheque', 'autre'];
    public const TYPES = ['encaissement', 'remboursement'];

    public function __construct(private readonly Contexte $ctx)
    {
    }

    /** Session de caisse ouverte, ou null. @return array<string, mixed>|null */
    public function caisseOuverte(bool $verrou = false): ?array
    {
        return $this->ctx->base()->ligne(
            'SELECT * FROM lib_caisse_sessions WHERE fermee_le IS NULL ORDER BY id DESC LIMIT 1' . ($verrou ? ' FOR UPDATE' : '')
        );
    }

    /** Identifiant de la session ouverte, ou 409 « caisse_fermee ». */
    public function exigerCaisse(): int
    {
        $session = $this->caisseOuverte(true);
        if ($session === null) {
            throw ErreurHttp::conflit("La caisse n'est pas ouverte : l'argent comptant passe toujours par la caisse.", 'caisse_fermee');
        }

        return (int) $session['id'];
    }

    /**
     * Enregistre un encaissement ou un remboursement (montant positif).
     * Option caisse_session_id : paiement fait à la caisse, quel que soit le
     * mode ; la session doit être celle qui est ouverte (409 sinon). Un
     * comptant est toujours rattaché à la session ouverte.
     *
     * Option acteur : Journal::SYSTEME pour un virement reconnu tout seul.
     *
     * @param array{recu_le?: ?string, reference?: ?string, note?: ?string, utilisateur_id?: ?int, caisse_session_id?: ?int, acteur?: string} $options
     * @return int identifiant du paiement
     */
    public function enregistrer(int $commandeId, string $type, string $mode, int $montantCents, array $options = []): int
    {
        if (!in_array($type, self::TYPES, true) || !in_array($mode, self::MODES, true) || $montantCents <= 0) {
            throw ErreurHttp::validation(['montant_cents' => 'Montant ou mode de paiement invalide.']);
        }
        $commandes = $this->ctx->commandes();
        $commande = $commandes->charger($commandeId, true) ?? throw ErreurHttp::introuvable('Cette commande est introuvable.');
        if ($type === 'encaissement' && $commande['statut'] === Commandes::ANNULEE) {
            throw ErreurHttp::conflit('Cette commande est annulée : aucun encaissement ne peut y être ajouté.', 'etat');
        }

        $recuLe = $options['recu_le'] ?? Horloge::aujourdhui();
        if (!Horloge::dateValide($recuLe) || $recuLe > Horloge::aujourdhui() || $recuLe < substr(Horloge::decale('-1 year'), 0, 10)) {
            throw ErreurHttp::validation(['recu_le' => "La date du paiement doit être aujourd'hui ou dans l'année écoulée."]);
        }

        if ($type === 'remboursement') {
            // Lecture verrouillante : le net payé à jour, jamais un instantané antérieur au verrou.
            $net = $commandes->totauxPaiements($commandeId, true)['net'];
            if ($montantCents > $net) {
                throw ErreurHttp::validation(['montant_cents' => 'Le remboursement ne peut pas dépasser ce qui a été payé (' . self::dollars($net) . ').']);
            }
        }

        $caisse = null;
        if (($options['caisse_session_id'] ?? null) !== null) {
            $caisse = $this->exigerCaisse();
            if ($caisse !== (int) $options['caisse_session_id']) {
                throw ErreurHttp::conflit("La caisse a été fermée ou rouverte entre-temps. Rechargez l'écran de la caisse, puis réessayez.", 'caisse_fermee');
            }
        } elseif ($mode === 'comptant') {
            $caisse = $this->exigerCaisse();
        }
        $utilisateurId = $options['utilisateur_id'] ?? null;
        $id = $this->ctx->base()->inserer('lib_paiements', [
            'commande_id' => $commandeId,
            'type' => $type,
            'mode' => $mode,
            'montant_cents' => $montantCents,
            'reference' => $options['reference'] ?? null,
            'note' => $options['note'] ?? null,
            'recu_le' => $recuLe,
            'caisse_session_id' => $caisse,
            'utilisateur_id' => $utilisateurId,
            'cree_le' => Horloge::maintenant(),
        ]);
        $commandes->recalculer($commandeId);
        $this->ctx->journal()->noter($options['acteur'] ?? Journal::EQUIPE, $utilisateurId, 'paiement.enregistrer', 'commande', $commandeId, [
            'paiement_id' => $id, 'type' => $type, 'mode' => $mode, 'montant_cents' => $montantCents,
        ]);
        $this->ctx->signaler('commandes', 'compta');

        return $id;
    }

    /**
     * Annule un paiement par une contre-écriture datée du jour (motif obligatoire).
     *
     * @return int identifiant de la commande
     */
    public function annuler(int $paiementId, string $motif, ?int $utilisateurId): int
    {
        $base = $this->ctx->base();
        // commande_id ne change jamais : une lecture simple suffit pour trouver
        // la commande. Ordre des verrous : la commande, puis ses paiements.
        $commandeId = $base->valeur('SELECT commande_id FROM lib_paiements WHERE id = ?', [$paiementId]) ?? throw ErreurHttp::introuvable('Ce paiement est introuvable.');
        $commandeId = (int) $commandeId;
        $this->ctx->commandes()->charger($commandeId, true);
        // Tout ce qui suit se relit sous verrou (FOR UPDATE voit la dernière
        // version validée, jamais l'instantané pris avant le verrou).
        $paiement = $base->ligne('SELECT * FROM lib_paiements WHERE id = ? FOR UPDATE', [$paiementId]) ?? throw ErreurHttp::introuvable('Ce paiement est introuvable.');

        if ($paiement['annulation_de'] !== null) {
            throw ErreurHttp::conflit("Une correction ne s'annule pas. Enregistrez plutôt un nouveau paiement.", 'etat');
        }
        if ($base->valeur('SELECT id FROM lib_paiements WHERE annulation_de = ? FOR UPDATE', [$paiementId]) !== null) {
            throw ErreurHttp::conflit('Ce paiement est déjà annulé.', 'etat');
        }
        if ($paiement['type'] === 'encaissement') {
            $net = $this->ctx->commandes()->totauxPaiements($commandeId, true)['net'];
            if ($net - (int) $paiement['montant_cents'] < 0) {
                throw ErreurHttp::conflit("Annulez d'abord le remboursement lié à ce paiement.", 'etat');
            }
        }

        // Contre-écriture rattachée à la caisse : un comptant exige la session
        // ouverte (l'argent sort du tiroir) ; un autre mode fait à la caisse va
        // à la session ouverte s'il y en a une (une session close est immuable).
        if ($paiement['mode'] === 'comptant') {
            $caisse = $this->exigerCaisse();
        } elseif ($paiement['caisse_session_id'] !== null) {
            $ouverte = $this->caisseOuverte(true);
            $caisse = $ouverte === null ? null : (int) $ouverte['id'];
        } else {
            $caisse = null;
        }
        try {
            $base->inserer('lib_paiements', [
                'commande_id' => $commandeId,
                'type' => $paiement['type'],
                'mode' => $paiement['mode'],
                'montant_cents' => -(int) $paiement['montant_cents'],
                'reference' => $paiement['reference'],
                'recu_le' => Horloge::aujourdhui(),
                'caisse_session_id' => $caisse,
                'annulation_de' => $paiementId,
                'motif' => $motif,
                'utilisateur_id' => $utilisateurId,
                'cree_le' => Horloge::maintenant(),
            ]);
        } catch (\PDOException $e) {
            if (Base::estDoublon($e)) {
                throw ErreurHttp::conflit('Ce paiement est déjà annulé.', 'etat');
            }
            throw $e;
        }
        $this->ctx->commandes()->recalculer($commandeId);
        $this->ctx->journal()->noter(Journal::EQUIPE, $utilisateurId, 'paiement.annuler', 'commande', $commandeId, ['paiement_id' => $paiementId]);
        $this->ctx->signaler('commandes', 'compta');

        return $commandeId;
    }

    /** « 12,50 $ » pour un message d'erreur. */
    public static function dollars(int $cents): string
    {
        return number_format($cents / 100, 2, ',', ' ') . ' $';
    }
}
