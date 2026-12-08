<?php
declare(strict_types=1);

namespace Evh\Librairie\Courriels;

use Evh\Librairie\Commandes\Commandes;
use Evh\Librairie\Socle\Contexte;
use Evh\Librairie\Socle\ErreurHttp;
use Evh\Librairie\Socle\Permissions;
use Evh\Librairie\Socle\Securite;

/**
 * Boîte de réception de la librairie, relevée par la tâche automatique.
 *
 * Les courriels d'une commande portent un identifiant signé (Message-ID) ;
 * la réponse le cite (In-Reply-To, References), ce qui permet de la ranger
 * sans erreur :
 *  - réponse du client : ajoutée au fil de sa commande (l'équipe est prévenue) ;
 *  - réponse d'un membre de l'équipe : envoyée au client comme message de la librairie ;
 *  - avis de virement Interac : voir Interac ;
 *  - tout le reste (sauf réponses automatiques) : transmis aux membres avertis.
 * Chaque courriel traité est rangé dans le dossier « Librairie-traites ».
 *
 * Réglages dans evh_private/.env : LIBRAIRIE_IMAP_USER (adresse de la boîte,
 * par défaut LIBRAIRIE_MAIL_FROM), LIBRAIRIE_IMAP_PASSWORD (sans lui, rien
 * n'est relevé), LIBRAIRIE_IMAP_HOST (imap.hostinger.com), LIBRAIRIE_IMAP_PORT
 * (993), LIBRAIRIE_IMAP_SECURE (ssl ; none pour les essais locaux).
 */
final class Boite
{
    public const DOSSIER_TRAITES = 'Librairie-traites';
    public const MAX_PAR_RELEVE = 40;
    public const JOURS_RELEVES = 14;
    public const MAX_TEXTE = 2000;

    public function __construct(private readonly Contexte $ctx)
    {
    }

    public function active(): bool
    {
        return $this->adresse() !== null && $this->ctx->config->get('LIBRAIRIE_IMAP_PASSWORD') !== '';
    }

    /** Adresse de la boîte (aussi l'adresse de réponse des courriels des commandes). */
    public function adresse(): ?string
    {
        $adresse = $this->ctx->config->get('LIBRAIRIE_IMAP_USER') ?: $this->ctx->config->get('LIBRAIRIE_MAIL_FROM');

        return filter_var($adresse, FILTER_VALIDATE_EMAIL) ? mb_strtolower($adresse) : null;
    }

    /** @return array{active: bool, adresse: ?string} */
    public function etat(): array
    {
        $active = $this->active();

        return ['active' => $active, 'adresse' => $active ? $this->adresse() : null];
    }

    /**
     * Identifiant d'un courriel envoyé : signé quand il concerne une commande,
     * pour reconnaître la réponse. Null si l'expéditeur n'a pas de domaine.
     */
    public function messageId(?int $commandeId): ?string
    {
        [$expediteur] = $this->ctx->courriels()->expediteur();
        $domaine = $expediteur !== null && str_contains($expediteur, '@') ? substr((string) strrchr($expediteur, '@'), 1) : '';
        if (!preg_match('/^[a-z0-9.-]+\.[a-z]{2,}$/i', $domaine)) {
            return null;
        }
        $hasard = bin2hex(random_bytes(8));

        return $commandeId === null
            ? '<lib.' . $hasard . '@' . strtolower($domaine) . '>'
            : '<lib.c' . $commandeId . '.' . $this->signature($commandeId) . '.' . $hasard . '@' . strtolower($domaine) . '>';
    }

    private function signature(int $commandeId): string
    {
        return substr($this->ctx->securite()->hmac('courriel-commande|' . $commandeId), 0, 12);
    }

    /** Commande citée par les en-têtes de réponse, signature vérifiée. */
    public function commandeCitee(string $entetes): ?int
    {
        if (!preg_match_all('/<lib\.c(\d{1,10})\.([0-9a-f]{12})\.[0-9a-f]+@/i', $entetes, $m, PREG_SET_ORDER)) {
            return null;
        }
        foreach (array_reverse($m) as $trouve) {
            if (hash_equals($this->signature((int) $trouve[1]), strtolower($trouve[2]))) {
                return (int) $trouve[1];
            }
        }

        return null;
    }

    /**
     * Relève la boîte : chaque courriel non traité est rangé puis déplacé.
     *
     * @return array<string, int> nombre de courriels par issue
     */
    public function relever(): array
    {
        if (!$this->active()) {
            return [];
        }
        $config = $this->ctx->config;
        $imap = new Imap(
            $config->get('LIBRAIRIE_IMAP_HOST', 'imap.hostinger.com'),
            $config->int('LIBRAIRIE_IMAP_PORT', 993),
            $config->get('LIBRAIRIE_IMAP_SECURE', 'ssl'),
        );
        $bilan = [];
        $imap->connecter((string) $this->adresse(), $config->get('LIBRAIRIE_IMAP_PASSWORD'));
        try {
            $imap->selectionner('INBOX');
            $traites = $imap->dossier(self::DOSSIER_TRAITES);
            $uids = $imap->depuis(new \DateTimeImmutable('-' . self::JOURS_RELEVES . ' days'));
            foreach (array_slice($uids, 0, self::MAX_PAR_RELEVE) as $uid) {
                $brut = $imap->lire($uid);
                if ($brut === null) {
                    continue;
                }
                try {
                    $issue = $this->traiter($brut);
                } catch (\Throwable $e) {
                    // Laissé dans la boîte : nouvel essai au prochain passage.
                    $this->ctx->logger()->error('Librairie : courriel reçu non traité', ['erreur' => Securite::sansAdresses($e->getMessage())]);
                    $bilan['erreur'] = ($bilan['erreur'] ?? 0) + 1;
                    continue;
                }
                $imap->deplacer($uid, $traites);
                $bilan[$issue] = ($bilan[$issue] ?? 0) + 1;
            }
        } finally {
            $imap->fermer();
        }

        return $bilan;
    }

    /**
     * Range un courriel reçu.
     *
     * @return string issue : reponse_client, reponse_equipe, interac_*, transfere, automatique, deja_vu, ignore
     */
    public function traiter(string $brut): string
    {
        $courriel = Mime::analyser($brut);
        $reglages = $this->ctx->reglages();

        // Un même courriel (même Message-ID) n'est jamais rangé deux fois.
        $empreinte = substr(hash('sha256', (string) ($courriel['message_id'] ?? $brut)), 0, 16);
        $vus = array_filter(explode(',', (string) $reglages->etat('boite.vus')));
        if (in_array($empreinte, $vus, true)) {
            return 'deja_vu';
        }
        $issue = $this->ranger($courriel, $brut);
        $vus[] = $empreinte;
        $nouveau = implode(',', array_slice($vus, -300));
        $ancien = $reglages->etat('boite.vus');
        if (!$reglages->poserEtat('boite.vus', $nouveau, $ancien)) {
            $reglages->poserEtat('boite.vus', $nouveau, $reglages->etat('boite.vus'));
        }

        return $issue;
    }

    /** @param array<string, mixed> $courriel */
    private function ranger(array $courriel, string $brut): string
    {
        $de = $courriel['de'];
        [$expediteur] = $this->ctx->courriels()->expediteur();
        if ($de === null || $de === $this->adresse() || ($expediteur !== null && $de === mb_strtolower($expediteur))) {
            return 'ignore';
        }

        $avis = Interac::lire($courriel);
        if ($avis !== null) {
            $authentifie = in_array(Interac::DOMAINE, array_map(
                static fn (string $d) => str_ends_with($d, '.' . Interac::DOMAINE) ? Interac::DOMAINE : $d,
                $this->dkim()->domainesValides($brut)
            ), true);

            return 'interac_' . $this->ctx->service(Interac::class)->traiter($avis, $authentifie, $courriel['message_id']);
        }
        if ($courriel['automatique']) {
            return 'automatique';
        }

        $texte = Mime::sansCitation($courriel['texte']);
        if (mb_strlen($texte) > self::MAX_TEXTE) {
            $texte = rtrim(mb_substr($texte, 0, self::MAX_TEXTE - 40)) . "\n(message raccourci, la suite est dans la boîte de la librairie)";
        }
        $membre = $this->ctx->equipe()->parCourriel($de);
        $membre = $membre !== null && (int) $membre['actif'] === 1 ? $membre : null;

        $commandeId = $this->commandeCitee($courriel['en_reponse_a'] . ' ' . $courriel['references']);
        $commande = $commandeId !== null ? $this->ctx->commandes()->charger($commandeId) : null;

        if ($commande !== null && $texte !== '') {
            if ($membre !== null) {
                // Parler au client au nom de la librairie : seulement si le courriel
                // vient vraiment de la messagerie du membre (signature DKIM de son
                // domaine). Une adresse imitée est seulement transmise à l'équipe.
                if (Permissions::a((string) $membre['role'], 'commandes.gerer') && $commande['statut'] !== Commandes::ANNULEE
                    && $this->authentifie($brut, $de)) {
                    $this->ctx->messages()->ajouterEquipe((int) $commande['id'], (int) $membre['id'], $texte, $commande['client_courriel'] !== null, true);

                    return 'reponse_equipe';
                }

                return $this->transferer($courriel, $texte, (int) $commande['id']);
            }
            if ($de === mb_strtolower((string) $commande['client_courriel'])) {
                return $this->messageClient((int) $commande['id'], $courriel, $texte);
            }

            return $this->transferer($courriel, $texte, (int) $commande['id']);
        }

        if ($membre !== null) {
            // Réponse d'un membre au résumé ou à un courriel sans commande : rien à ranger.
            return 'ignore';
        }
        if ($texte === '') {
            return 'ignore';
        }

        // Sans référence signée : le numéro de commande dans le sujet ou le
        // texte, ou la seule commande en cours de cette adresse.
        $reference = Interac::referenceCommande($courriel['sujet'] . "\n" . $texte);
        if ($reference !== null) {
            $trouvee = $this->ctx->commandes()->parReference($reference);
            if ($trouvee !== null && $de === mb_strtolower((string) $trouvee['client_courriel'])) {
                return $this->messageClient((int) $trouvee['id'], $courriel, $texte);
            }
        }
        $enCours = array_map('intval', $this->ctx->base()->colonne(
            "SELECT id FROM lib_commandes WHERE client_courriel = ? AND statut NOT IN ('annulee', 'remise') ORDER BY cree_le DESC LIMIT 2",
            [$de]
        ));
        if (count($enCours) === 1) {
            return $this->messageClient($enCours[0], $courriel, $texte);
        }

        return $this->transferer($courriel, $texte, $enCours[0] ?? null);
    }

    /** @param array<string, mixed> $courriel */
    private function messageClient(int $commandeId, array $courriel, string $texte): string
    {
        $commande = $this->ctx->commandes()->charger($commandeId);
        if ($commande === null || $commande['statut'] === Commandes::ANNULEE) {
            return $this->transferer($courriel, $texte, $commandeId);
        }
        try {
            $this->ctx->messages()->ajouterClient($commandeId, $texte, true);
        } catch (ErreurHttp) {
            // Trop de messages en une heure : l'équipe le lit quand même.
            return $this->transferer($courriel, $texte, $commandeId);
        }

        return 'reponse_client';
    }

    /** Transmis aux membres avertis ; leur réponse part directement à l'expéditeur. @param array<string, mixed> $courriel */
    private function transferer(array $courriel, string $texte, ?int $commandeId): string
    {
        $destinataires = $this->ctx->reglages()->destinatairesEquipe();
        foreach ($destinataires as $adresse) {
            $this->ctx->courriels()->mettreEnFile('equipe_courriel', $adresse, ['commande_id' => $commandeId], [
                'de' => (string) $courriel['de'],
                'de_nom' => mb_substr((string) $courriel['de_nom'], 0, 120),
                'sujet' => mb_substr((string) $courriel['sujet'], 0, 200),
                'texte' => $texte !== '' ? $texte : mb_substr((string) $courriel['texte'], 0, self::MAX_TEXTE),
            ]);
        }

        return $destinataires === [] ? 'ignore' : 'transfere';
    }

    /** Le courriel porte une signature DKIM valide du domaine de l'adresse (ou d'un domaine parent). */
    private function authentifie(string $brut, string $adresse): bool
    {
        $domaine = mb_strtolower(substr((string) strrchr($adresse, '@'), 1));
        foreach ($this->dkim()->domainesValides($brut) as $signe) {
            $signe = mb_strtolower($signe);
            if ($domaine !== '' && ($domaine === $signe || str_ends_with($domaine, '.' . $signe))) {
                return true;
            }
        }

        return false;
    }

    private function dkim(): Dkim
    {
        // Essais locaux seulement : clés DKIM lues dans un fichier au lieu du DNS.
        $fichier = $this->ctx->config->get('LIBRAIRIE_DKIM_ESSAI');
        if ($fichier !== '' && is_file($fichier)) {
            $cles = json_decode((string) file_get_contents($fichier), true);

            return new Dkim(static fn (string $nom): ?string => is_array($cles) && isset($cles[$nom]) ? (string) $cles[$nom] : null);
        }

        return new Dkim();
    }
}
