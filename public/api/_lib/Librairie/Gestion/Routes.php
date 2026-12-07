<?php
declare(strict_types=1);

namespace Evh\Librairie\Gestion;

use Evh\Librairie\Socle\Contexte;
use Evh\Librairie\Socle\ErreurHttp;
use Evh\Librairie\Socle\Identite;
use Evh\Librairie\Socle\Permissions;
use Evh\Librairie\Socle\Requete;
use Evh\Librairie\Socle\Sessions;

/**
 * Table des routes de la gestion (API 6) et contrôle d'accès.
 *
 * Ajouter une route = une ligne ici + une méthode de contrôleur :
 *   'METHODE route' => [Controleur::class, 'methode', accès, options]
 * accès : 'aucune' (authentification), 'pre' (pré-session entre le mot de
 * passe et le code), 'session' (connecté), une permission de PLAN 4.3, ou une
 * liste de permissions dont une seule suffit. Tout POST d'une route avec
 * session ou pré-session exige l'en-tête X-CSRF-Token. Options : 'multipart' => true pour un
 * téléversement, 'taille' => octets, 'toucher' => false pour ne pas prolonger
 * la session (pouls).
 */
final class Routes
{
    public const AUCUNE = 'aucune';
    public const PRE = 'pre';
    public const SESSION = 'session';

    /** @return array<string, array{0: class-string, 1: string, 2?: string|list<string>, 3?: array<string, mixed>}> */
    public static function table(): array
    {
        return [
            // 6.1 Authentification et compte
            'POST auth/connexion' => [AuthControleur::class, 'connexion', self::AUCUNE],
            'POST auth/code' => [AuthControleur::class, 'code', self::PRE],
            'POST auth/code/renvoyer' => [AuthControleur::class, 'renvoyerCode', self::PRE],
            'GET auth/moi' => [AuthControleur::class, 'moi', self::SESSION],
            'POST auth/deconnexion' => [AuthControleur::class, 'deconnexion', self::SESSION],
            'POST auth/oubli' => [AuthControleur::class, 'oubli', self::AUCUNE],
            'POST auth/jeton' => [AuthControleur::class, 'jeton', self::AUCUNE],
            'POST auth/nouveau-mot-de-passe' => [AuthControleur::class, 'nouveauMotDePasse', self::AUCUNE],
            'POST auth/mot-de-passe' => [AuthControleur::class, 'motDePasse', self::SESSION],
            'GET auth/sessions' => [AuthControleur::class, 'sessions', self::SESSION],
            'POST auth/sessions/fermer' => [AuthControleur::class, 'fermerSessions', self::SESSION],

            // 6.2 Pouls (sans prolonger la session : un onglet oublié ne la garde pas vivante)
            'GET pouls' => [PoulsControleur::class, 'pouls', self::SESSION, ['toucher' => false]],

            // 6.9 Réglages utiles à la caisse et à la saisie téléphone
            'GET reglages/publics' => [ReglagesControleur::class, 'publics', self::SESSION],

            // Routes de la gestion (une ligne par route, permission de PLAN 4.3)
            'GET tableau' => [TableauControleur::class, 'tableau', 'tableau.voir'],

            'GET livres' => [LivresControleur::class, 'liste', 'catalogue.voir'],
            'GET livres/detail' => [LivresControleur::class, 'detail', 'catalogue.voir'],
            'POST livres/enregistrer' => [LivresControleur::class, 'enregistrer', 'catalogue.gerer'],
            'POST livres/couverture' => [LivresControleur::class, 'couverture', 'catalogue.gerer', ['multipart' => true, 'taille' => 9 * 1024 * 1024]],
            'POST livres/couverture/retirer' => [LivresControleur::class, 'retirerCouverture', 'catalogue.gerer'],
            'POST livres/statut' => [LivresControleur::class, 'statut', 'catalogue.gerer'],
            'POST livres/vedette' => [LivresControleur::class, 'vedette', 'catalogue.gerer'],
            'POST livres/dupliquer' => [LivresControleur::class, 'dupliquer', 'catalogue.gerer'],
            'POST livres/import/apercu' => [LivresControleur::class, 'importApercu', 'catalogue.gerer', ['multipart' => true, 'taille' => 1200 * 1024]],
            'POST livres/import/valider' => [LivresControleur::class, 'importValider', 'catalogue.gerer'],
            'GET referentiels' => [ReferentielsControleur::class, 'tout', 'catalogue.voir'],
            'POST auteurs/enregistrer' => [ReferentielsControleur::class, 'enregistrerAuteur', 'catalogue.gerer'],
            'POST auteurs/supprimer' => [ReferentielsControleur::class, 'supprimerAuteur', 'catalogue.gerer'],
            'POST categories/enregistrer' => [ReferentielsControleur::class, 'enregistrerCategorie', 'catalogue.gerer'],
            'POST categories/supprimer' => [ReferentielsControleur::class, 'supprimerCategorie', 'catalogue.gerer'],
            'POST fournisseurs/enregistrer' => [ReferentielsControleur::class, 'enregistrerFournisseur', 'stock.gerer'],
            'POST fournisseurs/supprimer' => [ReferentielsControleur::class, 'supprimerFournisseur', 'stock.gerer'],

            'GET stock' => [StockControleur::class, 'etat', 'catalogue.voir'],
            'GET stock/mouvements' => [StockControleur::class, 'mouvements', 'catalogue.voir'],
            'POST stock/ajuster' => [StockControleur::class, 'ajuster', 'stock.gerer'],
            'POST stock/inventaire' => [StockControleur::class, 'inventaire', 'stock.gerer'],
            'POST stock/recalculer' => [StockControleur::class, 'recalculer', 'stock.gerer'],
            'GET receptions' => [StockControleur::class, 'receptions', 'catalogue.voir'],
            'GET receptions/detail' => [StockControleur::class, 'detailReception', 'catalogue.voir'],
            'POST receptions/enregistrer' => [StockControleur::class, 'enregistrerReception', 'stock.gerer'],

            'GET commandes' => [CommandesControleur::class, 'liste', 'commandes.voir'],
            'GET commandes/detail' => [CommandesControleur::class, 'detail', 'commandes.voir'],
            'GET commandes/impression' => [CommandesControleur::class, 'impression', 'commandes.voir'],
            'POST commandes/creer' => [CommandesControleur::class, 'creer', 'commandes.gerer'],
            'POST commandes/preparer' => [CommandesControleur::class, 'preparer', 'commandes.gerer'],
            'POST commandes/preparer-groupe' => [CommandesControleur::class, 'preparerGroupe', 'commandes.gerer'],
            'POST commandes/remettre' => [CommandesControleur::class, 'remettre', 'commandes.gerer'],
            'POST commandes/annuler' => [CommandesControleur::class, 'annuler', 'commandes.gerer'],
            'POST commandes/note' => [CommandesControleur::class, 'note', 'commandes.gerer'],
            'POST commandes/message' => [CommandesControleur::class, 'message', 'commandes.gerer'],
            'POST commandes/courriel' => [CommandesControleur::class, 'courriel', 'commandes.gerer'],
            'POST commandes/retour' => [CommandesControleur::class, 'retour', 'commandes.gerer'],
            'POST commandes/paiement' => [CommandesControleur::class, 'paiement', 'paiements.enregistrer'],
            'POST commandes/paiement/annuler' => [CommandesControleur::class, 'annulerPaiement', 'paiements.rembourser'],

            'GET caisse' => [CaisseControleur::class, 'ecran', 'caisse.utiliser'],
            'POST caisse/ouvrir' => [CaisseControleur::class, 'ouvrir', 'caisse.utiliser'],
            'POST caisse/vente' => [CaisseControleur::class, 'vente', 'caisse.utiliser'],
            'POST caisse/retrait' => [CaisseControleur::class, 'retrait', 'caisse.utiliser'],
            'POST caisse/fermer' => [CaisseControleur::class, 'fermer', 'caisse.utiliser'],
            'GET caisse/sessions' => [CaisseControleur::class, 'sessions', ['caisse.utiliser', 'compta.voir']],

            'GET clients' => [ClientsControleur::class, 'liste', 'clients.voir'],
            'GET clients/detail' => [ClientsControleur::class, 'detail', 'clients.voir'],
            'POST clients/note' => [ClientsControleur::class, 'note', 'clients.gerer'],
            'POST clients/anonymiser' => [ClientsControleur::class, 'anonymiser', 'clients.anonymiser'],
            'GET messages' => [ClientsControleur::class, 'messages', 'commandes.voir'],
            'GET alertes' => [ClientsControleur::class, 'alertes', 'alertes.gerer'],
            'POST alertes/notifier' => [ClientsControleur::class, 'notifier', 'alertes.gerer'],

            'GET compta/resume' => [ComptaControleur::class, 'resume', 'compta.voir'],
            'GET compta/paiements' => [ComptaControleur::class, 'paiements', 'compta.voir'],
            'GET compta/depenses' => [ComptaControleur::class, 'depenses', 'compta.voir'],
            'POST compta/depenses/enregistrer' => [ComptaControleur::class, 'enregistrerDepense', 'compta.gerer', ['multipart' => true, 'taille' => 9 * 1024 * 1024]],
            'POST compta/depenses/annuler' => [ComptaControleur::class, 'annulerDepense', 'compta.gerer'],
            'GET compta/piece' => [ComptaControleur::class, 'piece', 'compta.voir'],
            'GET export' => [ComptaControleur::class, 'export', ['exports', 'clients.gerer']],

            'GET reglages' => [ReglagesControleur::class, 'tous', 'reglages.gerer'],
            'POST reglages/enregistrer' => [ReglagesControleur::class, 'enregistrer', 'reglages.gerer'],
            'GET equipe' => [EquipeControleur::class, 'liste', 'equipe.gerer'],
            'POST equipe/inviter' => [EquipeControleur::class, 'inviter', 'equipe.gerer'],
            'POST equipe/modifier' => [EquipeControleur::class, 'modifier', 'equipe.gerer'],
            'POST equipe/renvoyer' => [EquipeControleur::class, 'renvoyer', 'equipe.gerer'],
            'POST equipe/sessions/fermer' => [EquipeControleur::class, 'fermerSessions', 'equipe.gerer'],
            'GET journal' => [EquipeControleur::class, 'journal', 'journal.voir'],
        ];
    }

    /**
     * Contrôle d'accès d'une route de la gestion. Le rôle et le statut actif
     * sont relus en base à chaque requête.
     *
     * @param string|list<string> $niveau
     * @param array<string, mixed> $options
     */
    public static function acces(Contexte $ctx, Requete $requete, string|array $niveau, bool $post, array $options): ?Identite
    {
        if ($niveau === self::AUCUNE) {
            return null;
        }

        if ($niveau === self::PRE) {
            $session = $ctx->sessions()->lire(Sessions::PRE, $requete, false);
            $utilisateur = $session === null ? null : $ctx->equipe()->charger((int) $session['utilisateur_id']);
            if ($session === null || $utilisateur === null || (int) $utilisateur['actif'] !== 1) {
                throw new ErreurHttp(401, 'Votre connexion a expiré. Recommencez avec votre courriel et votre mot de passe.', 'pre');
            }
            // Jeton CSRF de la pré-session, renvoyé par auth/connexion avec l'étape « code ».
            if ($post && !hash_equals((string) $session['csrf'], $requete->entete('X-CSRF-Token'))) {
                throw new ErreurHttp(403, 'Votre connexion a changé. Rechargez la page, puis recommencez avec votre courriel et votre mot de passe.', 'csrf');
            }
            return new Identite(Sessions::PRE, $session, $utilisateur);
        }

        $session = $ctx->sessions()->lire(Sessions::GESTION, $requete, (bool) ($options['toucher'] ?? true));
        $utilisateur = $session === null ? null : $ctx->equipe()->charger((int) $session['utilisateur_id']);
        if ($session === null || $utilisateur === null || (int) $utilisateur['actif'] !== 1) {
            throw ErreurHttp::nonConnecte();
        }
        if ($post && !hash_equals((string) $session['csrf'], $requete->entete('X-CSRF-Token'))) {
            throw new ErreurHttp(403, 'Votre session a changé. Rechargez la page, puis réessayez.', 'csrf');
        }

        $identite = new Identite(Sessions::GESTION, $session, $utilisateur);
        if ($niveau === self::SESSION) {
            return $identite;
        }
        foreach ((array) $niveau as $permission) {
            if (!Permissions::existe($permission)) {
                throw new \LogicException('Permission inconnue dans la table des routes : ' . $permission);
            }
            if ($identite->peut($permission)) {
                return $identite;
            }
        }

        throw ErreurHttp::interdit();
    }
}
