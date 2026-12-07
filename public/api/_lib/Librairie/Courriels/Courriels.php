<?php
declare(strict_types=1);

namespace Evh\Librairie\Courriels;

use Evh\Librairie\Socle\Contexte;
use Evh\Librairie\Socle\Horloge;
use Evh\Librairie\Socle\Securite;
use Evh\Mailer;

/**
 * Courriels de la librairie (API 7).
 *
 * File (lib_courriels) : type, destinataire, liens (commande, alerte,
 * utilisateur) et paramètres non secrets ; jamais de corps rendu ni de jeton.
 * Le courriel est rendu au moment de l'envoi, avec des données à jour et un
 * jeton neuf. Envoi juste après la réponse HTTP ; le Cron reprend les échecs
 * (1 h, 3 h, 12 h, puis « abandonne » après 4 essais) et envoie les alertes
 * de disponibilité par lots de 50.
 *
 * Hors file (envoi immédiat, jamais relancé) : codes, avertissement de
 * sécurité, invitation, réinitialisation.
 */
final class Courriels
{
    /** Délais avant le 2e, le 3e et le 4e essai. */
    public const DELAIS = ['+1 hour', '+3 hours', '+12 hours'];
    public const MAX_TENTATIVES = 4;
    public const LOT_ALERTES = 50;

    /** @var list<int> courriels de cette requête à envoyer après la réponse */
    private array $aEnvoyer = [];
    private bool $planifie = false;

    public function __construct(private readonly Contexte $ctx)
    {
    }

    /**
     * Met un courriel en file. Avec $apresReponse, il part juste après la
     * réponse HTTP (s'il a été validé par le COMMIT) ; sinon le Cron s'en charge.
     *
     * @param array{commande_id?: ?int, alerte_id?: ?int, utilisateur_id?: ?int} $liens
     * @param array<string, scalar|null> $parametres valeurs non secrètes seulement
     */
    public function mettreEnFile(string $type, string $destinataire, array $liens = [], array $parametres = [], bool $apresReponse = true): int
    {
        $base = $this->ctx->base();
        $id = $base->inserer('lib_courriels', [
            'type' => $type,
            'destinataire' => $destinataire,
            'commande_id' => $liens['commande_id'] ?? null,
            'alerte_id' => $liens['alerte_id'] ?? null,
            'utilisateur_id' => $liens['utilisateur_id'] ?? null,
            'parametres' => $parametres === [] ? null : json_encode($parametres, JSON_UNESCAPED_UNICODE),
            'statut' => 'en_attente',
            'cree_le' => Horloge::maintenant(),
        ]);
        if ($apresReponse) {
            $base->apresCommit(function () use ($id): void {
                $this->aEnvoyer[] = $id;
                if (!$this->planifie) {
                    $this->planifie = true;
                    $this->ctx->apresReponse(function (): void {
                        $ids = $this->aEnvoyer;
                        $this->aEnvoyer = [];
                        $this->planifie = false;
                        foreach ($ids as $courrielId) {
                            $this->envoyerDeLaFile($courrielId);
                        }
                    });
                }
            });
        }

        return $id;
    }

    /**
     * Cron : courriels en attente depuis plus de 2 minutes (l'envoi après
     * réponse a échoué ou n'a pas eu lieu), essais dus, et un lot d'alertes.
     *
     * @return array{envoyes: int, echecs: int}
     */
    public function traiterFile(int $max = 100): array
    {
        $base = $this->ctx->base();
        $maintenant = Horloge::maintenant();
        $ids = $base->colonne(
            "SELECT id FROM lib_courriels
              WHERE type <> 'alerte_dispo'
                AND ((statut = 'en_attente' AND cree_le < ?) OR (statut = 'echec' AND prochain_essai_le <= ?))
              ORDER BY id LIMIT " . $max,
            [Horloge::decale('-2 minutes'), $maintenant]
        );
        $alertes = $base->colonne(
            "SELECT id FROM lib_courriels
              WHERE type = 'alerte_dispo' AND (statut = 'en_attente' OR (statut = 'echec' AND prochain_essai_le <= ?))
              ORDER BY id LIMIT " . self::LOT_ALERTES,
            [$maintenant]
        );
        $bilan = ['envoyes' => 0, 'echecs' => 0];
        foreach ([...$ids, ...$alertes] as $id) {
            $resultat = $this->envoyerDeLaFile((int) $id);
            if ($resultat === true) {
                $bilan['envoyes']++;
            } elseif ($resultat === false) {
                $bilan['echecs']++;
            }
        }

        return $bilan;
    }

    /**
     * Envoie un courriel de la file s'il n'est pas déjà parti ni en cours.
     *
     * @return bool|null true envoyé, false échec, null rien à faire
     */
    public function envoyerDeLaFile(int $id): ?bool
    {
        $base = $this->ctx->base();
        $maintenant = Horloge::maintenant();
        // Verrou : un même courriel ne part jamais deux fois (réponse et Cron en même temps).
        $pris = $base->executer(
            "UPDATE lib_courriels SET verrou_le = ?
              WHERE id = ? AND statut IN ('en_attente', 'echec') AND (verrou_le IS NULL OR verrou_le < ?)",
            [$maintenant, $id, Horloge::decale('-10 minutes')]
        );
        if ($pris !== 1) {
            return null;
        }
        $courriel = $base->ligne('SELECT * FROM lib_courriels WHERE id = ?', [$id]);
        if ($courriel === null) {
            return null;
        }

        try {
            $message = $this->ctx->service(Gabarits::class)->rendreFile($courriel);
            if ($message === null) {
                // Plus rien à envoyer (commande anonymisée, alerte retirée...).
                $base->executer("UPDATE lib_courriels SET statut = 'abandonne', verrou_le = NULL, derniere_erreur = ? WHERE id = ?", ['Sans objet au moment de l\'envoi', $id]);
                return null;
            }
            (new Mailer($this->ctx->config))->send($message);
            $base->executer(
                "UPDATE lib_courriels SET statut = 'envoye', envoye_le = ?, tentatives = tentatives + 1, verrou_le = NULL, derniere_erreur = NULL WHERE id = ?",
                [Horloge::maintenant(), $id]
            );

            return true;
        } catch (\Throwable $e) {
            $tentatives = (int) $courriel['tentatives'] + 1;
            $abandon = $tentatives >= self::MAX_TENTATIVES;
            $base->executer(
                'UPDATE lib_courriels SET statut = ?, tentatives = ?, prochain_essai_le = ?, derniere_erreur = ?, verrou_le = NULL WHERE id = ?',
                [
                    $abandon ? 'abandonne' : 'echec',
                    $tentatives,
                    $abandon ? null : Horloge::decale(self::DELAIS[$tentatives - 1]),
                    mb_substr(Securite::sansAdresses($e->getMessage()), 0, 250),
                    $id,
                ]
            );
            $this->ctx->logger()->error('Librairie : courriel non envoyé', ['id' => $id, 'type' => $courriel['type'], 'essai' => $tentatives, 'erreur' => Securite::sansAdresses($e->getMessage())]);

            return false;
        }
    }

    /**
     * Envoi immédiat hors file (invitation, réinitialisation) : une erreur est
     * lancée si l'envoi échoue, pour la signaler à l'écran.
     *
     * @param array<string, mixed> $parametres
     */
    public function envoyerMaintenant(string $type, string $destinataire, array $parametres): void
    {
        $message = $this->ctx->service(Gabarits::class)->rendreImmediat($type, $destinataire, $parametres);
        (new Mailer($this->ctx->config))->send($message);
    }

    /**
     * Envoi immédiat hors file, juste après la réponse (codes, avertissement) :
     * la réponse ne dépend pas de l'envoi. Un échec est seulement journalisé.
     *
     * @param array<string, mixed> $parametres
     */
    public function envoyerApresReponse(string $type, string $destinataire, array $parametres): void
    {
        $message = $this->ctx->service(Gabarits::class)->rendreImmediat($type, $destinataire, $parametres);
        $envoi = function () use ($message, $type): void {
            $this->ctx->apresReponse(function () use ($message, $type): void {
                try {
                    (new Mailer($this->ctx->config))->send($message);
                } catch (\Throwable $e) {
                    $this->ctx->logger()->error('Librairie : courriel immédiat non envoyé', ['type' => $type, 'erreur' => Securite::sansAdresses($e->getMessage())]);
                }
            });
        };
        // Dans une transaction, l'envoi n'est prévu qu'après le COMMIT (une
        // transaction rejouée ne l'envoie pas deux fois).
        $base = $this->ctx->baseOuverte();
        if ($base !== null) {
            $base->apresCommit($envoi);
        } else {
            $envoi();
        }
    }

    /** Expéditeur de la librairie (LIBRAIRIE_MAIL_FROM, sinon MAIL_FROM). @return array{0: ?string, 1: string} */
    public function expediteur(): array
    {
        $adresse = $this->ctx->config->get('LIBRAIRIE_MAIL_FROM');
        $nom = $this->ctx->config->get('LIBRAIRIE_MAIL_FROM_NAME', "Librairie Vases d'Honneur Chicoutimi");

        return [$adresse !== '' ? $adresse : null, $nom];
    }
}
