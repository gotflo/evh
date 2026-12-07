<?php
declare(strict_types=1);

namespace Evh\Librairie\Catalogue;

use Evh\Librairie\Socle\Contexte;
use Evh\Librairie\Socle\ErreurHttp;
use Evh\Librairie\Socle\Reponse;
use Evh\Librairie\Socle\Requete;

/**
 * Couvertures des livres (PLAN 3.3).
 *
 * À l'envoi : vérification (finfo + getimagesize : JPEG, PNG ou WebP, 8 Mo,
 * 40 mégapixels), réencodage par GD (métadonnées supprimées). Les marges
 * unies autour du livre (fond blanc, d'une seule couleur ou transparent) sont
 * retirées avant le redimensionnement ; le livre lui-même n'est jamais
 * recadré. L'original est gardé entier, pour pouvoir refaire le traitement.
 * Produits : <id>-<8 hex>-360.webp, -720.webp (largeur) et -partage.jpg
 * (1200 x 630, couverture centrée sur fond teal). Originaux et produits sont
 * gardés dans evh_private/librairie/couvertures/ ; les produits sont copiés
 * dans le dossier statique public (medias/librairie/), que le serveur web
 * sert sans lancer PHP. couverture.php republie un fichier qui manque.
 */
final class Couvertures
{
    public const URL = '/medias/librairie/';
    public const MOTIF = '/^[0-9]+-[a-f0-9]{8}-(360\.webp|720\.webp|partage\.jpg)$/';
    public const MAX_OCTETS = 8 * 1024 * 1024;
    public const MAX_PIXELS = 40_000_000;
    public const MIN_COTE = 100;

    private const SUFFIXES = ['-360.webp', '-720.webp', '-partage.jpg'];
    private const PARTAGE_LARGEUR = 1200;
    private const PARTAGE_HAUTEUR = 630;

    /** Marges unies : écart toléré par canal (bruit de compression JPEG) et seuils de transparence. */
    private const ECART_FOND = 26;
    private const ALPHA_FOND = 100;
    private const ALPHA_OPAQUE = 16;

    private const HTACCESS = <<<'HTACCESS'
# Couvertures publiées par la librairie : images seulement, aucun script.
Options -Indexes -ExecCGI
RemoveHandler .php .phtml .phar .cgi .pl .py
AddType image/webp .webp
<IfModule mod_authz_core.c>
  <FilesMatch ".">
    Require all denied
  </FilesMatch>
  <FilesMatch "^[0-9]+-[a-f0-9]{8}-(360\.webp|720\.webp|partage\.jpg)$">
    Require all granted
  </FilesMatch>
</IfModule>
<IfModule mod_headers.c>
  Header set Cache-Control "public, max-age=31536000, immutable"
  Header set X-Content-Type-Options "nosniff"
</IfModule>
# Fichier absent (dossier effacé, déménagement) : couverture.php le republie.
<IfModule mod_rewrite.c>
  RewriteEngine On
  RewriteCond %{REQUEST_FILENAME} !-f
  RewriteRule ^([0-9]+-[a-f0-9]{8}-(360\.webp|720\.webp|partage\.jpg))$ /api/librairie/couverture.php?f=$1 [L]
</IfModule>

HTACCESS;

    public function __construct(private readonly Contexte $ctx)
    {
    }

    /** Objet Couverture de l'API, ou null sans image. @return array<string, mixed>|null */
    public static function objet(array $livre): ?array
    {
        $base = $livre['couverture'] ?? null;
        if ($base === null || $base === '') {
            return null;
        }

        return [
            'petite' => self::URL . $base . '-360.webp',
            'grande' => self::URL . $base . '-720.webp',
            'partage' => self::URL . $base . '-partage.jpg',
            'couleur' => $livre['couverture_couleur'] ?? null,
            'ratio' => $livre['couverture_ratio'] === null ? null : round((float) $livre['couverture_ratio'], 3),
        ];
    }

    /**
     * Vérifie et traite une image envoyée, puis publie ses produits.
     * Lance une erreur 422 lisible si l'image ne convient pas.
     *
     * @return array{couverture: string, couverture_couleur: string, couverture_ratio: float}
     */
    public function traiter(int $livreId, string $chemin): array
    {
        return $this->produire($livreId, $this->charger($chemin));
    }

    /**
     * Refait les produits d'une couverture depuis son original gardé dans le
     * dossier privé (outil librairie-couvertures.php). Les nouveaux fichiers
     * portent une nouvelle base ; l'appelant enregistre le livre, puis
     * supprime les fichiers de l'ancienne base. null si l'original manque.
     *
     * @return array{couverture: string, couverture_couleur: string, couverture_ratio: float}|null
     */
    public function retraiter(int $livreId, string $base): ?array
    {
        $image = $this->chargerOriginal($base);

        return $image === null ? null : $this->produire($livreId, $image, $this->fichierOriginal($base));
    }

    /**
     * Ce que donnerait un nouveau traitement de l'original, sans rien écrire :
     * ratio et couleur après retrait des marges unies, ou null si l'original manque.
     *
     * @return array{couverture_couleur: string, couverture_ratio: float, rognee: bool}|null
     */
    public function apercu(string $base): ?array
    {
        $image = $this->chargerOriginal($base);
        if ($image === null) {
            return null;
        }
        $rognee = self::sansMarges($image);
        $resultat = [
            'couverture_couleur' => self::couleurDominante($rognee),
            'couverture_ratio' => round(imagesx($rognee) / imagesy($rognee), 3),
            'rognee' => $rognee !== $image,
        ];
        if ($rognee !== $image) {
            imagedestroy($rognee);
        }
        imagedestroy($image);

        return $resultat;
    }

    /**
     * Original gardé à côté des produits, réouvert sans les contrôles d'envoi
     * (c'est notre propre réencodage), ou null.
     */
    private function chargerOriginal(string $base): ?\GdImage
    {
        $fichier = $this->fichierOriginal($base);
        if ($fichier === null) {
            return null;
        }
        $image = str_ends_with($fichier, '.png') ? @imagecreatefrompng($fichier) : @imagecreatefromjpeg($fichier);
        if (!$image instanceof \GdImage) {
            return null;
        }
        if (!imageistruecolor($image)) {
            imagepalettetotruecolor($image);
        }

        return $image;
    }

    /** Chemin de l'original gardé dans le dossier privé (PNG ou JPEG), ou null. */
    private function fichierOriginal(string $base): ?string
    {
        if (!preg_match('/^[0-9]+-[a-f0-9]{8}$/', $base)) {
            return null;
        }
        foreach (['-original.png', '-original.jpg'] as $suffixe) {
            if (is_file($this->dossierPrive() . '/' . $base . $suffixe)) {
                return $this->dossierPrive() . '/' . $base . $suffixe;
            }
        }

        return null;
    }

    /**
     * Original gardé tel quel (sans retrait des marges, pour pouvoir refaire
     * le traitement), puis produits faits sur l'image sans ses marges unies.
     * $copieDe : original déjà gardé, recopié à l'octet près plutôt que
     * réencodé (un JPEG réencodé à chaque reprise perdrait en qualité).
     *
     * @return array{couverture: string, couverture_couleur: string, couverture_ratio: float}
     */
    private function produire(int $livreId, \GdImage $original, ?string $copieDe = null): array
    {
        $base = $livreId . '-' . bin2hex(random_bytes(4));
        $dossier = $this->dossierPrive();
        $image = $original;
        try {
            if ($copieDe === null) {
                $this->enregistrerOriginal($original, $dossier . '/' . $base);
            } elseif (!copy($copieDe, $dossier . '/' . $base . (str_ends_with($copieDe, '.png') ? '-original.png' : '-original.jpg'))) {
                throw new \RuntimeException('Copie de l\'original impossible');
            }
            $image = self::sansMarges($original);
            $largeur = imagesx($image);
            $hauteur = imagesy($image);
            foreach ([360, 720] as $cible) {
                $reduite = self::redimensionner($image, min($cible, $largeur));
                if (!imagewebp($reduite, $dossier . '/' . $base . '-' . $cible . '.webp', 82)) {
                    throw new \RuntimeException('Écriture WebP impossible');
                }
                imagedestroy($reduite);
            }
            $partage = self::imagePartage($image);
            if (!imagejpeg($partage, $dossier . '/' . $base . '-partage.jpg', 86)) {
                throw new \RuntimeException('Écriture JPEG impossible');
            }
            imagedestroy($partage);
            $couleur = self::couleurDominante($image);
        } catch (\Throwable $e) {
            $this->supprimerFichiers($base);
            throw $e;
        } finally {
            if ($image !== $original) {
                imagedestroy($image);
            }
            imagedestroy($original);
        }

        $this->publier($base);

        return [
            'couverture' => $base,
            'couverture_couleur' => $couleur,
            'couverture_ratio' => round($largeur / $hauteur, 3),
        ];
    }

    /** Copie les trois produits d'une couverture dans le dossier statique. */
    public function publier(string $base): void
    {
        foreach (self::SUFFIXES as $suffixe) {
            $this->publierFichier($base . $suffixe);
        }
    }

    /** Supprime les fichiers d'une ancienne couverture (publics et privés). */
    public function supprimerFichiers(?string $base): void
    {
        if ($base === null || !preg_match('/^[0-9]+-[a-f0-9]{8}$/', $base)) {
            return;
        }
        $public = $this->dossierPublic(false);
        foreach (self::SUFFIXES as $suffixe) {
            @unlink($this->dossierPrive() . '/' . $base . $suffixe);
            if ($public !== null) {
                @unlink($public . '/' . $base . $suffixe);
            }
        }
        foreach (['-original.jpg', '-original.png'] as $suffixe) {
            @unlink($this->dossierPrive() . '/' . $base . $suffixe);
        }
    }

    /** Secours de couverture.php : republie le fichier demandé puis le sert. */
    public function servirSecours(Requete $requete): Reponse
    {
        $nom = $requete->parametre('f') ?? '';
        if (!preg_match(self::MOTIF, $nom)) {
            return Reponse::brut('Introuvable', 'text/plain; charset=utf-8', [], 404);
        }
        $source = $this->dossierPrive() . '/' . $nom;
        if (!is_file($source)) {
            return Reponse::brut('Introuvable', 'text/plain; charset=utf-8', [], 404);
        }
        try {
            $this->publierFichier($nom);
        } catch (\Throwable $e) {
            $this->ctx->logger()->error('Librairie : couverture non republiée', ['fichier' => $nom, 'erreur' => $e->getMessage()]);
        }

        $etag = '"' . md5_file($source) . '"';
        $entetes = [
            'Cache-Control' => 'public, max-age=31536000, immutable',
            'ETag' => $etag,
        ];
        if ($requete->siAucuneCorrespondance() === $etag) {
            return Reponse::vide(304, $entetes);
        }
        $type = str_ends_with($nom, '.webp') ? 'image/webp' : 'image/jpeg';

        return Reponse::brut((string) file_get_contents($source), $type, $entetes);
    }

    public function dossierPrive(): string
    {
        return $this->ctx->config->privatePath('librairie/couvertures');
    }

    /**
     * Dossier statique des couvertures publiées : LIBRAIRIE_MEDIAS_DIR, sinon
     * public_html/medias/librairie. Créé avec son .htaccess si besoin.
     */
    public function dossierPublic(bool $creer = true): ?string
    {
        // __DIR__ : public_html/api/_lib/Librairie/Catalogue
        $dossier = rtrim($this->ctx->config->get('LIBRAIRIE_MEDIAS_DIR', dirname(__DIR__, 4) . '/medias/librairie'), '/\\');
        if (!is_dir($dossier)) {
            if (!$creer) {
                return null;
            }
            if (!@mkdir($dossier, 0755, true) && !is_dir($dossier)) {
                throw new \RuntimeException('Dossier des couvertures impossible à créer');
            }
        }
        if ($creer && !is_file($dossier . '/.htaccess')) {
            file_put_contents($dossier . '/.htaccess', self::HTACCESS);
        }

        return $dossier;
    }

    private function publierFichier(string $nom): void
    {
        $source = $this->dossierPrive() . '/' . $nom;
        if (!is_file($source)) {
            throw new \RuntimeException('Couverture absente du dossier privé : ' . $nom);
        }
        $cible = $this->dossierPublic() . '/' . $nom;
        $temporaire = $cible . '.' . bin2hex(random_bytes(3)) . '.tmp';
        if (!copy($source, $temporaire) || !rename($temporaire, $cible)) {
            @unlink($temporaire);
            throw new \RuntimeException('Publication de la couverture impossible : ' . $nom);
        }
    }

    /** Ouvre l'image envoyée après toutes les vérifications. */
    private function charger(string $chemin): \GdImage
    {
        $invalide = static fn (string $message) => ErreurHttp::validation(['fichier' => $message], $message);

        if (!is_file($chemin) || filesize($chemin) === 0) {
            throw $invalide("Aucune image n'a été reçue.");
        }
        if (filesize($chemin) > self::MAX_OCTETS) {
            throw $invalide('Cette image est trop lourde (8 Mo au maximum).');
        }
        $type = (new \finfo(FILEINFO_MIME_TYPE))->file($chemin);
        $infos = @getimagesize($chemin);
        $acceptes = ['image/jpeg' => IMAGETYPE_JPEG, 'image/png' => IMAGETYPE_PNG, 'image/webp' => IMAGETYPE_WEBP];
        if (!isset($acceptes[$type]) || $infos === false || $infos[2] !== $acceptes[$type]) {
            throw $invalide('Format non accepté. Envoyez une image JPEG, PNG ou WebP.');
        }
        [$largeur, $hauteur] = $infos;
        if ($largeur < self::MIN_COTE || $hauteur < self::MIN_COTE) {
            throw $invalide('Cette image est trop petite (100 pixels de côté au minimum).');
        }
        if ($largeur * $hauteur > self::MAX_PIXELS) {
            throw $invalide('Cette image est trop grande (40 mégapixels au maximum).');
        }

        $image = match ($type) {
            'image/jpeg' => @imagecreatefromjpeg($chemin),
            'image/png' => @imagecreatefrompng($chemin),
            default => @imagecreatefromwebp($chemin),
        };
        if (!$image instanceof \GdImage) {
            throw $invalide("Cette image n'a pas pu être lue. Essayez de l'enregistrer de nouveau en JPEG.");
        }
        if (!imageistruecolor($image)) {
            imagepalettetotruecolor($image);
        }
        if ($type === 'image/jpeg') {
            $image = self::redresser($image, $chemin);
        }

        return $image;
    }

    /** Applique l'orientation EXIF d'une photo (les métadonnées ne sont pas gardées). */
    private static function redresser(\GdImage $image, string $chemin): \GdImage
    {
        if (!function_exists('exif_read_data')) {
            return $image;
        }
        $exif = @exif_read_data($chemin);
        $angle = match ((int) ($exif['Orientation'] ?? 1)) {
            3 => 180,
            6 => -90,
            8 => 90,
            default => 0,
        };
        if ($angle === 0) {
            return $image;
        }
        $tournee = imagerotate($image, $angle, 0);
        if ($tournee instanceof \GdImage) {
            imagedestroy($image);
            return $tournee;
        }

        return $image;
    }

    private function enregistrerOriginal(\GdImage $image, string $chemin): void
    {
        if (self::aDeLaTransparence($image)) {
            imagesavealpha($image, true);
            imagepng($image, $chemin . '-original.png', 6);
            return;
        }
        imagejpeg($image, $chemin . '-original.jpg', 92);
    }

    /**
     * Retire les marges unies autour de la couverture (photo du livre posée
     * sur un fond blanc, ou d'une seule couleur, ou transparent). Le fond est
     * la couleur des quatre coins, qui doivent s'accorder ; sinon rien n'est
     * retiré. Une rangée ou une colonne ne part que si TOUS ses pixels sont de
     * la couleur du fond (à l'écart de compression près) : le livre lui-même
     * n'est jamais recadré, la première ligne qui porte un détail l'arrête.
     * Renvoie une nouvelle image, ou l'image reçue s'il n'y a rien à retirer.
     */
    public static function sansMarges(\GdImage $image): \GdImage
    {
        $l = imagesx($image);
        $h = imagesy($image);
        if ($l < 3 || $h < 3) {
            return $image;
        }
        $fond = self::couleurDesCoins($image);
        if ($fond === null) {
            return $image;
        }
        [$transparent, $r0, $g0, $b0] = $fond;
        $estFond = static function (int $c) use ($transparent, $r0, $g0, $b0): bool {
            $alpha = ($c >> 24) & 0x7f;
            if ($transparent) {
                return $alpha >= self::ALPHA_FOND;
            }

            return $alpha <= self::ALPHA_OPAQUE
                && abs((($c >> 16) & 0xff) - $r0) <= self::ECART_FOND
                && abs((($c >> 8) & 0xff) - $g0) <= self::ECART_FOND
                && abs(($c & 0xff) - $b0) <= self::ECART_FOND;
        };
        $rangeeUnie = static function (int $y, int $x0, int $x1) use ($image, $estFond): bool {
            for ($x = $x0; $x <= $x1; $x++) {
                if (!$estFond(imagecolorat($image, $x, $y))) {
                    return false;
                }
            }
            return true;
        };
        $colonneUnie = static function (int $x, int $y0, int $y1) use ($image, $estFond): bool {
            for ($y = $y0; $y <= $y1; $y++) {
                if (!$estFond(imagecolorat($image, $x, $y))) {
                    return false;
                }
            }
            return true;
        };

        $haut = 0;
        while ($haut < $h - 1 && $rangeeUnie($haut, 0, $l - 1)) {
            $haut++;
        }
        if ($haut >= $h - 1) {
            return $image;
        }
        $bas = $h - 1;
        while ($bas > $haut && $rangeeUnie($bas, 0, $l - 1)) {
            $bas--;
        }
        $gauche = 0;
        while ($gauche < $l - 1 && $colonneUnie($gauche, $haut, $bas)) {
            $gauche++;
        }
        $droite = $l - 1;
        while ($droite > $gauche && $colonneUnie($droite, $haut, $bas)) {
            $droite--;
        }

        $largeur = $droite - $gauche + 1;
        $hauteur = $bas - $haut + 1;
        if ($largeur === $l && $hauteur === $h) {
            return $image;
        }
        // Presque tout serait parti : couverture claire sur fond clair, sans
        // bord net. Dans le doute, on garde l'image entière.
        if ($largeur < self::MIN_COTE || $hauteur < self::MIN_COTE || $largeur * $hauteur < 0.15 * $l * $h) {
            return $image;
        }

        $rognee = imagecreatetruecolor($largeur, $hauteur);
        imagealphablending($rognee, false);
        imagesavealpha($rognee, true);
        imagecopy($rognee, $image, 0, 0, $gauche, $haut, $largeur, $hauteur);

        return $rognee;
    }

    /**
     * Couleur du fond si les quatre coins s'accordent : [transparent, r, g, b],
     * ou null (coins différents : pas de marge unie).
     *
     * @return array{0: bool, 1: int, 2: int, 3: int}|null
     */
    private static function couleurDesCoins(\GdImage $image): ?array
    {
        $l = imagesx($image);
        $h = imagesy($image);
        $coins = [];
        foreach ([[0, 0], [$l - 1, 0], [0, $h - 1], [$l - 1, $h - 1]] as [$x, $y]) {
            $coins[] = imagecolorat($image, $x, $y);
        }
        $alphas = array_map(static fn (int $c) => ($c >> 24) & 0x7f, $coins);
        if (min($alphas) >= self::ALPHA_FOND) {
            return [true, 0, 0, 0];
        }
        if (max($alphas) > self::ALPHA_OPAQUE) {
            return null;
        }
        $canaux = [];
        foreach ([16, 8, 0] as $decalage) {
            $valeurs = array_map(static fn (int $c) => ($c >> $decalage) & 0xff, $coins);
            if (max($valeurs) - min($valeurs) > self::ECART_FOND) {
                return null;
            }
            $canaux[] = (int) round(array_sum($valeurs) / 4);
        }

        return [false, $canaux[0], $canaux[1], $canaux[2]];
    }

    private static function redimensionner(\GdImage $image, int $largeur): \GdImage
    {
        $hauteur = max(1, (int) round(imagesy($image) * $largeur / imagesx($image)));
        $cible = imagecreatetruecolor($largeur, $hauteur);
        imagealphablending($cible, false);
        imagesavealpha($cible, true);
        imagefill($cible, 0, 0, imagecolorallocatealpha($cible, 0, 0, 0, 127));
        imagecopyresampled($cible, $image, 0, 0, 0, 0, $largeur, $hauteur, imagesx($image), imagesy($image));

        return $cible;
    }

    /** 1200 x 630 : la couverture entière, centrée sur un fond teal en dégradé. */
    private static function imagePartage(\GdImage $image): \GdImage
    {
        $l = self::PARTAGE_LARGEUR;
        $h = self::PARTAGE_HAUTEUR;
        $fond = imagecreatetruecolor($l, $h);
        // Dégradé vertical #0d5f57 vers #06302c, comme l'en-tête du site.
        for ($y = 0; $y < $h; $y++) {
            $t = $y / ($h - 1);
            $couleur = imagecolorallocate(
                $fond,
                (int) round(0x0d + (0x06 - 0x0d) * $t),
                (int) round(0x5f + (0x30 - 0x5f) * $t),
                (int) round(0x57 + (0x2c - 0x57) * $t)
            );
            imageline($fond, 0, $y, $l - 1, $y, $couleur);
        }
        $marge = 45;
        $echelle = min(($h - 2 * $marge) / imagesy($image), ($l - 2 * $marge) / imagesx($image));
        $largeur = max(1, (int) round(imagesx($image) * $echelle));
        $hauteur = max(1, (int) round(imagesy($image) * $echelle));
        imagealphablending($fond, true);
        imagecopyresampled($fond, $image, intdiv($l - $largeur, 2), intdiv($h - $hauteur, 2), 0, 0, $largeur, $hauteur, imagesx($image), imagesy($image));

        return $fond;
    }

    /** Couleur moyenne des pixels opaques, en « #rrggbb » (fond du cadre). */
    private static function couleurDominante(\GdImage $image): string
    {
        $cote = 24;
        $petite = imagecreatetruecolor($cote, $cote);
        imagealphablending($petite, false);
        imagesavealpha($petite, true);
        imagecopyresampled($petite, $image, 0, 0, 0, 0, $cote, $cote, imagesx($image), imagesy($image));
        $r = $g = $b = $n = 0;
        for ($x = 0; $x < $cote; $x++) {
            for ($y = 0; $y < $cote; $y++) {
                $c = imagecolorat($petite, $x, $y);
                if ((($c >> 24) & 0x7f) > 64) {
                    continue;
                }
                $r += ($c >> 16) & 0xff;
                $g += ($c >> 8) & 0xff;
                $b += $c & 0xff;
                $n++;
            }
        }
        imagedestroy($petite);
        if ($n === 0) {
            return '#0d5f57';
        }

        return sprintf('#%02x%02x%02x', intdiv($r, $n), intdiv($g, $n), intdiv($b, $n));
    }

    private static function aDeLaTransparence(\GdImage $image): bool
    {
        $pas = max(1, intdiv(max(imagesx($image), imagesy($image)), 64));
        for ($x = 0; $x < imagesx($image); $x += $pas) {
            for ($y = 0; $y < imagesy($image); $y += $pas) {
                if (((imagecolorat($image, $x, $y) >> 24) & 0x7f) > 0) {
                    return true;
                }
            }
        }

        return false;
    }
}
