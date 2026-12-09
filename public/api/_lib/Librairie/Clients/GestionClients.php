<?php
declare(strict_types=1);

namespace Evh\Librairie\Clients;

use Evh\Librairie\Catalogue\Catalogue;
use Evh\Librairie\Commandes\Commandes;
use Evh\Librairie\Compta\Compta;
use Evh\Librairie\Socle\Base;
use Evh\Librairie\Socle\Contexte;
use Evh\Librairie\Socle\ErreurHttp;
use Evh\Librairie\Socle\Horloge;
use Evh\Librairie\Socle\Journal;

/**
 * Clients, fils de messages et listes d'attente dans la gestion (API 6.7).
 *
 * Anonymisation (Loi 25, PLAN 6 et API 8) : les coordonnées et les textes
 * libres qui peuvent nommer le client disparaissent partout (fiche,
 * instantanés et motif d'annulation des commandes, messages du client et de
 * l'équipe, référence, note et motif des paiements et de leurs
 * contre-écritures, file des courriels, listes d'attente et leurs
 * confirmations, codes). Montants, modes, dates, lignes et journal des
 * ventes restent : les écritures comptables sont gardées sans données
 * personnelles.
 */
final class GestionClients
{
    public const CONFIRMATION = 'ANONYMISER';
    public const MESSAGE_RETIRE = 'Message retiré (client anonymisé).';
    public const MOTIF_RETIRE = 'Motif retiré (client anonymisé).';
    /** Personnes renvoyées au plus par livre dans les listes d'attente (les compteurs restent exacts). */
    public const MAX_PERSONNES_PAR_LIVRE = 500;

    public function __construct(private readonly Contexte $ctx)
    {
    }

    /** @return array{clients: list<array<string, mixed>>, total: int} */
    public function liste(?string $q, int $limite, int $decalage): array
    {
        $where = '';
        $params = [];
        if ($q !== null) {
            $like = Base::like($q);
            // Un numéro se retrouve quelle que soit sa forme (4185550123 ou 418 555-0123).
            $chiffres = Base::chiffresRecherche($q);
            $where = " WHERE (cl.courriel LIKE ? OR cl.prenom LIKE ? OR cl.nom LIKE ? OR CONCAT_WS(' ', cl.prenom, cl.nom) LIKE ? OR cl.telephone LIKE ?"
                . ($chiffres !== null ? " OR REGEXP_REPLACE(COALESCE(cl.telephone, ''), '[^0-9]', '') LIKE ?" : '') . ')';
            $params = [$like, $like, $like, $like, $like];
            if ($chiffres !== null) {
                $params[] = '%' . $chiffres . '%';
            }
        }
        $base = $this->ctx->base();
        $total = (int) $base->valeur('SELECT COUNT(*) FROM lib_clients cl' . $where, $params);
        $lignes = $base->lignes(
            "SELECT cl.*, COUNT(c.id) AS nb_commandes,
                    COALESCE(SUM(CASE WHEN c.statut <> 'annulee' THEN c.paye_cents ELSE 0 END), 0) AS total_cents,
                    MAX(c.cree_le) AS derniere
               FROM lib_clients cl LEFT JOIN lib_commandes c ON c.client_id = cl.id" . $where . '
              GROUP BY cl.id
              ORDER BY MAX(c.cree_le) IS NULL, MAX(c.cree_le) DESC, cl.id DESC
              LIMIT ' . $limite . ' OFFSET ' . $decalage,
            $params
        );

        return ['clients' => array_map(self::resume(...), $lignes), 'total' => $total];
    }

    /** @return array<string, mixed> */
    private static function resume(array $c): array
    {
        $anonyme = $c['anonymise_le'] !== null;

        return [
            'id' => (int) $c['id'],
            'prenom' => $c['prenom'],
            'nom' => $c['nom'],
            'courriel' => $anonyme ? null : $c['courriel'],
            'telephone' => $c['telephone'],
            'nb_commandes' => (int) $c['nb_commandes'],
            'total_cents' => (int) $c['total_cents'],
            'derniere_commande_le' => Horloge::iso($c['derniere']),
            'anonymise' => $anonyme,
        ];
    }

    /**
     * Fiche client : objet, commandes (lignes de lib_commandes) et alertes.
     *
     * @return array{client: array<string, mixed>, commandes: list<array<string, mixed>>, alertes: list<array<string, mixed>>}
     */
    public function detail(int $id): array
    {
        $base = $this->ctx->base();
        $client = $base->ligne(
            "SELECT cl.*, COUNT(c.id) AS nb_commandes,
                    COALESCE(SUM(CASE WHEN c.statut <> 'annulee' THEN c.paye_cents ELSE 0 END), 0) AS total_cents,
                    MAX(c.cree_le) AS derniere
               FROM lib_clients cl LEFT JOIN lib_commandes c ON c.client_id = cl.id
              WHERE cl.id = ? GROUP BY cl.id",
            [$id]
        ) ?? throw ErreurHttp::introuvable('Ce client est introuvable.');

        $objet = self::resume($client) + [
            'note_interne' => $client['note_interne'],
            'cree_le' => Horloge::iso($client['cree_le']),
            'anonymise_le' => Horloge::iso($client['anonymise_le']),
        ];
        $commandes = $base->lignes('SELECT * FROM lib_commandes WHERE client_id = ? ORDER BY cree_le DESC, id DESC LIMIT 200', [$id]);
        $alertes = $base->lignes(
            'SELECT a.id, a.livre_id, a.cree_le, a.notifiee_le, a.retiree_le, l.titre
               FROM lib_alertes a JOIN lib_livres l ON l.id = a.livre_id
              WHERE a.client_id = ? OR a.courriel = ?
              ORDER BY a.cree_le DESC LIMIT 200',
            [$id, $client['courriel']]
        );

        return [
            'client' => $objet,
            'commandes' => $commandes,
            'alertes' => array_map(static fn (array $a) => [
                'id' => (int) $a['id'],
                'livre_id' => (int) $a['livre_id'],
                'titre' => $a['titre'],
                'cree_le' => Horloge::iso($a['cree_le']),
                'notifiee_le' => Horloge::iso($a['notifiee_le']),
                'retiree_le' => Horloge::iso($a['retiree_le']),
            ], $alertes),
        ];
    }

    public function noter(int $id, ?string $note, int $utilisateurId): void
    {
        $base = $this->ctx->base();
        $base->transaction(function () use ($base, $id, $note, $utilisateurId): void {
            if ($base->valeur('SELECT id FROM lib_clients WHERE id = ? FOR UPDATE', [$id]) === null) {
                throw ErreurHttp::introuvable('Ce client est introuvable.');
            }
            $base->executer('UPDATE lib_clients SET note_interne = ?, modifie_le = ? WHERE id = ?', [$note, Horloge::maintenant(), $id]);
            $this->ctx->journal()->noter(Journal::EQUIPE, $utilisateurId, 'client.note', 'client', $id);
        });
    }

    /**
     * Anonymise un client (refus 409 si une commande est encore active).
     * Les montants, les lignes et le journal des ventes restent tels quels.
     */
    public function anonymiser(int $id, int $utilisateurId): void
    {
        $base = $this->ctx->base();
        $base->transaction(function () use ($base, $id, $utilisateurId): void {
            $client = $base->ligne('SELECT * FROM lib_clients WHERE id = ? FOR UPDATE', [$id]) ?? throw ErreurHttp::introuvable('Ce client est introuvable.');
            if ($client['anonymise_le'] !== null) {
                throw ErreurHttp::conflit('Ce client est déjà anonymisé.', 'etat');
            }
            $courriel = (string) $client['courriel'];
            $actives = $base->colonne(
                'SELECT reference FROM lib_commandes WHERE (client_id = ? OR client_courriel = ?) AND statut IN (?, ?, ?) ORDER BY id FOR UPDATE',
                [$id, $courriel, Commandes::RECUE, Commandes::EN_ATTENTE, Commandes::PRETE]
            );
            if ($actives !== []) {
                throw ErreurHttp::conflit(
                    'Ce client a encore une commande en cours (' . implode(', ', array_slice($actives, 0, 5)) . '). Remettez-la ou annulez-la d\'abord.',
                    'commande_active',
                    ['commandes' => $actives]
                );
            }
            $maintenant = Horloge::maintenant();
            $anonyme = 'anonyme-' . $id . '@anonyme.invalid';
            // Courriel en file : plus de destinataire réel, de paramètres ni d'erreur
            // (qui peut citer l'adresse) ; ce qui n'est pas parti ne partira plus.
            $neutraliser = "parametres = NULL, derniere_erreur = NULL, statut = IF(statut IN ('en_attente', 'echec'), 'abandonne', statut)";

            $commandes = array_map('intval', $base->colonne('SELECT id FROM lib_commandes WHERE client_id = ? OR client_courriel = ? FOR UPDATE', [$id, $courriel]));
            if ($commandes !== []) {
                $marques = Base::marques(count($commandes));
                $base->executer(
                    "UPDATE lib_commandes SET client_prenom = NULL, client_nom = NULL, client_courriel = NULL, client_telephone = NULL,
                            note_client = NULL, note_interne = NULL, motif_annulation = NULL, ip_hmac = NULL, modifie_le = ?, version = version + 1
                      WHERE id IN ({$marques})",
                    [$maintenant, ...$commandes]
                );
                // Messages du client et de l'équipe : un message de l'équipe peut nommer le client.
                $base->executer(
                    "UPDATE lib_messages SET texte = ? WHERE commande_id IN ({$marques})",
                    [self::MESSAGE_RETIRE, ...$commandes]
                );
                // Paiements et contre-écritures : montant, mode, date et commande restent ;
                // les textes libres (nom sur un chèque, note, motif) disparaissent.
                $base->executer(
                    "UPDATE lib_paiements SET reference = NULL, note = NULL, motif = IF(motif IS NULL, NULL, ?) WHERE commande_id IN ({$marques})",
                    [self::MOTIF_RETIRE, ...$commandes]
                );
                $base->executer(
                    "UPDATE lib_commande_jetons SET revoque_le = ? WHERE revoque_le IS NULL AND commande_id IN ({$marques})",
                    [$maintenant, ...$commandes]
                );
                // Tous les courriels de ces commandes, y compris les avis à l'équipe ;
                // seule l'adresse du client est remplacée.
                $base->executer(
                    "UPDATE lib_courriels SET destinataire = IF(destinataire = ?, ?, destinataire), {$neutraliser}
                      WHERE commande_id IN ({$marques})",
                    [$courriel, $anonyme, ...$commandes]
                );
            }
            $base->executer("UPDATE lib_courriels SET destinataire = ?, {$neutraliser} WHERE destinataire = ?", [$anonyme, $courriel]);

            $adresses = [$courriel => true];
            foreach ($base->lignes('SELECT id, courriel FROM lib_alertes WHERE client_id = ? OR courriel = ? ORDER BY id FOR UPDATE', [$id, $courriel]) as $alerte) {
                $alerteId = (int) $alerte['id'];
                $adresses[(string) $alerte['courriel']] = true;
                $remplacement = 'anonyme-' . $id . '-' . $alerteId . '@anonyme.invalid';
                $base->executer(
                    'UPDATE lib_alertes SET courriel = ?, prenom = NULL, client_id = NULL, jeton_hash = ?, retiree_le = COALESCE(retiree_le, ?) WHERE id = ?',
                    [$remplacement, hash('sha256', random_bytes(32)), $maintenant, $alerteId]
                );
                $base->executer("UPDATE lib_courriels SET destinataire = ?, {$neutraliser} WHERE alerte_id = ?", [$remplacement, $alerteId]);
            }
            $adresses = array_keys($adresses);
            $marquesAdresses = Base::marques(count($adresses));
            // Demandes d'alerte pas encore confirmées, et codes de « Mes commandes ».
            $base->executer("DELETE FROM lib_alerte_confirmations WHERE courriel IN ({$marquesAdresses})", $adresses);
            $base->executer("DELETE FROM lib_codes WHERE type = 'client' AND cible IN ({$marquesAdresses})", $adresses);
            $this->ctx->sessions()->fermerClient($id);
            $base->executer(
                'UPDATE lib_clients SET courriel = ?, prenom = NULL, nom = NULL, telephone = NULL, note_interne = NULL, anonymise_le = ?, modifie_le = ? WHERE id = ?',
                [$anonyme, $maintenant, $maintenant, $id]
            );
            $this->ctx->journal()->noter(Journal::EQUIPE, $utilisateurId, 'client.anonymiser', 'client', $id, ['commandes' => count($commandes)]);
            $this->ctx->signaler('commandes', 'messages');
        });
    }

    // ---------------------------------------------------------------- messages

    /**
     * Fils de messages, le plus récent d'abord (un fil par commande).
     *
     * @return list<array<string, mixed>>
     */
    public function fils(bool $nonLus): array
    {
        $base = $this->ctx->base();
        $lignes = $base->lignes(
            "SELECT c.id, c.reference, c.client_id, c.client_prenom, c.client_nom, c.client_courriel,
                    m.auteur, m.texte, m.cree_le, u.nom AS utilisateur_nom,
                    (SELECT COUNT(*) FROM lib_messages n WHERE n.commande_id = c.id AND n.auteur = 'client' AND n.lu_le IS NULL) AS non_lus
               FROM lib_messages m
               JOIN lib_commandes c ON c.id = m.commande_id
               LEFT JOIN lib_utilisateurs u ON u.id = m.utilisateur_id
              WHERE m.id = (SELECT MAX(d.id) FROM lib_messages d WHERE d.commande_id = m.commande_id)" .
            ($nonLus ? " AND EXISTS (SELECT 1 FROM lib_messages n WHERE n.commande_id = c.id AND n.auteur = 'client' AND n.lu_le IS NULL)" : '') . '
              ORDER BY m.cree_le DESC, m.id DESC
              LIMIT 200'
        );

        return array_map(static fn (array $l) => [
            'commande' => ['id' => (int) $l['id'], 'reference' => $l['reference'], 'client' => self::clientDuFil($l)],
            'dernier' => [
                'auteur' => $l['auteur'],
                // Nom du membre de l'équipe (comme dans commandes/detail) ; null pour un message du client.
                'nom' => $l['auteur'] === 'equipe' ? ($l['utilisateur_nom'] ?? 'La librairie') : null,
                'texte' => mb_substr((string) $l['texte'], 0, 300),
                'date' => Horloge::iso($l['cree_le']),
            ],
            'non_lus' => (int) $l['non_lus'],
        ], $lignes);
    }

    /**
     * Client d'un fil de messages : l'objet de Compta::client() plus le prénom
     * de la commande (null s'il n'y en a pas, par exemple après anonymisation).
     *
     * @return array{id: ?int, nom: string, prenom: ?string}|null
     */
    private static function clientDuFil(array $l): ?array
    {
        $client = Compta::client($l);
        if ($client === null) {
            return null;
        }
        $prenom = trim((string) ($l['client_prenom'] ?? ''));

        return $client + ['prenom' => $prenom === '' ? null : $prenom];
    }

    // ---------------------------------------------------------------- listes d'attente

    /**
     * Livres attendus avec les personnes inscrites : compteurs exacts, et au
     * plus MAX_PERSONNES_PAR_LIVRE personnes par livre (les plus anciennes
     * inscriptions d'abord).
     *
     * @return list<array<string, mixed>>
     */
    public function alertes(): array
    {
        $base = $this->ctx->base();
        $compteurs = [];
        foreach ($base->lignes(
            'SELECT livre_id, SUM(notifiee_le IS NULL) AS en_attente, SUM(notifiee_le IS NOT NULL) AS notifiees
               FROM lib_alertes WHERE retiree_le IS NULL GROUP BY livre_id'
        ) as $ligne) {
            $compteurs[(int) $ligne['livre_id']] = ['en_attente' => (int) $ligne['en_attente'], 'notifiees' => (int) $ligne['notifiees']];
        }
        if ($compteurs === []) {
            return [];
        }
        $parLivre = [];
        foreach ($base->lignes(
            'SELECT id, livre_id, prenom, courriel, cree_le, notifiee_le FROM (
                SELECT id, livre_id, prenom, courriel, cree_le, notifiee_le,
                       ROW_NUMBER() OVER (PARTITION BY livre_id ORDER BY cree_le, id) AS rang
                  FROM lib_alertes WHERE retiree_le IS NULL
             ) a WHERE rang <= ' . self::MAX_PERSONNES_PAR_LIVRE . ' ORDER BY livre_id, cree_le, id'
        ) as $a) {
            $parLivre[(int) $a['livre_id']][] = $a;
        }
        $catalogue = $this->ctx->catalogue();
        $livres = $base->lignes(
            Catalogue::SELECT . ' WHERE l.id IN (' . Base::marques(count($compteurs)) . ')',
            array_keys($compteurs)
        );
        $resultat = [];
        foreach ($livres as $livre) {
            $personnes = $parLivre[(int) $livre['id']] ?? [];
            $resultat[] = [
                'livre' => $catalogue->carte($livre),
                'en_attente' => $compteurs[(int) $livre['id']]['en_attente'],
                'notifiees' => $compteurs[(int) $livre['id']]['notifiees'],
                'personnes' => array_map(static fn (array $a) => [
                    'id' => (int) $a['id'],
                    'prenom' => $a['prenom'],
                    'courriel' => $a['courriel'],
                    'cree_le' => Horloge::iso($a['cree_le']),
                    'notifiee_le' => Horloge::iso($a['notifiee_le']),
                ], $personnes),
            ];
        }
        usort($resultat, static fn (array $a, array $b) => [$b['en_attente'], $a['livre']['titre']] <=> [$a['en_attente'], $b['livre']['titre']]);

        return $resultat;
    }

    /** Prévient les personnes en attente d'un livre redevenu réservable. */
    public function notifier(int $livreId, int $utilisateurId): int
    {
        $livre = $this->ctx->catalogue()->livre($livreId) ?? throw ErreurHttp::introuvable('Ce livre est introuvable.');
        if ($livre['statut'] !== 'publie' || !Catalogue::commandable($livre)) {
            throw ErreurHttp::conflit("Ce livre ne peut pas encore être réservé : personne n'est prévenu pour l'instant.", 'etat');
        }

        return $this->ctx->alertes()->notifierLivre($livreId, $utilisateurId);
    }
}
