<?php
declare(strict_types=1);

namespace Evh\Librairie\Socle;

/**
 * Erreur destinée au public : le message est déjà rédigé pour être affiché.
 * Le routeur la transforme en réponse JSON {"ok": false, "message", ...}.
 */
final class ErreurHttp extends \RuntimeException
{
    /**
     * @param array<string, string> $erreurs messages par champ (422 seulement)
     * @param array<string, mixed> $donnees champs ajoutés à la réponse (ex. "lignes", "actuel")
     * @param array<string, string> $entetes en-têtes HTTP ajoutés (ex. Allow)
     */
    public function __construct(
        public readonly int $statut,
        string $message,
        public readonly ?string $codeErreur = null,
        public readonly array $erreurs = [],
        public readonly array $donnees = [],
        public readonly array $entetes = [],
    ) {
        parent::__construct($message);
    }

    /** @param array<string, string> $erreurs */
    public static function validation(array $erreurs, string $message = 'Certaines informations sont à corriger.'): self
    {
        return new self(422, $message, null, $erreurs);
    }

    public static function introuvable(string $message = "Ce que vous cherchez n'existe pas ou n'est plus disponible."): self
    {
        return new self(404, $message);
    }

    public static function interdit(string $message = "Vous n'avez pas accès à cette action."): self
    {
        return new self(403, $message);
    }

    public static function nonConnecte(string $message = 'Votre session a expiré. Connectez-vous de nouveau.'): self
    {
        return new self(401, $message);
    }

    /** @param array<string, mixed> $donnees */
    public static function conflit(string $message, ?string $code = null, array $donnees = []): self
    {
        return new self(409, $message, $code, [], $donnees);
    }

    public static function tropDeDemandes(string $message = 'Trop de demandes en peu de temps. Patientez un moment avant de réessayer.'): self
    {
        return new self(429, $message);
    }

    public function reponse(): Reponse
    {
        $corps = ['ok' => false, 'message' => $this->getMessage()];
        if ($this->statut === 422 && $this->erreurs !== []) {
            $corps['erreurs'] = $this->erreurs;
        }
        if ($this->codeErreur !== null) {
            $corps['code'] = $this->codeErreur;
        }
        foreach ($this->donnees as $cle => $valeur) {
            $corps[$cle] ??= $valeur;
        }

        return new Reponse($this->statut, $corps, $this->entetes);
    }
}
