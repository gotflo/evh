<?php
declare(strict_types=1);

namespace Evh\Librairie\Catalogue;

use Evh\Librairie\Socle\Contexte;
use Evh\Librairie\Socle\ErreurHttp;
use Evh\Librairie\Socle\Horloge;
use Evh\Librairie\Socle\Journal;
use Evh\Librairie\Socle\Validateur;

/**
 * Import de livres depuis un fichier CSV (API 6.3 et précisions de API 8), en
 * deux temps : aperçu (rien n'est créé : chaque ligne avec ses erreurs et ses
 * doublons possibles), puis validation des lignes retenues. La validation
 * revérifie tout côté serveur (rien de ce que renvoie le navigateur n'est
 * cru), crée les livres en brouillon, stock 0, sans couverture, dans une
 * seule transaction ; les auteurs manquants sont créés.
 *
 * Fichier : 1 Mo, 500 lignes, UTF-8 (BOM accepté) ou Windows-1252,
 * séparateur « ; » ou « , » détecté sur la ligne d'en-tête. Colonnes
 * reconnues par leur en-tête (casse et accents ignorés, ordre libre).
 * Chaque ligne passe par la validation de livres/enregistrer (Edition).
 */
final class ImportCsv
{
    public const MAX_OCTETS = 1048576;
    public const MAX_LIGNES = 500;

    private const COLONNES = [
        'titre' => 'titre', 'sous_titre' => 'sous_titre', 'soustitre' => 'sous_titre',
        'auteur' => 'auteur', 'auteure' => 'auteur', 'categorie' => 'categorie', 'collection' => 'collection',
        'tome' => 'tome', 'editeur' => 'editeur', 'isbn' => 'isbn', 'pages' => 'pages',
        'langue' => 'langue', 'format' => 'format', 'date_sortie' => 'date_sortie', 'date_de_sortie' => 'date_sortie',
        'description' => 'description', 'prix' => 'prix', 'prix_cents' => 'prix_cents',
        'prix_barre' => 'prix_barre', 'prix_barre_cents' => 'prix_barre_cents',
    ];

    private const LIBELLES = [
        'titre' => 'Titre', 'sous_titre' => 'Sous-titre', 'auteur' => 'Auteur', 'auteur_id' => 'Auteur', 'categorie' => 'Catégorie',
        'categorie_id' => 'Catégorie', 'collection' => 'Collection', 'tome' => 'Tome', 'editeur' => 'Éditeur', 'isbn' => 'ISBN',
        'pages' => 'Pages', 'langue' => 'Langue', 'format' => 'Format', 'date_sortie' => 'Date de sortie',
        'description' => 'Description', 'prix_cents' => 'Prix', 'prix_barre_cents' => 'Prix barré',
    ];

    /** @var array<string, ?int> slug de catégorie => id (null si inconnue) */
    private array $categories = [];

    public function __construct(private readonly Contexte $ctx)
    {
    }

    /**
     * Lit le fichier envoyé et renvoie l'aperçu de chaque ligne.
     *
     * @return array{lignes: list<array<string, mixed>>, avertissements: list<string>}
     */
    public function apercu(string $chemin): array
    {
        $contenu = (string) file_get_contents($chemin, false, null, 0, self::MAX_OCTETS + 1);
        if ($contenu === '' || strlen($contenu) > self::MAX_OCTETS) {
            throw self::refus($contenu === '' ? 'Le fichier est vide.' : 'Le fichier dépasse 1 Mo. Découpez-le en plusieurs parties.');
        }
        if (str_contains($contenu, "\0")) {
            throw self::refus("Ce fichier n'est pas un fichier CSV. Enregistrez votre tableau au format CSV, puis réessayez.");
        }
        if (str_starts_with($contenu, "\xEF\xBB\xBF")) {
            $contenu = substr($contenu, 3);
        }
        if (!mb_check_encoding($contenu, 'UTF-8')) {
            $contenu = (string) mb_convert_encoding($contenu, 'UTF-8', 'Windows-1252');
        }

        $premiere = (string) strtok($contenu, "\n");
        $separateur = substr_count($premiere, ',') > substr_count($premiere, ';') ? ',' : ';';

        $flux = fopen('php://temp', 'r+');
        fwrite($flux, $contenu);
        rewind($flux);
        $entetes = fgetcsv($flux, 0, $separateur, '"', '');
        if (!is_array($entetes)) {
            throw self::refus('Le fichier est vide.');
        }
        $colonnes = [];
        $ignorees = [];
        foreach ($entetes as $i => $entete) {
            $nom = self::normaliserEntete((string) $entete);
            $cle = self::COLONNES[$nom] ?? null;
            if ($cle !== null && !in_array($cle, $colonnes, true)) {
                $colonnes[$i] = $cle;
            } elseif ($nom !== '') {
                $ignorees[] = mb_substr(Validateur::nettoyer((string) $entete), 0, 40);
            }
        }
        if (!in_array('titre', $colonnes, true) || (!in_array('prix', $colonnes, true) && !in_array('prix_cents', $colonnes, true))) {
            throw self::refus('La première ligne doit nommer les colonnes, dont au moins « titre » et « prix ».');
        }

        $lignes = [];
        $vus = [];
        $numero = 1;
        // Catalogue lu une seule fois pour chercher les doublons de toutes les lignes.
        $index = $this->ctx->service(Edition::class)->indexTitres();
        while (($valeurs = fgetcsv($flux, 0, $separateur, '"', '')) !== false) {
            $numero++;
            if ($valeurs === [null] || trim(implode('', array_map('strval', $valeurs))) === '') {
                continue;
            }
            if (count($lignes) >= self::MAX_LIGNES) {
                throw self::refus('Le fichier compte plus de ' . self::MAX_LIGNES . ' livres. Découpez-le en plusieurs parties.');
            }
            $brut = [];
            foreach ($colonnes as $i => $cle) {
                $brut[$cle] = trim((string) ($valeurs[$i] ?? ''));
            }
            [$candidat, $erreurs] = $this->convertir($brut);
            [$donnees, $problemes] = $this->verifier($candidat);
            $erreurs = [...$erreurs, ...$problemes];
            $doublon = null;
            if ($erreurs === []) {
                $cle = self::cleDoublon($donnees);
                if (isset($vus[$cle])) {
                    $erreurs[] = 'Ce livre apparaît déjà à la ligne ' . $vus[$cle] . ' du fichier.';
                }
                $vus[$cle] ??= $numero;
                $doublon = $donnees['auteur'] !== null && $donnees['auteur_id'] === null
                    ? null
                    : (Edition::doublonsDans($index, (string) $donnees['titre'], $donnees['auteur_id'])[0] ?? null);
            }
            $lignes[] = ['numero' => $numero, 'donnees' => $erreurs === [] ? $donnees : $candidat, 'erreurs' => $erreurs, 'doublon_de' => $doublon];
        }
        fclose($flux);
        if ($lignes === []) {
            throw self::refus('Aucun livre trouvé sous la ligne des noms de colonnes.');
        }
        $avertissements = $ignorees === [] ? [] : [
            (count($ignorees) === 1 ? 'Colonne ignorée : « ' : 'Colonnes ignorées : « ') . implode(' », « ', array_unique($ignorees)) . ' ».',
        ];

        return ['lignes' => $lignes, 'avertissements' => $avertissements];
    }

    /**
     * Crée les livres des lignes retenues (en brouillon), tout ou rien.
     *
     * @param list<mixed> $lignes données renvoyées par l'aperçu (revérifiées)
     * @param array<string, mixed> $corps corps brut (empreinte d'idempotence)
     * @return int nombre de livres créés
     */
    public function valider(array $lignes, string $cle, array $corps, int $utilisateurId): int
    {
        $propres = [];
        $erreurs = [];
        $vus = [];
        foreach ($lignes as $i => $ligne) {
            $ligne = is_array($ligne) ? $ligne : [];
            $candidat = array_intersect_key($ligne, self::LIBELLES);
            // Catégorie : identifiant renvoyé par l'aperçu, ou nom.
            if (!isset($candidat['categorie_id']) && is_string($ligne['categorie'] ?? null) && $ligne['categorie'] !== '') {
                $candidat['categorie_id'] = $this->categorieParNom($ligne['categorie']) ?? -1;
            }
            unset($candidat['auteur_id'], $candidat['categorie']);
            if (is_string($candidat['auteur'] ?? null)) {
                $candidat['auteur'] = self::auteurNormalise($candidat['auteur']);
            }
            [$donnees, $problemes] = $this->verifier($candidat);
            $cleDoublon = $problemes === [] ? self::cleDoublon($donnees) : '';
            if ($cleDoublon !== '' && isset($vus[$cleDoublon])) {
                $problemes[] = 'Ce livre apparaît deux fois dans l\'import.';
            }
            if ($problemes !== []) {
                $erreurs['lignes.' . $i] = implode(' ', $problemes);
                continue;
            }
            $vus[$cleDoublon] = true;
            $propres[] = $donnees;
        }
        if ($erreurs !== []) {
            throw ErreurHttp::validation($erreurs, 'Certaines lignes sont à corriger. Refaites l\'aperçu du fichier.');
        }

        $resultat = $this->ctx->idempotence()->executer($cle, 'gestion/livres/import/valider', $corps, $utilisateurId, 'import', function () use ($propres, $utilisateurId): int {
            $edition = $this->ctx->service(Edition::class);
            $auteurs = [];
            foreach ($propres as $d) {
                if ($d['auteur'] !== null) {
                    $d['auteur_id'] = $auteurs[$d['auteur']] ??= $this->auteurId((string) $d['auteur'], $utilisateurId);
                }
                $edition->creer(array_diff_key($d, ['auteur' => 1, 'categorie' => 1]) + [
                    'statut' => 'brouillon', 'vedette' => false, 'seuil_alerte' => 3, 'suivi_stock' => true,
                    'precommande_ouverte' => true, 'limite_par_commande' => null, 'cout_moyen_cents' => 0,
                ], $utilisateurId, 'livre.import');
            }

            // Le nombre de livres créés tient lieu d'identifiant : un rejeu le renvoie tel quel.
            return count($propres);
        });

        return $resultat['entite_id'];
    }

    /**
     * Textes d'une ligne du fichier convertis vers les champs de livres/enregistrer.
     *
     * @param array<string, string> $brut
     * @return array{0: array<string, mixed>, 1: list<string>}
     */
    private function convertir(array $brut): array
    {
        $candidat = [];
        foreach (['titre', 'sous_titre', 'collection', 'tome', 'editeur', 'isbn', 'pages', 'langue', 'format', 'date_sortie', 'description'] as $cle) {
            $candidat[$cle] = ($brut[$cle] ?? '') === '' ? null : $brut[$cle];
        }
        if ($candidat['langue'] !== null) {
            $candidat['langue'] = mb_strtolower($candidat['langue']);
        }
        $candidat['auteur'] = ($brut['auteur'] ?? '') === '' ? null : self::auteurNormalise($brut['auteur']);

        $erreurs = [];
        $categorie = $brut['categorie'] ?? '';
        $candidat['categorie_id'] = null;
        $candidat['categorie'] = $categorie === '' ? null : $categorie;
        if ($categorie !== '') {
            $candidat['categorie_id'] = $this->categorieParNom($categorie);
            if ($candidat['categorie_id'] === null) {
                $erreurs[] = 'Catégorie : « ' . mb_substr(Validateur::nettoyer($categorie), 0, 80) . ' » n\'existe pas. Créez-la d\'abord, ou laissez la case vide.';
            }
        }

        $prixCents = $brut['prix_cents'] ?? '';
        $candidat['prix_cents'] = $prixCents !== '' ? $prixCents : self::dollarsEnCents($brut['prix'] ?? '');
        // Prix vide : la validation commune dit déjà « Ce champ est obligatoire ».
        if ($candidat['prix_cents'] === null && trim((string) ($brut['prix'] ?? '')) !== '') {
            $erreurs[] = 'Prix : montant illisible (exemple : 12,50).';
        }
        $barreCents = $brut['prix_barre_cents'] ?? '';
        $barre = $brut['prix_barre'] ?? '';
        $candidat['prix_barre_cents'] = $barreCents !== '' ? $barreCents : ($barre === '' ? null : self::dollarsEnCents($barre));
        if ($barre !== '' && $barreCents === '' && $candidat['prix_barre_cents'] === null) {
            $erreurs[] = 'Prix barré : montant illisible (exemple : 15,00).';
        }

        return [$candidat, $erreurs];
    }

    /**
     * Validation d'une ligne, identique à celle de livres/enregistrer (Edition),
     * plus le nom d'auteur.
     *
     * @param array<string, mixed> $candidat
     * @return array{0: array<string, mixed>, 1: list<string>}
     */
    private function verifier(array $candidat): array
    {
        $erreurs = [];
        $auteur = null;
        $auteurId = null;
        if (($candidat['auteur'] ?? null) !== null) {
            $v = new Validateur(['auteur' => $candidat['auteur']]);
            $auteur = $v->texte('auteur', 2, 120, false);
            if ($v->aDesErreurs() || $auteur === null || Catalogue::slug($auteur) === '') {
                $erreurs[] = 'Auteur : ' . ($v->erreurs()['auteur'] ?? 'nom illisible.');
                $auteur = null;
            } else {
                $id = $this->ctx->base()->valeur('SELECT id FROM lib_auteurs WHERE slug = ?', [substr(Catalogue::slug($auteur), 0, 100)]);
                $auteurId = $id === null ? null : (int) $id;
            }
        }
        if (($candidat['categorie_id'] ?? null) === -1) {
            $erreurs[] = 'Catégorie : cette catégorie n\'existe pas.';
            $candidat['categorie_id'] = null;
        }

        $corps = array_diff_key($candidat, ['auteur' => 1, 'categorie' => 1, 'auteur_id' => 1]) + [
            'auteur_id' => $auteurId,
            'statut' => 'brouillon',
        ];
        $donnees = [];
        try {
            $propres = $this->ctx->service(Edition::class)->valider($corps, true);
            $donnees = array_intersect_key($propres, array_flip([
                'titre', 'sous_titre', 'auteur_id', 'categorie_id', 'collection', 'tome', 'editeur', 'isbn', 'pages',
                'langue', 'format', 'date_sortie', 'description', 'prix_cents', 'prix_barre_cents',
            ]));
        } catch (ErreurHttp $e) {
            if ($e->statut !== 422) {
                throw $e;
            }
            foreach ($e->erreurs as $champ => $message) {
                $erreurs[] = (self::LIBELLES[$champ] ?? 'Ligne') . ' : ' . $message;
            }
        }
        if ($erreurs !== []) {
            return [$candidat, $erreurs];
        }
        $donnees['auteur'] = $auteur;
        $donnees['categorie'] = $donnees['categorie_id'] === null ? null
            : $this->ctx->base()->valeur('SELECT nom FROM lib_categories WHERE id = ?', [$donnees['categorie_id']]);

        return [$donnees, []];
    }

    /** Identifiant d'une catégorie existante par son nom (même slug), ou null. */
    private function categorieParNom(string $nom): ?int
    {
        $slug = substr(Catalogue::slug($nom), 0, 100);
        if ($slug === '') {
            return null;
        }
        if (!array_key_exists($slug, $this->categories)) {
            $id = $this->ctx->base()->valeur('SELECT id FROM lib_categories WHERE slug = ?', [$slug]);
            $this->categories[$slug] = $id === null ? null : (int) $id;
        }

        return $this->categories[$slug];
    }

    /** Identifiant de l'auteur de ce nom (même slug), créé s'il manque (dans la transaction). */
    private function auteurId(string $nom, int $utilisateurId): int
    {
        $base = $this->ctx->base();
        $slug = substr(Catalogue::slug($nom), 0, 100);
        $id = $base->valeur('SELECT id FROM lib_auteurs WHERE slug = ? FOR UPDATE', [$slug]);
        if ($id !== null) {
            return (int) $id;
        }
        $maintenant = Horloge::maintenant();
        $id = $base->inserer('lib_auteurs', ['nom' => $nom, 'slug' => $slug, 'cree_le' => $maintenant, 'modifie_le' => $maintenant]);
        $this->ctx->journal()->noter(Journal::EQUIPE, $utilisateurId, 'auteur.enregistrer', 'auteur', $id);

        return $id;
    }

    /** Même normalisation que l'importeur du catalogue initial (apostrophes, formes du nom des pasteurs). */
    public static function auteurNormalise(string $auteur): string
    {
        $auteur = trim(str_replace(["\u{2019}", "\u{2018}", "\u{02BC}"], "'", $auteur));
        if (preg_match('/moham+ed\s+sanogo/iu', $auteur)) {
            return 'Apôtre Mohammed Sanogo';
        }
        if (preg_match('/lilliane\s+sanogo/iu', $auteur)) {
            return 'Pasteure Lilliane Sanogo';
        }

        return $auteur;
    }

    /** « 25,50 $ », « 25.50 » ou « 25 » donnent 2550 ; null si illisible. */
    public static function dollarsEnCents(string $texte): ?int
    {
        $texte = str_replace(["\u{00A0}", "\u{202F}", ' ', '$'], '', trim($texte));
        $texte = str_replace(',', '.', $texte);
        if (!preg_match('/^([0-9]{1,5})(?:\.([0-9]{1,2}))?$/', $texte, $m)) {
            return null;
        }

        return (int) $m[1] * 100 + (int) str_pad($m[2] ?? '0', 2, '0');
    }

    /** @param array<string, mixed> $d */
    private static function cleDoublon(array $d): string
    {
        return Catalogue::slug((string) $d['titre']) . '|' . ($d['tome'] ?? '') . '|' . Catalogue::slug((string) ($d['auteur'] ?? ''));
    }

    private static function normaliserEntete(string $entete): string
    {
        $entete = (string) preg_replace('/^\xEF\xBB\xBF/', '', $entete);

        return str_replace('-', '_', Catalogue::slug(str_replace(['($)', '$'], '', $entete)));
    }

    private static function refus(string $message): ErreurHttp
    {
        return ErreurHttp::validation(['fichier' => $message], $message);
    }
}
