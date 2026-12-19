<?php
declare(strict_types=1);

namespace Evh\Librairie\Gestion;

use Evh\Librairie\Commandes\Paiements;
use Evh\Librairie\Courriels\Gabarits;
use Evh\Librairie\Socle\Base;
use Evh\Librairie\Socle\Contexte;
use Evh\Librairie\Socle\Horloge;
use Evh\Librairie\Socle\Permissions;

/**
 * Texte lisible du journal d'activité, rédigé au moment de la lecture : le
 * journal ne garde que des identifiants et des valeurs (jamais de nom ni de
 * courriel). Sert à l'historique d'une commande, à l'activité du tableau de
 * bord et à l'écran « Journal ».
 */
final class TexteJournal
{
    private const MOUVEMENTS = [
        'ajustement' => 'correction',
        'perte' => 'perte',
        'don' => 'don',
        'retour_fournisseur' => 'retour au fournisseur',
        'inventaire' => 'inventaire',
    ];

    private const STATUTS_LIVRE = ['brouillon' => 'brouillon', 'publie' => 'publié', 'archive' => 'archivé'];
    private const MODES = ['comptant' => 'comptant', 'carte' => 'carte', 'interac' => 'virement Interac', 'cheque' => 'chèque', 'autre' => 'autre moyen'];

    private const EXPORTS = [
        'ventes' => 'des ventes', 'lignes' => 'des lignes vendues', 'paiements' => 'des paiements',
        'depenses' => 'des dépenses', 'stock' => 'du stock', 'commandes' => 'des commandes', 'clients' => 'des clients',
    ];

    /** @var array<string, array<int, string>> */
    private array $noms = [];

    /** Montants de la comptabilité (dépenses, écart de caisse) écrits dans le texte. */
    private bool $montantsCompta = true;

    public function __construct(private readonly Contexte $ctx)
    {
    }

    /**
     * Rédige les entrées données (lignes de lib_journal). Sans
     * $montantsCompta (personne sans compta.voir), le montant d'une dépense
     * et l'écart d'une clôture de caisse ne sont pas écrits.
     *
     * @param list<array<string, mixed>> $lignes
     * @return list<array{id: int, date: ?string, utilisateur: ?string, action: string, entite: ?string, entite_id: ?int, texte: string}>
     */
    public function rediger(array $lignes, bool $montantsCompta = true): array
    {
        $this->montantsCompta = $montantsCompta;
        $this->precharger($lignes);
        $resultat = [];
        foreach ($lignes as $ligne) {
            $details = json_decode((string) ($ligne['details'] ?? ''), true);
            $details = is_array($details) ? $details : [];
            $resultat[] = [
                'id' => (int) $ligne['id'],
                'date' => Horloge::iso($ligne['cree_le']),
                'utilisateur' => $this->auteur($ligne),
                'action' => (string) $ligne['action'],
                'entite' => $ligne['entite'],
                'entite_id' => $ligne['entite_id'] === null ? null : (int) $ligne['entite_id'],
                'texte' => $this->texte((string) $ligne['action'], $ligne['entite_id'] === null ? null : (int) $ligne['entite_id'], $details),
            ];
        }

        return $resultat;
    }

    /** « Marie Tremblay » donne « Marie T. ». */
    public static function abreger(?string $nom): ?string
    {
        if ($nom === null || trim($nom) === '') {
            return null;
        }
        $parties = preg_split('/\s+/u', trim($nom)) ?: [];
        if (count($parties) < 2) {
            return trim($nom);
        }
        $dernier = (string) array_pop($parties);

        return implode(' ', $parties) . ' ' . mb_strtoupper(mb_substr($dernier, 0, 1)) . '.';
    }

    private function auteur(array $ligne): ?string
    {
        if ($ligne['utilisateur_id'] !== null) {
            return self::abreger($this->noms['utilisateur'][(int) $ligne['utilisateur_id']] ?? null) ?? 'Équipe';
        }

        return match ($ligne['acteur']) {
            'client' => 'Client',
            'systeme' => 'Automatique',
            default => null,
        };
    }

    /** @param array<string, mixed> $d */
    private function texte(string $action, ?int $id, array $d): string
    {
        $commande = $this->reference($id);
        $livre = $this->titre($id);
        $livreDetail = isset($d['livre_id']) && is_int($d['livre_id']) ? $this->titre($d['livre_id']) : 'un livre';
        $montant = isset($d['montant_cents']) && is_int($d['montant_cents']) ? Paiements::dollars($d['montant_cents']) : null;

        return match ($action) {
            'commande.creer' => 'Commande ' . $commande . ' créée' . match ($d['canal'] ?? null) {
                'telephone' => ' par téléphone',
                'comptoir' => ' au comptoir',
                default => ' en ligne',
            },
            'commande.preparer' => !empty($d['partielle']) ? 'Partie disponible de la commande ' . $commande . ' marquée prête' : 'Commande ' . $commande . ' marquée prête' . (!empty($d['automatique']) ? ' toute seule (tous les livres sont là)' : ''),
            'commande.dernier_avis' => 'Dernier avis envoyé pour la commande ' . $commande . ' (annulation prévue le ' . (isset($d['limite']) && is_string($d['limite']) ? Gabarits::date($d['limite']) : 'jour indiqué') . ')',
            'commande.remettre' => 'Commande ' . $commande . ' remise' . (isset($d['quantite']) ? ' (' . self::exemplaires((int) $d['quantite']) . ')' : ''),
            'commande.retour' => 'Retour sur la commande ' . $commande . (isset($d['quantite']) ? ' (' . self::exemplaires((int) $d['quantite']) . ')' : ''),
            'commande.annuler' => 'Commande ' . $commande . ' annulée' . (!empty($d['rembourse_cents']) && is_int($d['rembourse_cents']) ? ', remboursement de ' . Paiements::dollars($d['rembourse_cents']) : ''),
            'commande.message' => 'Message sur la commande ' . $commande . (!empty($d['par_courriel']) ? ' (réponse par courriel)' : ''),
            'commande.note' => 'Note interne de la commande ' . $commande . ' modifiée',
            'commande.courriel' => 'Courriel « ' . (($d['type'] ?? '') === 'prete' ? 'commande prête' : 'confirmation') . ' » renvoyé pour la commande ' . $commande,
            'commande.prix' => 'Prix fixé sur la commande ' . $commande . ' (' . $livreDetail . (isset($d['prix_cents']) ? ', ' . Paiements::dollars((int) $d['prix_cents']) : '') . ')',
            'commande.attribution' => 'Stock attribué à la commande ' . $commande . ' (' . $livreDetail . ')',
            'commande.desallocation' => 'Réservation retirée de la commande ' . $commande . ' (' . $livreDetail . ')',
            'paiement.enregistrer' => (($d['type'] ?? '') === 'remboursement' ? 'Remboursement' : 'Encaissement')
                . ($montant !== null ? ' de ' . $montant : '') . (isset($d['mode']) ? ' (' . (self::MODES[$d['mode']] ?? $d['mode']) . ')' : '') . ' sur la commande ' . $commande,
            'paiement.annuler' => 'Paiement annulé sur la commande ' . $commande,
            'interac.a_confirmer' => 'Virement Interac' . ($montant !== null ? ' de ' . $montant : '') . ' à confirmer' . ($id !== null ? ' pour la commande ' . $commande : ''),
            'bilan.envoyer' => 'Bilan du mois envoyé' . (isset($d['mois']) && is_string($d['mois']) ? ' (' . $d['mois'] . ')' : ''),
            'stock.reception' => 'Réception de livres enregistrée' . (isset($d['lignes']) ? ' (' . (int) $d['lignes'] . ' titre' . ((int) $d['lignes'] > 1 ? 's' : '') . ')' : ''),
            'stock.ajuster' => 'Stock de « ' . $livre . ' » ajusté (' . (self::MOUVEMENTS[$d['type'] ?? ''] ?? 'correction') . ', ' . self::signe((int) ($d['quantite'] ?? 0)) . ')',
            'stock.inventaire' => 'Inventaire enregistré' . (isset($d['ecarts']) ? ' (' . (int) $d['ecarts'] . ' écart' . ((int) $d['ecarts'] > 1 ? 's' : '') . ')' : ''),
            'stock.recalculer' => 'Réservations du stock recalculées',
            'livre.creer' => 'Livre « ' . $livre . ' » créé',
            'livre.modifier' => 'Livre « ' . $livre . ' » modifié',
            'livre.prix' => 'Prix de « ' . $livre . ' » changé' . match (true) {
                isset($d['avant'], $d['apres']) => ' (' . Paiements::dollars((int) $d['avant']) . ' à ' . Paiements::dollars((int) $d['apres']) . ')',
                isset($d['apres']) => ' (fixé à ' . Paiements::dollars((int) $d['apres']) . ')',
                isset($d['avant']) => ' (' . Paiements::dollars((int) $d['avant']) . ' retiré, prix à confirmer)',
                default => '',
            },
            'livre.statut' => 'Livre « ' . $livre . ' » passé en ' . (self::STATUTS_LIVRE[$d['statut'] ?? ''] ?? 'nouveau statut'),
            'livre.vedette' => $id === null ? 'Plus de livre du moment' : '« ' . $livre . ' » choisi comme livre du moment',
            'livre.couverture' => 'Couverture de « ' . $livre . ' » changée',
            'livre.couverture_retiree' => 'Couverture de « ' . $livre . ' » retirée',
            'livre.dupliquer' => 'Livre « ' . $livre . ' » créé par duplication',
            'livre.import' => isset($d['crees'])
                ? 'Import de livres (' . (int) $d['crees'] . ' créé' . ((int) $d['crees'] > 1 ? 's' : '') . ')'
                : 'Livre « ' . $livre . ' » créé par import',
            'auteur.enregistrer' => 'Fiche auteur enregistrée',
            'auteur.supprimer' => 'Fiche auteur supprimée',
            'categorie.enregistrer' => 'Catégorie enregistrée',
            'categorie.supprimer' => 'Catégorie supprimée',
            'fournisseur.enregistrer' => 'Fournisseur enregistré',
            'fournisseur.supprimer' => 'Fournisseur supprimé',
            'caisse.ouvrir' => 'Caisse ouverte' . (isset($d['fond_initial_cents']) ? ' (fond de ' . Paiements::dollars((int) $d['fond_initial_cents']) . ')' : ''),
            'caisse.fermer' => 'Caisse fermée' . (isset($d['ecart_cents']) && $this->montantsCompta ? ((int) $d['ecart_cents'] === 0 ? ', sans écart' : ', écart de ' . Paiements::dollars((int) $d['ecart_cents'])) : ''),
            'caisse.vente' => 'Vente au comptoir ' . $commande . (isset($d['total_cents']) ? ' (' . Paiements::dollars((int) $d['total_cents']) . ')' : ''),
            'caisse.retrait' => 'Retrait de la commande ' . $commande . ' à la caisse',
            'client.note' => 'Note interne d\'une fiche client modifiée',
            'client.anonymiser' => 'Fiche client anonymisée',
            'client.connexion' => 'Connexion à « Mes commandes »',
            'depense.enregistrer' => 'Dépense enregistrée' . ($montant !== null && $this->montantsCompta ? ' (' . $montant . ')' : ''),
            'depense.annuler' => 'Dépense annulée',
            'export' => 'Export ' . (self::EXPORTS[$d['type'] ?? ''] ?? '') . ' téléchargé',
            'alerte.notifier' => 'Liste d\'attente de « ' . $livre . ' » prévenue' . (isset($d['nombre']) ? ' (' . (int) $d['nombre'] . ' personne' . ((int) $d['nombre'] > 1 ? 's' : '') . ')' : ''),
            'alerte.inscrire' => 'Inscription à une liste d\'attente',
            'reglages.modifier' => 'Réglages modifiés',
            'equipe.creer' => 'Compte d\'équipe créé' . (isset($d['role']) ? ' (' . (Permissions::LIBELLES[$d['role']] ?? $d['role']) . ')' : ''),
            'equipe.invitation' => 'Invitation envoyée',
            'equipe.modifier' => 'Compte d\'équipe modifié',
            'equipe.renvoyer' => 'Nouveau lien envoyé à un membre de l\'équipe',
            'equipe.sessions_fermees' => 'Sessions d\'un membre de l\'équipe fermées',
            'auth.connexion', 'auth.connexion_appareil' => 'Connexion à la gestion',
            'auth.deconnexion' => 'Déconnexion',
            'auth.echec' => 'Mot de passe refusé',
            'auth.code_faux' => 'Code de connexion erroné',
            'auth.blocage' => 'Connexion suspendue après plusieurs codes erronés',
            'auth.mot_de_passe' => 'Mot de passe changé',
            'auth.reinitialisation_demandee' => 'Lien de réinitialisation demandé',
            'auth.sessions_fermees' => 'Sessions fermées',
            default => $action,
        };
    }

    private function reference(?int $id): string
    {
        return $id === null ? '' : ($this->noms['commande'][$id] ?? 'n° ' . $id);
    }

    private function titre(?int $id): string
    {
        return $id === null ? 'un livre' : ($this->noms['livre'][$id] ?? 'livre n° ' . $id);
    }

    private static function exemplaires(int $n): string
    {
        return $n . ' exemplaire' . ($n > 1 ? 's' : '');
    }

    private static function signe(int $n): string
    {
        return ($n > 0 ? '+' : '') . $n;
    }

    /** Charge en une requête par table les références, titres et noms utiles. @param list<array<string, mixed>> $lignes */
    private function precharger(array $lignes): void
    {
        $ids = ['commande' => [], 'livre' => [], 'utilisateur' => []];
        foreach ($lignes as $ligne) {
            if ($ligne['utilisateur_id'] !== null) {
                $ids['utilisateur'][] = (int) $ligne['utilisateur_id'];
            }
            if ($ligne['entite_id'] !== null && in_array($ligne['entite'], ['commande', 'livre'], true)) {
                $ids[$ligne['entite']][] = (int) $ligne['entite_id'];
            }
            $details = json_decode((string) ($ligne['details'] ?? ''), true);
            if (is_array($details) && is_int($details['livre_id'] ?? null)) {
                $ids['livre'][] = $details['livre_id'];
            }
        }
        $requetes = [
            'commande' => 'SELECT id, reference AS nom FROM lib_commandes WHERE id IN (%s)',
            // Série et tome à la suite du titre, comme ailleurs dans la gestion.
            'livre' => "SELECT id, CASE WHEN TRIM(COALESCE(collection, '')) = '' THEN titre
                                ELSE CONCAT(titre, ' (', TRIM(collection), IF(tome > 0, CONCAT(', tome ', tome), ''), ')') END AS nom
                          FROM lib_livres WHERE id IN (%s)",
            'utilisateur' => 'SELECT id, nom FROM lib_utilisateurs WHERE id IN (%s)',
        ];
        foreach ($requetes as $type => $sql) {
            $liste = array_values(array_diff(array_unique($ids[$type]), array_keys($this->noms[$type] ?? [])));
            $this->noms[$type] ??= [];
            if ($liste === []) {
                continue;
            }
            foreach ($this->ctx->base()->lignes(sprintf($sql, Base::marques(count($liste))), $liste) as $r) {
                $this->noms[$type][(int) $r['id']] = (string) $r['nom'];
            }
        }
    }
}
