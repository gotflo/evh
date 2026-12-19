<?php
declare(strict_types=1);

namespace Evh\Librairie\Caisse;

use Evh\Librairie\Catalogue\Catalogue;
use Evh\Librairie\Catalogue\Couvertures;
use Evh\Librairie\Catalogue\Edition;
use Evh\Librairie\Commandes\Commandes;
use Evh\Librairie\Commandes\Paiements;
use Evh\Librairie\Socle\Contexte;
use Evh\Librairie\Socle\ErreurHttp;
use Evh\Librairie\Socle\Horloge;
use Evh\Librairie\Socle\Identite;
use Evh\Librairie\Socle\Journal;
use Evh\Librairie\Socle\Permissions;
use Evh\Librairie\Socle\Validateur;
use Evh\Librairie\Stock\Remises;

/**
 * Caisse du comptoir (API 6.6, PLAN 5.6) : une seule session ouverte à la
 * fois, ventes directes (commande « comptoir » créée et remise d'un coup),
 * retrait d'une commande prête avec paiement, clôture avec comptant compté.
 *
 * Comptant attendu = fond + encaissements comptant - remboursements comptant
 * de la session (contre-écritures comprises). Seul le montant appliqué est
 * enregistré ; la monnaie rendue ne l'est jamais.
 *
 * Verrous : la ligne « caisse » de lib_compteurs sérialise ouverture et
 * clôture ; une vente verrouille les livres (id croissant), puis la session.
 */
final class Caisse
{
    public const MAX_LIGNES = 30;
    public const MAX_PAIEMENTS = 6;
    public const MAX_MONTANT = 10_000_000;

    public function __construct(private readonly Contexte $ctx)
    {
    }

    // ---------------------------------------------------------------- sessions

    /** Session ouverte (objet SessionCaisse), ou null. @return array<string, mixed>|null */
    public function ouverte(): ?array
    {
        $session = $this->ctx->paiements()->caisseOuverte();

        return $session === null ? null : $this->objet($session);
    }

    /** @return array<string, mixed> SessionCaisse */
    public function ouvrir(int $fond, int $utilisateurId): array
    {
        $base = $this->ctx->base();
        $id = (int) $base->transaction(function () use ($base, $fond, $utilisateurId): int {
            $this->verrouCaisse();
            if ($this->ctx->paiements()->caisseOuverte(true) !== null) {
                throw ErreurHttp::conflit('La caisse est déjà ouverte. Rechargez la page pour la retrouver.', 'caisse_ouverte');
            }
            $id = $base->inserer('lib_caisse_sessions', [
                'ouverte_par' => $utilisateurId,
                'ouverte_le' => Horloge::maintenant(),
                'fond_initial_cents' => $fond,
            ]);
            $this->ctx->journal()->noter(Journal::EQUIPE, $utilisateurId, 'caisse.ouvrir', 'caisse', $id, ['fond_initial_cents' => $fond]);
            $this->ctx->signaler('compta');

            return $id;
        });

        return $this->objet($base->ligne('SELECT * FROM lib_caisse_sessions WHERE id = ?', [$id]));
    }

    /** @return array<string, mixed> SessionCaisse fermée */
    public function fermer(int $compte, ?string $note, int $utilisateurId): array
    {
        $base = $this->ctx->base();
        $id = (int) $base->transaction(function () use ($base, $compte, $note, $utilisateurId): int {
            $this->verrouCaisse();
            $session = $this->ctx->paiements()->caisseOuverte(true)
                ?? throw ErreurHttp::conflit("La caisse n'est pas ouverte.", 'caisse_fermee');
            $id = (int) $session['id'];
            // Lu après les verrous : les ventes déjà validées sont comptées.
            $attendu = $this->comptantAttendu($session);
            $ecart = $compte - $attendu;
            if ($ecart !== 0 && $note === null) {
                throw ErreurHttp::validation(['note' => "Il y a un écart : ajoutez un mot pour l'expliquer, même « inconnu »."]);
            }
            $base->executer(
                'UPDATE lib_caisse_sessions
                    SET fermee_par = ?, fermee_le = ?, comptant_attendu_cents = ?, comptant_compte_cents = ?, ecart_cents = ?, note = ?
                  WHERE id = ?',
                [$utilisateurId, Horloge::maintenant(), $attendu, $compte, $ecart, $note, $id]
            );
            $this->ctx->journal()->noter(Journal::EQUIPE, $utilisateurId, 'caisse.fermer', 'caisse', $id, [
                'attendu_cents' => $attendu, 'compte_cents' => $compte, 'ecart_cents' => $ecart,
            ]);
            $this->ctx->signaler('compta');

            return $id;
        });

        return $this->objet($base->ligne('SELECT * FROM lib_caisse_sessions WHERE id = ?', [$id]));
    }

    /**
     * Sessions, les plus récentes d'abord. Avec $du et $au : seulement les
     * sessions fermées dans la période (clôtures de la comptabilité).
     *
     * @return array{sessions: list<array<string, mixed>>, total: int}
     */
    public function sessions(int $limite, int $decalage, ?string $du = null, ?string $au = null): array
    {
        $base = $this->ctx->base();
        $where = '';
        $params = [];
        if ($du !== null && $au !== null) {
            $where = 'WHERE fermee_le >= ? AND fermee_le < ?';
            $params = [$du . ' 00:00:00', Horloge::decale('+1 day', $au . ' 00:00:00')];
        }
        $total = (int) $base->valeur("SELECT COUNT(*) FROM lib_caisse_sessions {$where}", $params);
        $lignes = $base->lignes("SELECT * FROM lib_caisse_sessions {$where} ORDER BY id DESC LIMIT " . max(1, $limite) . ' OFFSET ' . max(0, $decalage), $params);

        return ['sessions' => array_map($this->objet(...), $lignes), 'total' => $total];
    }

    /**
     * Objet SessionCaisse. Les ventes sont celles du journal des ventes
     * pendant la session (montants nets, retours déduits).
     *
     * @return array<string, mixed>
     */
    public function objet(array $s): array
    {
        $base = $this->ctx->base();
        $id = (int) $s['id'];
        $fin = $s['fermee_le'] ?? Horloge::maintenant();
        $ventes = $base->ligne(
            "SELECT COALESCE(SUM(montant_net_cents), 0) AS montant, COUNT(DISTINCT CASE WHEN type = 'remise' THEN commande_id END) AS nb
               FROM lib_ventes WHERE cree_le >= ? AND cree_le <= ?",
            [$s['ouverte_le'], $fin]
        );
        $encaisse = array_fill_keys(Paiements::MODES, 0);
        $rembourseComptant = 0;
        foreach ($base->lignes(
            'SELECT type, mode, COALESCE(SUM(montant_cents), 0) AS total FROM lib_paiements WHERE caisse_session_id = ? GROUP BY type, mode',
            [$id]
        ) as $ligne) {
            if ($ligne['type'] === 'encaissement' && isset($encaisse[$ligne['mode']])) {
                $encaisse[$ligne['mode']] += (int) $ligne['total'];
            } elseif ($ligne['type'] === 'remboursement' && $ligne['mode'] === 'comptant') {
                $rembourseComptant += (int) $ligne['total'];
            }
        }
        $noms = $this->noms([(int) $s['ouverte_par'], (int) ($s['fermee_par'] ?? 0)]);
        $fermee = $s['fermee_le'] !== null;

        return [
            'id' => $id,
            'ouverte_le' => Horloge::iso($s['ouverte_le']),
            'ouverte_par' => $noms[(int) $s['ouverte_par']] ?? null,
            'fond_initial_cents' => (int) $s['fond_initial_cents'],
            'ventes_cents' => (int) $ventes['montant'],
            'nb_ventes' => (int) $ventes['nb'],
            'encaisse' => $encaisse,
            'rembourse_comptant_cents' => $rembourseComptant,
            'comptant_attendu_cents' => $fermee && $s['comptant_attendu_cents'] !== null
                ? (int) $s['comptant_attendu_cents']
                : (int) $s['fond_initial_cents'] + $encaisse['comptant'] - $rembourseComptant,
            'fermee_le' => Horloge::iso($s['fermee_le']),
            'fermee_par' => $fermee ? ($noms[(int) $s['fermee_par']] ?? null) : null,
            'comptant_compte_cents' => $s['comptant_compte_cents'] === null ? null : (int) $s['comptant_compte_cents'],
            'ecart_cents' => $s['ecart_cents'] === null ? null : (int) $s['ecart_cents'],
            'note' => $s['note'],
        ];
    }

    // ---------------------------------------------------------------- écran de caisse

    /** Livres vendables au comptoir. @return list<array<string, mixed>> */
    public function livres(): array
    {
        $livres = $this->ctx->base()->lignes(Catalogue::SELECT . " WHERE l.statut = 'publie' ORDER BY l.titre");

        return array_map(static fn (array $l) => [
            'id' => (int) $l['id'],
            'titre' => $l['titre'],
            'auteur' => $l['auteur_nom'],
            'collection' => $l['collection'],
            'tome' => $l['tome'] === null ? null : (int) $l['tome'],
            'isbn' => $l['isbn'],
            'prix_cents' => Catalogue::prix($l),
            'disponible' => Catalogue::disponible($l),
            'suivi_stock' => (int) $l['suivi_stock'] === 1,
            'couverture' => Couvertures::objet($l),
        ], $livres);
    }

    // ---------------------------------------------------------------- vente directe

    /**
     * Vente au comptoir (idempotente).
     *
     * @param array<string, mixed> $corps
     * @return array{commande_id: int, monnaie_cents: int, rejeu: bool}
     */
    public function vendre(array $corps, Identite $identite): array
    {
        $v = new Validateur($corps);
        $cle = $v->uuid('cle_idempotence');
        $lignesBrutes = $v->liste('lignes', 1, self::MAX_LIGNES, 'lignes', 'Ajoutez au moins un livre (' . self::MAX_LIGNES . ' au plus).') ?? [];
        $rabais = $v->entier('rabais_cents', 0, self::MAX_MONTANT, false) ?? 0;
        $envoyerRecu = $v->booleen('envoyer_recu');
        $client = ['prenom' => null, 'nom' => null, 'courriel' => null, 'telephone' => null];
        if ($v->present('client')) {
            if (!is_array($v->brut('client'))) {
                $v->erreur('client', 'Coordonnées du client illisibles.');
            } else {
                $client = [
                    'prenom' => $v->nom('client.prenom', false),
                    'nom' => $v->nom('client.nom', false),
                    'courriel' => $v->courriel('client.courriel', false),
                    'telephone' => $v->telephone('client.telephone', false),
                ];
            }
        }
        $prixLibre = $identite->peut('catalogue.gerer');
        $demandes = [];
        foreach ($lignesBrutes as $i => $ligne) {
            $l = new Validateur(is_array($ligne) ? $ligne : []);
            $livreId = $l->entier('livre_id', 1, 2147483647);
            $quantite = $l->entier('quantite', 1, 999);
            $prix = $l->entier('prix_unitaire_cents', 0, Edition::PRIX_MAX, false);
            if ($l->aDesErreurs()) {
                $v->erreur('lignes', 'La ligne ' . ($i + 1) . ' du ticket est illisible.');
                continue;
            }
            if (isset($demandes[$livreId])) {
                $v->erreur('lignes', 'Un même livre apparaît deux fois : regroupez les quantités.');
                continue;
            }
            $demandes[$livreId] = ['quantite' => $quantite, 'prix' => $prixLibre ? $prix : null];
        }
        $paiements = $this->paiements($v);
        if ($envoyerRecu && $client['courriel'] === null) {
            $v->erreur('courriel', 'Ajoutez le courriel du client pour lui envoyer le reçu.');
        }
        $v->verifier();

        // La caisse ouverte est vérifiée dans la transaction, sous verrou
        // (enregistrerVente) : un rejeu après la clôture renvoie la vente faite.
        $utilisateurId = (int) $identite->utilisateurId();
        $resultat = $this->ctx->idempotence()->executer(
            $cle,
            'caisse/vente',
            $corps,
            $utilisateurId,
            'commande',
            fn (): int => $this->enregistrerVente($demandes, $rabais, $paiements['lignes'], $client, $envoyerRecu, $paiements['monnaie'], $identite)
        );

        return ['commande_id' => $resultat['entite_id'], 'monnaie_cents' => $paiements['monnaie'], 'rejeu' => $resultat['rejeu']];
    }

    /**
     * @param array<int, array{quantite: int, prix: ?int}> $demandes
     * @param list<array{mode: string, montant_cents: int}> $paiements
     * @param array{prenom: ?string, nom: ?string, courriel: ?string, telephone: ?string} $client
     */
    private function enregistrerVente(array $demandes, int $rabais, array $paiements, array $client, bool $envoyerRecu, int $monnaie, Identite $identite): int
    {
        $base = $this->ctx->base();
        $utilisateurId = (int) $identite->utilisateurId();
        $livres = $this->ctx->catalogue()->livresParIds(array_keys($demandes), true);
        // Après les livres, la session (ordre des verrous) : lue sous verrou,
        // elle ne peut pas se fermer avant la fin de la vente, même sans paiement.
        $session = $this->exigerCaisseOuverte();

        $problemes = [];
        $sousTotal = 0;
        $prixModifies = 0;
        foreach ($demandes as $livreId => $demande) {
            $livre = $livres[$livreId] ?? null;
            if ($livre === null || $livre['statut'] !== 'publie') {
                $problemes[] = ['livre_id' => $livreId, 'disponible' => 0, 'message' => 'Ce livre n\'est plus en vente.'];
                continue;
            }
            $disponible = Catalogue::disponible($livre);
            if ((int) $livre['suivi_stock'] === 1 && $demande['quantite'] > $disponible) {
                $problemes[] = [
                    'livre_id' => $livreId,
                    'disponible' => $disponible,
                    'message' => '« ' . $livre['titre'] . ' » : ' . ($disponible === 0 ? 'plus aucun exemplaire libre.' : "seulement {$disponible} exemplaire" . ($disponible > 1 ? 's' : '') . ' libre' . ($disponible > 1 ? 's.' : '.')),
                ];
                continue;
            }
            $habituel = Catalogue::prix($livre);
            $prix = $demande['prix'] ?? $habituel;
            if ($prix === null) {
                $problemes[] = [
                    'livre_id' => $livreId,
                    'disponible' => $disponible,
                    'message' => '« ' . $livre['titre'] . ' » n\'a pas encore de prix : entrez-le dans la fiche du livre avant de le vendre.',
                ];
                continue;
            }
            if ($prix !== $habituel) {
                $prixModifies++;
            }
            $demandes[$livreId]['prix'] = $prix;
            $sousTotal += $prix * $demande['quantite'];
        }
        if ($problemes !== []) {
            throw ErreurHttp::conflit(
                count($problemes) === 1 ? $problemes[0]['message'] : 'Certains livres du ticket ne peuvent pas être vendus : vérifiez les quantités et les prix.',
                'stock',
                ['lignes' => $problemes]
            );
        }
        if ($sousTotal > self::MAX_MONTANT) {
            throw ErreurHttp::validation(['lignes' => 'Le total de cette vente est trop élevé.']);
        }
        if ($rabais > $sousTotal) {
            throw ErreurHttp::validation(['rabais_cents' => 'Le rabais ne peut pas dépasser le sous-total.']);
        }
        $this->verifierRabais($rabais, $sousTotal, $identite);
        $total = $sousTotal - $rabais;
        $paye = array_sum(array_column($paiements, 'montant_cents'));
        if ($paye !== $total) {
            throw ErreurHttp::validation(['paiements' => $paye < $total
                ? 'Il manque ' . Paiements::dollars($total - $paye) . ' pour couvrir le total de la vente.'
                : 'La répartition dépasse le total de ' . Paiements::dollars($paye - $total) . '.']);
        }

        $commandes = $this->ctx->commandes();
        $clientId = $client['courriel'] !== null
            ? $this->ctx->clients()->trouverOuCreer($client['courriel'], $client['prenom'], $client['nom'], $client['telephone'])
            : null;
        $maintenant = Horloge::maintenant();
        $commandeId = $base->inserer('lib_commandes', [
            'reference' => $commandes->prochaineReference(),
            'client_id' => $clientId,
            'client_prenom' => $client['prenom'],
            'client_nom' => $client['nom'],
            'client_courriel' => $client['courriel'],
            'client_telephone' => $client['telephone'],
            'canal' => 'comptoir',
            'statut' => Commandes::RECUE,
            'statut_paiement' => 'non_payee',
            'sous_total_cents' => $sousTotal,
            'rabais_cents' => $rabais,
            'taxes_cents' => 0,
            'total_cents' => $total,
            'paye_cents' => 0,
            'cree_par' => $utilisateurId,
            'vue_le' => $maintenant,
            'cree_le' => $maintenant,
            'modifie_le' => $maintenant,
        ]);
        foreach ($demandes as $livreId => $demande) {
            $livre = $livres[$livreId];
            $sansStock = (int) $livre['suivi_stock'] === 0;
            $base->inserer('lib_commande_lignes', [
                'commande_id' => $commandeId,
                'livre_id' => $livreId,
                'titre' => $livre['titre'],
                'auteur' => $livre['auteur_nom'],
                'prix_unitaire_cents' => $demande['prix'],
                'quantite' => $demande['quantite'],
                'quantite_allouee' => $demande['quantite'],
                'sans_stock' => $sansStock ? 1 : 0,
            ]);
            if (!$sansStock) {
                $base->executer('UPDATE lib_livres SET stock_reserve = stock_reserve + ? WHERE id = ?', [$demande['quantite'], $livreId]);
            }
        }
        $this->ctx->journal()->noter(Journal::EQUIPE, $utilisateurId, 'commande.creer', 'commande', $commandeId, ['canal' => 'comptoir']);

        $this->encaisser($commandeId, $paiements, $utilisateurId, $session);
        $commande = $commandes->charger($commandeId, true) ?? throw new \RuntimeException('Commande introuvable après création');
        $this->ctx->service(Remises::class)->remettreVerrouille($commande, null, $utilisateurId);

        $this->ctx->journal()->noter(Journal::EQUIPE, $utilisateurId, 'caisse.vente', 'commande', $commandeId, [
            'total_cents' => $total, 'rabais_cents' => $rabais, 'monnaie_cents' => $monnaie, 'prix_modifies' => $prixModifies,
        ]);
        if ($envoyerRecu && $client['courriel'] !== null) {
            $this->ctx->courriels()->mettreEnFile('recu_caisse', $client['courriel'], ['commande_id' => $commandeId], ['monnaie_cents' => $monnaie]);
        }
        $this->ctx->signaler('commandes', 'stock', 'catalogue', 'compta');

        return $commandeId;
    }

    // ---------------------------------------------------------------- retrait d'une commande

    /**
     * Retrait au comptoir : paiement facultatif (nul ou partiel) puis remise
     * de tout ce qui est prêt (idempotent).
     *
     * @param array<string, mixed> $corps
     * @return array{commande_id: int, monnaie_cents: int, rejeu: bool}
     */
    public function retirer(array $corps, Identite $identite): array
    {
        $v = new Validateur($corps);
        $cle = $v->uuid('cle_idempotence');
        $commandeId = $v->entier('commande_id', 1, 2147483647);
        $version = $v->entier('version', 1, 2147483647);
        $envoyerRecu = $v->booleen('envoyer_recu');
        $paiements = $v->present('paiements') ? $this->paiements($v) : ['lignes' => [], 'monnaie' => 0];
        $v->verifier();

        $utilisateurId = (int) $identite->utilisateurId();
        $remises = $this->ctx->service(Remises::class);
        // Livres lus avant la transaction : aucune lecture ordinaire avant les verrous.
        $livreIds = $remises->livresDe((int) $commandeId);
        $resultat = $this->ctx->idempotence()->executer(
            $cle,
            'caisse/retrait',
            $corps,
            $utilisateurId,
            'commande',
            function () use ($remises, $livreIds, $commandeId, $version, $paiements, $envoyerRecu, $utilisateurId): int {
                $commande = $remises->verrouiller((int) $commandeId, $livreIds);
                // Après les livres et la commande, la session (sous verrou), même
                // pour un retrait sans paiement : rien ne sort après une clôture.
                $session = $this->exigerCaisseOuverte();
                Remises::verifierVersion($commande, $version);
                if (!in_array($commande['statut'], [Commandes::RECUE, Commandes::PRETE, Commandes::EN_ATTENTE], true)) {
                    throw ErreurHttp::conflit($commande['statut'] === Commandes::ANNULEE
                        ? 'Cette commande est annulée : rien ne peut être remis.'
                        : 'Cette commande a déjà été entièrement remise.', 'etat');
                }
                $commandes = $this->ctx->commandes();
                $lignes = $commandes->lignes((int) $commandeId, true);
                $reste = max(0, Commandes::du($commande, $lignes) - $commandes->totauxPaiements((int) $commandeId, true)['net']);
                $paye = array_sum(array_column($paiements['lignes'], 'montant_cents'));
                if ($paye > $reste) {
                    throw ErreurHttp::validation(['paiements' => 'Le paiement dépasse le reste à payer (' . Paiements::dollars($reste) . ').']);
                }
                $this->encaisser((int) $commandeId, $paiements['lignes'], $utilisateurId, $session);
                $commande = $commandes->charger((int) $commandeId, true);
                $remis = $remises->remettreVerrouille($commande, null, $utilisateurId);
                $this->ctx->journal()->noter(Journal::EQUIPE, $utilisateurId, 'caisse.retrait', 'commande', (int) $commandeId, [
                    'paye_cents' => $paye, 'monnaie_cents' => $paiements['monnaie'], 'quantite' => $remis,
                ]);
                $courriel = $commande['client_courriel'];
                if ($envoyerRecu && is_string($courriel) && $courriel !== '') {
                    $this->ctx->courriels()->mettreEnFile('recu_caisse', $courriel, ['commande_id' => (int) $commandeId], ['monnaie_cents' => $paiements['monnaie']]);
                }

                return (int) $commandeId;
            }
        );

        return ['commande_id' => $resultat['entite_id'], 'monnaie_cents' => $paiements['monnaie'], 'rejeu' => $resultat['rejeu']];
    }

    // ---------------------------------------------------------------- aides

    /**
     * Paiements de caisse du corps : [{mode, montant_cents, recu_cents?}].
     * Les montants nuls sont ignorés ; recu_cents seulement en comptant.
     *
     * @return array{lignes: list<array{mode: string, montant_cents: int}>, monnaie: int}
     */
    private function paiements(Validateur $v): array
    {
        $brutes = $v->present('paiements')
            ? ($v->liste('paiements', 0, self::MAX_PAIEMENTS, 'paiements', 'Six paiements au plus.') ?? [])
            : [];
        $lignes = [];
        $monnaie = 0;
        foreach ($brutes as $paiement) {
            $p = new Validateur(is_array($paiement) ? $paiement : []);
            $mode = $p->choix('mode', Paiements::MODES);
            $montant = $p->entier('montant_cents', 0, self::MAX_MONTANT);
            $recu = $p->entier('recu_cents', 0, 2 * self::MAX_MONTANT, false);
            if ($p->aDesErreurs()) {
                $v->erreur('paiements', 'Un des paiements est illisible.');
                continue;
            }
            if ($recu !== null) {
                if ($mode !== 'comptant') {
                    $v->erreur('paiements', 'Le montant reçu ne sert qu\'au paiement en comptant.');
                    continue;
                }
                if ($recu < $montant) {
                    $v->erreur('paiements', 'Le montant reçu en comptant est plus petit que la somme à payer.');
                    continue;
                }
                $monnaie += $recu - $montant;
            }
            if ($montant > 0) {
                $lignes[] = ['mode' => (string) $mode, 'montant_cents' => (int) $montant];
            }
        }

        return ['lignes' => $lignes, 'monnaie' => $monnaie];
    }

    /**
     * Enregistre les paiements de caisse, tous rattachés à la session ouverte
     * (déjà verrouillée par l'appelant) quel que soit le mode (option
     * caisse_session_id de Paiements, qui revérifie qu'elle est ouverte).
     *
     * @param list<array{mode: string, montant_cents: int}> $paiements
     */
    private function encaisser(int $commandeId, array $paiements, int $utilisateurId, int $session): void
    {
        $service = $this->ctx->paiements();
        foreach ($paiements as $paiement) {
            $service->enregistrer($commandeId, 'encaissement', $paiement['mode'], $paiement['montant_cents'], [
                'utilisateur_id' => $utilisateurId, 'note' => 'Caisse', 'caisse_session_id' => $session,
            ]);
        }
    }

    /** Rabais du rôle vendeur plafonné (rabais_max_vendeur_pct du sous-total, arrondi vers le bas) : 403 au-delà. */
    private function verifierRabais(int $rabais, int $sousTotal, Identite $identite): void
    {
        if ($rabais === 0 || ($identite->utilisateur['role'] ?? null) !== Permissions::VENDEUR) {
            return;
        }
        $pct = max(0, min(100, (int) $this->ctx->reglages()->valeur('rabais_max_vendeur_pct')));
        $plafond = intdiv($sousTotal * $pct, 100);
        if ($rabais > $plafond) {
            throw new ErreurHttp(403, "Votre rôle permet un rabais d'au plus {$pct} % (" . Paiements::dollars($plafond) . '). Demandez à un gestionnaire.', 'rabais');
        }
    }

    /**
     * Session ouverte lue sous verrou (dans la transaction de la vente ou du
     * retrait), ou 409 « caisse_fermee ». La clôture attend la fin de
     * l'opération en cours : une vente est comptée dans sa session, jamais après.
     */
    private function exigerCaisseOuverte(): int
    {
        $session = $this->ctx->paiements()->caisseOuverte(true)
            ?? throw ErreurHttp::conflit("La caisse n'est pas ouverte : les ventes et les remises de commandes passent par la caisse.", 'caisse_fermee');

        return (int) $session['id'];
    }

    private function comptantAttendu(array $session): int
    {
        $base = $this->ctx->base();
        $encaisse = (int) $base->valeur(
            "SELECT COALESCE(SUM(montant_cents), 0) FROM lib_paiements WHERE caisse_session_id = ? AND mode = 'comptant' AND type = 'encaissement'",
            [(int) $session['id']]
        );
        $rembourse = (int) $base->valeur(
            "SELECT COALESCE(SUM(montant_cents), 0) FROM lib_paiements WHERE caisse_session_id = ? AND mode = 'comptant' AND type = 'remboursement'",
            [(int) $session['id']]
        );

        return (int) $session['fond_initial_cents'] + $encaisse - $rembourse;
    }

    /** Verrou applicatif de la caisse (ligne de lib_compteurs). */
    private function verrouCaisse(): void
    {
        $this->ctx->base()->executer("INSERT INTO lib_compteurs (cle, valeur) VALUES ('caisse', 0) ON DUPLICATE KEY UPDATE valeur = valeur + 1");
    }

    /** @param list<int> $ids @return array<int, string> */
    private function noms(array $ids): array
    {
        $ids = array_values(array_unique(array_filter($ids)));
        if ($ids === []) {
            return [];
        }
        $noms = [];
        foreach ($this->ctx->base()->lignes('SELECT id, nom FROM lib_utilisateurs WHERE id IN (' . \Evh\Librairie\Socle\Base::marques(count($ids)) . ')', $ids) as $u) {
            $noms[(int) $u['id']] = $u['nom'];
        }

        return $noms;
    }
}
