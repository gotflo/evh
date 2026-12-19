<?php
declare(strict_types=1);

namespace Evh\Librairie\Exports;

use Evh\Librairie\Catalogue\Catalogue;
use Evh\Librairie\Commandes\Commandes;
use Evh\Librairie\Compta\Compta;
use Evh\Librairie\Socle\Contexte;
use Evh\Librairie\Socle\ErreurHttp;
use Evh\Librairie\Socle\Journal;
use Evh\Librairie\Socle\Reponse;

/**
 * Exports CSV (API 6.8, PLAN 4) compatibles avec Excel en français : BOM
 * UTF-8, séparateur point-virgule, fins de ligne CRLF, virgule décimale.
 * Toute cellule de texte qui commence par = + - @ (ou une tabulation, un
 * retour) est préfixée d'une apostrophe : pas d'injection de formule. Les
 * montants et les nombres restent des nombres.
 */
final class Csv
{
    public const TYPES = ['ventes', 'lignes', 'paiements', 'depenses', 'stock', 'commandes', 'clients'];
    public const MAX_LIGNES = 50000;
    /** Exports sans période : le stock et les clients sont toujours complets. */
    private const SANS_PERIODE = ['stock', 'clients'];

    /** Coordonnées des clients permises dans l'export en cours (clients.gerer). */
    private bool $coordonnees = false;

    public function __construct(private readonly Contexte $ctx)
    {
    }

    /**
     * Fichier CSV d'un type d'export pour une période (ignorée pour le stock
     * et les clients). Au-delà de MAX_LIGNES : 422, jamais un fichier coupé.
     * $coordonnees (clients.gerer, comme l'export des clients) : courriel et
     * téléphone dans l'export des commandes, et le courriel à défaut de nom ;
     * sinon le nom seul du client, dans tous les exports.
     */
    public function exporter(string $type, string $du, string $au, int $utilisateurId, bool $coordonnees = false): Reponse
    {
        [$entetes, $lignes] = $this->donnees($type, $du, $au, $coordonnees);
        if (count($lignes) > self::MAX_LIGNES) {
            $message = in_array($type, self::SANS_PERIODE, true)
                ? 'Cet export dépasse ' . number_format(self::MAX_LIGNES, 0, ',', ' ') . ' lignes : il ne peut pas être produit en une fois.'
                : 'Cet export dépasse ' . number_format(self::MAX_LIGNES, 0, ',', ' ') . ' lignes. Choisissez une période plus courte, puis réessayez.';
            throw ErreurHttp::validation(['au' => $message], $message);
        }
        $this->ctx->journal()->noter(Journal::EQUIPE, $utilisateurId, 'export', null, null, [
            'type' => $type, 'du' => $du, 'au' => $au, 'lignes' => count($lignes),
        ]);

        $nom = 'librairie-' . $type . '-' . date('Y-m-d') . '.csv';

        return Reponse::brut(self::fichier($entetes, $lignes), 'text/csv; charset=utf-8', [
            'Content-Disposition' => 'attachment; filename="' . $nom . '"',
            'Cache-Control' => 'private, no-store',
        ]);
    }

    /**
     * Contenu d'un export pour une pièce jointe (bilan du mois), sans les
     * coordonnées des clients ; null s'il dépasse MAX_LIGNES.
     *
     * @return array{contenu: string, lignes: int}|null
     */
    public function contenu(string $type, string $du, string $au): ?array
    {
        [$entetes, $lignes] = $this->donnees($type, $du, $au, false);
        if (count($lignes) > self::MAX_LIGNES) {
            return null;
        }

        return ['contenu' => self::fichier($entetes, $lignes), 'lignes' => count($lignes)];
    }

    /** @return array{0: list<string>, 1: list<list<mixed>>} */
    private function donnees(string $type, string $du, string $au, bool $coordonnees): array
    {
        $this->coordonnees = $coordonnees;

        return match ($type) {
            'ventes' => $this->ventes($du, $au),
            'lignes' => $this->lignes($du, $au),
            'paiements' => $this->paiements($du, $au),
            'depenses' => $this->depenses($du, $au),
            'stock' => $this->stock(),
            'commandes' => $this->commandes($du, $au),
            'clients' => $this->clients(),
        };
    }

    // ---------------------------------------------------------------- types

    /** Ventes par commande et par jour (journal des ventes). @return array{0: list<string>, 1: list<list<mixed>>} */
    private function ventes(string $du, string $au): array
    {
        $lignes = $this->ctx->base()->lignes(
            'SELECT v.jour, c.reference, c.canal, c.client_id, c.client_prenom, c.client_nom, c.client_courriel,
                    SUM(v.quantite) AS quantite, SUM(v.quantite * l.prix_unitaire_cents) AS brut,
                    SUM(v.montant_net_cents) AS net, SUM(v.cout_cents) AS cout
               FROM lib_ventes v
               JOIN lib_commandes c ON c.id = v.commande_id
               JOIN lib_commande_lignes l ON l.id = v.ligne_id
              WHERE v.jour BETWEEN ? AND ?
              GROUP BY v.jour, c.id
              ORDER BY v.jour, c.id
              LIMIT ' . (self::MAX_LIGNES + 1),
            [$du, $au]
        );

        return [
            ['Date', 'Commande', 'Canal', 'Client', 'Exemplaires', 'Montant brut', 'Rabais', 'Ventes nettes', 'Coût des ventes', 'Marge brute'],
            array_map(fn (array $l) => [
                $l['jour'], $l['reference'], self::canal($l['canal']), $this->nomClient($l),
                (int) $l['quantite'], self::montant((int) $l['brut']), self::montant((int) $l['brut'] - (int) $l['net']),
                self::montant((int) $l['net']), self::montant((int) $l['cout']), self::montant((int) $l['net'] - (int) $l['cout']),
            ], $lignes),
        ];
    }

    /** Une ligne par exemplaire remis ou rapporté. */
    private function lignes(string $du, string $au): array
    {
        $lignes = $this->ctx->base()->lignes(
            'SELECT v.jour, v.type, v.quantite, v.montant_net_cents, v.cout_cents, c.reference, l.titre, l.prix_unitaire_cents, lv.isbn, lv.collection, lv.tome
               FROM lib_ventes v
               JOIN lib_commandes c ON c.id = v.commande_id
               JOIN lib_commande_lignes l ON l.id = v.ligne_id
               LEFT JOIN lib_livres lv ON lv.id = v.livre_id
              WHERE v.jour BETWEEN ? AND ?
              ORDER BY v.jour, v.id
              LIMIT ' . (self::MAX_LIGNES + 1),
            [$du, $au]
        );

        return [
            ['Date', 'Commande', 'Livre', 'ISBN', 'Mouvement', 'Quantité', 'Prix unitaire', 'Ventes nettes', 'Coût des ventes', 'Marge brute'],
            array_map(static fn (array $l) => [
                $l['jour'], $l['reference'], Catalogue::titreAvecSerie($l), (string) ($l['isbn'] ?? ''), $l['type'] === 'retour' ? 'Retour' : 'Remise',
                (int) $l['quantite'], self::montant((int) $l['prix_unitaire_cents']), self::montant((int) $l['montant_net_cents']),
                self::montant((int) $l['cout_cents']), self::montant((int) $l['montant_net_cents'] - (int) $l['cout_cents']),
            ], $lignes),
        ];
    }

    private function paiements(string $du, string $au): array
    {
        $lignes = $this->ctx->base()->lignes(
            'SELECT p.*, c.reference AS commande_reference, c.client_id, c.client_prenom, c.client_nom, c.client_courriel, u.nom AS utilisateur_nom
               FROM lib_paiements p
               JOIN lib_commandes c ON c.id = p.commande_id
               LEFT JOIN lib_utilisateurs u ON u.id = p.utilisateur_id
              WHERE p.recu_le BETWEEN ? AND ?
              ORDER BY p.recu_le, p.id
              LIMIT ' . (self::MAX_LIGNES + 1),
            [$du, $au]
        );

        return [
            ['Numéro', 'Date', 'Type', 'Mode', 'Montant', 'Commande', 'Client', 'Référence', 'Annulation du paiement', 'Motif', 'Session de caisse', 'Saisi par'],
            array_map(fn (array $p) => [
                (int) $p['id'], $p['recu_le'], $p['type'] === 'encaissement' ? 'Encaissement' : 'Remboursement', self::mode($p['mode']),
                self::montant((int) $p['montant_cents']), $p['commande_reference'], $this->nomClient($p), (string) ($p['reference'] ?? ''),
                $p['annulation_de'] === null ? '' : (int) $p['annulation_de'], (string) ($p['motif'] ?? ''),
                $p['caisse_session_id'] === null ? '' : (int) $p['caisse_session_id'], (string) ($p['utilisateur_nom'] ?? ''),
            ], $lignes),
        ];
    }

    private function depenses(string $du, string $au): array
    {
        $lignes = $this->ctx->base()->lignes(
            'SELECT d.*, f.nom AS fournisseur_nom FROM lib_depenses d LEFT JOIN lib_fournisseurs f ON f.id = d.fournisseur_id
              WHERE d.date_depense BETWEEN ? AND ?
              ORDER BY d.date_depense, d.id
              LIMIT ' . (self::MAX_LIGNES + 1),
            [$du, $au]
        );
        $categories = [
            'achat_livres' => 'Achat de livres', 'transport' => 'Transport', 'impression' => 'Impression',
            'materiel' => 'Matériel', 'frais_bancaires' => 'Frais bancaires', 'autre' => 'Autre',
        ];

        return [
            ['Numéro', 'Date', 'Catégorie', 'Libellé', 'Fournisseur', 'Montant', 'Mode', 'Référence', 'Pièce jointe', 'Réception', 'Annulation de la dépense', 'Motif'],
            array_map(static fn (array $d) => [
                (int) $d['id'], $d['date_depense'], $categories[$d['categorie']] ?? $d['categorie'], $d['libelle'], (string) ($d['fournisseur_nom'] ?? ''),
                self::montant((int) $d['montant_cents']), $d['mode'] === null ? '' : self::mode($d['mode']), (string) ($d['reference'] ?? ''),
                $d['piece'] === null ? 'non' : 'oui', $d['reception_id'] === null ? '' : (int) $d['reception_id'],
                $d['annulation_de'] === null ? '' : (int) $d['annulation_de'], (string) ($d['motif'] ?? ''),
            ], $lignes),
        ];
    }

    private function stock(): array
    {
        $livres = $this->ctx->base()->lignes(Catalogue::SELECT . ' ORDER BY l.titre LIMIT ' . (self::MAX_LIGNES + 1));
        $statuts = ['brouillon' => 'Brouillon', 'publie' => 'Publié', 'archive' => 'Archivé'];

        return [
            ['Titre', 'Auteur', 'ISBN', 'Statut', 'Suivi du stock', 'Stock physique', 'Réservé', 'Disponible', 'Seuil', 'Prix', 'Coût moyen', 'Valeur du stock'],
            array_map(static fn (array $l) => [
                Catalogue::titreAvecSerie($l), (string) ($l['auteur_nom'] ?? ''), (string) ($l['isbn'] ?? ''), $statuts[$l['statut']] ?? $l['statut'],
                (int) $l['suivi_stock'] === 1 ? 'oui' : 'non', (int) $l['stock_physique'], (int) $l['stock_reserve'], Catalogue::disponible($l),
                (int) $l['seuil_alerte'], $l['prix_cents'] === null ? '' : self::montant((int) $l['prix_cents']), self::montant((int) $l['cout_moyen_cents']),
                self::montant((int) $l['suivi_stock'] === 1 ? max(0, (int) $l['stock_physique']) * (int) $l['cout_moyen_cents'] : 0),
            ], $livres),
        ];
    }

    private function commandes(string $du, string $au): array
    {
        $base = $this->ctx->base();
        $commandes = $base->lignes(
            'SELECT c.*, (SELECT COALESCE(SUM(l.quantite - l.quantite_annulee), 0) FROM lib_commande_lignes l WHERE l.commande_id = c.id) AS exemplaires
               FROM lib_commandes c
              WHERE c.cree_le >= ? AND c.cree_le <= ?
              ORDER BY c.cree_le, c.id
              LIMIT ' . (self::MAX_LIGNES + 1),
            [$du . ' 00:00:00', $au . ' 23:59:59']
        );
        $statuts = [
            Commandes::RECUE => 'Reçue', Commandes::EN_ATTENTE => 'En attente de stock', Commandes::PRETE => 'Prête',
            Commandes::REMISE => 'Remise', Commandes::ANNULEE => 'Annulée',
        ];
        $paiements = ['non_payee' => 'Non payée', 'partielle' => 'Payée en partie', 'payee' => 'Payée', 'remboursee' => 'Remboursée'];
        $lignesParCommande = [];
        if ($commandes !== []) {
            $ids = array_map(static fn (array $c) => (int) $c['id'], $commandes);
            foreach (array_chunk($ids, 500) as $paquet) {
                foreach ($base->lignes(
                    'SELECT id, commande_id, prix_unitaire_cents, quantite, quantite_annulee, quantite_remise FROM lib_commande_lignes WHERE commande_id IN (' . \Evh\Librairie\Socle\Base::marques(count($paquet)) . ')',
                    $paquet
                ) as $l) {
                    $lignesParCommande[(int) $l['commande_id']][] = $l;
                }
            }
        }

        $coordonnees = $this->coordonnees;
        $entetes = ['Commande', 'Date', 'Canal', 'Statut', 'Paiement', 'Client', 'Courriel', 'Téléphone', 'Exemplaires', 'Sous-total', 'Rabais', 'Total', 'Payé (net)', 'Reste à payer'];
        if (!$coordonnees) {
            $entetes = array_values(array_diff($entetes, ['Courriel', 'Téléphone']));
        }

        return [
            $entetes,
            array_map(function (array $c) use ($statuts, $paiements, $lignesParCommande, $coordonnees): array {
                $lignes = $lignesParCommande[(int) $c['id']] ?? [];
                $du = Commandes::du($c, $lignes);
                // Prix pas encore fixé : case « à confirmer » plutôt qu'un total faux.
                $sansPrix = Commandes::sansPrix($lignes);
                $contact = $coordonnees ? [(string) ($c['client_courriel'] ?? ''), (string) ($c['client_telephone'] ?? '')] : [];

                return [
                    $c['reference'], substr((string) $c['cree_le'], 0, 16), self::canal($c['canal']), $statuts[$c['statut']] ?? $c['statut'],
                    $paiements[$c['statut_paiement']] ?? $c['statut_paiement'], $this->nomClient($c), ...$contact,
                    (int) $c['exemplaires'], $sansPrix ? 'à confirmer' : self::montant((int) $c['sous_total_cents']),
                    self::montant((int) $c['rabais_cents']), $sansPrix ? 'à confirmer' : self::montant((int) $c['total_cents']), self::montant((int) $c['paye_cents']),
                    $sansPrix ? 'à confirmer' : self::montant($c['statut'] === Commandes::ANNULEE ? 0 : max(0, $du - (int) $c['paye_cents'])),
                ];
            }, $commandes),
        ];
    }

    /**
     * Client d'une ligne d'export : avec clients.gerer, le nom ou à défaut le
     * courriel (comme à l'écran) ; sans, le nom seul (jamais une coordonnée).
     */
    private function nomClient(array $c): string
    {
        if ($this->coordonnees) {
            return Compta::client($c)['nom'] ?? '';
        }

        return trim(trim((string) ($c['client_prenom'] ?? '')) . ' ' . trim((string) ($c['client_nom'] ?? '')));
    }

    private function clients(): array
    {
        $clients = $this->ctx->base()->lignes(
            "SELECT cl.*, COUNT(c.id) AS nb_commandes,
                    COALESCE(SUM(CASE WHEN c.statut <> 'annulee' THEN c.paye_cents ELSE 0 END), 0) AS total,
                    MAX(c.cree_le) AS derniere
               FROM lib_clients cl LEFT JOIN lib_commandes c ON c.client_id = cl.id
              GROUP BY cl.id
              ORDER BY cl.nom, cl.prenom, cl.id
              LIMIT " . (self::MAX_LIGNES + 1)
        );

        return [
            ['Numéro', 'Prénom', 'Nom', 'Courriel', 'Téléphone', 'Commandes', 'Total payé', 'Dernière commande', 'Client depuis', 'Anonymisé'],
            array_map(static fn (array $c) => [
                (int) $c['id'], (string) ($c['prenom'] ?? ''), (string) ($c['nom'] ?? ''),
                $c['anonymise_le'] !== null ? '' : $c['courriel'], (string) ($c['telephone'] ?? ''), (int) $c['nb_commandes'],
                self::montant((int) $c['total']), $c['derniere'] === null ? '' : substr((string) $c['derniere'], 0, 10),
                substr((string) $c['cree_le'], 0, 10), $c['anonymise_le'] !== null ? 'oui' : 'non',
            ], $clients),
        ];
    }

    // ---------------------------------------------------------------- format

    /**
     * Contenu du fichier : BOM, séparateur « ; », CRLF.
     *
     * @param list<string> $entetes
     * @param list<list<mixed>> $lignes
     */
    public static function fichier(array $entetes, array $lignes): string
    {
        $sortie = "\xEF\xBB\xBF" . self::ligne($entetes);
        foreach ($lignes as $ligne) {
            $sortie .= self::ligne($ligne);
        }

        return $sortie;
    }

    /** @param list<mixed> $cellules */
    private static function ligne(array $cellules): string
    {
        return implode(';', array_map(self::cellule(...), $cellules)) . "\r\n";
    }

    /** Une cellule : nombre tel quel, texte protégé et entre guillemets au besoin. */
    public static function cellule(mixed $valeur): string
    {
        if ($valeur instanceof Montant) {
            return $valeur->texte;
        }
        if (is_int($valeur)) {
            return (string) $valeur;
        }
        $texte = str_replace(["\r\n", "\r"], "\n", (string) $valeur);
        if ($texte !== '' && in_array($texte[0], ['=', '+', '-', '@', "\t", "\n"], true)) {
            $texte = "'" . $texte;
        }
        if (preg_match('/[;"\n]/', $texte) || $texte !== trim($texte)) {
            $texte = '"' . str_replace('"', '""', $texte) . '"';
        }

        return $texte;
    }

    /** Montant en dollars avec virgule décimale (« -12,50 »), cellule numérique. */
    public static function montant(int $cents): Montant
    {
        $signe = $cents < 0 ? '-' : '';
        $cents = abs($cents);

        return new Montant($signe . intdiv($cents, 100) . ',' . str_pad((string) ($cents % 100), 2, '0', STR_PAD_LEFT));
    }

    private static function canal(string $canal): string
    {
        return ['en_ligne' => 'En ligne', 'telephone' => 'Téléphone', 'comptoir' => 'Comptoir'][$canal] ?? $canal;
    }

    private static function mode(string $mode): string
    {
        return ['comptant' => 'Comptant', 'carte' => 'Carte', 'interac' => 'Interac', 'cheque' => 'Chèque', 'autre' => 'Autre'][$mode] ?? $mode;
    }
}

