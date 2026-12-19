<?php
declare(strict_types=1);

namespace Evh\Librairie\Catalogue;

use Evh\Librairie\Socle\Base;
use Evh\Librairie\Socle\Contexte;
use Evh\Librairie\Socle\Horloge;

/**
 * Catalogue public : construction des objets LivreCarte et LivreFiche (API 2)
 * et calcul de la disponibilité (PLAN 5.1), jamais saisie à la main.
 */
final class Catalogue
{
    public const NOUVEAU_JOURS = 45;
    public const SIMILAIRES = 8;

    public const EN_STOCK = 'en_stock';
    public const STOCK_LIMITE = 'stock_limite';
    public const PRECOMMANDE = 'precommande';
    public const A_PARAITRE = 'a_paraitre';
    public const EPUISE = 'epuise';
    public const DISPONIBLE = 'disponible';

    /** Disponibilités qui permettent de récupérer le livre tout de suite. */
    public const IMMEDIATES = [self::EN_STOCK, self::STOCK_LIMITE, self::DISPONIBLE];

    /** Requête de base : livre, auteur et catégorie. */
    public const SELECT = 'SELECT l.*, a.nom AS auteur_nom, a.slug AS auteur_slug, c.nom AS categorie_nom, c.slug AS categorie_slug
        FROM lib_livres l
        LEFT JOIN lib_auteurs a ON a.id = l.auteur_id
        LEFT JOIN lib_categories c ON c.id = l.categorie_id';

    public function __construct(private readonly Contexte $ctx)
    {
    }

    /** « Les 4 M de la femme de Dieu » donne « les-4-m-de-la-femme-de-dieu » (190 caractères au plus). */
    public static function slug(string $texte): string
    {
        $texte = mb_strtolower(trim($texte));
        $texte = strtr($texte, [
            'à' => 'a', 'â' => 'a', 'ä' => 'a', 'á' => 'a', 'ã' => 'a', 'ç' => 'c',
            'é' => 'e', 'è' => 'e', 'ê' => 'e', 'ë' => 'e', 'î' => 'i', 'ï' => 'i', 'í' => 'i',
            'ô' => 'o', 'ö' => 'o', 'ó' => 'o', 'ù' => 'u', 'û' => 'u', 'ü' => 'u', 'ú' => 'u',
            'ÿ' => 'y', 'ñ' => 'n', 'œ' => 'oe', 'æ' => 'ae',
        ]);
        $texte = trim((string) preg_replace('/[^a-z0-9]+/', '-', $texte), '-');

        return rtrim(substr($texte, 0, 190), '-');
    }

    /** Prix de vente en cents, ou null tant que l'équipe ne l'a pas fixé. */
    public static function prix(array $livre): ?int
    {
        return $livre['prix_cents'] === null ? null : (int) $livre['prix_cents'];
    }

    /** Exemplaires disponibles (physique moins réservé). */
    public static function disponible(array $livre): int
    {
        return (int) $livre['stock_physique'] - (int) $livre['stock_reserve'];
    }

    /** Titre suivi de la série et du tome, pour distinguer les tomes qui portent le même titre. */
    public static function titreAvecSerie(array $livre): string
    {
        $titre = (string) $livre['titre'];
        $collection = trim((string) ($livre['collection'] ?? ''));
        if ($collection === '') {
            return $titre;
        }
        $tome = (int) ($livre['tome'] ?? 0);

        return $titre . ' (' . $collection . ($tome > 0 ? ', tome ' . $tome : '') . ')';
    }

    /** Disponibilité d'un livre publié (PLAN 5.1). */
    public static function disponibilite(array $livre, ?string $aujourdhui = null): string
    {
        $aujourdhui ??= Horloge::aujourdhui();
        if ($livre['date_sortie'] !== null && $livre['date_sortie'] > $aujourdhui) {
            return self::A_PARAITRE;
        }
        if ((int) $livre['suivi_stock'] === 0) {
            return self::DISPONIBLE;
        }
        $dispo = self::disponible($livre);
        if ($dispo > (int) $livre['seuil_alerte']) {
            return self::EN_STOCK;
        }
        if ($dispo > 0) {
            return self::STOCK_LIMITE;
        }

        return (int) $livre['precommande_ouverte'] === 1 ? self::PRECOMMANDE : self::EPUISE;
    }

    /** La disponibilité permet-elle une commande (boutique ouverte ou non) ? */
    public static function commandable(array $livre, ?string $disponibilite = null): bool
    {
        if (($livre['statut'] ?? '') !== 'publie') {
            return false;
        }
        $disponibilite ??= self::disponibilite($livre);

        return match ($disponibilite) {
            self::EPUISE => false,
            self::A_PARAITRE => (int) $livre['precommande_ouverte'] === 1,
            default => true,
        };
    }

    /** Quantité maximale par commande : celle du livre, sinon le réglage général. */
    public function limite(array $livre): int
    {
        $limite = $livre['limite_par_commande'] !== null ? (int) $livre['limite_par_commande'] : 0;

        return $limite > 0 ? $limite : (int) $this->ctx->reglages()->valeur('limite_par_livre');
    }

    /** Objet LivreCarte (API 2). @return array<string, mixed> */
    public function carte(array $livre): array
    {
        $disponibilite = self::disponibilite($livre);
        $publieLe = $livre['publie_le'] ?? null;

        return [
            'id' => (int) $livre['id'],
            'slug' => $livre['slug'],
            'titre' => $livre['titre'],
            'sous_titre' => $livre['sous_titre'],
            'auteur' => $livre['auteur_id'] === null ? null : [
                'id' => (int) $livre['auteur_id'],
                'nom' => $livre['auteur_nom'],
                'slug' => $livre['auteur_slug'],
            ],
            'collection' => $livre['collection'],
            'tome' => $livre['tome'] === null ? null : (int) $livre['tome'],
            'categorie' => $livre['categorie_id'] === null ? null : [
                'id' => (int) $livre['categorie_id'],
                'nom' => $livre['categorie_nom'],
                'slug' => $livre['categorie_slug'],
            ],
            'prix_cents' => self::prix($livre),
            'prix_barre_cents' => $livre['prix_barre_cents'] === null ? null : (int) $livre['prix_barre_cents'],
            'couverture' => Couvertures::objet($livre),
            'date_sortie' => $livre['date_sortie'],
            'pages' => $livre['pages'] === null ? null : (int) $livre['pages'],
            'editeur' => $livre['editeur'],
            'isbn' => $livre['isbn'],
            'disponibilite' => $disponibilite,
            'restants' => $disponibilite === self::STOCK_LIMITE ? self::disponible($livre) : null,
            'reservable' => self::commandable($livre, $disponibilite) && $this->ctx->reglages()->boutiqueOuverte(),
            // Calculé au jour près : l'ETag du catalogue change à minuit (PLAN 3.4).
            'nouveau' => $publieLe !== null && substr($publieLe, 0, 10) >= substr(Horloge::decale('-' . self::NOUVEAU_JOURS . ' days'), 0, 10),
            'vedette' => (int) $livre['vedette'] === 1,
            'publie_le' => Horloge::iso($publieLe),
        ];
    }

    /** Objet LivreFiche (API 2) : la carte, la description et les livres proches. @return array<string, mixed> */
    public function fiche(array $livre, bool $avecSimilaires = true): array
    {
        return $this->carte($livre) + [
            'description' => $livre['description'],
            'langue' => $livre['langue'],
            'format' => $livre['format'],
            'limite_par_commande' => $this->limite($livre),
        ] + ($avecSimilaires ? ['similaires' => array_map($this->carte(...), $this->similaires($livre))] : []);
    }

    /** Livre publié par son slug (avec auteur et catégorie), ou null. */
    public function livrePublie(string $slug): ?array
    {
        return $this->ctx->base()->ligne(self::SELECT . " WHERE l.slug = ? AND l.statut = 'publie'", [$slug]);
    }

    /** Livre par identifiant (tout statut), ou null. */
    public function livre(int $id): ?array
    {
        return $this->ctx->base()->ligne(self::SELECT . ' WHERE l.id = ?', [$id]);
    }

    /**
     * Livres par identifiants, indexés par id. Avec $verrou, les lignes sont
     * verrouillées (SELECT ... FOR UPDATE) par id croissant, pour qu'aucune
     * transaction n'en bloque une autre (PLAN 5.3).
     *
     * @param list<int> $ids
     * @return array<int, array<string, mixed>>
     */
    public function livresParIds(array $ids, bool $verrou = false): array
    {
        $ids = array_values(array_unique(array_map('intval', $ids)));
        if ($ids === []) {
            return [];
        }
        sort($ids);
        $base = $this->ctx->base();
        $marques = Base::marques(count($ids));
        $livres = [];
        if (!$verrou) {
            foreach ($base->lignes(self::SELECT . " WHERE l.id IN ({$marques}) ORDER BY l.id", $ids) as $ligne) {
                $livres[(int) $ligne['id']] = $ligne;
            }
            return $livres;
        }

        // Verrou sur les livres seuls : un auteur ou une catégorie partagés par
        // plusieurs livres ne doivent pas être verrouillés (interblocage entre
        // deux commandes de livres différents du même auteur). Les libellés
        // viennent ensuite d'une lecture sans verrou.
        foreach ($base->lignes("SELECT l.* FROM lib_livres l WHERE l.id IN ({$marques}) ORDER BY l.id FOR UPDATE", $ids) as $ligne) {
            $livres[(int) $ligne['id']] = $ligne + ['auteur_nom' => null, 'auteur_slug' => null, 'categorie_nom' => null, 'categorie_slug' => null];
        }
        if ($livres !== []) {
            $libelles = $base->lignes(
                "SELECT l.id, a.nom AS auteur_nom, a.slug AS auteur_slug, c.nom AS categorie_nom, c.slug AS categorie_slug
                   FROM lib_livres l
                   LEFT JOIN lib_auteurs a ON a.id = l.auteur_id
                   LEFT JOIN lib_categories c ON c.id = l.categorie_id
                  WHERE l.id IN ({$marques})",
                $ids
            );
            foreach ($libelles as $libelle) {
                $id = (int) $libelle['id'];
                if (isset($livres[$id])) {
                    unset($libelle['id']);
                    $livres[$id] = $libelle + $livres[$id];
                }
            }
        }

        return $livres;
    }

    /**
     * Réponse complète de la route « catalogue » (sans le « ok »).
     *
     * @return array<string, mixed>
     */
    public function vitrine(): array
    {
        $base = $this->ctx->base();
        $lignes = $base->lignes(self::SELECT . " WHERE l.statut = 'publie' ORDER BY l.publie_le DESC, l.titre");
        $livres = array_map($this->carte(...), $lignes);

        $auteurs = [];
        $categories = [];
        $collections = [];
        foreach ($lignes as $ligne) {
            if ($ligne['auteur_id'] !== null) {
                $id = (int) $ligne['auteur_id'];
                $auteurs[$id] ??= ['id' => $id, 'nom' => $ligne['auteur_nom'], 'slug' => $ligne['auteur_slug'], 'nb' => 0];
                $auteurs[$id]['nb']++;
            }
            if ($ligne['categorie_id'] !== null) {
                $id = (int) $ligne['categorie_id'];
                $categories[$id] ??= ['id' => $id, 'nom' => $ligne['categorie_nom'], 'slug' => $ligne['categorie_slug'], 'nb' => 0];
                $categories[$id]['nb']++;
            }
            if ($ligne['collection'] !== null && $ligne['collection'] !== '') {
                $collections[$ligne['collection']] ??= ['nom' => $ligne['collection'], 'nb' => 0];
                $collections[$ligne['collection']]['nb']++;
            }
        }
        $ordreCategories = [];
        foreach ($base->lignes('SELECT id, ordre FROM lib_categories') as $c) {
            $ordreCategories[(int) $c['id']] = (int) $c['ordre'];
        }
        usort($categories, static fn (array $a, array $b) => [$ordreCategories[$a['id']] ?? 0, $a['nom']] <=> [$ordreCategories[$b['id']] ?? 0, $b['nom']]);
        usort($auteurs, static fn (array $a, array $b) => strcoll((string) $a['nom'], (string) $b['nom']));
        usort($collections, static fn (array $a, array $b) => strcoll($a['nom'], $b['nom']));

        return [
            'livres' => $livres,
            'auteurs' => array_values($auteurs),
            'categories' => array_values($categories),
            'collections' => array_values($collections),
            'vedette' => $this->vedette($livres),
            'reglages' => $this->ctx->reglages()->publics(),
        ];
    }

    /**
     * Livre du moment : celui choisi dans la gestion ; sinon le plus récent
     * qui a une couverture et se récupère tout de suite ; sinon le plus récent.
     *
     * @param list<array<string, mixed>> $cartes
     * @return array<string, mixed>|null
     */
    private function vedette(array $cartes): ?array
    {
        foreach ($cartes as $carte) {
            if ($carte['vedette']) {
                return $carte;
            }
        }
        foreach ($cartes as $carte) {
            if ($carte['couverture'] !== null && in_array($carte['disponibilite'], self::IMMEDIATES, true)) {
                return $carte;
            }
        }

        return $cartes[0] ?? null;
    }

    /**
     * Livres proches : même auteur, puis même collection, puis même catégorie.
     *
     * @return list<array<string, mixed>>
     */
    private function similaires(array $livre): array
    {
        $base = $this->ctx->base();
        $id = (int) $livre['id'];
        $trouves = [];
        $groupes = [];
        if ($livre['auteur_id'] !== null) {
            $groupes[] = ['l.auteur_id = ?', (int) $livre['auteur_id'], 'l.publie_le DESC'];
        }
        if ($livre['collection'] !== null && $livre['collection'] !== '') {
            $groupes[] = ['l.collection = ?', $livre['collection'], 'l.tome, l.titre'];
        }
        if ($livre['categorie_id'] !== null) {
            $groupes[] = ['l.categorie_id = ?', (int) $livre['categorie_id'], 'l.publie_le DESC'];
        }
        foreach ($groupes as [$condition, $valeur, $ordre]) {
            $lignes = $base->lignes(
                self::SELECT . " WHERE l.statut = 'publie' AND l.id <> ? AND {$condition} ORDER BY {$ordre} LIMIT " . (self::SIMILAIRES + 1),
                [$id, $valeur]
            );
            foreach ($lignes as $ligne) {
                if (count($trouves) >= self::SIMILAIRES) {
                    break 2;
                }
                $trouves[(int) $ligne['id']] ??= $ligne;
            }
        }

        return array_values($trouves);
    }

    /** ETag du catalogue : compteurs du pouls (catalogue, stock, réglages) et jour à Toronto. */
    public function etiquette(string $extra = ''): string
    {
        return $this->ctx->pouls()->etiquette(['catalogue', 'stock', 'reglages'], $extra);
    }

    /** Adresses des fiches publiées pour le plan du site. @return list<array{slug: string, modifie_le: string}> */
    public function pourPlanDuSite(): array
    {
        return $this->ctx->base()->lignes("SELECT slug, modifie_le FROM lib_livres WHERE statut = 'publie' ORDER BY titre");
    }
}
