<?php
declare(strict_types=1);

namespace Evh\Librairie\Equipe;

use Evh\Librairie\Socle\Contexte;
use Evh\Librairie\Socle\ErreurHttp;
use Evh\Librairie\Socle\Horloge;
use Evh\Librairie\Socle\Journal;
use Evh\Librairie\Socle\MotsDePasse;
use Evh\Librairie\Socle\Permissions;
use Evh\Librairie\Socle\Securite;

/**
 * Membres de l'équipe : création, invitation et réinitialisation par lien
 * (48 h, usage unique, seul le hachage est gardé), mot de passe, fermeture
 * des accès (sessions et appareils de confiance).
 */
final class Equipe
{
    public const INVITATION = 'invitation';
    public const REINITIALISATION = 'reinitialisation';
    public const DUREE_JETON = '+48 hours';

    public function __construct(private readonly Contexte $ctx)
    {
    }

    /** @return array<string, mixed>|null */
    public function charger(int $id): ?array
    {
        return $this->ctx->base()->ligne('SELECT * FROM lib_utilisateurs WHERE id = ?', [$id]);
    }

    /** @return array<string, mixed>|null */
    public function parCourriel(string $courriel): ?array
    {
        return $this->ctx->base()->ligne('SELECT * FROM lib_utilisateurs WHERE courriel = ?', [$courriel]);
    }

    /**
     * Administrateurs qui peuvent vraiment se connecter, hors $sauf : actifs
     * ET avec un mot de passe choisi. Une invitation non acceptée ne compte
     * pas (revue securite-gestion G4). À appeler dans une transaction qui a
     * verrouillé les administrateurs.
     */
    public function autresAdministrateursActifs(int $sauf): int
    {
        return (int) $this->ctx->base()->valeur(
            'SELECT COUNT(*) FROM lib_utilisateurs WHERE role = ? AND actif = 1 AND mot_de_passe_hash IS NOT NULL AND id <> ?',
            [Permissions::ADMINISTRATEUR, $sauf]
        );
    }

    /** Objet « Utilisateur » de l'API (6.1). @return array<string, mixed> */
    public static function objet(array $utilisateur): array
    {
        return [
            'id' => (int) $utilisateur['id'],
            'courriel' => $utilisateur['courriel'],
            'nom' => $utilisateur['nom'],
            'role' => $utilisateur['role'],
            'role_libelle' => Permissions::LIBELLES[$utilisateur['role']] ?? $utilisateur['role'],
            'permissions' => Permissions::pour((string) $utilisateur['role']),
            'derniere_connexion_le' => Horloge::iso($utilisateur['derniere_connexion_le']),
        ];
    }

    /** Crée un membre (sans mot de passe tant que l'invitation n'est pas acceptée). */
    public function creer(string $nom, string $courriel, string $role, ?int $creePar): int
    {
        if (!in_array($role, Permissions::ROLES, true)) {
            throw ErreurHttp::validation(['role' => 'Rôle inconnu.']);
        }
        if ($this->parCourriel($courriel) !== null) {
            throw ErreurHttp::conflit('Une personne de l\'équipe utilise déjà cette adresse courriel.', 'doublon');
        }
        $id = $this->ctx->base()->inserer('lib_utilisateurs', [
            'courriel' => $courriel,
            'nom' => $nom,
            'role' => $role,
            'actif' => 1,
            'cree_le' => Horloge::maintenant(),
            'cree_par' => $creePar,
        ]);
        $this->ctx->journal()->noter($creePar === null ? Journal::SYSTEME : Journal::EQUIPE, $creePar, 'equipe.creer', 'utilisateur', $id, ['role' => $role]);
        $this->ctx->signaler('equipe');

        return $id;
    }

    /** Crée un jeton d'invitation ou de réinitialisation (les anciens du même type ne servent plus). */
    public function creerJeton(int $utilisateurId, string $type): string
    {
        $base = $this->ctx->base();
        $maintenant = Horloge::maintenant();
        $base->executer(
            'UPDATE lib_jetons SET utilise_le = ? WHERE utilisateur_id = ? AND type = ? AND utilise_le IS NULL',
            [$maintenant, $utilisateurId, $type]
        );
        $jeton = Securite::jeton();
        $base->inserer('lib_jetons', [
            'utilisateur_id' => $utilisateurId,
            'type' => $type,
            'jeton_hash' => Securite::hachage($jeton),
            'cree_le' => $maintenant,
            'expire_le' => Horloge::decale(self::DUREE_JETON),
        ]);

        return $jeton;
    }

    /**
     * Envoie l'invitation tout de suite (une erreur d'envoi est lancée pour
     * être signalée à l'écran). Renvoie le jeton pour l'outil en ligne de
     * commande, qui l'affiche en développement seulement.
     */
    public function inviter(int $utilisateurId, ?int $parUtilisateurId = null): string
    {
        $utilisateur = $this->charger($utilisateurId) ?? throw ErreurHttp::introuvable();
        $jeton = $this->creerJeton($utilisateurId, self::INVITATION);
        $this->ctx->courriels()->envoyerMaintenant('invitation', (string) $utilisateur['courriel'], [
            'jeton' => $jeton,
            'nom' => $utilisateur['nom'],
            'role' => $utilisateur['role'],
        ]);
        $this->ctx->journal()->noter($parUtilisateurId === null ? Journal::SYSTEME : Journal::EQUIPE, $parUtilisateurId, 'equipe.invitation', 'utilisateur', $utilisateurId);

        return $jeton;
    }

    /** Lien de réinitialisation, envoyé juste après la réponse (« mot de passe oublié »). */
    public function envoyerReinitialisation(int $utilisateurId): void
    {
        $utilisateur = $this->charger($utilisateurId) ?? throw ErreurHttp::introuvable();
        $jeton = $this->creerJeton($utilisateurId, self::REINITIALISATION);
        $this->ctx->courriels()->envoyerApresReponse('reinitialisation', (string) $utilisateur['courriel'], [
            'jeton' => $jeton,
            'nom' => $utilisateur['nom'],
        ]);
        $this->ctx->journal()->noter(Journal::SYSTEME, null, 'auth.reinitialisation_demandee', 'utilisateur', $utilisateurId);
    }

    /** Jeton valide (non utilisé, non expiré, compte actif) avec son membre, ou null. */
    public function jetonValide(mixed $jeton): ?array
    {
        if (!Securite::formeJeton($jeton)) {
            return null;
        }

        return $this->ctx->base()->ligne(
            'SELECT j.id AS jeton_id, j.type, u.* FROM lib_jetons j
               JOIN lib_utilisateurs u ON u.id = j.utilisateur_id
              WHERE j.jeton_hash = ? AND j.utilise_le IS NULL AND j.expire_le > ? AND u.actif = 1',
            [Securite::hachage((string) $jeton), Horloge::maintenant()]
        );
    }

    /**
     * Consomme un jeton d'invitation ou de réinitialisation et pose le mot de
     * passe. Toutes les sessions et les appareils de confiance sont fermés.
     */
    public function definirMotDePasse(mixed $jeton, string $motDePasse): void
    {
        $ligne = $this->jetonValide($jeton) ?? throw ErreurHttp::introuvable('Ce lien n\'est plus valable. Demandez-en un nouveau.');
        $probleme = MotsDePasse::probleme($motDePasse, [(string) $ligne['courriel'], (string) $ligne['nom']]);
        if ($probleme !== null) {
            throw ErreurHttp::validation(['mot_de_passe' => $probleme], $probleme);
        }
        $base = $this->ctx->base();
        $utilisateurId = (int) $ligne['id'];
        $base->transaction(function () use ($base, $ligne, $utilisateurId, $motDePasse): void {
            $maintenant = Horloge::maintenant();
            $pris = $base->executer('UPDATE lib_jetons SET utilise_le = ? WHERE id = ? AND utilise_le IS NULL', [$maintenant, (int) $ligne['jeton_id']]);
            if ($pris !== 1) {
                throw ErreurHttp::introuvable('Ce lien n\'est plus valable. Demandez-en un nouveau.');
            }
            $base->executer(
                'UPDATE lib_utilisateurs SET mot_de_passe_hash = ?, mot_de_passe_change_le = ? WHERE id = ?',
                [MotsDePasse::hacher($motDePasse), $maintenant, $utilisateurId]
            );
            $base->executer('UPDATE lib_jetons SET utilise_le = ? WHERE utilisateur_id = ? AND utilise_le IS NULL', [$maintenant, $utilisateurId]);
            $this->fermerAcces($utilisateurId);
            $this->ctx->journal()->noter(Journal::EQUIPE, $utilisateurId, 'auth.mot_de_passe', 'utilisateur', $utilisateurId, ['par' => $ligne['type']]);
            $this->ctx->signaler('equipe');
        });
    }

    /** Change le mot de passe d'un membre connecté ; ferme ses autres sessions et ses appareils. */
    public function changerMotDePasse(int $utilisateurId, string $motDePasse, int $sessionCourante): void
    {
        $utilisateur = $this->charger($utilisateurId) ?? throw ErreurHttp::introuvable();
        $probleme = MotsDePasse::probleme($motDePasse, [(string) $utilisateur['courriel'], (string) $utilisateur['nom']]);
        if ($probleme !== null) {
            throw ErreurHttp::validation(['nouveau' => $probleme], $probleme);
        }
        $base = $this->ctx->base();
        $base->transaction(function () use ($base, $utilisateurId, $motDePasse, $sessionCourante): void {
            $base->executer(
                'UPDATE lib_utilisateurs SET mot_de_passe_hash = ?, mot_de_passe_change_le = ? WHERE id = ?',
                [MotsDePasse::hacher($motDePasse), Horloge::maintenant(), $utilisateurId]
            );
            $this->ctx->sessions()->fermerUtilisateur($utilisateurId, $sessionCourante);
            $this->ctx->sessions()->revoquerAppareils($utilisateurId);
            $this->ctx->journal()->noter(Journal::EQUIPE, $utilisateurId, 'auth.mot_de_passe', 'utilisateur', $utilisateurId, ['par' => 'compte']);
        });
    }

    /** Ferme toutes les sessions et révoque les appareils de confiance (rôle, désactivation, mot de passe). */
    public function fermerAcces(int $utilisateurId): void
    {
        $this->ctx->sessions()->fermerUtilisateur($utilisateurId);
        $this->ctx->sessions()->revoquerAppareils($utilisateurId);
    }
}
