<?php
declare(strict_types=1);

namespace Evh\Librairie\Socle;

/**
 * Rôles et permissions de l'équipe (PLAN 4.3). Le rôle est relu en base à
 * chaque requête ; l'interface ne fait que masquer ce qui n'est pas permis.
 */
final class Permissions
{
    public const ADMINISTRATEUR = 'administrateur';
    public const GESTIONNAIRE = 'gestionnaire';
    public const VENDEUR = 'vendeur';
    public const COMPTABLE = 'comptable';

    public const ROLES = [self::ADMINISTRATEUR, self::GESTIONNAIRE, self::VENDEUR, self::COMPTABLE];

    public const LIBELLES = [
        self::ADMINISTRATEUR => 'Administrateur',
        self::GESTIONNAIRE => 'Gestionnaire',
        self::VENDEUR => 'Vendeur',
        self::COMPTABLE => 'Comptable',
    ];

    private const A = self::ADMINISTRATEUR;
    private const G = self::GESTIONNAIRE;
    private const V = self::VENDEUR;
    private const C = self::COMPTABLE;

    /** Permission => rôles qui la détiennent. */
    public const MATRICE = [
        'tableau.voir' => [self::A, self::G, self::V, self::C],
        'commandes.voir' => [self::A, self::G, self::V, self::C],
        'commandes.gerer' => [self::A, self::G, self::V],
        'commandes.annuler_payee' => [self::A, self::G],
        'paiements.enregistrer' => [self::A, self::G, self::V, self::C],
        'paiements.rembourser' => [self::A, self::G, self::C],
        'caisse.utiliser' => [self::A, self::G, self::V],
        'catalogue.voir' => [self::A, self::G, self::V, self::C],
        'catalogue.gerer' => [self::A, self::G],
        'stock.gerer' => [self::A, self::G],
        'clients.voir' => [self::A, self::G, self::V, self::C],
        'clients.gerer' => [self::A, self::G],
        'clients.anonymiser' => [self::A],
        'alertes.gerer' => [self::A, self::G],
        'compta.voir' => [self::A, self::G, self::C],
        'compta.gerer' => [self::A, self::C],
        'exports' => [self::A, self::G, self::C],
        'reglages.gerer' => [self::A],
        'equipe.gerer' => [self::A],
        'journal.voir' => [self::A],
    ];

    /** @return list<string> */
    public static function pour(string $role): array
    {
        $liste = [];
        foreach (self::MATRICE as $permission => $roles) {
            if (in_array($role, $roles, true)) {
                $liste[] = $permission;
            }
        }

        return $liste;
    }

    public static function a(string $role, string $permission): bool
    {
        return in_array($role, self::MATRICE[$permission] ?? [], true);
    }

    public static function existe(string $permission): bool
    {
        return isset(self::MATRICE[$permission]);
    }
}
