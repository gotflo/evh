<?php
declare(strict_types=1);

namespace Evh\Librairie\Socle;

use Evh\Config;
use Evh\Librairie\Alertes\Alertes;
use Evh\Librairie\Catalogue\Catalogue;
use Evh\Librairie\Catalogue\Couvertures;
use Evh\Librairie\Clients\Clients;
use Evh\Librairie\Commandes\Annulation;
use Evh\Librairie\Commandes\Commandes;
use Evh\Librairie\Commandes\Creation;
use Evh\Librairie\Commandes\Paiements;
use Evh\Librairie\Courriels\Courriels;
use Evh\Librairie\Equipe\Equipe;
use Evh\Librairie\Messages\Messages;
use Evh\Librairie\Reglages\Reglages;
use Evh\Librairie\Stock\Attribution;
use Evh\Librairie\Stock\Receptions;
use Evh\Logger;

/**
 * Contexte d'une requête (ou d'une tâche en ligne de commande) : configuration,
 * base, services. Chaque service est créé au premier usage, une seule fois.
 *
 * Un service ajouté plus tard s'obtient sans toucher à cette classe :
 *   $ctx->service(MonService::class)  (constructeur : new MonService(Contexte $ctx))
 */
final class Contexte
{
    private ?Base $base = null;
    private ?string $ipHmac = null;

    /** @var array<class-string, object> */
    private array $services = [];

    /** @var list<callable> */
    private array $apresReponse = [];

    public function __construct(public readonly Config $config)
    {
    }

    public function base(): Base
    {
        return $this->base ??= Base::connecter($this->config);
    }

    /** Base déjà ouverte, sans en ouvrir une (le pouls public n'ouvre jamais la base). */
    public function baseOuverte(): ?Base
    {
        return $this->base;
    }

    /**
     * @template T of object
     * @param class-string<T> $classe
     * @return T
     */
    public function service(string $classe): object
    {
        /** @var T */
        return $this->services[$classe] ??= new $classe($this);
    }

    public function logger(): Logger
    {
        return $this->services[Logger::class] ??= new Logger($this->config);
    }

    public function securite(): Securite
    {
        return $this->services[Securite::class] ??= new Securite($this->config);
    }

    public function pouls(): Pouls
    {
        return $this->services[Pouls::class] ??= new Pouls($this->config);
    }

    public function liens(): Liens
    {
        return $this->services[Liens::class] ??= new Liens($this->config);
    }

    public function journal(): Journal
    {
        return $this->service(Journal::class);
    }

    public function limiteur(): Limiteur
    {
        return $this->service(Limiteur::class);
    }

    public function sessions(): Sessions
    {
        return $this->service(Sessions::class);
    }

    public function idempotence(): Idempotence
    {
        return $this->service(Idempotence::class);
    }

    public function reglages(): Reglages
    {
        return $this->service(Reglages::class);
    }

    public function catalogue(): Catalogue
    {
        return $this->service(Catalogue::class);
    }

    public function couvertures(): Couvertures
    {
        return $this->service(Couvertures::class);
    }

    public function clients(): Clients
    {
        return $this->service(Clients::class);
    }

    public function commandes(): Commandes
    {
        return $this->service(Commandes::class);
    }

    public function creation(): Creation
    {
        return $this->service(Creation::class);
    }

    public function annulation(): Annulation
    {
        return $this->service(Annulation::class);
    }

    public function paiements(): Paiements
    {
        return $this->service(Paiements::class);
    }

    public function attribution(): Attribution
    {
        return $this->service(Attribution::class);
    }

    public function receptions(): Receptions
    {
        return $this->service(Receptions::class);
    }

    public function messages(): Messages
    {
        return $this->service(Messages::class);
    }

    public function alertes(): Alertes
    {
        return $this->service(Alertes::class);
    }

    public function courriels(): Courriels
    {
        return $this->service(Courriels::class);
    }

    public function equipe(): Equipe
    {
        return $this->service(Equipe::class);
    }

    /** Empreinte de l'adresse IP de la requête en cours (null en ligne de commande). */
    public function ipHmac(): ?string
    {
        return $this->ipHmac;
    }

    public function definirIp(string $ip): void
    {
        $this->ipHmac = $this->securite()->ipHmac($ip);
    }

    /**
     * Incrémente des compteurs du pouls après le COMMIT de la transaction en
     * cours (ou tout de suite hors transaction).
     */
    public function signaler(string ...$cles): void
    {
        $base = $this->base;
        if ($base !== null && $base->enTransaction()) {
            $base->apresCommit(fn () => $this->pouls()->incrementer(...$cles));
            return;
        }
        $this->pouls()->incrementer(...$cles);
    }

    /** Tâche lancée une fois la réponse envoyée (courriels). */
    public function apresReponse(callable $tache): void
    {
        $this->apresReponse[] = $tache;
    }

    public function aDesTachesApresReponse(): bool
    {
        return $this->apresReponse !== [];
    }

    /** Lance les tâches notées ; chaque échec est journalisé sans arrêter les autres. */
    public function executerTachesApresReponse(): void
    {
        if ($this->apresReponse === []) {
            return;
        }
        @set_time_limit(120);
        // Une tâche peut en prévoir d'autres (courriel décidé après la réponse) : on vide la liste jusqu'au bout.
        while ($this->apresReponse !== []) {
            $taches = $this->apresReponse;
            $this->apresReponse = [];
            foreach ($taches as $tache) {
                try {
                    $tache();
                } catch (\Throwable $e) {
                    $this->logger()->error('Librairie : tâche après réponse en échec', ['type' => $e::class, 'erreur' => Securite::sansAdresses($e->getMessage())]);
                }
            }
        }
    }
}
