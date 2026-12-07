<?php
declare(strict_types=1);

namespace Evh\Librairie\Socle;

/**
 * Qui fait la requête : membre de l'équipe (session de gestion ou
 * pré-session), ou client de « Mes commandes ». Le rôle et le statut actif
 * sont relus en base à chaque requête.
 */
final class Identite
{
    /**
     * @param array<string, mixed> $session ligne de lib_sessions
     * @param array<string, mixed>|null $utilisateur ligne de lib_utilisateurs
     * @param array<string, mixed>|null $client ligne de lib_clients
     */
    public function __construct(
        public readonly string $type,
        public readonly array $session,
        public readonly ?array $utilisateur = null,
        public readonly ?array $client = null,
    ) {
    }

    /** @return list<string> */
    public function permissions(): array
    {
        return $this->utilisateur !== null && $this->type === Sessions::GESTION
            ? Permissions::pour((string) $this->utilisateur['role'])
            : [];
    }

    public function peut(string $permission): bool
    {
        return $this->utilisateur !== null && $this->type === Sessions::GESTION
            && Permissions::a((string) $this->utilisateur['role'], $permission);
    }

    public function utilisateurId(): ?int
    {
        return $this->utilisateur === null ? null : (int) $this->utilisateur['id'];
    }

    public function clientId(): ?int
    {
        return $this->client === null ? null : (int) $this->client['id'];
    }

    public function sessionId(): int
    {
        return (int) $this->session['id'];
    }

    public function csrf(): string
    {
        return (string) $this->session['csrf'];
    }
}
