<?php
declare(strict_types=1);

namespace Evh\Librairie\Messages;

use Evh\Librairie\Socle\Contexte;
use Evh\Librairie\Socle\ErreurHttp;
use Evh\Librairie\Socle\Horloge;
use Evh\Librairie\Socle\Journal;

/**
 * Fil de messages d'une commande, dans les deux sens (texte brut, 2000
 * caractères). Côté client : 10 messages par heure et par commande ;
 * l'équipe reçoit au plus un courriel par commande et par heure.
 */
final class Messages
{
    public const MAX = 2000;
    public const MAX_CLIENT_PAR_HEURE = 10;

    public function __construct(private readonly Contexte $ctx)
    {
    }

    /** @return list<array<string, mixed>> */
    public function pourCommande(int $commandeId): array
    {
        return $this->ctx->base()->lignes(
            'SELECT m.*, u.nom AS utilisateur_nom FROM lib_messages m
               LEFT JOIN lib_utilisateurs u ON u.id = m.utilisateur_id
              WHERE m.commande_id = ?
              ORDER BY m.cree_le, m.id',
            [$commandeId]
        );
    }

    /** Message d'un client (suivi par jeton, « Mes commandes » ou réponse à un courriel). */
    public function ajouterClient(int $commandeId, string $texte, bool $parCourriel = false): int
    {
        if (!$this->ctx->limiteur()->permettre('message-client', 'commande|' . $commandeId, self::MAX_CLIENT_PAR_HEURE, 3600)) {
            throw ErreurHttp::tropDeDemandes("Vous avez envoyé beaucoup de messages pour cette commande. Patientez un peu : nous vous répondons dès que possible.");
        }

        $base = $this->ctx->base();

        return $base->transaction(function () use ($base, $commandeId, $texte, $parCourriel): int {
            $commande = $this->ctx->commandes()->charger($commandeId, true) ?? throw ErreurHttp::introuvable();
            $maintenant = Horloge::maintenant();
            $id = $base->inserer('lib_messages', [
                'commande_id' => $commandeId,
                'auteur' => 'client',
                'texte' => $texte,
                'cree_le' => $maintenant,
            ]);
            $this->ctx->commandes()->toucher($commandeId);

            // Un seul courriel à l'équipe par commande et par heure, tant que
            // l'équipe n'a pas répondu (sa réponse remet le compteur à zéro).
            $dernier = $commande['equipe_message_le'];
            if ($dernier === null || $dernier < Horloge::decale('-1 hour')) {
                $adresses = $this->ctx->reglages()->destinatairesEquipe();
                foreach ($adresses as $adresse) {
                    $this->ctx->courriels()->mettreEnFile('equipe_message', $adresse, ['commande_id' => $commandeId], ['message_id' => $id]);
                }
                if ($adresses !== []) {
                    $base->executer('UPDATE lib_commandes SET equipe_message_le = ? WHERE id = ?', [$maintenant, $commandeId]);
                }
            }
            $this->ctx->journal()->noter(Journal::CLIENT, null, 'commande.message', 'commande', $commandeId, ['message_id' => $id] + ($parCourriel ? ['par_courriel' => true] : []));
            $this->ctx->signaler('messages', 'commandes');

            return $id;
        });
    }

    /** Message de l'équipe (gestion ou réponse à un courriel), avec courriel au client si demandé. */
    public function ajouterEquipe(int $commandeId, int $utilisateurId, string $texte, bool $notifier, bool $parCourriel = false): int
    {
        $base = $this->ctx->base();

        return $base->transaction(function () use ($base, $commandeId, $utilisateurId, $texte, $notifier, $parCourriel): int {
            $commande = $this->ctx->commandes()->charger($commandeId, true) ?? throw ErreurHttp::introuvable();
            $id = $base->inserer('lib_messages', [
                'commande_id' => $commandeId,
                'auteur' => 'equipe',
                'utilisateur_id' => $utilisateurId,
                'texte' => $texte,
                'cree_le' => Horloge::maintenant(),
            ]);
            $this->ctx->commandes()->toucher($commandeId);
            // L'équipe a répondu : le prochain message du client la prévient de nouveau.
            $base->executer('UPDATE lib_commandes SET equipe_message_le = NULL WHERE id = ?', [$commandeId]);
            if ($notifier && $commande['client_courriel'] !== null) {
                $this->ctx->courriels()->mettreEnFile('message', (string) $commande['client_courriel'], ['commande_id' => $commandeId], ['message_id' => $id]);
            }
            $this->ctx->journal()->noter(Journal::EQUIPE, $utilisateurId, 'commande.message', 'commande', $commandeId, ['message_id' => $id] + ($parCourriel ? ['par_courriel' => true] : []));
            $this->ctx->signaler('messages', 'commandes');

            return $id;
        });
    }

    /** Marque lus les messages du client (ouverture du détail par l'équipe). */
    public function marquerLus(int $commandeId): int
    {
        $nombre = $this->ctx->base()->executer(
            "UPDATE lib_messages SET lu_le = ? WHERE commande_id = ? AND auteur = 'client' AND lu_le IS NULL",
            [Horloge::maintenant(), $commandeId]
        );
        if ($nombre > 0) {
            $this->ctx->signaler('messages');
        }

        return $nombre;
    }
}
