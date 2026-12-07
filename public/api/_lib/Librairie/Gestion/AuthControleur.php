<?php
declare(strict_types=1);

namespace Evh\Librairie\Gestion;

use Evh\Librairie\Equipe\Equipe;
use Evh\Librairie\Socle\Controleur;
use Evh\Librairie\Socle\ErreurHttp;
use Evh\Librairie\Socle\Horloge;
use Evh\Librairie\Socle\Journal;
use Evh\Librairie\Socle\MotsDePasse;
use Evh\Librairie\Socle\Securite;
use Evh\Librairie\Socle\Sessions;
use Evh\Librairie\Socle\Validateur;

/**
 * Connexion de la gestion en deux étapes (PLAN 6) et compte de la personne
 * connectée (API 6.1).
 *
 *  1. auth/connexion : mot de passe vérifié en temps constant (hachage
 *     factice si le compte n'existe pas), pré-session de 10 minutes, code
 *     envoyé par courriel. Appareil de confiance : session ouverte tout de suite.
 *  2. auth/code : code à 6 chiffres (haché, 10 minutes, 5 essais), consommé
 *     par un UPDATE dont on vérifie le nombre de lignes.
 *
 * Blocages : 5 échecs par couple (adresse, IP) donnent 15 minutes (423), même
 * pour une adresse inconnue ; 30 échecs par IP seule en 15 minutes aussi ;
 * 20 échecs par adresse en 24 h bloquent l'adresse 1 h ; 10 codes faux par
 * compte en 24 h suspendent le compte et envoient un avertissement. Un
 * appareil de confiance n'est pas soumis aux blocages du mot de passe (la
 * caisse ne peut pas être bloquée par un tiers).
 *
 * La pré-session porte son propre jeton CSRF, renvoyé avec l'étape « code »
 * et exigé (X-CSRF-Token) par auth/code et auth/code/renvoyer.
 */
final class AuthControleur extends Controleur
{
    private const CODE_DUREE = '+10 minutes';
    private const CODE_ESSAIS = 5;
    private const CODES_FAUX_MAX = 10;
    /** Échecs de mot de passe par IP seule en 15 minutes (tout le Wi-Fi de l'église sort par une IP). */
    private const ESSAIS_PAR_IP = 30;
    private const IDENTIFIANTS_REFUSES = 'Courriel ou mot de passe incorrect.';

    public function connexion(): array
    {
        $corps = $this->corps();
        $courriel = is_string($corps['courriel'] ?? null) ? Validateur::normaliserCourriel($corps['courriel']) : null;
        $motDePasse = $corps['mot_de_passe'] ?? null;
        if ($courriel === null || !is_string($motDePasse) || $motDePasse === '' || mb_strlen($motDePasse) > MotsDePasse::MAX) {
            throw ErreurHttp::validation(['courriel' => self::IDENTIFIANTS_REFUSES], self::IDENTIFIANTS_REFUSES);
        }

        $limiteur = $this->ctx->limiteur();
        $ip = $this->requete->ip();
        $cleIp = $courriel . '|' . $ip;
        $utilisateur = $this->ctx->equipe()->parCourriel($courriel);
        $actif = $utilisateur !== null && (int) $utilisateur['actif'] === 1;
        $confiance = $actif && $this->ctx->sessions()->appareilDeConfiance((int) $utilisateur['id'], $this->requete);

        // Chaque essai est noté avant la vérification (sous verrou), puis
        // retiré s'il réussit : une rafale simultanée ne dépasse jamais les
        // seuils. L'appareil de confiance n'est soumis à aucun d'eux.
        $notes = [];
        $jetonArgon2 = null;
        if (!$confiance) {
            $seuils = [
                ['mdp_ip_seule', $ip, self::ESSAIS_PAR_IP, 900, null, 'Trop d\'essais depuis cette connexion. Pour votre sécurité, patientez 15 minutes avant de réessayer.'],
                ['mdp_ip', $cleIp, 5, 900, null, 'Trop d\'essais. Pour votre sécurité, patientez 15 minutes avant de réessayer.'],
                ['mdp_adresse', $courriel, 20, 86400, 3600, 'Trop d\'essais pour cette adresse. Pour votre sécurité, patientez une heure avant de réessayer.'],
            ];
            foreach ($seuils as [$type, $cle, $max, $secondes, $pause, $message]) {
                $note = $limiteur->essayer($type, $cle, $max, $secondes, $pause);
                if ($note === null) {
                    array_map($limiteur->retirer(...), $notes);
                    throw new ErreurHttp(423, $message);
                }
                $notes[] = $note;
            }
            // Adresse sans compte actif : vérification sur le hachage factice,
            // au plus JETONS_ARGON2 à la fois pour tout le site.
            if (!$actif) {
                try {
                    $jetonArgon2 = $limiteur->jetonArgon2();
                } catch (ErreurHttp $e) {
                    array_map($limiteur->retirer(...), $notes);
                    throw $e;
                }
            }
        }

        try {
            $bon = MotsDePasse::verifier($motDePasse, $actif ? $utilisateur['mot_de_passe_hash'] : null);
        } finally {
            if ($jetonArgon2 !== null) {
                $jetonArgon2();
            }
        }
        if (!$bon) {
            if ($utilisateur !== null) {
                $this->ctx->journal()->noter(Journal::EQUIPE, (int) $utilisateur['id'], 'auth.echec', 'utilisateur', (int) $utilisateur['id']);
            }
            throw ErreurHttp::validation(['courriel' => self::IDENTIFIANTS_REFUSES], self::IDENTIFIANTS_REFUSES);
        }

        $utilisateurId = (int) $utilisateur['id'];
        $base = $this->ctx->base();
        if (MotsDePasse::doitRehacher((string) $utilisateur['mot_de_passe_hash'])) {
            $base->executer('UPDATE lib_utilisateurs SET mot_de_passe_hash = ? WHERE id = ?', [MotsDePasse::hacher($motDePasse), $utilisateurId]);
        }
        array_map($limiteur->retirer(...), $notes);
        $limiteur->effacer('mdp_ip', $cleIp);

        if ($confiance) {
            return $this->ouvrirSession($utilisateur, 'auth.connexion_appareil');
        }
        if ($this->compteSuspendu($utilisateurId)) {
            throw new ErreurHttp(423, 'La connexion à ce compte est suspendue pour le moment après plusieurs codes erronés. Réessayez plus tard ou prévenez l\'administrateur.');
        }

        // Une seule pré-session par personne : la plus récente.
        $base->executer('DELETE FROM lib_sessions WHERE utilisateur_id = ? AND type = ?', [$utilisateurId, Sessions::PRE]);
        $pre = $this->ctx->sessions()->ouvrir(Sessions::PRE, $utilisateurId, null, $this->requete);
        $this->envoyerCode($utilisateur, $pre['id']);

        return ['etape' => 'code', 'courriel_masque' => Securite::masquerCourriel((string) $utilisateur['courriel']), 'csrf' => $pre['csrf']];
    }

    public function code(): array
    {
        $utilisateur = $this->identite->utilisateur;
        $utilisateurId = (int) $utilisateur['id'];
        if ($this->compteSuspendu($utilisateurId)) {
            throw new ErreurHttp(423, 'La connexion à ce compte est suspendue pour le moment après plusieurs codes erronés. Réessayez plus tard ou prévenez l\'administrateur.');
        }
        $code = preg_replace('/\s+/', '', is_string($this->corps()['code'] ?? null) ? $this->corps()['code'] : '') ?? '';
        if (!preg_match('/^[0-9]{6}$/', $code)) {
            throw ErreurHttp::validation(['code' => 'Le code compte 6 chiffres.'], 'Le code compte 6 chiffres.');
        }
        $seSouvenir = ($this->corps()['se_souvenir'] ?? false) === true;

        $base = $this->ctx->base();
        $ligne = $base->ligne(
            "SELECT * FROM lib_codes WHERE type = 'gestion' AND session_id = ? AND utilise_le IS NULL AND expire_le > ? ORDER BY id DESC LIMIT 1",
            [$this->identite->sessionId(), Horloge::maintenant()]
        );
        $expire = 'Ce code n\'est plus valable. Demandez-en un nouveau.';
        if ($ligne === null || (int) $ligne['essais'] >= self::CODE_ESSAIS) {
            throw ErreurHttp::validation(['code' => $expire], $expire);
        }

        // L'essai est réservé avant la comparaison (UPDATE atomique) : jamais
        // plus de 5 comparaisons par code, même avec des requêtes simultanées.
        $reserve = $base->executer(
            'UPDATE lib_codes SET essais = essais + 1 WHERE id = ? AND utilise_le IS NULL AND essais < ?',
            [(int) $ligne['id'], self::CODE_ESSAIS]
        );
        if ($reserve !== 1) {
            throw ErreurHttp::validation(['code' => $expire], $expire);
        }

        if (!hash_equals((string) $ligne['code_hash'], $this->ctx->securite()->hachageCode($code, 'gestion|' . $utilisateurId))) {
            $limiteur = $this->ctx->limiteur();
            $this->ctx->journal()->noter(Journal::EQUIPE, $utilisateurId, 'auth.code_faux', 'utilisateur', $utilisateurId);
            // Totaux tous différents sous verrou : l'avertissement ne part qu'une fois.
            if ($limiteur->noterEtCompter('code_gestion_faux', (string) $utilisateurId, 86400) === self::CODES_FAUX_MAX) {
                $this->ctx->journal()->noter(Journal::SYSTEME, null, 'auth.blocage', 'utilisateur', $utilisateurId);
                $this->ctx->courriels()->envoyerApresReponse('avertissement_securite', (string) $utilisateur['courriel'], ['nom' => $utilisateur['nom']]);
            }
            $essais = (int) $base->valeur('SELECT essais FROM lib_codes WHERE id = ?', [(int) $ligne['id']]);
            $message = $essais >= self::CODE_ESSAIS ? $expire : 'Ce code n\'est pas le bon. Vérifiez le dernier courriel reçu.';
            throw ErreurHttp::validation(['code' => $message], $message);
        }

        $pris = $base->executer(
            'UPDATE lib_codes SET utilise_le = ? WHERE id = ? AND utilise_le IS NULL',
            [Horloge::maintenant(), (int) $ligne['id']]
        );
        if ($pris !== 1) {
            throw ErreurHttp::validation(['code' => $expire], $expire);
        }
        $this->ctx->sessions()->fermer($this->identite->sessionId(), Sessions::PRE);
        if ($seSouvenir) {
            $this->ctx->sessions()->retenirAppareil($utilisateurId, $this->requete);
        }

        return $this->ouvrirSession($utilisateur, 'auth.connexion');
    }

    public function renvoyerCode(): array
    {
        $sessionId = $this->identite->sessionId();
        $base = $this->ctx->base();
        // La ligne de la pré-session, verrouillée, met les demandes simultanées
        // en file : chacune voit le code créé par la précédente.
        $base->transaction(function () use ($base, $sessionId): void {
            if ($base->valeur('SELECT id FROM lib_sessions WHERE id = ? FOR UPDATE', [$sessionId]) === null) {
                throw new ErreurHttp(401, 'Votre connexion a expiré. Recommencez avec votre courriel et votre mot de passe.', 'pre');
            }
            $dernier = $base->valeur("SELECT MAX(cree_le) FROM lib_codes WHERE type = 'gestion' AND session_id = ?", [$sessionId]);
            if (is_string($dernier) && $dernier > Horloge::decale('-60 seconds')) {
                throw ErreurHttp::tropDeDemandes('Un code vient de vous être envoyé. Patientez une minute avant d\'en demander un autre.');
            }
            if ((int) $base->valeur("SELECT COUNT(*) FROM lib_codes WHERE type = 'gestion' AND session_id = ?", [$sessionId]) >= 5) {
                throw ErreurHttp::tropDeDemandes('Plusieurs codes ont déjà été envoyés. Recommencez la connexion avec votre mot de passe.');
            }
            $this->envoyerCode($this->identite->utilisateur, $sessionId);
        });

        return [];
    }

    public function moi(): array
    {
        return ['utilisateur' => Equipe::objet($this->identite->utilisateur), 'csrf' => $this->identite->csrf()];
    }

    public function deconnexion(): array
    {
        $this->ctx->sessions()->fermer($this->identite->sessionId(), Sessions::GESTION);
        $this->ctx->journal()->noter(Journal::EQUIPE, $this->utilisateurId(), 'auth.deconnexion', 'utilisateur', $this->utilisateurId());

        return [];
    }

    public function oubli(): array
    {
        $v = $this->validateur();
        $courriel = (string) $v->courriel('courriel');
        $v->verifier();
        // Réponse identique dans tous les cas, en-têtes et délai compris : la
        // recherche du compte et l'envoi se font après la réponse, que le
        // compte existe ou non. Au-delà des limites, rien ne part.
        $limiteur = $this->ctx->limiteur();
        $ip = $this->requete->ip();
        $this->ctx->apresReponse(function () use ($limiteur, $ip, $courriel): void {
            if (!$limiteur->permettre('oubli-ip', $ip, 10, 3600) || !$limiteur->permettre('oubli-adresse', $courriel, 3, 3600)) {
                return;
            }
            $utilisateur = $this->ctx->equipe()->parCourriel($courriel);
            if ($utilisateur !== null && (int) $utilisateur['actif'] === 1) {
                $this->ctx->equipe()->envoyerReinitialisation((int) $utilisateur['id']);
            }
        });

        return [];
    }

    public function jeton(): array
    {
        $ligne = $this->jetonOuEchec($this->corps()['jeton'] ?? null);

        return [
            'type' => $ligne['type'],
            'courriel_masque' => Securite::masquerCourriel((string) $ligne['courriel']),
            'nom' => $ligne['nom'],
        ];
    }

    public function nouveauMotDePasse(): array
    {
        $jeton = $this->corps()['jeton'] ?? null;
        $motDePasse = $this->corps()['mot_de_passe'] ?? null;
        $this->jetonOuEchec($jeton);
        if (!is_string($motDePasse)) {
            throw ErreurHttp::validation(['mot_de_passe' => 'Choisissez un mot de passe.']);
        }
        $this->ctx->equipe()->definirMotDePasse($jeton, $motDePasse);

        return [];
    }

    public function motDePasse(): array
    {
        $corps = $this->corps();
        $actuel = $corps['actuel'] ?? null;
        $nouveau = $corps['nouveau'] ?? null;
        $utilisateurId = (int) $this->utilisateurId();
        $limiteur = $this->ctx->limiteur();
        $note = $limiteur->essayer('mdp_compte', (string) $utilisateurId, 5, 900);
        if ($note === null) {
            throw new ErreurHttp(423, 'Trop d\'essais. Patientez 15 minutes avant de réessayer.');
        }
        if (!is_string($actuel) || !MotsDePasse::verifier($actuel, (string) $this->identite->utilisateur['mot_de_passe_hash'])) {
            throw ErreurHttp::validation(['actuel' => 'Votre mot de passe actuel est incorrect.']);
        }
        $limiteur->retirer($note);
        if (!is_string($nouveau)) {
            throw ErreurHttp::validation(['nouveau' => 'Choisissez un nouveau mot de passe.']);
        }
        $this->ctx->equipe()->changerMotDePasse($utilisateurId, $nouveau, $this->identite->sessionId());

        return [];
    }

    public function sessions(): array
    {
        $maintenant = Horloge::maintenant();
        $lignes = $this->ctx->base()->lignes(
            'SELECT id, appareil, cree_le, vu_le FROM lib_sessions
              WHERE utilisateur_id = ? AND type = ? AND expire_le > ? AND (expire_absolu_le IS NULL OR expire_absolu_le > ?)
              ORDER BY vu_le DESC',
            [$this->utilisateurId(), Sessions::GESTION, $maintenant, $maintenant]
        );

        return ['sessions' => array_map(fn (array $s) => [
            'id' => (int) $s['id'],
            'appareil' => $s['appareil'],
            'cree_le' => Horloge::iso($s['cree_le']),
            'vu_le' => Horloge::iso($s['vu_le']),
            'courante' => (int) $s['id'] === $this->identite->sessionId(),
        ], $lignes)];
    }

    public function fermerSessions(): array
    {
        $corps = $this->corps();
        $utilisateurId = (int) $this->utilisateurId();
        $courante = $this->identite->sessionId();
        if (($corps['toutes_sauf_courante'] ?? false) === true) {
            $this->ctx->sessions()->fermerUtilisateur($utilisateurId, $courante);
        } else {
            $id = $this->idCorps();
            $nombre = $this->ctx->base()->executer('DELETE FROM lib_sessions WHERE id = ? AND utilisateur_id = ? AND type = ?', [$id, $utilisateurId, Sessions::GESTION]);
            if ($nombre === 0) {
                throw ErreurHttp::introuvable('Cette session est introuvable ou déjà fermée.');
            }
            if ($id === $courante) {
                $this->ctx->sessions()->effacerCookie(Sessions::COOKIE_GESTION);
            }
        }
        $this->ctx->journal()->noter(Journal::EQUIPE, $utilisateurId, 'auth.sessions_fermees', 'utilisateur', $utilisateurId);
        $this->ctx->signaler('equipe');

        return [];
    }

    /** @return array<string, mixed> */
    private function ouvrirSession(array $utilisateur, string $action): array
    {
        $utilisateurId = (int) $utilisateur['id'];
        $session = $this->ctx->sessions()->ouvrir(Sessions::GESTION, $utilisateurId, null, $this->requete);
        $this->ctx->base()->executer('UPDATE lib_utilisateurs SET derniere_connexion_le = ? WHERE id = ?', [Horloge::maintenant(), $utilisateurId]);
        $this->ctx->journal()->noter(Journal::EQUIPE, $utilisateurId, $action, 'utilisateur', $utilisateurId);
        $this->ctx->signaler('equipe');

        return ['utilisateur' => Equipe::objet($this->ctx->equipe()->charger($utilisateurId)), 'csrf' => $session['csrf']];
    }

    private function envoyerCode(array $utilisateur, int $sessionId): void
    {
        $base = $this->ctx->base();
        $maintenant = Horloge::maintenant();
        $base->executer("UPDATE lib_codes SET expire_le = ? WHERE type = 'gestion' AND session_id = ? AND utilise_le IS NULL AND expire_le > ?", [$maintenant, $sessionId, $maintenant]);
        $code = Securite::code();
        $base->inserer('lib_codes', [
            'type' => 'gestion',
            'cible' => (string) $utilisateur['id'],
            'session_id' => $sessionId,
            'code_hash' => $this->ctx->securite()->hachageCode($code, 'gestion|' . $utilisateur['id']),
            'cree_le' => $maintenant,
            'expire_le' => Horloge::decale(self::CODE_DUREE),
        ]);
        $this->ctx->courriels()->envoyerApresReponse('code_gestion', (string) $utilisateur['courriel'], ['code' => $code, 'nom' => $utilisateur['nom']]);
    }

    private function compteSuspendu(int $utilisateurId): bool
    {
        return $this->ctx->limiteur()->compter('code_gestion_faux', (string) $utilisateurId, 86400) >= self::CODES_FAUX_MAX;
    }

    /** Jeton d'invitation ou de réinitialisation valide, sinon 404 (échecs limités par IP). */
    private function jetonOuEchec(mixed $jeton): array
    {
        // Un lien valide passe toujours (jeton de 32 octets, impossible à
        // deviner) ; au-delà de 30 liens faux par heure depuis une IP, les
        // liens faux suivants reçoivent 429 au lieu de 404.
        $ligne = $this->ctx->equipe()->jetonValide($jeton);
        if ($ligne === null) {
            $limiteur = $this->ctx->limiteur();
            $ip = $this->requete->ip();
            if ($limiteur->compter('jeton_echec', $ip, 3600) >= 30) {
                throw ErreurHttp::tropDeDemandes();
            }
            $limiteur->noter('jeton_echec', $ip);
            throw ErreurHttp::introuvable('Ce lien n\'est plus valable. Il a peut-être déjà servi ou expiré : demandez-en un nouveau.');
        }

        return $ligne;
    }
}
