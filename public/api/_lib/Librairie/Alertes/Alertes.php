<?php
declare(strict_types=1);

namespace Evh\Librairie\Alertes;

use Evh\Librairie\Catalogue\Catalogue;
use Evh\Librairie\Socle\Base;
use Evh\Librairie\Socle\Contexte;
use Evh\Librairie\Socle\ErreurHttp;
use Evh\Librairie\Socle\Horloge;
use Evh\Librairie\Socle\Journal;
use Evh\Librairie\Socle\Securite;

/**
 * Listes d'attente (« Prévenez-moi ») : inscription, retrait en un clic,
 * courriels « le livre est arrivé » mis en file quand le livre se récupère
 * de nouveau tout de suite (envoyés par lots de 50 par le Cron).
 */
final class Alertes
{
    public function __construct(private readonly Contexte $ctx)
    {
    }

    /** Durée de validité du lien de confirmation (purge au-delà). */
    public const DUREE_CONFIRMATION = '+7 days';
    /** Courriels de confirmation au plus par adresse et par 24 h. */
    public const CONFIRMATIONS_PAR_JOUR = 3;

    /**
     * Demande « Prévenez-moi » (API 8, 2026-12-05). Une personne connectée à
     * « Mes commandes » avec la même adresse est inscrite tout de suite (true).
     * Sinon un courriel de confirmation part, sauf si l'alerte est déjà active
     * ou si l'adresse a déjà reçu 3 confirmations en 24 h : false dans tous ces
     * cas, pour que la réponse ne dise rien de l'adresse.
     *
     * @param array<string, mixed>|null $clientConnecte fiche de la session « Mes commandes »
     */
    public function demander(int $livreId, string $courriel, ?string $prenom, ?array $clientConnecte): bool
    {
        $livre = $this->ctx->catalogue()->livre($livreId);
        if ($livre === null || $livre['statut'] !== 'publie') {
            throw ErreurHttp::introuvable("Ce livre n'est plus proposé à la librairie.");
        }
        if (in_array(Catalogue::disponibilite($livre), Catalogue::IMMEDIATES, true)) {
            throw ErreurHttp::conflit('Ce livre est disponible : vous pouvez le réserver dès maintenant.', 'disponible');
        }

        if ($clientConnecte !== null && hash_equals((string) $clientConnecte['courriel'], $courriel)) {
            $this->activer($livreId, $courriel, $prenom, (int) $clientConnecte['id']);
            return true;
        }

        $base = $this->ctx->base();
        $active = $base->valeur(
            'SELECT id FROM lib_alertes WHERE livre_id = ? AND courriel = ? AND notifiee_le IS NULL AND retiree_le IS NULL',
            [$livreId, $courriel]
        );
        if ($active !== null) {
            return false;
        }
        if ($this->ctx->limiteur()->essayer('alerte_confirmation', $courriel, self::CONFIRMATIONS_PAR_JOUR, 86400) === null) {
            return false;
        }
        $jeton = Securite::jeton();
        $maintenant = Horloge::maintenant();
        $base->inserer('lib_alerte_confirmations', [
            'livre_id' => $livreId,
            'courriel' => $courriel,
            'prenom' => $prenom,
            'jeton_hash' => Securite::hachage($jeton),
            'cree_le' => $maintenant,
            'expire_le' => Horloge::decale(self::DUREE_CONFIRMATION),
        ]);
        $this->ctx->courriels()->envoyerApresReponse('alerte_confirmation', $courriel, ['jeton' => $jeton, 'titre' => (string) $livre['titre'], 'collection' => $livre['collection'], 'tome' => $livre['tome']]);

        return false;
    }

    /**
     * Confirmation par le lien du courriel : l'alerte devient active (ou est
     * réactivée si elle avait été retirée ou envoyée). Lien à usage unique
     * (API.md section 8) : jeton faux, expiré ou déjà utilisé donne null.
     *
     * @return array{titre: string}|null
     */
    public function confirmer(mixed $jeton): ?array
    {
        if (!Securite::formeJeton($jeton)) {
            return null;
        }
        $base = $this->ctx->base();

        return $base->transaction(function () use ($base, $jeton): ?array {
            // Verrou sur la demande seule (jamais sur le livre, verrouillé par les commandes).
            $demande = $base->ligne('SELECT * FROM lib_alerte_confirmations WHERE jeton_hash = ? FOR UPDATE', [Securite::hachage((string) $jeton)]);
            if ($demande === null || $demande['utilise_le'] !== null || $demande['expire_le'] <= Horloge::maintenant()) {
                return null;
            }
            $titre = static fn (): array => ['titre' => (string) $base->valeur('SELECT titre FROM lib_livres WHERE id = ?', [(int) $demande['livre_id']])];
            $base->executer('UPDATE lib_alerte_confirmations SET utilise_le = ? WHERE id = ?', [Horloge::maintenant(), (int) $demande['id']]);
            $client = $this->ctx->clients()->parCourriel((string) $demande['courriel']);
            $this->activer((int) $demande['livre_id'], (string) $demande['courriel'], $demande['prenom'], isset($client['id']) ? (int) $client['id'] : null);

            return $titre();
        });
    }

    /** Inscrit, ou réinscrit une alerte envoyée ou retirée. Rien à faire si elle est déjà active. */
    private function activer(int $livreId, string $courriel, ?string $prenom, ?int $clientId): void
    {
        $base = $this->ctx->base();
        $base->transaction(function () use ($base, $livreId, $courriel, $prenom, $clientId): void {
            $maintenant = Horloge::maintenant();
            $existante = $base->ligne('SELECT * FROM lib_alertes WHERE livre_id = ? AND courriel = ? FOR UPDATE', [$livreId, $courriel]);
            if ($existante !== null) {
                if ($existante['notifiee_le'] !== null || $existante['retiree_le'] !== null) {
                    $base->executer(
                        'UPDATE lib_alertes SET notifiee_le = NULL, retiree_le = NULL, cree_le = ?, prenom = COALESCE(?, prenom), client_id = COALESCE(client_id, ?) WHERE id = ?',
                        [$maintenant, $prenom, $clientId, (int) $existante['id']]
                    );
                    $this->ctx->journal()->noter(Journal::CLIENT, null, 'alerte.inscrire', 'alerte', (int) $existante['id'], ['livre_id' => $livreId]);
                }
                return;
            }
            try {
                $id = $base->inserer('lib_alertes', [
                    'livre_id' => $livreId,
                    'client_id' => $clientId,
                    'courriel' => $courriel,
                    'prenom' => $prenom,
                    // Jeton provisoire jamais envoyé : le vrai part avec le courriel.
                    'jeton_hash' => Securite::hachage(Securite::jeton()),
                    'cree_le' => $maintenant,
                ]);
                $this->ctx->journal()->noter(Journal::CLIENT, null, 'alerte.inscrire', 'alerte', $id, ['livre_id' => $livreId]);
            } catch (\PDOException $e) {
                // Inscrite au même instant par une autre requête : rien de plus à faire.
                if (!Base::estDoublon($e)) {
                    throw $e;
                }
            }
        });
    }

    /** Retrait par le lien du courriel. @return array{titre: string}|null */
    public function retirerParJeton(mixed $jeton): ?array
    {
        if (!Securite::formeJeton($jeton)) {
            return null;
        }
        $alerte = $this->ctx->base()->ligne(
            'SELECT a.id, a.retiree_le, l.titre FROM lib_alertes a JOIN lib_livres l ON l.id = a.livre_id WHERE a.jeton_hash = ?',
            [Securite::hachage((string) $jeton)]
        );
        if ($alerte === null) {
            return null;
        }
        if ($alerte['retiree_le'] === null) {
            $this->ctx->base()->executer('UPDATE lib_alertes SET retiree_le = ? WHERE id = ?', [Horloge::maintenant(), (int) $alerte['id']]);
        }

        return ['titre' => $alerte['titre']];
    }

    /**
     * Alertes en cours d'un client (par sa fiche ou son courriel).
     *
     * @return list<array<string, mixed>>
     */
    public function pourClient(array $client): array
    {
        $select = str_replace('SELECT l.*,', 'SELECT al.id AS alerte_id, al.cree_le AS alerte_cree_le, l.*,', Catalogue::SELECT);

        return $this->ctx->base()->lignes(
            $select . "
               JOIN lib_alertes al ON al.livre_id = l.id
              WHERE (al.client_id = ? OR al.courriel = ?) AND al.retiree_le IS NULL AND al.notifiee_le IS NULL
                AND l.statut = 'publie'
              ORDER BY al.cree_le DESC",
            [(int) $client['id'], $client['courriel']]
        );
    }

    /** Retire une alerte d'un client ; false si elle n'est pas à lui. */
    public function retirerPourClient(int $alerteId, array $client): bool
    {
        return $this->ctx->base()->executer(
            'UPDATE lib_alertes SET retiree_le = ? WHERE id = ? AND (client_id = ? OR courriel = ?) AND retiree_le IS NULL',
            [Horloge::maintenant(), $alerteId, (int) $client['id'], $client['courriel']]
        ) === 1;
    }

    /**
     * Met en file un courriel pour chaque personne qui attend ce livre
     * (marquée notifiée tout de suite : elle ne reçoit qu'un courriel).
     *
     * @return int nombre de courriels mis en file
     */
    public function notifierLivre(int $livreId, ?int $utilisateurId = null): int
    {
        $base = $this->ctx->base();

        return (int) $base->transaction(function () use ($base, $livreId, $utilisateurId): int {
            $alertes = $base->lignes(
                'SELECT id, courriel FROM lib_alertes WHERE livre_id = ? AND notifiee_le IS NULL AND retiree_le IS NULL ORDER BY cree_le, id FOR UPDATE',
                [$livreId]
            );
            if ($alertes === []) {
                return 0;
            }
            $maintenant = Horloge::maintenant();
            foreach ($alertes as $alerte) {
                $base->executer('UPDATE lib_alertes SET notifiee_le = ? WHERE id = ?', [$maintenant, (int) $alerte['id']]);
                $this->ctx->courriels()->mettreEnFile('alerte_dispo', (string) $alerte['courriel'], ['alerte_id' => (int) $alerte['id']], [], false);
            }
            $this->ctx->journal()->noter(
                $utilisateurId !== null ? Journal::EQUIPE : Journal::SYSTEME,
                $utilisateurId,
                'alerte.notifier',
                'livre',
                $livreId,
                ['nombre' => count($alertes)]
            );

            return count($alertes);
        });
    }

    /**
     * Cron : livres attendus qui se récupèrent maintenant tout de suite
     * (date de sortie passée, stock rentré sans attribution...).
     *
     * @return int nombre de courriels mis en file
     */
    public function verifierLivresAttendus(): int
    {
        $total = 0;
        $livres = $this->ctx->base()->lignes(
            Catalogue::SELECT . " WHERE l.statut = 'publie' AND EXISTS (
                SELECT 1 FROM lib_alertes al WHERE al.livre_id = l.id AND al.notifiee_le IS NULL AND al.retiree_le IS NULL)"
        );
        foreach ($livres as $livre) {
            if (in_array(Catalogue::disponibilite($livre), Catalogue::IMMEDIATES, true)) {
                $total += $this->notifierLivre((int) $livre['id']);
            }
        }

        return $total;
    }
}
