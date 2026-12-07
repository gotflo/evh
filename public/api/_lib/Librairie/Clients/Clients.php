<?php
declare(strict_types=1);

namespace Evh\Librairie\Clients;

use Evh\Librairie\Socle\Base;
use Evh\Librairie\Socle\Contexte;
use Evh\Librairie\Socle\ErreurHttp;
use Evh\Librairie\Socle\Horloge;

/**
 * Fiches clients (lib_clients), retrouvées par courriel normalisé.
 * Une commande ne modifie jamais le prénom, le nom ni le téléphone d'une
 * fiche existante : ils vont dans les instantanés de la commande (API 5).
 */
final class Clients
{
    public function __construct(private readonly Contexte $ctx)
    {
    }

    /** @return array<string, mixed>|null */
    public function charger(int $id): ?array
    {
        return $this->ctx->base()->ligne('SELECT * FROM lib_clients WHERE id = ?', [$id]);
    }

    /** @return array<string, mixed>|null */
    public function parCourriel(string $courriel): ?array
    {
        return $this->ctx->base()->ligne('SELECT * FROM lib_clients WHERE courriel = ?', [$courriel]);
    }

    /**
     * Identifiant de la fiche de ce courriel (normalisé), créée si elle manque.
     * Une fiche existante n'est jamais modifiée.
     */
    public function trouverOuCreer(string $courriel, ?string $prenom = null, ?string $nom = null, ?string $telephone = null): int
    {
        $base = $this->ctx->base();
        $id = $base->valeur('SELECT id FROM lib_clients WHERE courriel = ?', [$courriel]);
        if ($id !== null) {
            return (int) $id;
        }
        $maintenant = Horloge::maintenant();
        try {
            return $base->inserer('lib_clients', [
                'courriel' => $courriel,
                'prenom' => $prenom,
                'nom' => $nom,
                'telephone' => $telephone,
                'cree_le' => $maintenant,
                'modifie_le' => $maintenant,
            ]);
        } catch (\PDOException $e) {
            // Fiche créée au même instant par une autre requête : lecture
            // verrouillante, qui voit la dernière version validée.
            if (Base::estDoublon($e)) {
                return (int) $base->valeur('SELECT id FROM lib_clients WHERE courriel = ? FOR UPDATE', [$courriel]);
            }
            throw $e;
        }
    }

    /** Objet client renvoyé à « Mes commandes ». @return array<string, mixed> */
    public static function objet(array $client): array
    {
        return [
            'id' => (int) $client['id'],
            'prenom' => $client['prenom'],
            'nom' => $client['nom'],
            'courriel' => $client['courriel'],
            'telephone' => $client['telephone'],
        ];
    }

    /** @return array<string, mixed> la fiche à jour */
    public function modifierProfil(int $id, string $prenom, string $nom, string $telephone): array
    {
        $client = $this->charger($id);
        if ($client === null || $client['anonymise_le'] !== null) {
            throw ErreurHttp::introuvable();
        }
        $this->ctx->base()->executer(
            'UPDATE lib_clients SET prenom = ?, nom = ?, telephone = ?, modifie_le = ? WHERE id = ?',
            [$prenom, $nom, $telephone, Horloge::maintenant(), $id]
        );

        return $this->charger($id) ?? throw ErreurHttp::introuvable();
    }
}
