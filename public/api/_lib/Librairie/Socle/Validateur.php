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

    /**
     * Téléphone, même règle que la page (commun/telephone.js). Canada et
     * États-Unis : 10 chiffres (un 1 ou +1 devant est retiré), rendu sous la
     * forme 418 555-0123. Ailleurs : + (ou 00, 011) et l'indicatif du pays,
     * 8 à 15 chiffres, rendu +33 6 12 34 56 78 (espaces de la saisie gardées).
     */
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
        $resultat = is_string($valeur) ? self::telephoneNormalise($valeur) : ['erreur' => 'Indiquez un numéro de téléphone.'];
        if (isset($resultat['erreur'])) {
            $this->erreur($cle, $resultat['erreur']);
            return null;
        }

        return $resultat['telephone'];
    }

    /**
     * Numéro mis en forme, ou message d'erreur.
     *
     * @return array{telephone: string}|array{erreur: string}
     */
    public static function telephoneNormalise(string $valeur): array
    {
        $brut = trim(preg_replace('/\s+/u', ' ', $valeur) ?? '');
        if ($brut === '') {
            return ['erreur' => 'Indiquez un numéro de téléphone.'];
        }
        if (preg_match('/\p{L}/u', $brut) || !preg_match('/^[0-9 +().\-]+$/', $brut)) {
            return ['erreur' => 'Le numéro ne peut contenir que des chiffres.'];
        }
        $chiffres = preg_replace('/\D/', '', $brut) ?? '';

        // Préfixes de sortie vers l'étranger : + , 011 (Amérique du Nord), 00 (ailleurs).
        $reste = $chiffres;
        $prefixe = '';
        if (str_starts_with($brut, '+')) {
            $prefixe = '+';
        } elseif (str_starts_with($chiffres, '011') && strlen($chiffres) > 3) {
            $prefixe = '011';
            $reste = substr($chiffres, 3);
        } elseif (str_starts_with($chiffres, '00') && strlen($chiffres) > 2) {
            $prefixe = '00';
            $reste = substr($chiffres, 2);
        }

        if ($prefixe !== '' && !str_starts_with($reste, '1')) {
            $longueur = strlen($reste);
            if ($longueur < 8 || $longueur > 15 || str_starts_with($reste, '0')) {
                return ['erreur' => "Ce numéro international ne semble pas complet : + puis l'indicatif du pays et le numéro (exemple : +33 6 12 34 56 78)."];
            }
            // Groupes de la personne gardés, sans le préfixe tapé (00 ou 011 deviennent +).
            $groupes = trim(preg_replace('/\s+/', ' ', preg_replace('/[^\d ]/', ' ', $brut) ?? '') ?? '');
            if ($prefixe !== '+') {
                $groupes = (string) preg_replace('/^' . implode(' ?', str_split($prefixe)) . ' ?/', '', $groupes);
            }
            $forme = '+' . $groupes;

            return ['telephone' => strlen($forme) <= 20 ? $forme : '+' . $reste];
        }

        $national = str_starts_with($reste, '1') ? substr($reste, 1) : $reste;
        if ($prefixe === '' && str_starts_with($national, '0')) {
            return ['erreur' => "Ce numéro ne ressemble pas à un numéro d'ici. S'il est d'un autre pays, ajoutez + et l'indicatif du pays devant (exemple : +33 pour la France, +225 pour la Côte d'Ivoire)."];
        }
        $longueur = strlen($national);
        if ($longueur < 10) {
            return ['erreur' => 'Il manque des chiffres : le numéro en compte 10, indicatif régional compris (exemple : 418 555-0123).'];
        }
        if ($longueur > 10) {
            return ['erreur' => "Ce numéro a trop de chiffres. Pour un numéro hors du Canada et des États-Unis, commencez par + et l'indicatif du pays."];
        }
        if (preg_match('/^[01]/', $national)) {
            return ['erreur' => "Vérifiez les 3 premiers chiffres : un indicatif régional ne commence pas par 0 ni par 1 (exemple : 418 ou 581). Pour un numéro d'un autre pays, commencez par + et l'indicatif du pays."];
        }
        if (preg_match('/^\d{3}[01]/', $national)) {
            return ['erreur' => "Vérifiez les chiffres après l'indicatif régional : ils ne commencent pas par 0 ni par 1."];
        }

        return ['telephone' => substr($national, 0, 3) . ' ' . substr($national, 3, 3) . '-' . substr($national, 6)];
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
