<?php
declare(strict_types=1);

namespace Evh\Librairie\Compta;

use Evh\Librairie\Commandes\Paiements;
use Evh\Librairie\Socle\Contexte;
use Evh\Librairie\Socle\ErreurHttp;
use Evh\Librairie\Socle\Horloge;
use Evh\Librairie\Socle\Idempotence;
use Evh\Librairie\Socle\Journal;
use Evh\Librairie\Socle\Reponse;
use Evh\Librairie\Socle\Validateur;

/**
 * Dépenses (API 6.8) : liste, enregistrement avec pièce justificative,
 * annulation par contre-écriture (même catégorie, montant négatif, datée du
 * jour, motif obligatoire). Rien n'est modifié ni supprimé.
 *
 * Pièce : PDF, JPEG ou PNG, 8 Mo au plus, type réel vérifié ; les images
 * sont réencodées (métadonnées retirées) ; nom aléatoire dans le dossier
 * privé (evh_private/librairie/pieces), jamais servie directement.
 */
final class Depenses
{
    public const MAX_OCTETS = 8 * 1024 * 1024;
    public const MAX_PIXELS = 40_000_000;
    public const MAX_MONTANT = 100_000_000;

    public function __construct(private readonly Contexte $ctx)
    {
    }

    /**
     * @param array{du: string, au: string, categorie: ?string} $filtres
     * @return array{depenses: list<array<string, mixed>>, total: int, total_cents: int}
     */
    public function liste(array $filtres, int $limite, int $decalage): array
    {
        $conditions = ['d.date_depense BETWEEN ? AND ?'];
        $params = [$filtres['du'], $filtres['au']];
        if ($filtres['categorie'] !== null) {
            $conditions[] = 'd.categorie = ?';
            $params[] = $filtres['categorie'];
        }
        $where = ' WHERE ' . implode(' AND ', $conditions);
        $base = $this->ctx->base();
        $totaux = $base->ligne('SELECT COUNT(*) AS n, COALESCE(SUM(d.montant_cents), 0) AS somme FROM lib_depenses d' . $where, $params);
        $lignes = $base->lignes(
            self::SELECT . $where . ' ORDER BY d.date_depense DESC, d.id DESC LIMIT ' . $limite . ' OFFSET ' . $decalage,
            $params
        );

        return [
            'depenses' => array_map(self::objet(...), $lignes),
            'total' => (int) $totaux['n'],
            'total_cents' => (int) $totaux['somme'],
        ];
    }

    private const SELECT = 'SELECT d.*, f.nom AS fournisseur_nom,
            (SELECT a.id FROM lib_depenses a WHERE a.annulation_de = d.id) AS annulee_par
          FROM lib_depenses d LEFT JOIN lib_fournisseurs f ON f.id = d.fournisseur_id';

    /** @return array<string, mixed> */
    public static function objet(array $d): array
    {
        return [
            'id' => (int) $d['id'],
            'date' => $d['date_depense'],
            'categorie' => $d['categorie'],
            'libelle' => $d['libelle'],
            'fournisseur' => $d['fournisseur_nom'],
            'fournisseur_id' => $d['fournisseur_id'] === null ? null : (int) $d['fournisseur_id'],
            'montant_cents' => (int) $d['montant_cents'],
            'mode' => $d['mode'],
            'reference' => $d['reference'],
            'piece' => $d['piece'] !== null,
            'piece_nom' => $d['piece_nom'],
            'reception_id' => $d['reception_id'] === null ? null : (int) $d['reception_id'],
            'annulee' => $d['annulee_par'] !== null,
            'annulation_de' => $d['annulation_de'] === null ? null : (int) $d['annulation_de'],
            'motif' => $d['motif'],
        ];
    }

    /** @return array<string, mixed>|null objet Depense */
    public function charger(int $id): ?array
    {
        $d = $this->ctx->base()->ligne(self::SELECT . ' WHERE d.id = ?', [$id]);

        return $d === null ? null : self::objet($d);
    }

    /**
     * Enregistre une dépense (formulaire multipart, idempotent).
     *
     * @param array<string, ?string> $champs champs texte du formulaire
     * @param array{tmp_name: string, name: string, size: int, error: int}|null $fichier
     * @return array{id: int, rejeu: bool}
     */
    public function enregistrer(array $champs, ?array $fichier, int $utilisateurId): array
    {
        $v = new Validateur($champs);
        $cle = $v->uuid('cle_idempotence');
        $date = $v->date('date');
        $categorie = $v->choix('categorie', Compta::CATEGORIES, true, null, 'Choisissez une catégorie de dépense.');
        $libelle = $v->texte('libelle', 2, 200, true, false, null, 'ce qui a été payé');
        $montant = $v->entier('montant_cents', 1, self::MAX_MONTANT);
        $mode = $v->choix('mode', Paiements::MODES, true, null, 'Choisissez le mode de paiement.');
        $fournisseurId = $v->entier('fournisseur_id', 1, 2147483647, false);
        $reference = $v->texte('reference', 1, 80, false);
        if ($date !== null && ($date > Horloge::aujourdhui() || $date < substr(Horloge::decale('-2 years'), 0, 10))) {
            $v->erreur('date', "La date doit être aujourd'hui ou dans les deux dernières années.");
        }
        $v->verifier();
        if ($fournisseurId !== null && $this->ctx->base()->valeur('SELECT id FROM lib_fournisseurs WHERE id = ?', [$fournisseurId]) === null) {
            throw ErreurHttp::validation(['fournisseur_id' => 'Ce fournisseur est introuvable.']);
        }

        $piece = null;
        $empreinteFichier = null;
        if ($fichier !== null && $fichier['error'] !== UPLOAD_ERR_NO_FILE) {
            $piece = $this->preparerPiece($fichier);
            $empreinteFichier = hash_file('sha256', $piece['chemin']);
        }
        $corps = $champs + ['piece_sha256' => $empreinteFichier];
        unset($corps['cle_idempotence']);

        $dossier = $this->dossier();
        $nomFichier = null;
        try {
            $resultat = $this->ctx->idempotence()->executer(
                $cle,
                'compta/depenses/enregistrer',
                $corps,
                $utilisateurId,
                'depense',
                function () use ($date, $categorie, $libelle, $montant, $mode, $fournisseurId, $reference, $piece, $dossier, $utilisateurId, &$nomFichier): int {
                    // Transaction rejouée après un interblocage : la pièce déjà déplacée sert de nouveau.
                    if ($piece !== null && ($nomFichier === null || !is_file($dossier . '/' . $nomFichier))) {
                        $nomFichier = bin2hex(random_bytes(16)) . '.' . $piece['extension'];
                        if (!@rename($piece['chemin'], $dossier . '/' . $nomFichier) && !@copy($piece['chemin'], $dossier . '/' . $nomFichier)) {
                            throw new \RuntimeException('Pièce justificative impossible à enregistrer');
                        }
                    }
                    $id = $this->ctx->base()->inserer('lib_depenses', [
                        'date_depense' => $date,
                        'categorie' => $categorie,
                        'libelle' => $libelle,
                        'fournisseur_id' => $fournisseurId,
                        'montant_cents' => $montant,
                        'mode' => $mode,
                        'reference' => $reference,
                        'piece' => $nomFichier,
                        'piece_nom' => $piece['nom'] ?? null,
                        'utilisateur_id' => $utilisateurId,
                        'cree_le' => Horloge::maintenant(),
                    ]);
                    $this->ctx->journal()->noter(Journal::EQUIPE, $utilisateurId, 'depense.enregistrer', 'depense', $id, [
                        'categorie' => $categorie, 'montant_cents' => $montant, 'piece' => $nomFichier !== null,
                    ]);
                    $this->ctx->signaler('compta');

                    return $id;
                }
            );
        } catch (\Throwable $e) {
            if ($nomFichier !== null) {
                @unlink($dossier . '/' . $nomFichier);
            }
            throw $e;
        } finally {
            if ($piece !== null && is_file($piece['chemin']) && $piece['temporaire']) {
                @unlink($piece['chemin']);
            }
        }

        return ['id' => $resultat['entite_id'], 'rejeu' => $resultat['rejeu']];
    }

    /** Annule une dépense par une contre-écriture datée du jour (idempotent). */
    public function annuler(int $id, string $motif, ?string $cle, array $corps, int $utilisateurId): void
    {
        $base = $this->ctx->base();
        $this->ctx->idempotence()->executer($cle, 'compta/depenses/annuler', $corps, $utilisateurId, 'depense', function () use ($base, $id, $motif, $utilisateurId): int {
            $depense = $base->ligne('SELECT * FROM lib_depenses WHERE id = ? FOR UPDATE', [$id]) ?? throw ErreurHttp::introuvable('Cette dépense est introuvable.');
            if ($depense['annulation_de'] !== null) {
                throw ErreurHttp::conflit("Une correction ne s'annule pas. Enregistrez plutôt une nouvelle dépense.", 'etat');
            }
            if ($base->valeur('SELECT id FROM lib_depenses WHERE annulation_de = ?', [$id]) !== null) {
                throw ErreurHttp::conflit('Cette dépense est déjà annulée.', 'etat');
            }
            $annulation = $base->inserer('lib_depenses', [
                'date_depense' => Horloge::aujourdhui(),
                'categorie' => $depense['categorie'],
                'libelle' => mb_substr('Annulation : ' . $depense['libelle'], 0, 200),
                'fournisseur_id' => $depense['fournisseur_id'],
                'montant_cents' => -(int) $depense['montant_cents'],
                'mode' => $depense['mode'],
                'reference' => $depense['reference'],
                'reception_id' => $depense['reception_id'],
                'annulation_de' => $id,
                'motif' => $motif,
                'utilisateur_id' => $utilisateurId,
                'cree_le' => Horloge::maintenant(),
            ]);
            $this->ctx->journal()->noter(Journal::EQUIPE, $utilisateurId, 'depense.annuler', 'depense', $id, ['annulation_id' => $annulation]);
            $this->ctx->signaler('compta');

            return $annulation;
        });
    }

    /** Téléchargement d'une pièce justificative (jamais affichée dans la page). */
    public function piece(int $id): Reponse
    {
        $depense = $this->ctx->base()->ligne('SELECT piece, piece_nom FROM lib_depenses WHERE id = ?', [$id]);
        $nom = $depense['piece'] ?? null;
        if (!is_string($nom) || !preg_match('/^[a-f0-9]{32}\.(pdf|jpg|png)$/', $nom)) {
            throw ErreurHttp::introuvable('Aucune pièce justificative pour cette dépense.');
        }
        $chemin = $this->dossier() . '/' . $nom;
        if (!is_file($chemin)) {
            throw ErreurHttp::introuvable('Le fichier de cette pièce est introuvable.');
        }
        $extension = pathinfo($nom, PATHINFO_EXTENSION);
        $types = ['pdf' => 'application/pdf', 'jpg' => 'image/jpeg', 'png' => 'image/png'];
        $affiche = self::nomTelechargement((string) ($depense['piece_nom'] ?? ''), $id, $extension);

        return Reponse::brut((string) file_get_contents($chemin), $types[$extension], [
            'Content-Disposition' => 'attachment; filename="' . $affiche . '"',
            'X-Content-Type-Options' => 'nosniff',
            'Content-Security-Policy' => "default-src 'none'; sandbox",
            'Cache-Control' => 'private, no-store',
        ]);
    }

    /**
     * Vérifie la pièce envoyée et la prépare (images réencodées par GD).
     *
     * @param array{tmp_name: string, name: string, size: int, error: int} $fichier
     * @return array{chemin: string, extension: string, nom: string, temporaire: bool}
     */
    private function preparerPiece(array $fichier): array
    {
        $refus = static fn (string $message) => ErreurHttp::validation(['piece' => $message], $message);
        if ($fichier['error'] === UPLOAD_ERR_INI_SIZE || $fichier['error'] === UPLOAD_ERR_FORM_SIZE) {
            throw $refus('Ce fichier est trop lourd (8 Mo au maximum).');
        }
        $chemin = $fichier['tmp_name'];
        if ($fichier['error'] !== UPLOAD_ERR_OK || !is_uploaded_file($chemin) || filesize($chemin) === 0) {
            throw $refus("Le fichier n'a pas été reçu en entier. Réessayez.");
        }
        if (filesize($chemin) > self::MAX_OCTETS) {
            throw $refus('Ce fichier est trop lourd (8 Mo au maximum).');
        }
        $nom = self::nomPropre($fichier['name']);
        $type = (new \finfo(FILEINFO_MIME_TYPE))->file($chemin);

        if ($type === 'application/pdf') {
            $debut = (string) file_get_contents($chemin, false, null, 0, 5);
            if ($debut !== '%PDF-') {
                throw $refus("Ce PDF n'est pas lisible.");
            }

            return ['chemin' => $chemin, 'extension' => 'pdf', 'nom' => $nom, 'temporaire' => true];
        }

        $acceptes = ['image/jpeg' => IMAGETYPE_JPEG, 'image/png' => IMAGETYPE_PNG];
        $infos = @getimagesize($chemin);
        if (!isset($acceptes[$type]) || $infos === false || $infos[2] !== $acceptes[$type]) {
            throw $refus('Format non accepté. Envoyez un PDF, une photo JPEG ou une image PNG.');
        }
        if ($infos[0] * $infos[1] > self::MAX_PIXELS) {
            throw $refus('Cette image est trop grande (40 mégapixels au maximum).');
        }
        $image = $type === 'image/jpeg' ? @imagecreatefromjpeg($chemin) : @imagecreatefrompng($chemin);
        if (!$image instanceof \GdImage) {
            throw $refus("Cette image n'a pas pu être lue. Essayez de l'enregistrer de nouveau en JPEG.");
        }
        $sortie = tempnam(sys_get_temp_dir(), 'evhpiece');
        $ok = $type === 'image/jpeg' ? imagejpeg($image, $sortie, 88) : imagepng($image, $sortie, 6);
        imagedestroy($image);
        if (!$ok) {
            @unlink($sortie);
            throw new \RuntimeException('Réencodage de la pièce impossible');
        }

        return ['chemin' => $sortie, 'extension' => $type === 'image/jpeg' ? 'jpg' : 'png', 'nom' => $nom, 'temporaire' => true];
    }

    private function dossier(): string
    {
        return $this->ctx->config->privatePath('librairie/pieces');
    }

    /** Nom d'origine affiché seulement (jamais utilisé comme chemin). */
    private static function nomPropre(string $nom): string
    {
        $nom = Validateur::nettoyer(basename(str_replace('\\', '/', $nom)));

        return mb_substr($nom === '' ? 'piece' : $nom, 0, 200);
    }

    /** Nom de téléchargement sûr pour l'en-tête (ASCII, sans guillemet). */
    private static function nomTelechargement(string $nom, int $id, string $extension): string
    {
        $base = pathinfo($nom, PATHINFO_FILENAME);
        $ascii = (string) preg_replace('/[^A-Za-z0-9._-]+/', '-', (string) iconv('UTF-8', 'ASCII//TRANSLIT//IGNORE', $base));
        $ascii = trim($ascii, '-.');

        return ($ascii === '' ? 'piece-depense-' . $id : mb_substr($ascii, 0, 80)) . '.' . $extension;
    }
}
