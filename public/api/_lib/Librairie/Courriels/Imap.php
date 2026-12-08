<?php
declare(strict_types=1);

namespace Evh\Librairie\Courriels;

/**
 * Petit client IMAP (RFC 9051, sous-ensemble) : connexion chiffrée, lecture
 * des messages d'un dossier sans les marquer lus, déplacement vers un autre
 * dossier. Écrit sans l'extension imap de PHP, retirée de PHP 8.4.
 *
 * Aucun mot de passe ni contenu de message n'est jamais écrit dans une
 * erreur ou un journal.
 */
final class Imap
{
    /** @var resource|null */
    private $flux = null;
    private int $numero = 0;
    /** @var list<string> */
    private array $capacites = [];

    public function __construct(
        private readonly string $hote,
        private readonly int $port,
        private readonly string $securite = 'ssl',
        private readonly int $delai = 20,
    ) {
    }

    public function connecter(string $utilisateur, string $motDePasse): void
    {
        $schema = $this->securite === 'none' ? 'tcp' : 'ssl';
        $contexte = stream_context_create(['ssl' => [
            'verify_peer' => true,
            'verify_peer_name' => true,
            'peer_name' => $this->hote,
            'SNI_enabled' => true,
        ]]);
        $erreur = '';
        $flux = @stream_socket_client($schema . '://' . $this->hote . ':' . $this->port, $code, $erreur, $this->delai, STREAM_CLIENT_CONNECT, $contexte);
        if ($flux === false) {
            throw new \RuntimeException('Connexion à la boîte de courriel impossible (' . $this->hote . ') : ' . $erreur);
        }
        stream_set_timeout($flux, $this->delai);
        $this->flux = $flux;
        if (!str_starts_with($this->ligne(), '* OK')) {
            $this->fermer();
            throw new \RuntimeException('Le serveur de courriel a refusé la connexion.');
        }
        try {
            $this->commande('LOGIN ', $this->chaine($utilisateur), ' ', $this->chaine($motDePasse));
        } catch (\RuntimeException) {
            $this->fermer();
            throw new \RuntimeException('Connexion à la boîte de courriel refusée : vérifiez l\'adresse et le mot de passe dans evh_private/.env.');
        }
        foreach ($this->commande('CAPABILITY')['lignes'] as $ligne) {
            if (str_starts_with(strtoupper($ligne), '* CAPABILITY ')) {
                $this->capacites = explode(' ', strtoupper(substr($ligne, 13)));
            }
        }
    }

    public function selectionner(string $dossier): void
    {
        $this->commande('SELECT ', $this->chaine($dossier));
    }

    /**
     * Identifiants (UID) des messages arrivés depuis une date, les plus anciens d'abord.
     *
     * @return list<int>
     */
    public function depuis(\DateTimeInterface $date): array
    {
        $uids = [];
        foreach ($this->commande('UID SEARCH SINCE ' . $date->format('j-M-Y'))['lignes'] as $ligne) {
            if (preg_match('/^\* SEARCH\b(.*)$/i', $ligne, $m)) {
                foreach (preg_split('/\s+/', trim($m[1])) ?: [] as $uid) {
                    if (ctype_digit($uid)) {
                        $uids[] = (int) $uid;
                    }
                }
            }
        }
        sort($uids);

        return $uids;
    }

    /** Message complet, sans le marquer lu. */
    public function lire(int $uid): ?string
    {
        $reponse = $this->commande('UID FETCH ' . $uid . ' (BODY.PEEK[])');
        foreach ($reponse['litteraux'] as $litteral) {
            return $litteral;
        }

        return null;
    }

    /**
     * Dossier de rangement (créé au besoin), à côté des dossiers existants :
     * « INBOX.Nom » sur les serveurs qui rangent tout sous INBOX, sinon « Nom ».
     */
    public function dossier(string $nom): string
    {
        $noms = [];
        $separateur = null;
        foreach ($this->commande('LIST "" "*"')['lignes'] as $ligne) {
            if (preg_match('/^\* LIST \([^)]*\) (NIL|"((?:[^"\\\\]|\\\\.)*)") (.+)$/i', $ligne, $m)) {
                $separateur ??= strtoupper($m[1]) === 'NIL' ? null : stripcslashes($m[2]);
                $noms[] = self::nomDossier($m[3]);
            }
        }
        $prefixe = '';
        if ($separateur !== null) {
            foreach ($noms as $existant) {
                if (stripos($existant, 'INBOX' . $separateur) === 0) {
                    $prefixe = 'INBOX' . $separateur;
                    break;
                }
            }
        }
        $complet = $prefixe . $nom;
        if (!in_array($complet, $noms, true)) {
            $this->commande('CREATE ', $this->chaine($complet));
            try {
                $this->commande('SUBSCRIBE ', $this->chaine($complet));
            } catch (\RuntimeException) {
                // Abonnement facultatif : le dossier existe quand même.
            }
        }

        return $complet;
    }

    /** Déplace un message (MOVE, sinon copie puis suppression). */
    public function deplacer(int $uid, string $dossier): void
    {
        if (in_array('MOVE', $this->capacites, true)) {
            $this->commande('UID MOVE ' . $uid . ' ', $this->chaine($dossier));
            return;
        }
        $this->commande('UID COPY ' . $uid . ' ', $this->chaine($dossier));
        $this->commande('UID STORE ' . $uid . ' +FLAGS.SILENT (\\Deleted)');
        $this->commande(in_array('UIDPLUS', $this->capacites, true) ? 'UID EXPUNGE ' . $uid : 'EXPUNGE');
    }

    public function fermer(): void
    {
        if ($this->flux === null) {
            return;
        }
        try {
            $this->commande('LOGOUT');
        } catch (\Throwable) {
            // La connexion se ferme de toute façon.
        }
        @fclose($this->flux);
        $this->flux = null;
    }

    // ---------------------------------------------------------------- protocole

    /**
     * Envoie une commande et lit sa réponse jusqu'à la ligne étiquetée.
     * Une partie de type Litteral est envoyée en littéral synchronisé.
     *
     * @return array{lignes: list<string>, litteraux: list<string>}
     */
    private function commande(string|Litteral ...$parties): array
    {
        $etiquette = 'E' . str_pad((string) ++$this->numero, 4, '0', STR_PAD_LEFT);
        $tampon = $etiquette . ' ';
        foreach ($parties as $partie) {
            if ($partie instanceof Litteral) {
                $this->ecrire($tampon . '{' . strlen($partie->valeur) . "}\r\n");
                $suite = $this->ligne();
                if (!str_starts_with($suite, '+')) {
                    throw new \RuntimeException('Le serveur de courriel a refusé la commande.');
                }
                $tampon = $partie->valeur;
                continue;
            }
            $tampon .= $partie;
        }
        $this->ecrire($tampon . "\r\n");

        $lignes = [];
        $litteraux = [];
        while (true) {
            $ligne = $this->ligne();
            while (preg_match('/\{(\d+)\}$/', $ligne, $m)) {
                $litteraux[] = $this->octets((int) $m[1]);
                $ligne = substr($ligne, 0, -strlen($m[0])) . '{}' . $this->ligne();
            }
            if (str_starts_with($ligne, $etiquette . ' ')) {
                if (!preg_match('/^' . $etiquette . ' OK\b/i', $ligne)) {
                    throw new \RuntimeException('Le serveur de courriel a refusé la commande.');
                }

                return ['lignes' => $lignes, 'litteraux' => $litteraux];
            }
            $lignes[] = $ligne;
        }
    }

    /** Chaîne IMAP : entre guillemets si elle est simple, en littéral sinon. */
    private function chaine(string $valeur): string|Litteral
    {
        if (preg_match('/^[\x20-\x7e]*$/', $valeur)) {
            return '"' . str_replace(['\\', '"'], ['\\\\', '\\"'], $valeur) . '"';
        }

        return new Litteral($valeur);
    }

    private static function nomDossier(string $brut): string
    {
        $brut = trim($brut);
        if (str_starts_with($brut, '"') && str_ends_with($brut, '"')) {
            return stripcslashes(substr($brut, 1, -1));
        }

        return $brut;
    }

    private function ecrire(string $donnees): void
    {
        if ($this->flux === null || @fwrite($this->flux, $donnees) === false) {
            throw new \RuntimeException('Connexion à la boîte de courriel interrompue.');
        }
    }

    private function ligne(): string
    {
        $ligne = $this->flux === null ? false : fgets($this->flux);
        if ($ligne === false) {
            throw new \RuntimeException('Le serveur de courriel ne répond plus.');
        }

        return rtrim($ligne, "\r\n");
    }

    private function octets(int $nombre): string
    {
        $donnees = '';
        while (strlen($donnees) < $nombre) {
            $morceau = $this->flux === null ? false : fread($this->flux, min(65536, $nombre - strlen($donnees)));
            if ($morceau === false || $morceau === '') {
                throw new \RuntimeException('Le serveur de courriel ne répond plus.');
            }
            $donnees .= $morceau;
        }

        return $donnees;
    }
}

/** Valeur envoyée en littéral IMAP ({n} puis les octets). */
final class Litteral
{
    public function __construct(public readonly string $valeur)
    {
    }
}
