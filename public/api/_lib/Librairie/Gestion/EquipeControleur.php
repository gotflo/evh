<?php
declare(strict_types=1);

namespace Evh\Librairie\Gestion;

use Evh\Librairie\Socle\ErreurHttp;
use Evh\Librairie\Socle\Horloge;
use Evh\Librairie\Socle\Journal;
use Evh\Librairie\Socle\Permissions;
use Evh\Librairie\Socle\Reponse;
use Evh\Librairie\Socle\Sessions;

/**
 * Équipe et journal d'activité (API 6.9). Jamais moins d'un administrateur
 * actif ; personne ne se désactive soi-même ; un changement de rôle ou
 * d'activité ferme les sessions et les appareils de confiance.
 */
final class EquipeControleur extends ControleurGestion
{
    private const ENTITES = [
        'commande', 'paiement', 'livre', 'auteur', 'categorie', 'fournisseur', 'stock', 'reception', 'client',
        'alerte', 'caisse', 'depense', 'reglages', 'utilisateur',
    ];

    /** GET equipe */
    public function liste(): array
    {
        $lignes = $this->ctx->base()->lignes(
            "SELECT u.*,
                    (SELECT COUNT(*) FROM lib_sessions s WHERE s.utilisateur_id = u.id AND s.type = ? AND s.expire_le > ?
                        AND (s.expire_absolu_le IS NULL OR s.expire_absolu_le > ?)) AS sessions_actives
               FROM lib_utilisateurs u ORDER BY u.actif DESC, u.nom, u.id",
            [Sessions::GESTION, Horloge::maintenant(), Horloge::maintenant()]
        );

        return ['utilisateurs' => array_map(self::objet(...), $lignes)];
    }

    /** POST equipe/inviter (201 ; l'échec d'envoi est signalé sans annuler la création) */
    public function inviter(): Reponse
    {
        $v = $this->validateur();
        $nom = $v->texte('nom', 2, 120, true, false, null, 'le nom');
        $courriel = $v->courriel('courriel');
        $role = $v->choix('role', Permissions::ROLES, true, null, 'Choisissez un rôle.');
        $v->verifier();

        $equipe = $this->ctx->equipe();
        $this->ctx->limiteur()->exiger('equipe-inviter', (string) $this->moi(), 20, 3600);
        $id = (int) $this->ctx->base()->transaction(fn (): int => $equipe->creer((string) $nom, (string) $courriel, (string) $role, $this->moi()));
        $avertissement = null;
        try {
            $equipe->inviter($id, $this->moi());
        } catch (ErreurHttp $e) {
            throw $e;
        } catch (\Throwable $e) {
            $this->ctx->logger()->error('Librairie : invitation non envoyée', ['utilisateur_id' => $id, 'type' => $e::class]);
            $avertissement = "Le compte est créé, mais le courriel d'invitation n'est pas parti. Utilisez « Renvoyer l'invitation » dans un moment.";
        }

        return Reponse::json(['utilisateur' => $this->utilisateur($id), 'avertissement' => $avertissement], 201);
    }

    /** POST equipe/modifier */
    public function modifier(): array
    {
        $v = $this->validateur();
        $id = (int) $v->entier('id', 1, 2147483647);
        $nom = $v->present('nom') ? $v->texte('nom', 2, 120) : null;
        $role = $v->present('role') ? $v->choix('role', Permissions::ROLES, true, null, 'Choisissez un rôle.') : null;
        $actif = $v->present('actif') ? $v->booleen('actif', true) : null;
        $v->verifier();
        $moi = $this->moi();

        $base = $this->ctx->base();
        $base->transaction(function () use ($base, $id, $nom, $role, $actif, $moi): void {
            // Administrateurs verrouillés ensemble : deux retraits simultanés ne laissent jamais zéro administrateur.
            $base->lignes('SELECT id FROM lib_utilisateurs WHERE role = ? ORDER BY id FOR UPDATE', [Permissions::ADMINISTRATEUR]);
            $u = $base->ligne('SELECT * FROM lib_utilisateurs WHERE id = ? FOR UPDATE', [$id]) ?? throw ErreurHttp::introuvable('Ce compte est introuvable.');
            $nouveauRole = $role ?? $u['role'];
            $nouvelActif = $actif ?? ((int) $u['actif'] === 1);
            if ($id === $moi && !$nouvelActif) {
                throw ErreurHttp::conflit('Vous ne pouvez pas désactiver votre propre compte.', 'soi_meme');
            }
            $etaitAdmin = $u['role'] === Permissions::ADMINISTRATEUR && (int) $u['actif'] === 1;
            $resteAdmin = $nouveauRole === Permissions::ADMINISTRATEUR && $nouvelActif;
            if ($etaitAdmin && !$resteAdmin) {
                // Un administrateur invité qui n'a pas encore choisi son mot de passe ne compte pas (revue securite-gestion G4).
                $autres = $this->ctx->equipe()->autresAdministrateursActifs($id);
                if ($autres === 0) {
                    throw ErreurHttp::conflit("Il faut toujours au moins un administrateur actif. Nommez d'abord un autre administrateur.", 'dernier_admin');
                }
            }
            $changeAcces = $nouveauRole !== $u['role'] || $nouvelActif !== ((int) $u['actif'] === 1);
            $base->executer(
                'UPDATE lib_utilisateurs SET nom = ?, role = ?, actif = ? WHERE id = ?',
                [$nom ?? $u['nom'], $nouveauRole, $nouvelActif ? 1 : 0, $id]
            );
            if ($changeAcces) {
                $this->ctx->equipe()->fermerAcces($id);
            }
            $this->ctx->journal()->noter(Journal::EQUIPE, $moi, 'equipe.modifier', 'utilisateur', $id, array_filter([
                'role' => $nouveauRole !== $u['role'] ? $nouveauRole : null,
                'actif' => $nouvelActif !== ((int) $u['actif'] === 1) ? $nouvelActif : null,
                'nom' => $nom !== null && $nom !== $u['nom'] ? true : null,
            ], static fn ($valeur) => $valeur !== null));
            $this->ctx->signaler('equipe');
        });

        return ['utilisateur' => $this->utilisateur($id)];
    }

    /** POST equipe/renvoyer (invitation, ou réinitialisation si le compte est activé) */
    public function renvoyer(): array
    {
        $id = $this->idCorps();
        $u = $this->ctx->equipe()->charger($id) ?? throw ErreurHttp::introuvable('Ce compte est introuvable.');
        if ((int) $u['actif'] !== 1) {
            throw ErreurHttp::conflit("Ce compte est désactivé : réactivez-le d'abord.", 'inactif');
        }
        $this->ctx->limiteur()->exiger('equipe-renvoyer', (string) $id, 5, 3600, 'Plusieurs liens sont déjà partis pour cette personne. Réessayez dans une heure.');
        if ($u['mot_de_passe_hash'] === null) {
            try {
                $this->ctx->equipe()->inviter($id, $this->moi());
            } catch (ErreurHttp $e) {
                throw $e;
            } catch (\Throwable $e) {
                $this->ctx->logger()->error('Librairie : invitation non envoyée', ['utilisateur_id' => $id, 'type' => $e::class]);
                throw new ErreurHttp(502, "Le courriel n'a pas pu partir. Réessayez dans un moment.");
            }
        } else {
            $this->ctx->equipe()->envoyerReinitialisation($id);
        }
        $this->ctx->journal()->noter(Journal::EQUIPE, $this->moi(), 'equipe.renvoyer', 'utilisateur', $id);

        return [];
    }

    /** POST equipe/sessions/fermer */
    public function fermerSessions(): array
    {
        $id = $this->idCorps();
        $this->ctx->equipe()->charger($id) ?? throw ErreurHttp::introuvable('Ce compte est introuvable.');
        $this->ctx->base()->transaction(function () use ($id): void {
            $this->ctx->equipe()->fermerAcces($id);
            $this->ctx->journal()->noter(Journal::EQUIPE, $this->moi(), 'equipe.sessions_fermees', 'utilisateur', $id);
            $this->ctx->signaler('equipe');
        });

        return [];
    }

    /** GET journal */
    public function journal(): array
    {
        $pagination = $this->pagination(50);
        $conditions = [];
        $params = [];
        $utilisateur = $this->requete->parametreEntier('utilisateur_id');
        if ($utilisateur !== null && $utilisateur > 0) {
            $conditions[] = 'utilisateur_id = ?';
            $params[] = $utilisateur;
        }
        if (($entite = $this->choixParametre('entite', self::ENTITES)) !== null) {
            $conditions[] = 'entite = ?';
            $params[] = $entite;
        }
        $where = $conditions === [] ? '' : ' WHERE ' . implode(' AND ', $conditions);
        $base = $this->ctx->base();
        $total = (int) $base->valeur('SELECT COUNT(*) FROM lib_journal' . $where, $params);
        $lignes = $base->lignes(
            'SELECT * FROM lib_journal' . $where . ' ORDER BY id DESC LIMIT ' . $pagination['par_page'] . ' OFFSET ' . $pagination['decalage'],
            $params
        );

        return [
            'entrees' => $this->ctx->service(TexteJournal::class)->rediger($lignes),
            'pagination' => self::infosPagination($pagination, $total),
        ];
    }

    /** @return array<string, mixed> */
    private function utilisateur(int $id): array
    {
        $ligne = $this->ctx->base()->ligne(
            'SELECT u.*, (SELECT COUNT(*) FROM lib_sessions s WHERE s.utilisateur_id = u.id AND s.type = ? AND s.expire_le > ?) AS sessions_actives
               FROM lib_utilisateurs u WHERE u.id = ?',
            [Sessions::GESTION, Horloge::maintenant(), $id]
        ) ?? throw ErreurHttp::introuvable();

        return self::objet($ligne);
    }

    /** @return array<string, mixed> */
    private static function objet(array $u): array
    {
        return [
            'id' => (int) $u['id'],
            'nom' => $u['nom'],
            'courriel' => $u['courriel'],
            'role' => $u['role'],
            'role_libelle' => Permissions::LIBELLES[$u['role']] ?? $u['role'],
            'actif' => (int) $u['actif'] === 1,
            'invitation_en_attente' => $u['mot_de_passe_hash'] === null,
            'derniere_connexion_le' => Horloge::iso($u['derniere_connexion_le']),
            'cree_le' => Horloge::iso($u['cree_le']),
            'sessions_actives' => (int) $u['sessions_actives'],
        ];
    }
}
