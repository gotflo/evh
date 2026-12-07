<?php
declare(strict_types=1);

namespace Evh\Librairie\Socle;

/**
 * Validation stricte d'un corps de requête. Chaque méthode lit un champ
 * (chemin « client.prenom » possible), renvoie la valeur propre ou null, et
 * note un message lisible par le public. verifier() lance une erreur 422.
 *
 * La clé d'erreur est, par défaut, le dernier segment du chemin
 * (« client.prenom » donne « prenom »).
 */
final class Validateur
{
    /** @var array<string, string> */
    private array $erreurs = [];

    /** @param array<string, mixed> $donnees */
    public function __construct(private readonly array $donnees)
    {
    }

    public function present(string $chemin): bool
    {
        return $this->lire($chemin) !== null;
    }

    public function brut(string $chemin): mixed
    {
        return $this->lire($chemin);
    }

    /**
     * Texte nettoyé (espaces de début et de fin retirés, caractères de contrôle
     * supprimés). Une chaîne vide vaut « absent ».
     */
    public function texte(string $chemin, int $min, int $max, bool $requis = true, bool $multiligne = false, ?string $cle = null, ?string $libelle = null): ?string
    {
        $cle ??= self::cle($chemin);
        $valeur = $this->lire($chemin);
        if ($valeur === null || $valeur === '') {
            if ($requis) {
                $this->erreur($cle, $libelle !== null ? "Indiquez {$libelle}." : 'Ce champ est obligatoire.');
            }
            return null;
        }
        if (!is_string($valeur) && !is_int($valeur)) {
            $this->erreur($cle, 'Ce champ doit contenir du texte.');
            return null;
        }
        $texte = self::nettoyer((string) $valeur, $multiligne);
        if ($texte === '') {
            if ($requis) {
                $this->erreur($cle, $libelle !== null ? "Indiquez {$libelle}." : 'Ce champ est obligatoire.');
            }
            return null;
        }
        $longueur = mb_strlen($texte);
        if ($longueur < $min) {
            $this->erreur($cle, "Au moins {$min} caractères, s'il vous plaît.");
            return null;
        }
        if ($longueur > $max) {
            $this->erreur($cle, "Ce texte est trop long ({$max} caractères au maximum).");
            return null;
        }

        return $texte;
    }

    /**
     * Prénom ou nom saisi par le public : 1 à 60 caractères, lettres de toutes
     * les langues (accents compris), espaces, trait d'union, apostrophe droite
     * et point. L'apostrophe courbe des claviers de téléphone devient droite.
     */
    public function nom(string $chemin, bool $requis = true, ?string $cle = null, ?string $libelle = null): ?string
    {
        $cle ??= self::cle($chemin);
        $valeur = $this->lire($chemin);
        if (is_string($valeur)) {
            $valeur = str_replace(["\u{2019}", "\u{2018}", "\u{02BC}"], "'", $valeur);
            if (class_exists(\Normalizer::class)) {
                $valeur = \Normalizer::normalize($valeur, \Normalizer::FORM_C) ?: $valeur;
            }
        }
        $sous = new self(['valeur' => $valeur]);
        $texte = $sous->texte('valeur', 1, 60, $requis, false, $cle, $libelle);
        foreach ($sous->erreurs() as $champ => $message) {
            $this->erreur($champ, $message);
        }
        if ($texte === null) {
            return null;
        }
        if (!preg_match("/^[\\p{L}\\p{M} .'-]+$/u", $texte) || !preg_match('/\p{L}/u', $texte)) {
            $this->erreur($cle, "Utilisez seulement des lettres, des espaces, le trait d'union, l'apostrophe et le point.");
            return null;
        }

        return $texte;
    }

    public function entier(string $chemin, int $min, int $max, bool $requis = true, ?string $cle = null): ?int
    {
        $cle ??= self::cle($chemin);
        $valeur = $this->lire($chemin);
        if ($valeur === null || $valeur === '') {
            if ($requis) {
                $this->erreur($cle, 'Ce champ est obligatoire.');
            }
            return null;
        }
        if (is_string($valeur) && preg_match('/^-?[0-9]{1,10}$/', $valeur)) {
            $valeur = (int) $valeur;
        }
        if (!is_int($valeur)) {
            $this->erreur($cle, 'Ce champ doit être un nombre entier.');
            return null;
        }
        if ($valeur < $min || $valeur > $max) {
            $this->erreur($cle, "Choisissez un nombre entre {$min} et {$max}.");
            return null;
        }

        return $valeur;
    }

    public function booleen(string $chemin, bool $defaut = false, ?string $cle = null): bool
    {
        $valeur = $this->lire($chemin);
        if ($valeur === null) {
            return $defaut;
        }
        if (!is_bool($valeur)) {
            $this->erreur($cle ?? self::cle($chemin), 'Valeur attendue : oui ou non.');
            return $defaut;
        }

        return $valeur;
    }

    /** Courriel normalisé (minuscules, sans espace). */
    public function courriel(string $chemin, bool $requis = true, ?string $cle = null): ?string
    {
        $cle ??= self::cle($chemin);
        $valeur = $this->lire($chemin);
        if ($valeur === null || $valeur === '') {
            if ($requis) {
                $this->erreur($cle, 'Indiquez votre adresse courriel.');
            }
            return null;
        }
        $courriel = is_string($valeur) ? self::normaliserCourriel($valeur) : null;
        if ($courriel === null) {
            $this->erreur($cle, "Cette adresse courriel n'est pas valide.");
        }

        return $courriel;
    }

    /** Téléphone : 10 à 20 caractères (chiffres, espaces, + ( ) - .), au moins 10 chiffres. */
    public function telephone(string $chemin, bool $requis = true, ?string $cle = null): ?string
    {
        $cle ??= self::cle($chemin);
        $valeur = $this->lire($chemin);
        if ($valeur === null || $valeur === '') {
            if ($requis) {
                $this->erreur($cle, 'Indiquez un numéro de téléphone.');
            }
            return null;
        }
        $telephone = is_string($valeur) ? trim(preg_replace('/\s+/u', ' ', $valeur) ?? '') : '';
        $chiffres = preg_replace('/\D/', '', $telephone) ?? '';
        if (!preg_match('/^[0-9 +().-]{10,20}$/', $telephone) || strlen($chiffres) < 10) {
            $this->erreur($cle, "Ce numéro de téléphone n'est pas valide (10 chiffres au moins).");
            return null;
        }

        return $telephone;
    }

    public function uuid(string $chemin, ?string $cle = null): ?string
    {
        $valeur = $this->lire($chemin);
        if (!is_string($valeur) || !preg_match('/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/', $valeur)) {
            $this->erreur($cle ?? self::cle($chemin), 'Identifiant de demande invalide. Rechargez la page, puis réessayez.');
            return null;
        }

        return $valeur;
    }

    public function date(string $chemin, bool $requis = true, ?string $cle = null): ?string
    {
        $cle ??= self::cle($chemin);
        $valeur = $this->lire($chemin);
        if ($valeur === null || $valeur === '') {
            if ($requis) {
                $this->erreur($cle, 'Indiquez une date.');
            }
            return null;
        }
        if (!is_string($valeur) || !Horloge::dateValide($valeur)) {
            $this->erreur($cle, "Cette date n'est pas valide (format AAAA-MM-JJ).");
            return null;
        }

        return $valeur;
    }

    /** @param list<string> $valeurs */
    public function choix(string $chemin, array $valeurs, bool $requis = true, ?string $cle = null, string $message = 'Choisissez une option dans la liste.'): ?string
    {
        $cle ??= self::cle($chemin);
        $valeur = $this->lire($chemin);
        if ($valeur === null || $valeur === '') {
            if ($requis) {
                $this->erreur($cle, $message);
            }
            return null;
        }
        if (!is_string($valeur) || !in_array($valeur, $valeurs, true)) {
            $this->erreur($cle, $message);
            return null;
        }

        return $valeur;
    }

    /** @return list<mixed>|null */
    public function liste(string $chemin, int $min, int $max, ?string $cle = null, ?string $message = null): ?array
    {
        $cle ??= self::cle($chemin);
        $valeur = $this->lire($chemin);
        if (!is_array($valeur) || ($valeur !== [] && !array_is_list($valeur))) {
            $this->erreur($cle, $message ?? 'Liste attendue.');
            return null;
        }
        if (count($valeur) < $min || count($valeur) > $max) {
            $this->erreur($cle, $message ?? "Entre {$min} et {$max} éléments, s'il vous plaît.");
            return null;
        }

        return $valeur;
    }

    public function erreur(string $cle, string $message): void
    {
        $this->erreurs[$cle] ??= $message;
    }

    public function aDesErreurs(): bool
    {
        return $this->erreurs !== [];
    }

    /** @return array<string, string> */
    public function erreurs(): array
    {
        return $this->erreurs;
    }

    public function verifier(): void
    {
        if ($this->erreurs !== []) {
            throw ErreurHttp::validation($this->erreurs);
        }
    }

    /** Supprime les caractères de contrôle et les espaces superflus. */
    public static function nettoyer(string $texte, bool $multiligne = false): string
    {
        if (!mb_check_encoding($texte, 'UTF-8')) {
            return '';
        }
        $texte = str_replace(["\r\n", "\r"], "\n", $texte);
        $texte = preg_replace($multiligne ? '/[^\P{C}\n]/u' : '/\p{C}/u', '', $texte) ?? '';
        if (!$multiligne) {
            $texte = preg_replace('/\s+/u', ' ', $texte) ?? '';
        } else {
            $texte = preg_replace("/[ \t]+\n/u", "\n", $texte) ?? '';
            $texte = preg_replace("/\n{3,}/", "\n\n", $texte) ?? '';
        }

        return trim($texte);
    }

    /** Courriel en minuscules, sans espace, ou null s'il n'est pas valide. */
    public static function normaliserCourriel(string $valeur): ?string
    {
        $courriel = mb_strtolower(preg_replace('/\s+/u', '', $valeur) ?? '');
        if ($courriel === '' || strlen($courriel) > 254 || preg_match('/[\x00-\x1f\x7f]/', $courriel)) {
            return null;
        }
        if (filter_var($courriel, FILTER_VALIDATE_EMAIL) === false || !preg_match('/@[^@]+\.[a-z]{2,}$/', $courriel)) {
            return null;
        }

        return $courriel;
    }

    private function lire(string $chemin): mixed
    {
        $valeur = $this->donnees;
        foreach (explode('.', $chemin) as $segment) {
            if (!is_array($valeur) || !array_key_exists($segment, $valeur)) {
                return null;
            }
            $valeur = $valeur[$segment];
        }

        return $valeur;
    }

    private static function cle(string $chemin): string
    {
        $segments = explode('.', $chemin);

        return end($segments) ?: $chemin;
    }
}
