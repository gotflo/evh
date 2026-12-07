<?php
declare(strict_types=1);

namespace Evh\Librairie\Socle;

/**
 * Journal d'activité (lib_journal) : qui a fait quoi et quand.
 * On n'y écrit que des identifiants et des valeurs, jamais un nom ni un
 * courriel : le texte lisible est rédigé au moment de la lecture.
 *
 * Actions notées par le socle :
 *  auth.connexion, auth.connexion_appareil, auth.code_faux, auth.blocage,
 *  auth.deconnexion, auth.mot_de_passe, auth.reinitialisation_demandee,
 *  auth.sessions_fermees, equipe.creer, equipe.invitation,
 *  commande.creer, commande.annuler, commande.message, commande.attribution,
 *  commande.desallocation, paiement.enregistrer, paiement.annuler,
 *  stock.reception, alerte.notifier, reglages.modifier, client.connexion.
 */
final class Journal
{
    public const EQUIPE = 'equipe';
    public const CLIENT = 'client';
    public const SYSTEME = 'systeme';

    public function __construct(private readonly Contexte $ctx)
    {
    }

    /** @param array<string, mixed> $details identifiants et valeurs seulement */
    public function noter(string $acteur, ?int $utilisateurId, string $action, ?string $entite = null, ?int $entiteId = null, array $details = []): void
    {
        $this->ctx->base()->inserer('lib_journal', [
            'acteur' => $acteur,
            'utilisateur_id' => $utilisateurId,
            'action' => $action,
            'entite' => $entite,
            'entite_id' => $entiteId,
            'details' => $details === [] ? null : json_encode($details, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
            'ip_hmac' => $this->ctx->ipHmac(),
            'cree_le' => Horloge::maintenant(),
        ]);
    }
}
