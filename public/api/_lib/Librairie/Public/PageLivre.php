<?php
declare(strict_types=1);

namespace Evh\Librairie\Public;

use Evh\Librairie\Catalogue\Catalogue;
use Evh\Librairie\Socle\Contexte;
use Evh\Librairie\Socle\Reponse;
use Evh\Librairie\Socle\Requete;

/**
 * Fiche d'un livre à l'adresse /librairie/<slug> (API 4) : renvoie
 * librairie-livre.html où le bloc <!--LIB-META-->...<!--/LIB-META--> est
 * remplacé par les balises du livre (titre, description, canonical, Open
 * Graph, Twitter, JSON-LD Book + Offer), pour les moteurs de recherche et
 * l'aperçu des partages. Toutes les valeurs sont échappées.
 */
final class PageLivre
{
    /**
     * CSP des pages de la librairie, la même que dans le .htaccess racine et
     * routeur-dev.php : aucun script ni style en ligne (revue front-public P14).
     */
    public const CSP = "default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

    /** En-têtes de sécurité de la fiche et de sa page 404 (nosniff et Referrer-Policy : Reponse). */
    private const ENTETES = [
        'Content-Security-Policy' => self::CSP,
        'Permissions-Policy' => 'camera=()',
    ];

    private const DISPONIBILITES = [
        Catalogue::EN_STOCK => 'https://schema.org/InStock',
        Catalogue::STOCK_LIMITE => 'https://schema.org/LimitedAvailability',
        Catalogue::DISPONIBLE => 'https://schema.org/InStock',
        Catalogue::PRECOMMANDE => 'https://schema.org/PreOrder',
        Catalogue::A_PARAITRE => 'https://schema.org/PreOrder',
        Catalogue::EPUISE => 'https://schema.org/OutOfStock',
    ];

    public function __construct(private readonly Contexte $ctx)
    {
    }

    public function servir(Requete $requete): Reponse
    {
        // __DIR__ : public_html/api/_lib/Librairie/Public
        $racine = dirname(__DIR__, 4);
        $slug = $requete->parametre('slug') ?? '';
        $livre = preg_match('/^[a-z0-9-]{1,190}$/', $slug) ? $this->ctx->catalogue()->livrePublie($slug) : null;
        $gabarit = @file_get_contents($racine . '/librairie-livre.html');
        if ($livre === null || $gabarit === false) {
            if ($gabarit === false) {
                $this->ctx->logger()->error('Librairie : librairie-livre.html introuvable pour page-livre.php');
            }
            return $this->introuvable($racine);
        }

        $html = $this->remplacerMeta($gabarit, $livre);
        $html = (string) preg_replace('/<body\b([^>]*)>/', '<body$1 data-slug="' . self::e($slug) . '">', $html, 1);

        $etag = '"' . substr(hash('sha256', $html), 0, 32) . '"';
        $entetes = self::ENTETES + [
            'Content-Type' => 'text/html; charset=utf-8',
            'Cache-Control' => 'no-cache',
            'ETag' => $etag,
        ];
        if ($requete->siAucuneCorrespondance() === $etag) {
            return Reponse::vide(304, $entetes);
        }

        return Reponse::brut($html, 'text/html; charset=utf-8', $entetes);
    }

    private function remplacerMeta(string $gabarit, array $livre): string
    {
        $debut = strpos($gabarit, '<!--LIB-META-->');
        $fin = strpos($gabarit, '<!--/LIB-META-->');
        if ($debut === false || $fin === false || $fin < $debut) {
            $this->ctx->logger()->error('Librairie : marqueurs LIB-META absents de librairie-livre.html');
            return $gabarit;
        }
        $ancien = substr($gabarit, $debut, $fin - $debut);
        $bloc = $this->balises($livre, $ancien);

        return substr($gabarit, 0, $debut) . "<!--LIB-META-->\n" . $bloc . substr($gabarit, $fin);
    }

    private function balises(array $livre, string $ancien): string
    {
        $catalogue = $this->ctx->catalogue();
        $liens = $this->ctx->liens();
        $carte = $catalogue->carte($livre);
        $url = $liens->livre((string) $livre['slug']);
        $auteur = $livre['auteur_nom'] ?? null;
        $titre = $livre['titre'] . ($auteur ? ', ' . $auteur : '') . ' | Librairie Vases d\'Honneur Chicoutimi';
        $description = $this->description($livre);
        $nomSite = "Église Vases d'Honneur Chicoutimi";

        // Image de partage : la couverture, sinon l'image par défaut du site (reprise du gabarit).
        $image = null;
        $largeur = 1200;
        $hauteur = 630;
        if ($carte['couverture'] !== null) {
            $image = $liens->absolu($carte['couverture']['partage']);
        } elseif (preg_match('/<meta property="og:image" content="([^"]+)"/', $ancien, $m)) {
            $image = html_entity_decode($m[1], ENT_QUOTES | ENT_HTML5, 'UTF-8');
            $largeur = preg_match('/og:image:width" content="([0-9]+)"/', $ancien, $l) ? (int) $l[1] : null;
            $hauteur = preg_match('/og:image:height" content="([0-9]+)"/', $ancien, $h) ? (int) $h[1] : null;
        }

        $balises = [
            '<title>' . self::e($titre) . '</title>',
            '<meta name="description" content="' . self::e($description) . '" />',
            '<link rel="canonical" href="' . self::e($url) . '" />',
            '<meta name="robots" content="index, follow, max-image-preview:large" />',
            '<meta name="theme-color" content="#0a4a44" />',
            '<meta property="og:site_name" content="' . self::e($nomSite) . '" />',
            '<meta property="og:title" content="' . self::e($titre) . '" />',
            '<meta property="og:description" content="' . self::e($description) . '" />',
            '<meta property="og:type" content="book" />',
            '<meta property="og:locale" content="fr_CA" />',
            '<meta property="og:url" content="' . self::e($url) . '" />',
        ];
        if ($livre['isbn']) {
            $balises[] = '<meta property="book:isbn" content="' . self::e((string) $livre['isbn']) . '" />';
        }
        if ($livre['date_sortie']) {
            $balises[] = '<meta property="book:release_date" content="' . self::e((string) $livre['date_sortie']) . '" />';
        }
        if ($image !== null) {
            $balises[] = '<meta property="og:image" content="' . self::e($image) . '" />';
            $balises[] = '<meta property="og:image:alt" content="' . self::e('Couverture du livre « ' . $livre['titre'] . ' »') . '" />';
            if ($largeur !== null && $hauteur !== null) {
                $balises[] = '<meta property="og:image:width" content="' . $largeur . '" />';
                $balises[] = '<meta property="og:image:height" content="' . $hauteur . '" />';
            }
        }
        $balises[] = '<meta name="twitter:card" content="summary_large_image" />';
        $balises[] = '<meta name="twitter:title" content="' . self::e($titre) . '" />';
        $balises[] = '<meta name="twitter:description" content="' . self::e($description) . '" />';
        if ($image !== null) {
            $balises[] = '<meta name="twitter:image" content="' . self::e($image) . '" />';
        }
        $balises[] = '<script type="application/ld+json">' . $this->jsonLd($livre, $carte, $url, $description, $image) . '</script>';

        return implode("\n", $balises) . "\n";
    }

    private function jsonLd(array $livre, array $carte, string $url, string $description, ?string $image): string
    {
        $donnees = array_filter([
            '@context' => 'https://schema.org',
            '@type' => 'Book',
            'name' => $livre['titre'],
            'alternativeHeadline' => $livre['sous_titre'],
            'author' => $livre['auteur_nom'] ? ['@type' => 'Person', 'name' => $livre['auteur_nom']] : null,
            'publisher' => $livre['editeur'] ? ['@type' => 'Organization', 'name' => $livre['editeur']] : null,
            'isbn' => $livre['isbn'],
            'numberOfPages' => $livre['pages'] === null ? null : (int) $livre['pages'],
            'inLanguage' => $livre['langue'],
            'datePublished' => $livre['date_sortie'],
            'isPartOf' => $livre['collection'] ? ['@type' => 'BookSeries', 'name' => $livre['collection']] : null,
            'image' => $image,
            'description' => $description,
            'url' => $url,
            // Pas d'offre sans prix : Google l'exige, et 0 $ serait faux.
            'offers' => $carte['prix_cents'] === null ? null : [
                '@type' => 'Offer',
                'price' => number_format($carte['prix_cents'] / 100, 2, '.', ''),
                'priceCurrency' => 'CAD',
                'availability' => self::DISPONIBILITES[$carte['disponibilite']] ?? 'https://schema.org/InStock',
                'url' => $url,
            ],
        ], static fn ($valeur) => $valeur !== null && $valeur !== '');

        return (string) json_encode($donnees, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT);
    }

    /** 160 caractères au plus : début de la description, sinon une phrase avec le titre et l'auteur. */
    private function description(array $livre): string
    {
        $texte = trim((string) ($livre['description'] ?? ''));
        if ($texte !== '') {
            $texte = (string) preg_replace('/\s+/u', ' ', $texte);
        } else {
            $texte = '« ' . $livre['titre'] . ' »' . ($livre['auteur_nom'] ? ', par ' . $livre['auteur_nom'] : '')
                . ". À réserver en ligne et à récupérer à l'église, à la librairie Vases d'Honneur Chicoutimi.";
        }
        if (mb_strlen($texte) <= 160) {
            return $texte;
        }
        $coupe = mb_substr($texte, 0, 157);
        $espace = mb_strrpos($coupe, ' ');

        return rtrim($espace !== false && $espace > 100 ? mb_substr($coupe, 0, $espace) : $coupe, " ,;:.") . '...';
    }

    /**
     * Livre inconnu ou non publié : la page « livre introuvable » de la
     * librairie, avec un lien vers le catalogue (évaluation finale E8), ou la
     * page 404 du site si elle manque. Statut 404, mêmes en-têtes de sécurité
     * que la fiche (revue front-public P15) et jamais indexée.
     */
    private function introuvable(string $racine): Reponse
    {
        $page = false;
        foreach (['/librairie-introuvable.html', '/404.html'] as $fichier) {
            $page = is_file($racine . $fichier) ? @file_get_contents($racine . $fichier) : false;
            if ($page !== false) {
                break;
            }
        }

        return Reponse::brut(
            $page === false ? 'Page introuvable' : $page,
            $page === false ? 'text/plain; charset=utf-8' : 'text/html; charset=utf-8',
            self::ENTETES + ['X-Robots-Tag' => 'noindex'],
            404
        );
    }

    private static function e(string $valeur): string
    {
        return htmlspecialchars($valeur, ENT_QUOTES | ENT_SUBSTITUTE | ENT_HTML5, 'UTF-8');
    }
}
