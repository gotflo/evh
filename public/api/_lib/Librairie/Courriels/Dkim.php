<?php
declare(strict_types=1);

namespace Evh\Librairie\Courriels;

/**
 * Vérification des signatures DKIM (RFC 6376) d'un courriel reçu, pour
 * savoir si un avis vient vraiment de son domaine (avis Interac).
 *
 * Seules les signatures rsa-sha256 sans limite de corps (l=) sont admises,
 * et la signature doit couvrir l'en-tête From. La clé publique est lue dans
 * le DNS (selecteur._domainkey.domaine).
 */
final class Dkim
{
    private const MAX_SIGNATURES = 5;

    /** @var \Closure(string): ?string */
    private \Closure $resoudre;

    /** @param (callable(string): ?string)|null $resoudre nom DNS vers enregistrement TXT (tests) */
    public function __construct(?callable $resoudre = null)
    {
        $this->resoudre = $resoudre !== null ? \Closure::fromCallable($resoudre) : static fn (string $nom): ?string => self::txt($nom);
    }

    /**
     * Domaines (d=) dont une signature est valide.
     *
     * @return list<string>
     */
    public function domainesValides(string $brut): array
    {
        $brut = preg_replace("/\r?\n/", "\r\n", $brut) ?? $brut;
        $position = strpos($brut, "\r\n\r\n");
        $blocEntetes = $position === false ? $brut . "\r\n" : substr($brut, 0, $position + 2);
        $corps = $position === false ? '' : substr($brut, $position + 4);
        $entetes = self::entetes($blocEntetes);

        $valides = [];
        $vues = 0;
        foreach ($entetes as [$nom, $brutEntete]) {
            if ($nom !== 'dkim-signature' || ++$vues > self::MAX_SIGNATURES) {
                continue;
            }
            try {
                $domaine = $this->verifier($brutEntete, $entetes, $corps);
            } catch (\Throwable) {
                $domaine = null;
            }
            if ($domaine !== null) {
                $valides[] = $domaine;
            }
        }

        return array_values(array_unique($valides));
    }

    /** @param list<array{0: string, 1: string}> $entetes */
    private function verifier(string $signature, array $entetes, string $corps): ?string
    {
        $tags = self::tags(substr($signature, (int) strpos($signature, ':') + 1));
        $domaine = strtolower($tags['d'] ?? '');
        $selecteur = $tags['s'] ?? '';
        if (($tags['v'] ?? '') !== '1' || strtolower($tags['a'] ?? '') !== 'rsa-sha256' || isset($tags['l'])
            || !preg_match('/^[a-z0-9.-]+\.[a-z]{2,}$/', $domaine) || !preg_match('/^[A-Za-z0-9._-]+$/', $selecteur)) {
            return null;
        }
        $signes = array_values(array_filter(array_map(static fn (string $n) => strtolower(trim($n)), explode(':', $tags['h'] ?? ''))));
        if (!in_array('from', $signes, true)) {
            return null;
        }
        if (isset($tags['x']) && ctype_digit($tags['x']) && (int) $tags['x'] < time()) {
            return null;
        }
        $c = explode('/', strtolower($tags['c'] ?? 'simple/simple'));
        $cEntetes = $c[0] === 'relaxed' ? 'relaxed' : 'simple';
        $cCorps = ($c[1] ?? 'simple') === 'relaxed' ? 'relaxed' : 'simple';

        $empreinte = base64_encode(hash('sha256', $cCorps === 'relaxed' ? self::corpsRelaxed($corps) : self::corpsSimple($corps), true));
        if (!hash_equals($empreinte, $tags['bh'] ?? '')) {
            return null;
        }

        // En-têtes signés : pour un nom répété, la dernière occurrence d'abord.
        $donnees = '';
        $utilises = [];
        foreach ($signes as $nom) {
            $occurrences = array_keys(array_filter($entetes, static fn (array $e) => $e[0] === $nom));
            $rang = count($occurrences) - 1 - ($utilises[$nom] ?? 0);
            $utilises[$nom] = ($utilises[$nom] ?? 0) + 1;
            if ($rang < 0) {
                continue;
            }
            $brutEntete = $entetes[$occurrences[$rang]][1];
            $donnees .= $cEntetes === 'relaxed' ? self::enteteRelaxed($brutEntete) : $brutEntete;
        }
        // La signature elle-même, valeur de b= vidée, sans fin de ligne.
        $position = (int) strpos($signature, ':');
        $sansB = substr($signature, 0, $position + 1)
            . (preg_replace('/((?:^|;)[ \t\r\n]*b[ \t\r\n]*=)[^;]*/', '$1', substr($signature, $position + 1)) ?? '');
        $sansB = $cEntetes === 'relaxed' ? self::enteteRelaxed($sansB) : $sansB;
        $donnees .= str_ends_with($sansB, "\r\n") ? substr($sansB, 0, -2) : $sansB;

        $enregistrement = ($this->resoudre)($selecteur . '._domainkey.' . $domaine);
        if ($enregistrement === null) {
            return null;
        }
        $cle = self::tags($enregistrement);
        if (strtolower($cle['k'] ?? 'rsa') !== 'rsa' || ($cle['p'] ?? '') === '') {
            return null;
        }
        $pem = "-----BEGIN PUBLIC KEY-----\n" . chunk_split($cle['p'], 64, "\n") . "-----END PUBLIC KEY-----\n";
        $publique = openssl_pkey_get_public($pem);
        $b = base64_decode($tags['b'] ?? '', true);
        if ($publique === false || $b === false || $b === '') {
            return null;
        }

        return openssl_verify($donnees, $b, $publique, OPENSSL_ALGO_SHA256) === 1 ? $domaine : null;
    }

    /** @return list<array{0: string, 1: string}> nom en minuscules, en-tête brut avec sa fin de ligne */
    private static function entetes(string $bloc): array
    {
        $resultat = [];
        foreach (preg_split('/\r\n(?![ \t])/', rtrim($bloc, "\r\n")) ?: [] as $ligne) {
            $position = strpos($ligne, ':');
            if ($position === false) {
                continue;
            }
            $resultat[] = [strtolower(rtrim(substr($ligne, 0, $position))), $ligne . "\r\n"];
        }

        return $resultat;
    }

    /** @return array<string, string> valeurs sans espaces ni retours de ligne */
    private static function tags(string $valeur): array
    {
        $tags = [];
        foreach (explode(';', $valeur) as $morceau) {
            $position = strpos($morceau, '=');
            if ($position === false) {
                continue;
            }
            $nom = strtolower(trim(substr($morceau, 0, $position)));
            if ($nom !== '' && !isset($tags[$nom])) {
                $tags[$nom] = preg_replace('/\s+/', '', substr($morceau, $position + 1)) ?? '';
            }
        }

        return $tags;
    }

    public static function enteteRelaxed(string $entete): string
    {
        $position = (int) strpos($entete, ':');
        $nom = strtolower(rtrim(substr($entete, 0, $position)));
        $valeur = str_replace("\r\n", '', substr($entete, $position + 1));
        $valeur = trim(preg_replace('/[ \t]+/', ' ', $valeur) ?? $valeur, " \t");

        return $nom . ':' . $valeur . "\r\n";
    }

    public static function corpsRelaxed(string $corps): string
    {
        $lignes = explode("\r\n", $corps);
        foreach ($lignes as $i => $ligne) {
            $lignes[$i] = rtrim(preg_replace('/[ \t]+/', ' ', $ligne) ?? $ligne, " \t");
        }
        $corps = rtrim(implode("\r\n", $lignes), "\r\n");

        return $corps === '' ? '' : $corps . "\r\n";
    }

    public static function corpsSimple(string $corps): string
    {
        $corps = preg_replace('/(\r\n)+$/', '', $corps) ?? $corps;

        return $corps . "\r\n";
    }

    private static function txt(string $nom): ?string
    {
        $enregistrements = @dns_get_record($nom, DNS_TXT);
        if (!is_array($enregistrements)) {
            return null;
        }
        foreach ($enregistrements as $e) {
            $texte = isset($e['entries']) && is_array($e['entries']) ? implode('', $e['entries']) : (string) ($e['txt'] ?? '');
            if (str_contains($texte, 'p=')) {
                return $texte;
            }
        }

        return null;
    }
}
