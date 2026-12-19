<?php
declare(strict_types=1);

namespace Evh\Librairie\Commandes;

use Evh\Librairie\Catalogue\Catalogue;
use Evh\Librairie\Socle\Contexte;
use Evh\Librairie\Socle\ErreurHttp;
use Evh\Librairie\Socle\Horloge;
use Evh\Librairie\Socle\Idempotence;
use Evh\Librairie\Socle\Journal;
use Evh\Librairie\Socle\Validateur;

/**
 * Panier et création de commande (PLAN 5.3), pour le public (canal en_ligne)
 * et pour l'équipe (canal telephone, réutilisé par la gestion).
 *
 * Le navigateur n'envoie que des identifiants et des quantités : les prix
 * sont toujours recalculés ici. Les livres sont verrouillés par id croissant ;
 * chaque ligne réserve min(quantité, disponible), le reste passe en attente
 * si le livre accepte les précommandes, sinon la commande est refusée (409).
 */
final class Creation
{
    public const MAX_LIGNES = 20;

    public function __construct(private readonly Contexte $ctx)
    {
    }

    /**
     * Lignes demandées [{livre_id, quantite}], validées strictement.
     *
     * @return list<array{livre_id: int, quantite: int}>
     */
    public static function lignesDemandees(Validateur $v, int $quantiteMax = 999): array
    {
        $brutes = $v->liste('lignes', 1, self::MAX_LIGNES, 'lignes', 'Votre panier doit contenir entre 1 et ' . self::MAX_LIGNES . ' livres différents.') ?? [];
        $lignes = [];
        foreach ($brutes as $brute) {
            $livreId = is_array($brute) ? ($brute['livre_id'] ?? null) : null;
            $quantite = is_array($brute) ? ($brute['quantite'] ?? null) : null;
            if (!is_int($livreId) || $livreId < 1 || !is_int($quantite) || $quantite < 1 || $quantite > $quantiteMax) {
                $v->erreur('lignes', 'Une ligne du panier est mal formée. Rechargez la page, puis réessayez.');
                return [];
            }
            if (isset($lignes[$livreId])) {
                $v->erreur('lignes', 'Un même livre apparaît deux fois dans le panier.');
                return [];
            }
            $lignes[$livreId] = ['livre_id' => $livreId, 'quantite' => $quantite];
        }

        return array_values($lignes);
    }

    /**
     * Valide le corps d'une commande (API 3, « Corps de commande »).
     *
     * @param array<string, mixed> $corps
     * @return array<string, mixed> données propres
     */
    public function validerCorps(array $corps, bool $courrielRequis = true, bool $telephoneRequis = true): array
    {
        $v = new Validateur($corps);
        $reglages = $this->ctx->reglages();
        $donnees = [
            'cle_idempotence' => $v->uuid('cle_idempotence'),
            'prenom' => $v->nom('client.prenom', true, 'prenom', 'votre prénom'),
            'nom' => $v->nom('client.nom', true, 'nom', 'votre nom'),
            'courriel' => $v->courriel('client.courriel', $courrielRequis, 'courriel'),
            'telephone' => $v->telephone('client.telephone', $telephoneRequis, 'telephone'),
            'lignes' => self::lignesDemandees($v),
            'retrait' => $v->choix('retrait', array_column($reglages->modesRetraitActifs(), 'cle'), true, 'retrait', 'Choisissez où récupérer vos livres.'),
            'paiement_prevu' => $v->choix('paiement_prevu', $reglages->paiementsPrevusActifs(), true, 'paiement_prevu', 'Choisissez comment vous paierez.'),
            'note' => $v->texte('note', 1, 500, false, true),
        ];
        $v->verifier();

        return $donnees;
    }

    /**
     * Évalue des lignes demandées contre l'état des livres.
     *
     * @param list<array{livre_id: int, quantite: int}> $demandes
     * @param array<int, array<string, mixed>> $livres livres indexés par id
     * @return list<array<string, mixed>>
     */
    public function evaluer(array $demandes, array $livres): array
    {
        $catalogue = $this->ctx->catalogue();
        $resultat = [];
        foreach ($demandes as $demande) {
            $livre = $livres[$demande['livre_id']] ?? null;
            $ligne = [
                'livre_id' => $demande['livre_id'],
                'quantite' => $demande['quantite'],
                'quantite_ok' => 0,
                'reservee' => 0,
                'en_attente' => 0,
                'prix_unitaire_cents' => null,
                'livre' => $livre,
                'probleme' => null,
                'avertissement' => null,
                'disponible' => 0,
            ];
            if ($livre === null || $livre['statut'] !== 'publie') {
                $ligne['livre'] = null;
                $ligne['probleme'] = 'introuvable';
                $ligne['avertissement'] = "Ce livre n'est plus proposé à la librairie.";
                $resultat[] = $ligne;
                continue;
            }

            $ligne['prix_unitaire_cents'] = Catalogue::prix($livre);
            $disponibilite = Catalogue::disponibilite($livre);
            $dispo = max(0, Catalogue::disponible($livre));
            $suivi = (int) $livre['suivi_stock'] === 1;
            $ligne['disponible'] = $suivi ? $dispo : $demande['quantite'];

            if (!Catalogue::commandable($livre, $disponibilite)) {
                $ligne['probleme'] = 'indisponible';
                $ligne['disponible'] = 0;
                $ligne['avertissement'] = $disponibilite === Catalogue::A_PARAITRE
                    ? "Ce livre n'est pas encore ouvert aux réservations."
                    : 'Ce livre est épuisé pour le moment.';
                $resultat[] = $ligne;
                continue;
            }

            $quantite = $demande['quantite'];
            $limite = $catalogue->limite($livre);
            if ($quantite > $limite) {
                $quantite = $limite;
                $ligne['probleme'] = 'limite';
                $ligne['avertissement'] = $limite === 1 ? 'Un seul exemplaire par commande pour ce livre.' : "Au plus {$limite} exemplaires par commande pour ce livre.";
            }

            if (!$suivi) {
                $ligne['quantite_ok'] = $quantite;
                $ligne['reservee'] = $quantite;
            } else {
                $reservee = min($quantite, $dispo);
                $reste = $quantite - $reservee;
                if ($reste > 0 && (int) $livre['precommande_ouverte'] !== 1) {
                    $quantite = $reservee;
                    $reste = 0;
                    $ligne['probleme'] = 'stock';
                    $ligne['avertissement'] = $dispo === 1 ? 'Il ne reste qu\'un exemplaire de ce livre.' : "Il ne reste que {$dispo} exemplaires de ce livre.";
                }
                $ligne['quantite_ok'] = $quantite;
                $ligne['reservee'] = $reservee;
                $ligne['en_attente'] = $reste;
            }
            $resultat[] = $ligne;
        }

        return $resultat;
    }

    /**
     * Réponse de la route « panier » (API 3), sans rien réserver.
     *
     * @param list<array{livre_id: int, quantite: int}> $demandes
     * @return array<string, mixed>
     */
    public function panier(array $demandes): array
    {
        $catalogue = $this->ctx->catalogue();
        $livres = $catalogue->livresParIds(array_column($demandes, 'livre_id'));
        $lignes = [];
        $sousTotal = 0;
        $avecReserve = false;
        $avecAttente = false;
        $sansPrix = false;
        foreach ($this->evaluer($demandes, $livres) as $ligne) {
            $prix = $ligne['prix_unitaire_cents'];
            $total = $prix === null ? null : $ligne['quantite_ok'] * $prix;
            $sousTotal += $total ?? 0;
            $sansPrix = $sansPrix || ($prix === null && $ligne['quantite_ok'] > 0);
            $avecReserve = $avecReserve || $ligne['reservee'] > 0;
            $avecAttente = $avecAttente || $ligne['en_attente'] > 0;
            $lignes[] = [
                'livre_id' => $ligne['livre_id'],
                'quantite' => $ligne['quantite'],
                'quantite_ok' => $ligne['quantite_ok'],
                'reservee' => $ligne['reservee'],
                'en_attente' => $ligne['en_attente'],
                'prix_unitaire_cents' => $ligne['prix_unitaire_cents'],
                'total_cents' => $total,
                'livre' => $ligne['livre'] === null ? null : $catalogue->carte($ligne['livre']),
                'avertissement' => $ligne['avertissement'],
            ];
        }
        return [
            'lignes' => $lignes,
            'sous_total_cents' => $sousTotal,
            'taxes' => [],
            'total_cents' => $sousTotal,
            'prix_a_confirmer' => $sansPrix,
            'boutique_ouverte' => $this->ctx->reglages()->boutiqueOuverte(),
            'mixte' => $avecReserve && $avecAttente,
        ];
    }

    /**
     * Crée une commande (idempotente).
     *
     * @param array<string, mixed> $donnees résultat de validerCorps()
     * @param array<string, mixed> $corps corps brut (empreinte d'idempotence)
     * @param array{canal?: string, route?: string, utilisateur_id?: ?int, notifier?: bool, note_interne?: ?string, ignorer_fermeture?: bool} $options
     * @return array{id: int, reference: string, jeton: string, rejeu: bool}
     */
    public function creer(array $donnees, array $corps, array $options = []): array
    {
        $canal = $options['canal'] ?? 'en_ligne';
        $utilisateurId = $options['utilisateur_id'] ?? null;
        $notifier = $options['notifier'] ?? true;
        $reglages = $this->ctx->reglages();

        $route = $options['route'] ?? 'public/commande';
        $fermee = !($options['ignorer_fermeture'] ?? false) && !$reglages->boutiqueOuverte();
        // Une commande déjà passée avec cette clé reste consultable, même boutique fermée.
        if ($fermee && $this->ctx->idempotence()->chercher((string) $donnees['cle_idempotence'], $route, Idempotence::empreinte($corps), $utilisateurId) === null) {
            throw ErreurHttp::conflit(
                $reglages->valeur('message') ?: 'La librairie ne prend pas de réservations pour le moment. Le catalogue reste consultable.',
                'fermee'
            );
        }

        $resultat = $this->ctx->idempotence()->executer(
            $donnees['cle_idempotence'],
            $route,
            $corps,
            $utilisateurId,
            'commande',
            fn (): int => $this->enregistrer($donnees, $canal, $utilisateurId, $notifier, $options['note_interne'] ?? null)
        );

        $commande = $this->ctx->commandes()->charger($resultat['entite_id']) ?? throw new \RuntimeException('Commande introuvable après création');

        // Chaque réponse porte un lien de suivi neuf (le jeton en clair n'est jamais gardé).
        $jeton = $this->ctx->commandes()->creerJetonSuivi((int) $commande['id']);

        return ['id' => (int) $commande['id'], 'reference' => $commande['reference'], 'jeton' => $jeton, 'rejeu' => $resultat['rejeu']];
    }

    /** Écritures de la création, dans la transaction ouverte par l'idempotence. */
    private function enregistrer(array $donnees, string $canal, ?int $utilisateurId, bool $notifier, ?string $noteInterne): int
    {
        $base = $this->ctx->base();
        $commandes = $this->ctx->commandes();
        $reglages = $this->ctx->reglages();

        $livres = $this->ctx->catalogue()->livresParIds(array_column($donnees['lignes'], 'livre_id'), true);
        $evaluees = $this->evaluer($donnees['lignes'], $livres);

        $problemes = [];
        foreach ($evaluees as $ligne) {
            if (in_array($ligne['probleme'], ['introuvable', 'indisponible', 'stock'], true)) {
                $problemes[] = ['livre_id' => $ligne['livre_id'], 'disponible' => $ligne['disponible'], 'message' => $ligne['avertissement']];
            } elseif ($ligne['probleme'] === 'limite') {
                throw ErreurHttp::validation(['lignes' => $ligne['avertissement']]);
            }
        }
        if ($problemes !== []) {
            throw ErreurHttp::conflit('Certains livres de votre panier ont changé entre-temps. Vérifiez votre panier, puis réessayez.', 'stock', ['lignes' => $problemes]);
        }

        $mode = $reglages->modeRetrait($donnees['retrait']) ?? throw ErreurHttp::validation(['retrait' => 'Choisissez où récupérer vos livres.']);
        $clientId = $donnees['courriel'] !== null
            ? $this->ctx->clients()->trouverOuCreer($donnees['courriel'], $donnees['prenom'], $donnees['nom'], $donnees['telephone'])
            : null;

        $sousTotal = 0;
        $attente = false;
        foreach ($evaluees as $ligne) {
            // Prix pas encore fixé : compté à 0 d'ici là (Commandes::fixerPrix).
            $sousTotal += $ligne['quantite_ok'] * ($ligne['prix_unitaire_cents'] ?? 0);
            $attente = $attente || $ligne['en_attente'] > 0;
        }
        $maintenant = Horloge::maintenant();
        $statut = $attente ? Commandes::EN_ATTENTE : Commandes::RECUE;

        $id = $base->inserer('lib_commandes', [
            'reference' => $commandes->prochaineReference(),
            'client_id' => $clientId,
            'client_prenom' => $donnees['prenom'],
            'client_nom' => $donnees['nom'],
            'client_courriel' => $donnees['courriel'],
            'client_telephone' => $donnees['telephone'],
            'canal' => $canal,
            'statut' => $statut,
            'statut_paiement' => 'non_payee',
            'retrait_cle' => $mode['cle'],
            'retrait_libelle' => $mode['libelle'],
            'retrait_details' => $mode['details'] ?? null,
            'paiement_prevu' => $donnees['paiement_prevu'],
            'sous_total_cents' => $sousTotal,
            'rabais_cents' => 0,
            'taxes_cents' => 0,
            'total_cents' => $sousTotal,
            'paye_cents' => 0,
            'note_client' => $donnees['note'],
            'note_interne' => $noteInterne,
            'ip_hmac' => $canal === 'en_ligne' ? $this->ctx->ipHmac() : null,
            'cree_par' => $utilisateurId,
            'vue_le' => $utilisateurId !== null ? $maintenant : null,
            'cree_le' => $maintenant,
            'en_attente_le' => $attente ? $maintenant : null,
            'modifie_le' => $maintenant,
        ]);

        foreach ($evaluees as $ligne) {
            $livre = $ligne['livre'];
            $sansStock = (int) $livre['suivi_stock'] === 0;
            $base->inserer('lib_commande_lignes', [
                'commande_id' => $id,
                'livre_id' => $ligne['livre_id'],
                'titre' => $livre['titre'],
                'auteur' => $livre['auteur_nom'],
                'prix_unitaire_cents' => $ligne['prix_unitaire_cents'],
                'quantite' => $ligne['quantite_ok'],
                'quantite_allouee' => $ligne['reservee'],
                'sans_stock' => $sansStock ? 1 : 0,
            ]);
            if (!$sansStock && $ligne['reservee'] > 0) {
                $base->executer('UPDATE lib_livres SET stock_reserve = stock_reserve + ? WHERE id = ?', [$ligne['reservee'], $ligne['livre_id']]);
            }
        }

        // Tous les livres sont là : la commande est prête tout de suite
        // (réglage « prête toute seule »). La confirmation le dit au client,
        // sans deuxième courriel.
        $prete = !$attente && $reglages->automatisme('prete_auto');
        if ($prete) {
            $base->executer('UPDATE lib_commandes SET marquee_prete = 1, prete_le = ?, statut = ? WHERE id = ?', [$maintenant, Commandes::PRETE, $id]);
        }

        $courriels = $this->ctx->courriels();
        if ($notifier && $donnees['courriel'] !== null) {
            $courriels->mettreEnFile('confirmation', $donnees['courriel'], ['commande_id' => $id]);
        }
        foreach ($reglages->destinatairesEquipe() as $adresse) {
            $courriels->mettreEnFile('equipe_nouvelle', $adresse, ['commande_id' => $id]);
        }

        $this->ctx->journal()->noter(
            $utilisateurId !== null ? Journal::EQUIPE : Journal::CLIENT,
            $utilisateurId,
            'commande.creer',
            'commande',
            $id,
            ['canal' => $canal, 'total_cents' => $sousTotal, 'en_attente' => $attente]
        );
        if ($prete) {
            $this->ctx->journal()->noter(Journal::SYSTEME, null, 'commande.preparer', 'commande', $id, ['partielle' => false, 'automatique' => true]);
        }
        $this->ctx->signaler('commandes', 'stock');

        return $id;
    }
}
