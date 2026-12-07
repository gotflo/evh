<?php
declare(strict_types=1);

namespace Evh\Librairie\Socle;

/**
 * Idempotence des écritures (API 0) : une même cle_idempotence avec le même
 * corps, sur la même route et par la même personne, ne refait rien ; sinon
 * 422, avec le même message dans tous les cas (rien n'est dit de l'opération
 * d'origine). Aucune réponse n'est stockée : la route renvoie l'état actuel
 * de l'objet.
 *
 * Usage dans un service :
 *   $deja = $idem->chercher($cle, $route, $empreinte, $utilisateurId);   // hors transaction
 *   if ($deja) { ... renvoyer l'état actuel de $deja['entite_id'] ... }
 *   try {
 *       $base->transaction(function () use (...) {
 *           $idemId = $idem->reserver($cle, $route, $empreinte, $utilisateurId);
 *           ... écritures ...
 *           $idem->lier($idemId, 'commande', $id);
 *       });
 *   } catch (DoublonIdempotence) {
 *       // une requête identique est passée en même temps : relire avec chercher()
 *   }
 */
final class Idempotence
{
    public function __construct(private readonly Contexte $ctx)
    {
    }

    /** SHA-256 du JSON normalisé (clés triées à tous les niveaux). */
    public static function empreinte(array $corps): string
    {
        return hash('sha256', (string) json_encode(self::normaliser($corps), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
    }

    /**
     * Ligne déjà enregistrée pour cette clé, ou null. Lance 422 si la clé a
     * servi pour une autre route, un autre contenu ou une autre personne
     * ($utilisateurId : membre de l'équipe, null pour le public ; revue
     * securite-gestion R2). Même réponse dans les trois cas.
     *
     * @return array{id: int, entite: ?string, entite_id: ?int}|null
     */
    public function chercher(string $cle, string $route, string $empreinte, ?int $utilisateurId = null): ?array
    {
        $ligne = $this->ctx->base()->ligne('SELECT id, route, empreinte, utilisateur_id, entite, entite_id FROM lib_idempotence WHERE cle = ?', [$cle]);
        if ($ligne === null) {
            return null;
        }
        $auteur = $ligne['utilisateur_id'] === null ? null : (int) $ligne['utilisateur_id'];
        if ($ligne['route'] !== $route || $auteur !== $utilisateurId || !hash_equals($ligne['empreinte'], $empreinte)) {
            throw ErreurHttp::validation(
                ['cle_idempotence' => 'Cette demande a déjà été envoyée avec un contenu différent.'],
                'Cette demande a déjà été envoyée avec un contenu différent. Rechargez la page, puis réessayez.'
            );
        }

        return [
            'id' => (int) $ligne['id'],
            'entite' => $ligne['entite'],
            'entite_id' => $ligne['entite_id'] === null ? null : (int) $ligne['entite_id'],
        ];
    }

    /** Réserve la clé dans la transaction en cours. Lance DoublonIdempotence si elle existe déjà. */
    public function reserver(string $cle, string $route, string $empreinte, ?int $utilisateurId): int
    {
        try {
            return $this->ctx->base()->inserer('lib_idempotence', [
                'cle' => $cle,
                'route' => $route,
                'empreinte' => $empreinte,
                'utilisateur_id' => $utilisateurId,
                'cree_le' => Horloge::maintenant(),
            ]);
        } catch (\PDOException $e) {
            if (Base::estDoublon($e)) {
                throw new DoublonIdempotence();
            }
            throw $e;
        }
    }

    public function lier(int $id, string $entite, int $entiteId): void
    {
        $this->ctx->base()->executer('UPDATE lib_idempotence SET entite = ?, entite_id = ? WHERE id = ?', [$entite, $entiteId, $id]);
    }

    /**
     * Exécute une écriture une seule fois pour une clé donnée, dans une
     * transaction. $ecriture renvoie l'identifiant de l'objet créé ou modifié.
     * Sans clé (null), l'écriture est simplement faite dans une transaction.
     *
     * @param array<string, mixed> $corps corps de la requête (pour l'empreinte)
     * @param callable(): int $ecriture
     * @return array{entite_id: int, rejeu: bool}
     */
    public function executer(?string $cle, string $route, array $corps, ?int $utilisateurId, string $entite, callable $ecriture): array
    {
        $base = $this->ctx->base();
        if ($cle === null) {
            return ['entite_id' => (int) $base->transaction($ecriture), 'rejeu' => false];
        }

        $empreinte = self::empreinte($corps);
        $deja = $this->chercher($cle, $route, $empreinte, $utilisateurId);
        if ($deja !== null && $deja['entite_id'] !== null) {
            return ['entite_id' => $deja['entite_id'], 'rejeu' => true];
        }

        try {
            $id = (int) $base->transaction(function () use ($cle, $route, $empreinte, $utilisateurId, $entite, $ecriture): int {
                $idemId = $this->reserver($cle, $route, $empreinte, $utilisateurId);
                $id = (int) $ecriture();
                $this->lier($idemId, $entite, $id);

                return $id;
            });
        } catch (DoublonIdempotence) {
            $deja = $this->chercher($cle, $route, $empreinte, $utilisateurId);
            if ($deja === null || $deja['entite_id'] === null) {
                throw ErreurHttp::conflit('Cette demande est déjà en cours de traitement. Patientez un instant, puis rechargez la page.');
            }
            return ['entite_id' => $deja['entite_id'], 'rejeu' => true];
        }

        return ['entite_id' => $id, 'rejeu' => false];
    }

    private static function normaliser(mixed $valeur): mixed
    {
        if (!is_array($valeur)) {
            return $valeur;
        }
        if (!array_is_list($valeur)) {
            ksort($valeur);
        }

        return array_map(self::normaliser(...), $valeur);
    }
}
