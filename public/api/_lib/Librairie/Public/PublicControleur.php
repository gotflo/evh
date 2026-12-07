<?php
declare(strict_types=1);

namespace Evh\Librairie\Public;

use Evh\Librairie\Commandes\Creation;
use Evh\Librairie\Messages\Messages;
use Evh\Librairie\Socle\Controleur;
use Evh\Librairie\Socle\ErreurHttp;
use Evh\Librairie\Socle\Horloge;
use Evh\Librairie\Socle\Liens;
use Evh\Librairie\Socle\Reponse;
use Evh\Librairie\Socle\Sessions;
use Evh\Librairie\Socle\Validateur;

/**
 * Routes publiques (API 3) : catalogue, fiche, panier, commande, suivi par
 * jeton avec messages et annulation, listes d'attente, pouls, plan du site.
 */
final class PublicControleur extends Controleur
{
    /** Commandes par heure : par adresse IP (tout le Wi-Fi de l'église) et par courriel. */
    private const COMMANDES_PAR_IP = 30;
    private const COMMANDES_PAR_COURRIEL = 5;
    /** Échecs de suivi (référence ou jeton faux) par IP et par heure. */
    private const ECHECS_SUIVI = 30;

    public static function routes(): array
    {
        return [
            'GET pouls' => [self::class, 'pouls'],
            'GET catalogue' => [self::class, 'catalogue'],
            'GET livre' => [self::class, 'livre'],
            'GET sitemap' => [self::class, 'planDuSite'],
            'POST panier' => [self::class, 'panier'],
            'POST commande' => [self::class, 'commande'],
            'POST suivi' => [self::class, 'suivi'],
            'POST suivi/annuler' => [self::class, 'suiviAnnuler'],
            'POST suivi/message' => [self::class, 'suiviMessage'],
            'POST alerte' => [self::class, 'alerte'],
            'POST alerte/confirmer' => [self::class, 'alerteConfirmer'],
            'POST alerte/retirer' => [self::class, 'alerteRetirer'],
        ];
    }

    /** Pouls public : lecture du fichier seulement, aucune requête SQL. */
    public function pouls(): Reponse
    {
        $pouls = $this->ctx->pouls();
        $etag = $pouls->etiquette(['catalogue', 'stock', 'reglages']);
        $entetes = ['ETag' => $etag, 'Cache-Control' => 'no-cache'];
        if ($this->requete->siAucuneCorrespondance() === $etag) {
            return Reponse::vide(304, $entetes);
        }
        $valeurs = $pouls->lire();

        return Reponse::json([
            'catalogue' => $valeurs['catalogue'],
            'stock' => $valeurs['stock'],
            'reglages' => $valeurs['reglages'],
            'jour' => Horloge::aujourdhui(),
        ], 200, $entetes);
    }

    public function catalogue(): Reponse
    {
        $etag = $this->ctx->catalogue()->etiquette('catalogue');
        $entetes = ['ETag' => $etag, 'Cache-Control' => 'no-cache'];
        if ($this->requete->siAucuneCorrespondance() === $etag) {
            return Reponse::vide(304, $entetes);
        }

        return Reponse::json($this->ctx->catalogue()->vitrine(), 200, $entetes);
    }

    public function livre(): Reponse
    {
        $slug = $this->requete->parametre('slug') ?? '';
        if (!preg_match('/^[a-z0-9-]{1,190}$/', $slug)) {
            throw ErreurHttp::introuvable("Ce livre n'existe pas ou n'est plus proposé.");
        }
        $etag = $this->ctx->catalogue()->etiquette('livre|' . $slug);
        $entetes = ['ETag' => $etag, 'Cache-Control' => 'no-cache'];
        if ($this->requete->siAucuneCorrespondance() === $etag) {
            return Reponse::vide(304, $entetes);
        }
        $livre = $this->ctx->catalogue()->livrePublie($slug) ?? throw ErreurHttp::introuvable("Ce livre n'existe pas ou n'est plus proposé.");

        return Reponse::json(['livre' => $this->ctx->catalogue()->fiche($livre)], 200, $entetes);
    }

    /** Plan du site des fiches (adresses LIBRAIRIE_URL/librairie/<slug>). */
    public function planDuSite(): Reponse
    {
        $liens = $this->ctx->liens();
        $xml = '<?xml version="1.0" encoding="UTF-8"?>' . "\n" . '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' . "\n";
        foreach ($this->ctx->catalogue()->pourPlanDuSite() as $livre) {
            $xml .= '  <url><loc>' . htmlspecialchars($liens->livre((string) $livre['slug']), ENT_XML1 | ENT_QUOTES, 'UTF-8') . '</loc>'
                . '<lastmod>' . substr((string) $livre['modifie_le'], 0, 10) . '</lastmod></url>' . "\n";
        }
        $xml .= '</urlset>' . "\n";

        return Reponse::brut($xml, 'application/xml; charset=utf-8', ['Cache-Control' => 'public, max-age=3600']);
    }

    public function panier(): array
    {
        $v = $this->validateur();
        $lignes = Creation::lignesDemandees($v);
        $v->verifier();

        return $this->ctx->creation()->panier($lignes);
    }

    public function commande(): Reponse
    {
        $corps = $this->corps();
        // Champ piège invisible : seuls les robots le remplissent. Réponse factice, rien n'est créé.
        if (isset($corps['site_web']) && $corps['site_web'] !== '') {
            $this->ctx->logger()->info('Librairie : commande ignorée, champ piège rempli');
            return Reponse::json(['reference' => null, 'suivi' => null, 'commande' => null], 201);
        }

        $creation = $this->ctx->creation();
        $donnees = $creation->validerCorps($corps);
        $ip = $this->requete->ip();
        $limiteur = $this->ctx->limiteur();
        // Noter d'abord, compter ensuite : une rafale ne dépasse jamais les limites.
        $noteIp = $limiteur->essayer('commande_ip', $ip, self::COMMANDES_PAR_IP, 3600);
        $noteCourriel = $noteIp === null ? null : $limiteur->essayer('commande_courriel', (string) $donnees['courriel'], self::COMMANDES_PAR_COURRIEL, 3600);
        if ($noteCourriel === null) {
            $limiteur->retirer($noteIp);
            throw ErreurHttp::tropDeDemandes('Beaucoup de commandes ont été passées en peu de temps. Patientez une heure, ou appelez-nous pour réserver.');
        }

        try {
            $resultat = $creation->creer($donnees, $corps);
        } catch (\Throwable $e) {
            // Commande refusée (stock, validation, conflit) : elle ne compte pas.
            $limiteur->retirer($noteIp);
            $limiteur->retirer($noteCourriel);
            throw $e;
        }
        if ($resultat['rejeu']) {
            $limiteur->retirer($noteIp);
            $limiteur->retirer($noteCourriel);
        }
        $commande = $this->ctx->commandes()->charger($resultat['id']);

        return Reponse::json([
            'reference' => $resultat['reference'],
            'suivi' => Liens::suiviRelatif($resultat['reference'], $resultat['jeton']),
            'commande' => $this->ctx->commandes()->pourClient($commande),
        ], $resultat['rejeu'] ? 200 : 201);
    }

    public function suivi(): array
    {
        $commande = $this->commandeDuJeton();
        $version = $this->corps()['version'] ?? null;
        if (is_int($version) && $version === (int) $commande['version']) {
            return ['inchange' => true];
        }

        return ['commande' => $this->ctx->commandes()->pourClient($commande)];
    }

    public function suiviAnnuler(): array
    {
        $commande = $this->commandeDuJeton();
        $commande = $this->ctx->annulation()->annuler((int) $commande['id'], ['acteur' => 'client', 'motif' => 'Annulée par le client']);

        return ['commande' => $this->ctx->commandes()->pourClient($commande)];
    }

    public function suiviMessage(): Reponse
    {
        $commande = $this->commandeDuJeton();
        $v = $this->validateur();
        $texte = $v->texte('texte', 1, Messages::MAX, true, true, 'texte', 'votre message');
        $v->verifier();
        $this->ctx->messages()->ajouterClient((int) $commande['id'], (string) $texte);
        $commande = $this->ctx->commandes()->charger((int) $commande['id']);

        return Reponse::json(['commande' => $this->ctx->commandes()->pourClient($commande)], 201);
    }

    /**
     * « Prévenez-moi » (API 8, 2026-12-05) : même réponse que l'adresse soit
     * nouvelle, déjà inscrite ou déjà confirmée. confirmation false seulement
     * pour une personne connectée à « Mes commandes » avec cette adresse.
     */
    public function alerte(): array
    {
        $corps = $this->corps();
        if (isset($corps['site_web']) && $corps['site_web'] !== '') {
            return ['confirmation' => true];
        }
        $this->ctx->limiteur()->exiger('alerte', $this->requete->ip(), 20, 3600);
        $v = new Validateur($corps);
        $livreId = $v->entier('livre_id', 1, 2147483647);
        $courriel = $v->courriel('courriel');
        $prenom = $v->nom('prenom', false);
        $v->verifier();
        $active = $this->ctx->alertes()->demander((int) $livreId, (string) $courriel, $prenom, $this->clientConnecte());

        return ['confirmation' => !$active];
    }

    public function alerteConfirmer(): array
    {
        $livre = $this->ctx->alertes()->confirmer($this->corps()['jeton'] ?? null);
        if ($livre === null) {
            $this->refuserLien('alerte_echec', 'Ce lien de confirmation n\'est plus valable. Il a peut-être déjà servi ou expiré : refaites la demande depuis la page du livre.');
        }

        return ['livre' => $livre];
    }

    public function alerteRetirer(): array
    {
        $livre = $this->ctx->alertes()->retirerParJeton($this->corps()['jeton'] ?? null);
        if ($livre === null) {
            $this->refuserLien('alerte_echec', 'Ce lien de désinscription n\'est plus valable. Votre demande a peut-être déjà été retirée.');
        }

        return ['livre' => $livre];
    }

    /** Commande désignée par {reference, jeton} ; même 404 si l'un ou l'autre est faux. */
    private function commandeDuJeton(): array
    {
        $corps = $this->corps();
        $reference = is_string($corps['reference'] ?? null) ? strtoupper(trim($corps['reference'])) : null;
        $commande = $this->ctx->commandes()->parJeton($reference, $corps['jeton'] ?? null);
        if ($commande === null) {
            $this->refuserLien('suivi_echec', 'Nous ne trouvons pas cette commande. Vérifiez le lien reçu par courriel, ou retrouvez vos commandes dans « Mes commandes ».');
        }

        return $commande;
    }

    /**
     * Lien faux ou périmé (C-002). Un lien valide passe toujours : son jeton
     * de 32 octets ne se devine pas, et tout le Wi-Fi de l'église sort par une
     * seule IP. Au-delà de 30 liens faux en une heure depuis une IP, les liens
     * faux suivants reçoivent 429 au lieu de 404.
     */
    private function refuserLien(string $type, string $message): never
    {
        $limiteur = $this->ctx->limiteur();
        $ip = $this->requete->ip();
        if ($limiteur->compter($type, $ip, 3600) >= self::ECHECS_SUIVI) {
            throw ErreurHttp::tropDeDemandes();
        }
        $limiteur->noter($type, $ip);
        throw ErreurHttp::introuvable($message);
    }

    /** Fiche de la personne connectée à « Mes commandes » sur ce navigateur, ou null. */
    private function clientConnecte(): ?array
    {
        $session = $this->ctx->sessions()->lire(Sessions::CLIENT, $this->requete, false);
        $client = $session === null ? null : $this->ctx->clients()->charger((int) $session['client_id']);

        return $client === null || $client['anonymise_le'] !== null ? null : $client;
    }
}
