<?php
declare(strict_types=1);

namespace Evh\Librairie\Client;

use Evh\Librairie\Clients\Clients;
use Evh\Librairie\Messages\Messages;
use Evh\Librairie\Socle\Contexte;
use Evh\Librairie\Socle\Controleur;
use Evh\Librairie\Socle\ErreurHttp;
use Evh\Librairie\Socle\Horloge;
use Evh\Librairie\Socle\Identite;
use Evh\Librairie\Socle\Journal;
use Evh\Librairie\Socle\Reponse;
use Evh\Librairie\Socle\Requete;
use Evh\Librairie\Socle\Securite;
use Evh\Librairie\Socle\Sessions;

/**
 * « Mes commandes » (API 5) : connexion sans mot de passe par code à usage
 * unique, commandes, messages, annulation, profil, alertes.
 *
 * La demande de code répond toujours de la même façon (adresse connue ou
 * non) et un code part à toute adresse valide : rien ne révèle qui est client.
 * La fiche naît d'une commande, ou d'un code valide si elle manque.
 */
final class ClientControleur extends Controleur
{
    private const CODE_DUREE = '+10 minutes';
    private const CODE_ESSAIS = 5;
    private const ECHECS_PAR_IP = 30;

    public static function routes(): array
    {
        return [
            'POST code' => [self::class, 'code'],
            'POST connexion' => [self::class, 'connexion'],
            'GET moi' => [self::class, 'moi', 'client'],
            'POST deconnexion' => [self::class, 'deconnexion', 'client'],
            'GET commandes' => [self::class, 'commandes', 'client'],
            'POST commandes/annuler' => [self::class, 'annuler', 'client'],
            'POST commandes/message' => [self::class, 'message', 'client'],
            'POST profil' => [self::class, 'profil', 'client'],
            'GET alertes' => [self::class, 'alertes', 'client'],
            'POST alertes/retirer' => [self::class, 'retirerAlerte', 'client'],
        ];
    }

    /**
     * Accès : « aucune » ou « client » (session « Mes commandes » valide et,
     * pour tout POST, jeton CSRF).
     *
     * @param string|list<string> $niveau
     */
    public static function acces(Contexte $ctx, Requete $requete, string|array $niveau, bool $post, array $options): ?Identite
    {
        if ($niveau === 'aucune') {
            return null;
        }
        $session = $ctx->sessions()->lire(Sessions::CLIENT, $requete);
        $client = $session === null ? null : $ctx->clients()->charger((int) $session['client_id']);
        if ($session === null || $client === null || $client['anonymise_le'] !== null) {
            throw ErreurHttp::nonConnecte('Votre session est terminée. Recevez un nouveau code pour retrouver vos commandes.');
        }
        if ($post && !hash_equals((string) $session['csrf'], $requete->entete('X-CSRF-Token'))) {
            throw new ErreurHttp(403, 'Votre session a changé. Rechargez la page, puis réessayez.', 'csrf');
        }

        return new Identite(Sessions::CLIENT, $session, null, $client);
    }

    public function code(): array
    {
        $v = $this->validateur();
        $courriel = $v->courriel('courriel');
        $v->verifier();
        $courriel = (string) $courriel;

        $limiteur = $this->ctx->limiteur();
        $ip = $this->requete->ip();
        // Noter d'abord, compter ensuite (sous verrou) : une rafale ne donne qu'un code.
        $depassee = null;
        $note = $limiteur->essayerFenetres('code_demande', $courriel, [60 => 1, 3600 => 3, 86400 => 10], $depassee);
        if ($note === null) {
            throw ErreurHttp::tropDeDemandes($depassee === 60
                ? 'Un code vient de vous être envoyé. Patientez une minute avant d\'en demander un autre.'
                : 'Trop de codes ont été demandés. Patientez une heure avant de réessayer.');
        }
        if ($limiteur->essayer('code_demande_ip', $ip, 20, 3600) === null) {
            $limiteur->retirer($note);
            throw ErreurHttp::tropDeDemandes('Trop de codes ont été demandés. Patientez une heure avant de réessayer.');
        }

        $base = $this->ctx->base();
        $maintenant = Horloge::maintenant();
        // Seul le dernier code envoyé est valable.
        $base->executer("UPDATE lib_codes SET expire_le = ? WHERE type = 'client' AND cible = ? AND utilise_le IS NULL AND expire_le > ?", [$maintenant, $courriel, $maintenant]);
        $code = Securite::code();
        $base->inserer('lib_codes', [
            'type' => 'client',
            'cible' => $courriel,
            'code_hash' => $this->ctx->securite()->hachageCode($code, 'client|' . $courriel),
            'cree_le' => $maintenant,
            'expire_le' => Horloge::decale(self::CODE_DUREE),
        ]);
        $this->ctx->courriels()->envoyerApresReponse('code_client', $courriel, ['code' => $code]);

        return [];
    }

    public function connexion(): array
    {
        $v = $this->validateur();
        $courriel = $v->courriel('courriel');
        $code = $v->texte('code', 1, 20, true, false, 'code', 'le code reçu par courriel');
        $v->verifier();
        $courriel = (string) $courriel;
        $code = preg_replace('/\s+/', '', (string) $code) ?? '';

        $limiteur = $this->ctx->limiteur();
        $ip = $this->requete->ip();
        if ($limiteur->compter('code_client_echec', $ip, 3600) >= self::ECHECS_PAR_IP) {
            throw ErreurHttp::tropDeDemandes();
        }

        $base = $this->ctx->base();
        $ligne = $base->ligne(
            "SELECT * FROM lib_codes WHERE type = 'client' AND cible = ? AND utilise_le IS NULL AND expire_le > ? ORDER BY id DESC LIMIT 1",
            [$courriel, Horloge::maintenant()]
        );
        $expire = 'Ce code n\'est plus valable. Demandez-en un nouveau.';
        if ($ligne === null || (int) $ligne['essais'] >= self::CODE_ESSAIS) {
            $limiteur->noter('code_client_echec', $ip);
            throw ErreurHttp::validation(['code' => $expire], $expire);
        }
        // L'essai est réservé avant la comparaison (UPDATE atomique) : jamais
        // plus de 5 comparaisons par code, même avec des requêtes simultanées.
        $reserve = $base->executer(
            'UPDATE lib_codes SET essais = essais + 1 WHERE id = ? AND utilise_le IS NULL AND essais < ?',
            [(int) $ligne['id'], self::CODE_ESSAIS]
        );
        if ($reserve !== 1) {
            $limiteur->noter('code_client_echec', $ip);
            throw ErreurHttp::validation(['code' => $expire], $expire);
        }
        $attendu = $this->ctx->securite()->hachageCode($code, 'client|' . $courriel);
        if (!preg_match('/^[0-9]{6}$/', $code) || !hash_equals((string) $ligne['code_hash'], $attendu)) {
            $limiteur->noter('code_client_echec', $ip);
            $essais = (int) $base->valeur('SELECT essais FROM lib_codes WHERE id = ?', [(int) $ligne['id']]);
            $message = $essais < self::CODE_ESSAIS ? 'Ce code n\'est pas le bon. Vérifiez le dernier courriel reçu.' : $expire;
            throw ErreurHttp::validation(['code' => $message], $message);
        }
        $pris = $base->executer(
            'UPDATE lib_codes SET utilise_le = ? WHERE id = ? AND utilise_le IS NULL',
            [Horloge::maintenant(), (int) $ligne['id']]
        );
        if ($pris !== 1) {
            throw ErreurHttp::validation(['code' => $expire], $expire);
        }

        $clientId = $this->ctx->clients()->trouverOuCreer($courriel);
        $session = $this->ctx->sessions()->ouvrir(Sessions::CLIENT, null, $clientId, $this->requete);
        $this->ctx->journal()->noter(Journal::CLIENT, null, 'client.connexion', 'client', $clientId);

        return ['client' => Clients::objet($this->ctx->clients()->charger($clientId)), 'csrf' => $session['csrf']];
    }

    public function moi(): array
    {
        return ['client' => Clients::objet($this->identite->client), 'csrf' => $this->identite->csrf()];
    }

    public function deconnexion(): array
    {
        $this->ctx->sessions()->fermer($this->identite->sessionId(), Sessions::CLIENT);

        return [];
    }

    public function commandes(): array
    {
        $clientId = (int) $this->identite->clientId();
        $commandes = $this->ctx->commandes();
        $version = $commandes->versionListe($clientId);
        if ($this->requete->parametre('version') === $version) {
            return ['inchange' => true];
        }

        return [
            'version' => $version,
            'commandes' => array_map($commandes->pourClient(...), $commandes->duClient($clientId)),
        ];
    }

    public function annuler(): array
    {
        $commande = $this->commandeDuClient();
        $commande = $this->ctx->annulation()->annuler((int) $commande['id'], ['acteur' => 'client', 'motif' => 'Annulée par le client']);

        return ['commande' => $this->ctx->commandes()->pourClient($commande)];
    }

    public function message(): Reponse
    {
        $commande = $this->commandeDuClient();
        $v = $this->validateur();
        $texte = $v->texte('texte', 1, Messages::MAX, true, true, 'texte', 'votre message');
        $v->verifier();
        $this->ctx->messages()->ajouterClient((int) $commande['id'], (string) $texte);

        return Reponse::json(['commande' => $this->ctx->commandes()->pourClient($this->ctx->commandes()->charger((int) $commande['id']))], 201);
    }

    public function profil(): array
    {
        $v = $this->validateur();
        $prenom = $v->nom('prenom', true, 'prenom', 'votre prénom');
        $nom = $v->nom('nom', true, 'nom', 'votre nom');
        $telephone = $v->telephone('telephone');
        $v->verifier();
        $client = $this->ctx->clients()->modifierProfil((int) $this->identite->clientId(), (string) $prenom, (string) $nom, (string) $telephone);

        return ['client' => Clients::objet($client)];
    }

    public function alertes(): array
    {
        $catalogue = $this->ctx->catalogue();

        return ['alertes' => array_map(static fn (array $livre) => [
            'id' => (int) $livre['alerte_id'],
            'livre' => $catalogue->carte($livre),
            'cree_le' => Horloge::iso($livre['alerte_cree_le']),
        ], $this->ctx->alertes()->pourClient($this->identite->client))];
    }

    public function retirerAlerte(): array
    {
        $id = $this->idCorps();
        if (!$this->ctx->alertes()->retirerPourClient($id, $this->identite->client)) {
            throw ErreurHttp::introuvable('Cette alerte est introuvable ou déjà retirée.');
        }

        return [];
    }

    /** Commande du client connecté désignée par sa référence ; 404 pour toute autre. */
    private function commandeDuClient(): array
    {
        $reference = $this->corps()['reference'] ?? null;
        $commande = is_string($reference) ? $this->ctx->commandes()->parReference(strtoupper(trim($reference))) : null;
        if ($commande === null || (int) $commande['client_id'] !== $this->identite->clientId()) {
            throw ErreurHttp::introuvable('Nous ne trouvons pas cette commande dans votre compte.');
        }

        return $commande;
    }
}
