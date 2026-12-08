<?php
declare(strict_types=1);

namespace Evh\Librairie\Courriels;

/**
 * Lecture d'un courriel reçu (RFC 5322 et MIME) : en-têtes décodés,
 * expéditeur, texte du message (partie texte, sinon HTML ramené en texte),
 * et retrait de la citation du message auquel on répond.
 */
final class Mime
{
    private const PROFONDEUR_MAX = 8;

    /**
     * @return array{
     *   entetes: list<array{0: string, 1: string}>,
     *   de: ?string, de_nom: string, sujet: string,
     *   message_id: ?string, en_reponse_a: string, references: string,
     *   texte: string, automatique: bool
     * }
     */
    public static function analyser(string $brut): array
    {
        [$blocEntetes, $corps] = self::separer($brut);
        $entetes = self::entetes($blocEntetes);
        [$de, $deNom] = self::adresse(self::entete($entetes, 'from') ?? '');
        $sujet = self::decoder(self::entete($entetes, 'subject') ?? '');

        $parties = self::partie($blocEntetes, $corps, 0);
        $texte = $parties['texte'] ?? ($parties['html'] !== null ? self::htmlEnTexte($parties['html']) : '');

        return [
            'entetes' => $entetes,
            'de' => $de,
            'de_nom' => $deNom,
            'sujet' => trim($sujet),
            'message_id' => self::identifiant(self::entete($entetes, 'message-id') ?? ''),
            'en_reponse_a' => self::entete($entetes, 'in-reply-to') ?? '',
            'references' => self::entete($entetes, 'references') ?? '',
            'texte' => self::normaliser($texte),
            'automatique' => self::automatique($entetes, $de, $sujet),
        ];
    }

    /** Première valeur d'un en-tête (nom en minuscules), dépliée, non décodée. @param list<array{0: string, 1: string}> $entetes */
    public static function entete(array $entetes, string $nom): ?string
    {
        foreach ($entetes as [$n, $valeur]) {
            if ($n === $nom) {
                return $valeur;
            }
        }

        return null;
    }

    /**
     * Le texte écrit par l'expéditeur, sans le message cité en dessous
     * (« Le ... a écrit : », lignes « > », en-têtes d'Outlook, signature).
     */
    public static function sansCitation(string $texte): string
    {
        $lignes = explode("\n", self::normaliser($texte));
        $garder = [];
        $n = count($lignes);
        for ($i = 0; $i < $n; $i++) {
            $ligne = $lignes[$i];
            $propre = trim($ligne);
            // Attribution de la citation, parfois coupée sur deux ou trois lignes.
            $bloc = $propre;
            for ($j = 1; $j <= 2 && $i + $j < $n; $j++) {
                $bloc .= ' ' . trim($lignes[$i + $j]);
                if (self::estAttribution($bloc)) {
                    break 2;
                }
            }
            if (self::estAttribution($propre)
                || str_starts_with($propre, '>')
                || preg_match('/^-{2,}\s*(original message|message d\'origine|message original|forwarded message|message transféré)\s*-{2,}$/iu', $propre)
                || preg_match('/^_{8,}$/', $propre)
                || $ligne === '-- '
                || $propre === '--'
                || self::enteteOutlook($lignes, $i)) {
                break;
            }
            if (preg_match('/^(envoyé|sent|get outlook|obtenir outlook|téléchargez|télécharger)\b.{0,60}(iphone|ipad|android|samsung|mobile|outlook|appareil|courrier)/iu', $propre)) {
                continue;
            }
            $garder[] = $ligne;
        }

        return trim(preg_replace("/\n{3,}/", "\n\n", implode("\n", self::recoudre($garder))) ?? '');
    }

    /**
     * Recoud les lignes coupées par la messagerie : Gmail coupe le texte brut
     * vers 76 caractères, le format « flowed » laisse une espace en fin de
     * ligne. Un retour à la ligne voulu (ligne courte, liste) est gardé.
     *
     * @param list<string> $lignes
     * @return list<string>
     */
    private static function recoudre(array $lignes): array
    {
        $sortie = [];
        foreach ($lignes as $ligne) {
            $i = array_key_last($sortie);
            $precedente = $i === null ? '' : $sortie[$i];
            $longueur = mb_strlen(rtrim($precedente));
            $coupee = str_ends_with($precedente, ' ') || ($longueur >= 60 && $longueur <= 80);
            if ($i !== null && $coupee && trim($precedente) !== '' && trim($ligne) !== ''
                && !preg_match('/^\s*([-*•]|\d{1,2}[.)])\s/u', $ligne)) {
                $sortie[$i] = rtrim($precedente) . ' ' . ltrim($ligne);
                continue;
            }
            $sortie[] = $ligne;
        }

        return $sortie;
    }

    // ---------------------------------------------------------------- en-têtes

    /** @return array{0: string, 1: string} en-têtes bruts, corps */
    public static function separer(string $brut): array
    {
        $brut = str_replace(["\r\n", "\r"], "\n", $brut);
        if (str_starts_with($brut, "\n")) {
            return ['', substr($brut, 1)];
        }
        $position = strpos($brut, "\n\n");
        if ($position === false) {
            return [$brut, ''];
        }

        return [substr($brut, 0, $position), substr($brut, $position + 2)];
    }

    /** @return list<array{0: string, 1: string}> nom en minuscules, valeur dépliée */
    public static function entetes(string $bloc): array
    {
        $resultat = [];
        foreach (preg_split('/\n(?![ \t])/', str_replace(["\r\n", "\r"], "\n", $bloc)) ?: [] as $ligne) {
            $position = strpos($ligne, ':');
            if ($position === false || $position === 0) {
                continue;
            }
            $nom = strtolower(trim(substr($ligne, 0, $position)));
            $valeur = trim(preg_replace('/\n[ \t]+/', ' ', substr($ligne, $position + 1)) ?? '');
            $resultat[] = [$nom, $valeur];
        }

        return $resultat;
    }

    /** Décode les mots encodés (=?UTF-8?Q?...?=) d'un en-tête. */
    public static function decoder(string $valeur): string
    {
        if (!str_contains($valeur, '=?')) {
            return $valeur;
        }
        if (function_exists('iconv_mime_decode')) {
            $decode = @iconv_mime_decode($valeur, ICONV_MIME_DECODE_CONTINUE_ON_ERROR, 'UTF-8');
            if (is_string($decode) && $decode !== '') {
                return $decode;
            }
        }

        return mb_decode_mimeheader($valeur);
    }

    /** @return array{0: ?string, 1: string} adresse en minuscules, nom affiché */
    public static function adresse(string $valeur): array
    {
        $valeur = self::decoder($valeur);
        if (preg_match('/<\s*([^<>\s]+@[^<>\s]+)\s*>/', $valeur, $m)) {
            $nom = trim(substr($valeur, 0, (int) strpos($valeur, '<')), " \t\"'");

            return [mb_strtolower($m[1]), $nom];
        }
        if (preg_match('/[^\s<>"(),;:]+@[^\s<>"(),;:]+\.[a-z]{2,}/i', $valeur, $m)) {
            return [mb_strtolower($m[0]), ''];
        }

        return [null, trim($valeur)];
    }

    private static function identifiant(string $valeur): ?string
    {
        return preg_match('/<[^<>\s]+>/', $valeur, $m) ? $m[0] : null;
    }

    /**
     * Réponses automatiques, absences, avis de non-distribution, listes :
     * jamais rangés dans une commande ni transmis à l'équipe.
     *
     * @param list<array{0: string, 1: string}> $entetes
     */
    private static function automatique(array $entetes, ?string $de, string $sujet): bool
    {
        $auto = strtolower(self::entete($entetes, 'auto-submitted') ?? 'no');
        if ($auto !== 'no' && $auto !== '') {
            return true;
        }
        foreach (['x-autoreply', 'x-autorespond', 'x-auto-reply'] as $nom) {
            if (self::entete($entetes, $nom) !== null) {
                return true;
            }
        }
        if (preg_match('/^(bulk|junk|list|auto_reply)$/i', trim(self::entete($entetes, 'precedence') ?? ''))) {
            return true;
        }
        if (self::entete($entetes, 'list-id') !== null) {
            return true;
        }
        if (trim(self::entete($entetes, 'return-path') ?? 'x') === '<>') {
            return true;
        }
        if ($de !== null && preg_match('/^(mailer-daemon|postmaster|no-?reply|ne-?pas-?repondre)@/i', $de)) {
            return true;
        }

        return (bool) preg_match('/^\s*(réponse automatique|reponse automatique|automatic reply|auto:|autoreply|absent|absence|out of office|message d\'absence|undeliverable|non remis|delivery status|mail delivery|returned mail)/iu', $sujet);
    }

    // ---------------------------------------------------------------- corps

    /** @return array{texte: ?string, html: ?string} */
    private static function partie(string $blocEntetes, string $corps, int $profondeur): array
    {
        $resultat = ['texte' => null, 'html' => null];
        if ($profondeur > self::PROFONDEUR_MAX) {
            return $resultat;
        }
        $entetes = self::entetes($blocEntetes);
        $type = strtolower(self::entete($entetes, 'content-type') ?? 'text/plain');
        $disposition = strtolower(self::entete($entetes, 'content-disposition') ?? '');
        if (str_starts_with($disposition, 'attachment')) {
            return $resultat;
        }

        if (str_starts_with($type, 'multipart/')) {
            $frontiere = self::parametre(self::entete($entetes, 'content-type') ?? '', 'boundary');
            if ($frontiere === null) {
                return $resultat;
            }
            $morceaux = explode("\n--" . $frontiere, "\n" . $corps);
            array_shift($morceaux);
            foreach ($morceaux as $morceau) {
                if (str_starts_with($morceau, '--')) {
                    break;
                }
                [$entetesPartie, $corpsPartie] = self::separer(preg_replace('/^[ \t]*\n/', '', $morceau) ?? $morceau);
                $sous = self::partie($entetesPartie, $corpsPartie, $profondeur + 1);
                $resultat['texte'] ??= $sous['texte'];
                $resultat['html'] ??= $sous['html'];
            }

            return $resultat;
        }

        $estTexte = str_starts_with($type, 'text/plain') || !str_contains($type, '/');
        $estHtml = str_starts_with($type, 'text/html');
        if (!$estTexte && !$estHtml) {
            return $resultat;
        }
        $encodage = strtolower(trim(self::entete($entetes, 'content-transfer-encoding') ?? ''));
        $contenu = match ($encodage) {
            'base64' => (string) base64_decode(preg_replace('/\s+/', '', $corps) ?? '', false),
            'quoted-printable' => quoted_printable_decode($corps),
            default => $corps,
        };
        $contenu = self::versUtf8($contenu, self::parametre(self::entete($entetes, 'content-type') ?? '', 'charset'));
        if ($estHtml) {
            $resultat['html'] = $contenu;
        } else {
            $resultat['texte'] = $contenu;
        }

        return $resultat;
    }

    private static function parametre(string $valeur, string $nom): ?string
    {
        if (preg_match('/(?:^|;)\s*' . preg_quote($nom, '/') . '\s*=\s*(?:"([^"]*)"|([^;\s]+))/i', $valeur, $m)) {
            return ($m[1] ?? '') !== '' ? $m[1] : ($m[2] ?? null);
        }

        return null;
    }

    private static function versUtf8(string $texte, ?string $jeu): string
    {
        $jeu = strtoupper(trim((string) $jeu));
        if ($jeu === '' || $jeu === 'UTF-8' || $jeu === 'US-ASCII') {
            return mb_check_encoding($texte, 'UTF-8') ? $texte : mb_convert_encoding($texte, 'UTF-8', 'Windows-1252');
        }
        try {
            return mb_convert_encoding($texte, 'UTF-8', $jeu);
        } catch (\ValueError) {
            return mb_convert_encoding($texte, 'UTF-8', 'Windows-1252');
        }
    }

    public static function htmlEnTexte(string $html): string
    {
        // La citation des logiciels de courriel est retirée avant tout.
        $html = preg_replace('#<div[^>]+class="?[^">]*gmail_quote.*$#is', '', $html) ?? $html;
        $html = preg_replace('#<blockquote.*$#is', '', $html) ?? $html;
        $html = preg_replace('#<(head|style|script)\b.*?</\1>#is', '', $html) ?? $html;
        $html = preg_replace('#<br\s*/?>#i', "\n", $html) ?? $html;
        $html = preg_replace('#</(p|div|li|tr|h[1-6])>#i', "\n", $html) ?? $html;
        $texte = html_entity_decode(strip_tags($html), ENT_QUOTES | ENT_HTML5, 'UTF-8');

        return self::normaliser($texte);
    }

    /** Fins de ligne \n, espaces insécables ramenés, espaces de fin retirés. */
    private static function normaliser(string $texte): string
    {
        $texte = str_replace(["\r\n", "\r", "\u{00A0}", "\u{202F}"], ["\n", "\n", ' ', ' '], $texte);
        $texte = preg_replace('/[ \t]+$/m', '', $texte) ?? $texte;

        return trim(preg_replace("/\n{3,}/", "\n\n", $texte) ?? $texte);
    }

    private static function estAttribution(string $ligne): bool
    {
        return (bool) preg_match('/^(le|on)\s.{6,400}(a écrit|a ecrit|wrote)\s*:\s*$/iu', $ligne);
    }

    /** « De : ... » suivi d'« Envoyé : » ou « Objet : » (réponse d'Outlook). @param list<string> $lignes */
    private static function enteteOutlook(array $lignes, int $i): bool
    {
        if (!preg_match('/^\*?(de|from)\s*:\*?\s*\S/iu', trim($lignes[$i]))) {
            return false;
        }
        for ($j = $i + 1; $j <= $i + 4 && $j < count($lignes); $j++) {
            if (preg_match('/^\*?(envoyé|sent|date|à|to|objet|subject)\s*:/iu', trim($lignes[$j]))) {
                return true;
            }
        }

        return false;
    }
}
