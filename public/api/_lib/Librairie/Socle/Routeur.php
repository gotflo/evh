<?php
declare(strict_types=1);

namespace Evh\Librairie\Socle;

use Evh\Http;

/**
 * Routeur commun aux points d'entrée (public.php, client.php, gestion.php).
 *
 * Une route : 'METHODE route' => [Classe::class, 'methode', niveau d'accès, options].
 *  - niveau d'accès : interprété par la fonction $acces du point d'entrée
 *    (« aucune », « pre », « session », « client », une permission ou une
 *    liste de permissions dont une seule suffit) ;
 *  - options : 'multipart' => true (téléversement), 'taille' => octets,
 *    'toucher' => false (ne prolonge pas la session : pouls).
 *
 * Contrôles de chaque POST (PLAN 6), dans cet ordre : origine (403), type de
 * contenu (415), taille (413), JSON lisible (400). Toute erreur imprévue
 * donne un message générique ; le détail ne va que dans le journal privé.
 */
final class Routeur
{
    /** Taille maximale par défaut d'un envoi multipart. */
    public const TAILLE_MULTIPART = 9 * 1024 * 1024;

    /**
     * @param array<string, array{0: class-string<Controleur>, 1: string, 2?: string|list<string>, 3?: array<string, mixed>}> $routes
     * @param callable(Contexte, Requete, string|list<string>, bool, array<string, mixed>): ?Identite $acces
     */
    public static function servir(Contexte $ctx, array $routes, callable $acces): void
    {
        $requete = Requete::depuisGlobales();
        $reponse = self::traiter($ctx, $requete, $routes, $acces);
        $reponse->envoyer($ctx->aDesTachesApresReponse());
        $ctx->executerTachesApresReponse();
    }

    /**
     * @param array<string, array{0: class-string<Controleur>, 1: string, 2?: string|list<string>, 3?: array<string, mixed>}> $routes
     * @param callable(Contexte, Requete, string|list<string>, bool, array<string, mixed>): ?Identite $acces
     */
    public static function traiter(Contexte $ctx, Requete $requete, array $routes, callable $acces): Reponse
    {
        try {
            $ctx->definirIp($requete->ip());
            $methode = $requete->methode();
            $route = $requete->route();
            $definition = $routes[$methode . ' ' . $route] ?? null;

            if ($definition === null) {
                $permises = array_values(array_filter(['GET', 'POST'], static fn (string $m) => isset($routes[$m . ' ' . $route])));
                if ($route !== '' && $permises !== []) {
                    throw new ErreurHttp(405, 'Méthode non autorisée.', null, [], [], ['Allow' => implode(', ', $permises)]);
                }
                throw ErreurHttp::introuvable("Cette adresse n'existe pas.");
            }

            [$classe, $action] = $definition;
            $niveau = $definition[2] ?? 'aucune';
            $options = $definition[3] ?? [];

            if ($methode === 'POST') {
                self::controlerEnvoi($ctx, $requete, $options);
            }

            $identite = $acces($ctx, $requete, $niveau, $methode === 'POST', $options);
            $resultat = (new $classe($ctx, $requete, $identite))->$action();

            return $resultat instanceof Reponse ? $resultat : Reponse::json($resultat);
        } catch (ErreurHttp $e) {
            return $e->reponse();
        } catch (\Throwable $e) {
            $ctx->logger()->error('Librairie : erreur inattendue', [
                'route' => $requete->route(),
                'type' => $e::class,
                'erreur' => Securite::sansAdresses($e->getMessage()),
                'lieu' => basename($e->getFile()) . ':' . $e->getLine(),
            ]);

            return Reponse::erreur(500, 'Un problème technique est survenu de notre côté. Réessayez dans un instant.');
        }
    }

    /** @param array<string, mixed> $options */
    private static function controlerEnvoi(Contexte $ctx, Requete $requete, array $options): void
    {
        if (!$requete->origineAcceptee($ctx->config)) {
            $ctx->logger()->info('Librairie : origine refusée', ['route' => $requete->route()]);
            throw ErreurHttp::interdit("Cette demande n'est pas autorisée.");
        }

        $multipart = (bool) ($options['multipart'] ?? false);
        $attendu = $multipart ? 'multipart/form-data' : 'application/json';
        if ($requete->typeContenu() !== $attendu) {
            throw new ErreurHttp(415, "Le format de cette demande n'est pas accepté.");
        }

        if ($multipart) {
            $maximum = (int) ($options['taille'] ?? self::TAILLE_MULTIPART);
            if (Http::postMaxBytes() > 0) {
                $maximum = min($maximum, Http::postMaxBytes());
            }
            if ($requete->longueur() > $maximum) {
                throw new ErreurHttp(413, 'Le fichier envoyé est trop lourd.');
            }
            return;
        }

        $requete->lireJson();
    }
}
