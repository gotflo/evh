<?php
declare(strict_types=1);

namespace Evh\Librairie\Commandes;

use Evh\Librairie\Catalogue\Couvertures;
use Evh\Librairie\Reglages\Reglages;
use Evh\Librairie\Socle\Base;
use Evh\Librairie\Socle\Contexte;
use Evh\Librairie\Socle\Horloge;
use Evh\Librairie\Socle\Journal;
use Evh\Librairie\Socle\Securite;

/**
 * Commandes : lecture, statut calculé (PLAN 5.4), statut de paiement
 * (PLAN 5.7), montants, jetons de suivi et objet CommandeClient (API 2).
 */
final class Commandes
{
    public const RECUE = 'recue';
    public const EN_ATTENTE = 'en_attente_stock';
    public const PRETE = 'prete';
    public const REMISE = 'remise';
    public const ANNULEE = 'annulee';

    public const STATUTS = [self::RECUE, self::EN_ATTENTE, self::PRETE, self::REMISE, self::ANNULEE];
    public const CANAUX = ['en_ligne', 'telephone', 'comptoir'];

    public const ETAPES = [
        self::RECUE => 'Reçue',
        self::EN_ATTENTE => 'En attente du livre',
        self::PRETE => 'Prête à récupérer',
        self::REMISE => 'Remise',
        self::ANNULEE => 'Annulée',
    ];

    public const MOTIF_REFERENCE = '/^LIB-[0-9]{4}-[0-9]{4,7}$/';
    public const DUREE_JETON_JOURS = 180;

    public function __construct(private readonly Contexte $ctx)
    {
    }

    /** @return array<string, mixed>|null */
    public function charger(int $id, bool $verrou = false): ?array
    {
        return $this->ctx->base()->ligne('SELECT * FROM lib_commandes WHERE id = ?' . ($verrou ? ' FOR UPDATE' : ''), [$id]);
    }

    /** @return array<string, mixed>|null */
    public function parReference(string $reference): ?array
    {
        if (!preg_match(self::MOTIF_REFERENCE, $reference)) {
            return null;
        }

        return $this->ctx->base()->ligne('SELECT * FROM lib_commandes WHERE reference = ?', [$reference]);
    }

    /**
     * Lignes d'une commande, avec le slug et la couverture actuels du livre.
     *
     * @return list<array<string, mixed>>
     */
    public function lignes(int $commandeId, bool $verrou = false): array
    {
        $base = $this->ctx->base();
        if ($verrou) {
            // Lecture verrouillante des lignes seules (dernière version validée,
            // jamais l'instantané pris avant le verrou) ; les livres ne sont pas
            // verrouillés ici, leurs champs d'affichage sont lus ensuite.
            $lignes = $base->lignes('SELECT cl.* FROM lib_commande_lignes cl WHERE cl.commande_id = ? ORDER BY cl.id FOR UPDATE', [$commandeId]);
            if ($lignes === []) {
                return [];
            }
            $ids = array_values(array_unique(array_map(static fn (array $l) => (int) $l['livre_id'], $lignes)));
            $livres = [];
            foreach ($base->lignes('SELECT id, slug, collection, tome, couverture, couverture_couleur, couverture_ratio, suivi_stock FROM lib_livres WHERE id IN (' . Base::marques(count($ids)) . ')', $ids) as $livre) {
                $livres[(int) $livre['id']] = $livre;
            }

            return array_map(static function (array $ligne) use ($livres): array {
                $livre = $livres[(int) $ligne['livre_id']] ?? [];

                return $ligne + [
                    'slug' => $livre['slug'] ?? null,
                    'collection' => $livre['collection'] ?? null,
                    'tome' => $livre['tome'] ?? null,
                    'couverture' => $livre['couverture'] ?? null,
                    'couverture_couleur' => $livre['couverture_couleur'] ?? null,
                    'couverture_ratio' => $livre['couverture_ratio'] ?? null,
                    'suivi_stock' => $livre['suivi_stock'] ?? 1,
                ];
            }, $lignes);
        }

        return $base->lignes(
            'SELECT cl.*, l.slug, l.collection, l.tome, l.couverture, l.couverture_couleur, l.couverture_ratio, l.suivi_stock
               FROM lib_commande_lignes cl
               JOIN lib_livres l ON l.id = cl.livre_id
              WHERE cl.commande_id = ?
              ORDER BY cl.id',
            [$commandeId]
        );
    }

    /** Quantité qui attend du stock. */
    public static function enAttente(array $ligne): int
    {
        return max(0, (int) $ligne['quantite'] - (int) $ligne['quantite_remise'] - (int) $ligne['quantite_annulee'] - (int) $ligne['quantite_allouee']);
    }

    /** Statut calculé à partir des lignes (PLAN 5.4). */
    public static function statutCalcule(array $lignes, bool $marqueePrete): string
    {
        $soldees = true;
        $uneRemise = false;
        $attente = false;
        foreach ($lignes as $ligne) {
            if ((int) $ligne['quantite_remise'] + (int) $ligne['quantite_annulee'] < (int) $ligne['quantite']) {
                $soldees = false;
            }
            if ((int) $ligne['quantite_remise'] > 0) {
                $uneRemise = true;
            }
            if (self::enAttente($ligne) > 0) {
                $attente = true;
            }
        }
        if ($soldees) {
            return $uneRemise ? self::REMISE : self::ANNULEE;
        }
        if ($attente) {
            return self::EN_ATTENTE;
        }

        return $marqueePrete ? self::PRETE : self::RECUE;
    }

    /** Statut de paiement (PLAN 5.7). */
    public static function statutPaiement(int $net, int $du, bool $unRemboursement): string
    {
        if ($net <= 0) {
            return $unRemboursement ? 'remboursee' : 'non_payee';
        }

        return $net < $du ? 'partielle' : 'payee';
    }

    /**
     * Net payé (encaissements moins remboursements, contre-écritures comprises)
     * et présence d'un remboursement non annulé. Avec $verrou, les paiements
     * de la commande sont lus sous verrou (dernière version validée) : à
     * utiliser dans une transaction qui tient déjà la commande.
     *
     * @return array{net: int, rembourse: bool}
     */
    public function totauxPaiements(int $commandeId, bool $verrou = false): array
    {
        $paiements = $this->ctx->base()->lignes(
            'SELECT id, type, montant_cents, annulation_de FROM lib_paiements WHERE commande_id = ? ORDER BY id' . ($verrou ? ' FOR UPDATE' : ''),
            [$commandeId]
        );
        $net = 0;
        $annules = [];
        foreach ($paiements as $p) {
            $net += $p['type'] === 'encaissement' ? (int) $p['montant_cents'] : -(int) $p['montant_cents'];
            if ($p['annulation_de'] !== null) {
                $annules[(int) $p['annulation_de']] = true;
            }
        }
        $rembourse = false;
        foreach ($paiements as $p) {
            if ($p['type'] === 'remboursement' && $p['annulation_de'] === null && !isset($annules[(int) $p['id']])) {
                $rembourse = true;
                break;
            }
        }

        return ['net' => $net, 'rembourse' => $rembourse];
    }

    /**
     * Montant payable de certaines quantités d'une commande, rabais réparti
     * au prorata. Aucune taxe : le montant est le net après rabais.
     *
     * @param array<int, int> $quantites ligne_id => quantité
     * @param list<array<string, mixed>> $lignes
     */
    public static function montantTtc(array $commande, array $lignes, array $quantites): int
    {
        $brut = 0;
        foreach ($lignes as $ligne) {
            $brut += ($quantites[(int) $ligne['id']] ?? 0) * (int) $ligne['prix_unitaire_cents'];
        }
        $sousTotal = (int) $commande['sous_total_cents'];
        $rabais = (int) $commande['rabais_cents'];
        $partRabais = $sousTotal > 0 ? Reglages::arrondi($rabais * $brut, $sousTotal) : 0;

        return $brut - $partRabais;
    }

    /** Un livre non annulé de la commande attend-il encore son prix ? Le total connu n'est alors que partiel. @param list<array<string, mixed>> $lignes */
    public static function sansPrix(array $lignes): bool
    {
        foreach ($lignes as $ligne) {
            if ($ligne['prix_unitaire_cents'] === null && (int) $ligne['quantite'] > (int) $ligne['quantite_annulee']) {
                return true;
            }
        }

        return false;
    }

    /** Montant dû : quantités non annulées. */
    public static function du(array $commande, array $lignes): int
    {
        $quantites = [];
        foreach ($lignes as $ligne) {
            $quantites[(int) $ligne['id']] = (int) $ligne['quantite'] - (int) $ligne['quantite_annulee'];
        }

        return self::montantTtc($commande, $lignes, $quantites);
    }

    /** Montant des quantités déjà remises. */
    public static function remisTtc(array $commande, array $lignes): int
    {
        $quantites = [];
        foreach ($lignes as $ligne) {
            $quantites[(int) $ligne['id']] = (int) $ligne['quantite_remise'];
        }

        return self::montantTtc($commande, $lignes, $quantites);
    }

    /**
     * Remboursement dû si la commande est annulée : net payé moins le montant
     * des quantités déjà remises, jamais négatif. Seul calcul à utiliser, pour
     * `remboursement_du_cents` de CommandeGestion comme pour la vérification
     * de commandes/annuler.
     *
     * @param list<array<string, mixed>> $lignes
     */
    public function remboursementDu(array $commande, array $lignes): int
    {
        return max(0, $this->totauxPaiements((int) $commande['id'])['net'] - self::remisTtc($commande, $lignes));
    }

    /**
     * Recalcule statut, net payé et statut de paiement, puis change la
     * version. À appeler dans la transaction, après toute modification des
     * lignes, des paiements ou des messages.
     *
     * @return array<string, mixed> la commande à jour
     */
    public function recalculer(int $id): array
    {
        // Lectures verrouillantes : l'appelant tient la commande, mais
        // l'instantané de sa transaction a pu être pris avant ce verrou.
        $commande = $this->charger($id, true) ?? throw new \RuntimeException('Commande introuvable : ' . $id);
        $lignes = $this->lignes($id, true);
        $statut = self::statutCalcule($lignes, (int) $commande['marquee_prete'] === 1);
        $paiements = $this->totauxPaiements($id, true);
        $statutPaiement = self::statutPaiement($paiements['net'], self::du($commande, $lignes), $paiements['rembourse']);
        if ($statutPaiement === 'payee' && self::sansPrix($lignes)) {
            $statutPaiement = 'partielle';
        }
        $maintenant = Horloge::maintenant();

        $this->ctx->base()->executer(
            'UPDATE lib_commandes
                SET statut = ?, statut_paiement = ?, paye_cents = ?,
                    partie_prete = IF(? = ?, partie_prete, 0),
                    en_attente_le = IF(? = ? AND en_attente_le IS NULL, ?, en_attente_le),
                    remise_le = IF(? = ? AND remise_le IS NULL, ?, remise_le),
                    version = version + 1, modifie_le = ?
              WHERE id = ?',
            [
                $statut, $statutPaiement, $paiements['net'],
                $statut, self::EN_ATTENTE,
                $statut, self::EN_ATTENTE, $maintenant,
                $statut, self::REMISE, $maintenant,
                $maintenant, $id,
            ]
        );

        return $this->charger($id) ?? throw new \RuntimeException('Commande introuvable : ' . $id);
    }

    /**
     * Prix d'un livre enfin fixé : les réservations qui l'attendaient le
     * prennent, leur total se complète et le suivi du client se met à jour.
     * À appeler dans la transaction qui tient déjà le livre (ordre des
     * verrous : le livre, puis les commandes par identifiant).
     *
     * @return int nombre de commandes complétées
     */
    public function fixerPrix(int $livreId, int $prixCents, ?int $utilisateurId): int
    {
        $base = $this->ctx->base();
        $montants = [];
        foreach ($base->lignes(
            "SELECT cl.id, cl.commande_id, cl.quantite
               FROM lib_commande_lignes cl
               JOIN lib_commandes c ON c.id = cl.commande_id
              WHERE cl.livre_id = ? AND cl.prix_unitaire_cents IS NULL AND c.statut <> 'annulee'
              ORDER BY c.id, cl.id
              FOR UPDATE",
            [$livreId]
        ) as $ligne) {
            $id = (int) $ligne['commande_id'];
            $base->executer('UPDATE lib_commande_lignes SET prix_unitaire_cents = ? WHERE id = ?', [$prixCents, (int) $ligne['id']]);
            $montants[$id] = ($montants[$id] ?? 0) + (int) $ligne['quantite'] * $prixCents;
        }
        foreach ($montants as $id => $montant) {
            $base->executer(
                'UPDATE lib_commandes SET sous_total_cents = sous_total_cents + ?, total_cents = total_cents + ? WHERE id = ?',
                [$montant, $montant, $id]
            );
            $this->recalculer($id);
            $this->ctx->journal()->noter(Journal::EQUIPE, $utilisateurId, 'commande.prix', 'commande', $id, ['livre_id' => $livreId, 'prix_cents' => $prixCents]);
        }
        if ($montants !== []) {
            $this->ctx->signaler('commandes');
        }

        return count($montants);
    }

    /**
     * Commande devenue complète (stock arrivé, livres libérés) : marquée
     * prête toute seule si le réglage « prête toute seule » est actif, et le
     * client reçoit « commande prête ». À appeler dans la transaction qui
     * tient la commande.
     *
     * @return bool true si la commande vient d'être marquée prête
     */
    public function marquerPreteAuto(int $id): bool
    {
        if (!$this->ctx->reglages()->automatisme('prete_auto')) {
            return false;
        }
        $commande = $this->charger($id, true);
        if ($commande === null || $commande['statut'] !== self::RECUE) {
            return false;
        }
        $this->ctx->base()->executer('UPDATE lib_commandes SET marquee_prete = 1, prete_le = ? WHERE id = ?', [Horloge::maintenant(), $id]);
        $commande = $this->recalculer($id);
        if ($commande['statut'] !== self::PRETE) {
            return false;
        }
        $this->ctx->journal()->noter(Journal::SYSTEME, null, 'commande.preparer', 'commande', $id, ['partielle' => false, 'automatique' => true]);
        if ($commande['client_courriel'] !== null) {
            $this->ctx->courriels()->mettreEnFile('prete', (string) $commande['client_courriel'], ['commande_id' => $id], ['partielle' => false]);
        }
        $this->ctx->signaler('commandes');

        return true;
    }

    /** Change seulement la version (message ajouté, note...). */
    public function toucher(int $id): void
    {
        $this->ctx->base()->executer('UPDATE lib_commandes SET version = version + 1, modifie_le = ? WHERE id = ?', [Horloge::maintenant(), $id]);
    }

    /** Crée un jeton de suivi (180 jours) ; seul son hachage est gardé. */
    public function creerJetonSuivi(int $commandeId): string
    {
        $jeton = Securite::jeton();
        $this->ctx->base()->inserer('lib_commande_jetons', [
            'commande_id' => $commandeId,
            'jeton_hash' => Securite::hachage($jeton),
            'cree_le' => Horloge::maintenant(),
            'expire_le' => Horloge::decale('+' . self::DUREE_JETON_JOURS . ' days'),
        ]);

        return $jeton;
    }

    /** Commande désignée par sa référence et un jeton de suivi valide, ou null. */
    public function parJeton(mixed $reference, mixed $jeton): ?array
    {
        if (!is_string($reference) || !preg_match(self::MOTIF_REFERENCE, $reference) || !Securite::formeJeton($jeton)) {
            return null;
        }

        return $this->ctx->base()->ligne(
            'SELECT c.* FROM lib_commandes c
               JOIN lib_commande_jetons j ON j.commande_id = c.id
              WHERE c.reference = ? AND j.jeton_hash = ? AND j.revoque_le IS NULL AND j.expire_le > ?',
            [$reference, Securite::hachage((string) $jeton), Horloge::maintenant()]
        );
    }

    /**
     * Le client peut-il annuler lui-même (PLAN 5.4) ? Tant que rien n'est
     * payé ni remis et que l'équipe ne l'a pas préparée : une commande
     * devenue prête toute seule (tous les livres étaient là) reste annulable.
     */
    public function annulableParClient(array $commande, array $lignes): bool
    {
        if ((int) $commande['paye_cents'] > 0) {
            return false;
        }
        if ($commande['statut'] === self::PRETE) {
            if (!$this->preteAutomatiquement((int) $commande['id'])) {
                return false;
            }
        } elseif (!in_array($commande['statut'], [self::RECUE, self::EN_ATTENTE], true)) {
            return false;
        }
        if (!$this->ctx->reglages()->valeur('annulation_client')) {
            return false;
        }
        foreach ($lignes as $ligne) {
            if ((int) $ligne['quantite_remise'] > 0) {
                return false;
            }
        }

        return true;
    }

    /** Dernière préparation faite par la librairie toute seule (et non par l'équipe) ? */
    private function preteAutomatiquement(int $id): bool
    {
        return $this->ctx->base()->valeur(
            "SELECT acteur FROM lib_journal WHERE entite = 'commande' AND entite_id = ? AND action = 'commande.preparer' ORDER BY id DESC LIMIT 1",
            [$id]
        ) === Journal::SYSTEME;
    }

    /** Objet CommandeClient (API 2). @return array<string, mixed> */
    public function pourClient(array $commande): array
    {
        $id = (int) $commande['id'];
        $lignes = $this->lignes($id);
        $du = self::du($commande, $lignes);
        $paye = (int) $commande['paye_cents'];
        $reglages = $this->ctx->reglages();
        $paiements = $this->paiementsActifs($id);
        $evenements = $this->evenementsClient($id);

        $interac = null;
        if ($commande['paiement_prevu'] === 'interac' && $reglages->interacActif()
            && $commande['statut_paiement'] !== 'payee' && $commande['statut'] !== self::ANNULEE) {
            $interac = ['courriel' => $reglages->tous()['paiement']['interac']['courriel'], 'message' => $commande['reference']];
        }

        return [
            'reference' => $commande['reference'],
            'cree_le' => Horloge::iso($commande['cree_le']),
            'canal' => $commande['canal'],
            'statut' => $commande['statut'],
            'statut_paiement' => $commande['statut_paiement'],
            'partie_prete' => (int) $commande['partie_prete'] === 1,
            'etapes' => self::etapes($commande, $lignes, $evenements),
            'historique' => self::historique($commande, $lignes, $evenements, $paiements),
            'lignes' => array_map(static fn (array $l) => [
                'id' => (int) $l['id'],
                'livre_id' => (int) $l['livre_id'],
                'slug' => $l['slug'],
                'titre' => $l['titre'],
                'collection' => $l['collection'] ?? null,
                'tome' => isset($l['tome']) ? (int) $l['tome'] : null,
                'auteur' => $l['auteur'],
                'couverture' => Couvertures::objet($l),
                'quantite' => (int) $l['quantite'],
                'quantite_remise' => (int) $l['quantite_remise'],
                'quantite_annulee' => (int) $l['quantite_annulee'],
                'pretes' => (int) $l['quantite_allouee'],
                'en_attente' => self::enAttente($l),
                'prix_unitaire_cents' => $l['prix_unitaire_cents'] === null ? null : (int) $l['prix_unitaire_cents'],
                'total_cents' => $l['prix_unitaire_cents'] === null ? null : (int) $l['quantite'] * (int) $l['prix_unitaire_cents'],
            ], $lignes),
            'sous_total_cents' => (int) $commande['sous_total_cents'],
            'rabais_cents' => (int) $commande['rabais_cents'],
            'taxes' => [],
            'total_cents' => (int) $commande['total_cents'],
            'paye_cents' => $paye,
            'reste_cents' => max(0, $du - $paye),
            'prix_a_confirmer' => self::sansPrix($lignes),
            'paiements' => array_map(static fn (array $p) => [
                'date' => $p['recu_le'],
                'mode' => $p['mode'],
                'montant_cents' => (int) $p['montant_cents'],
                'type' => $p['type'],
            ], $paiements),
            'retrait' => $commande['retrait_cle'] === null ? null : [
                'cle' => $commande['retrait_cle'],
                'libelle' => $commande['retrait_libelle'],
                'details' => $commande['retrait_details'],
            ],
            'paiement_prevu' => $commande['paiement_prevu'],
            'interac' => $interac,
            'note_client' => $commande['note_client'],
            'messages' => array_map(static fn (array $m) => [
                'id' => (int) $m['id'],
                'auteur' => $m['auteur'],
                'nom' => $m['auteur'] === 'equipe' ? 'La librairie' : ($commande['client_prenom'] ?: 'Vous'),
                'texte' => $m['texte'],
                'date' => Horloge::iso($m['cree_le']),
            ], $this->ctx->messages()->pourCommande($id)),
            'annulable' => $this->annulableParClient($commande, $lignes),
            'client' => [
                'prenom' => $commande['client_prenom'],
                'nom' => $commande['client_nom'],
                'courriel' => $commande['client_courriel'],
                'telephone' => $commande['client_telephone'],
            ],
            'version' => (int) $commande['version'],
        ];
    }

    /**
     * Paiements visibles du client : ni annulés, ni contre-écritures.
     *
     * @return list<array<string, mixed>>
     */
    public function paiementsActifs(int $commandeId): array
    {
        return $this->ctx->base()->lignes(
            'SELECT p.* FROM lib_paiements p
              WHERE p.commande_id = ? AND p.annulation_de IS NULL
                AND NOT EXISTS (SELECT 1 FROM lib_paiements x WHERE x.annulation_de = p.id)
              ORDER BY p.recu_le, p.id',
            [$commandeId]
        );
    }

    /**
     * Étapes datées : « reçue » toujours ; « en attente du livre » si la
     * commande en a eu ; « prête » ; « remise ». Tant que le reste attend, une
     * partie prête ou déjà remise donne une étape « en partie » (partiel),
     * datée de la dernière préparation ou remise du journal. Une commande
     * annulée garde ses étapes faites, puis l'étape « annulée ».
     *
     * @param list<array<string, mixed>> $lignes     lignes de la commande
     * @param list<array<string, mixed>> $evenements evenementsClient()
     * @return list<array{cle: string, libelle: string, date: ?string, fait: bool, partiel: bool}>
     */
    public static function etapes(array $commande, array $lignes = [], array $evenements = []): array
    {
        $statut = $commande['statut'];
        $derniere = static function (string $action) use ($evenements): ?string {
            $date = null;
            foreach ($evenements as $evenement) {
                if ($evenement['action'] === $action) {
                    $date = $evenement['cree_le'];
                }
            }

            return Horloge::iso($date);
        };

        $etapes = [['cle' => self::RECUE, 'libelle' => self::ETAPES[self::RECUE], 'date' => Horloge::iso($commande['cree_le']), 'fait' => true, 'partiel' => false]];
        if ($commande['en_attente_le'] !== null) {
            $etapes[] = ['cle' => self::EN_ATTENTE, 'libelle' => self::ETAPES[self::EN_ATTENTE], 'date' => Horloge::iso($commande['en_attente_le']), 'fait' => true, 'partiel' => false];
        }

        $enCours = !in_array($statut, [self::REMISE, self::ANNULEE], true);
        $remis = array_sum(array_map(static fn (array $l) => (int) $l['quantite_remise'], $lignes));
        $remiseEnPartie = $enCours && $remis > 0;
        $prete = in_array($statut, [self::PRETE, self::REMISE], true) || ($statut === self::ANNULEE && $commande['prete_le'] !== null);
        $preteEnPartie = !$prete && $enCours && ((int) ($commande['partie_prete'] ?? 0) === 1 || $remiseEnPartie);

        $etapes[] = $preteEnPartie
            ? ['cle' => self::PRETE, 'libelle' => 'En partie prête', 'date' => $derniere('commande.preparer'), 'fait' => false, 'partiel' => true]
            : ['cle' => self::PRETE, 'libelle' => self::ETAPES[self::PRETE], 'date' => $prete ? Horloge::iso($commande['prete_le']) : null, 'fait' => $prete, 'partiel' => false];
        $remise = $statut === self::REMISE;
        $etapes[] = $remiseEnPartie
            ? ['cle' => self::REMISE, 'libelle' => 'En partie remise', 'date' => $derniere('commande.remettre'), 'fait' => false, 'partiel' => true]
            : ['cle' => self::REMISE, 'libelle' => self::ETAPES[self::REMISE], 'date' => $remise ? Horloge::iso($commande['remise_le']) : null, 'fait' => $remise, 'partiel' => false];

        if ($statut === self::ANNULEE) {
            $etapes = array_values(array_filter($etapes, static fn (array $e) => $e['fait']));
            $etapes[] = ['cle' => self::ANNULEE, 'libelle' => self::ETAPES[self::ANNULEE], 'date' => Horloge::iso($commande['annulee_le']), 'fait' => true, 'partiel' => false];
        }

        return $etapes;
    }

    /** Actions du journal qui changent ce que le client voit de sa commande. */
    private const EVENEMENTS_CLIENT = ['commande.creer', 'commande.attribution', 'commande.preparer', 'commande.remettre', 'commande.retour', 'commande.annuler'];

    /**
     * Événements de la commande tirés du journal, du plus ancien au plus récent.
     *
     * @return list<array{id: int, action: string, details: array<string, mixed>, cree_le: string}>
     */
    private function evenementsClient(int $commandeId): array
    {
        $marques = implode(', ', array_fill(0, count(self::EVENEMENTS_CLIENT), '?'));
        $lignes = $this->ctx->base()->lignes(
            "SELECT id, action, details, cree_le FROM lib_journal
              WHERE entite = 'commande' AND entite_id = ? AND action IN ($marques)
              ORDER BY id",
            [$commandeId, ...self::EVENEMENTS_CLIENT]
        );

        return array_map(static function (array $e): array {
            $details = json_decode((string) ($e['details'] ?? ''), true);

            return [
                'id' => (int) $e['id'],
                'action' => (string) $e['action'],
                'details' => is_array($details) ? $details : [],
                'cree_le' => (string) $e['cree_le'],
            ];
        }, $lignes);
    }

    /**
     * Nouvelles datées de la commande, de la plus récente à la plus ancienne :
     * réception, arrivée d'un livre attendu, paiement, préparation, remise,
     * retour, annulation. Les messages ont leur propre fil ; rien d'interne
     * (notes, nom du membre de l'équipe) n'y figure.
     *
     * @param list<array<string, mixed>> $lignes
     * @param list<array<string, mixed>> $evenements evenementsClient()
     * @param list<array<string, mixed>> $paiements  paiementsActifs()
     * @return list<array{date: ?string, texte: string}>
     */
    public static function historique(array $commande, array $lignes, array $evenements, array $paiements): array
    {
        $parLigne = [];
        $parLivre = [];
        foreach ($lignes as $ligne) {
            $parLigne[(int) $ligne['id']] = (string) $ligne['titre'];
            $parLivre[(int) $ligne['livre_id']] = (string) $ligne['titre'];
        }
        // « Titre », « Autre titre » (2 exemplaires) ; null si aucun titre connu.
        $livres = static function (array $quantites, array $titres, string $un, string $plusieurs): ?string {
            $morceaux = [];
            $total = 0;
            foreach ($quantites as $cle => $quantite) {
                $titre = $titres[(int) $cle] ?? null;
                if ($titre === null || (int) $quantite <= 0) {
                    continue;
                }
                $total += (int) $quantite;
                $morceaux[] = '« ' . $titre . ' »' . ((int) $quantite > 1 ? ' (' . (int) $quantite . ' exemplaires)' : '');
            }

            return $morceaux === [] ? null : ($total > 1 ? $plusieurs : $un) . ' : ' . implode(', ', $morceaux) . '.';
        };

        $nouvelles = [];
        foreach ($evenements as $e) {
            $d = $e['details'];
            $texte = match ($e['action']) {
                'commande.creer' => match ($commande['canal']) {
                    'telephone' => 'Commande prise par téléphone.',
                    'comptoir' => 'Commande prise au comptoir.',
                    default => 'Commande reçue.',
                } . (!empty($d['en_attente']) ? ' Certains livres n\'étaient pas encore en stock : ils vous seront réservés dès leur arrivée.' : ''),
                'commande.attribution' => $livres([(int) ($d['livre_id'] ?? 0) => (int) ($d['quantite'] ?? 0)], $parLivre, 'Livre arrivé, réservé pour vous', 'Livres arrivés, réservés pour vous')
                    ?? 'Un livre attendu est arrivé, il vous est réservé.',
                'commande.preparer' => !empty($d['partielle'])
                    ? 'Une partie de votre commande est prête : vous pouvez déjà la récupérer.'
                    : 'Votre commande est prête : elle vous attend.',
                'commande.remettre' => $livres((array) ($d['lignes'] ?? []), $parLigne, 'Livre remis', 'Livres remis') ?? 'Livres remis.',
                'commande.retour' => $livres((array) ($d['lignes'] ?? []), $parLigne, 'Livre rapporté', 'Livres rapportés') ?? 'Livres rapportés.',
                'commande.annuler' => 'Commande annulée.',
                default => null,
            };
            if ($texte !== null) {
                $nouvelles[] = ['tri' => $e['cree_le'], 'ordre' => 1, 'id' => $e['id'], 'texte' => $texte];
            }
        }
        foreach ($paiements as $p) {
            $montant = Paiements::dollars((int) $p['montant_cents']);
            $texte = $p['type'] === 'remboursement'
                ? 'Remboursement : ' . $montant . match ($p['mode']) {
                    'comptant' => ' en argent comptant',
                    'carte' => ' sur votre carte',
                    'interac' => ' par virement Interac',
                    'cheque' => ' par chèque',
                    default => '',
                } . '.'
                : 'Paiement reçu : ' . $montant . match ($p['mode']) {
                    'comptant' => ' en argent comptant',
                    'carte' => ' par carte',
                    'interac' => ' par virement Interac',
                    'cheque' => ' par chèque',
                    default => '',
                } . '.';
            $nouvelles[] = ['tri' => (string) $p['cree_le'], 'ordre' => 0, 'id' => (int) $p['id'], 'texte' => $texte];
        }

        // Plus récent d'abord ; à la même seconde, l'événement du journal après le paiement.
        usort($nouvelles, static fn (array $a, array $b) => [$b['tri'], $b['ordre'], $b['id']] <=> [$a['tri'], $a['ordre'], $a['id']]);

        return array_map(static fn (array $n) => ['date' => Horloge::iso($n['tri']), 'texte' => $n['texte']], $nouvelles);
    }

    /** Somme de contrôle de la liste des commandes d'un client (« Mes commandes »). */
    public function versionListe(int $clientId): string
    {
        $lignes = $this->ctx->base()->lignes('SELECT id, version FROM lib_commandes WHERE client_id = ? ORDER BY id', [$clientId]);

        return substr(hash('sha256', (string) json_encode($lignes)), 0, 24);
    }

    /**
     * Commandes d'un client, plus récentes d'abord.
     *
     * @return list<array<string, mixed>>
     */
    public function duClient(int $clientId, int $max = 100): array
    {
        return $this->ctx->base()->lignes('SELECT * FROM lib_commandes WHERE client_id = ? ORDER BY cree_le DESC, id DESC LIMIT ' . $max, [$clientId]);
    }

    /** Prochaine référence LIB-AAAA-NNNN (compteur annuel verrouillé). */
    public function prochaineReference(): string
    {
        $annee = date('Y');
        $cle = 'commande-' . $annee;
        $base = $this->ctx->base();
        $base->executer('INSERT INTO lib_compteurs (cle, valeur) VALUES (?, 1) ON DUPLICATE KEY UPDATE valeur = valeur + 1', [$cle]);
        $numero = (int) $base->valeur('SELECT valeur FROM lib_compteurs WHERE cle = ?', [$cle]);

        return sprintf('LIB-%s-%04d', $annee, $numero);
    }

    /** Retire de la réserve des livres (suivi du stock) les quantités allouées libérées. @param array<int, int> $parLivre */
    public function libererReserve(array $parLivre): void
    {
        foreach ($parLivre as $livreId => $quantite) {
            if ($quantite > 0) {
                $this->ctx->base()->executer('UPDATE lib_livres SET stock_reserve = GREATEST(0, stock_reserve - ?) WHERE id = ?', [$quantite, $livreId]);
            }
        }
    }
}
