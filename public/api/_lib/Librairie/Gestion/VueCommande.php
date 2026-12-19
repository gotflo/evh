<?php
declare(strict_types=1);

namespace Evh\Librairie\Gestion;

use Evh\Librairie\Commandes\Commandes;
use Evh\Librairie\Socle\Base;
use Evh\Librairie\Socle\Contexte;
use Evh\Librairie\Socle\Horloge;
use Evh\Librairie\Socle\Identite;

/**
 * Objets « commande » de la gestion (API 6.5) : CommandeResume pour les
 * listes et CommandeGestion pour le détail (CommandeClient du socle,
 * complété de ce que seule l'équipe voit).
 */
final class VueCommande
{
    public function __construct(private readonly Contexte $ctx)
    {
    }

    /**
     * CommandeResume de plusieurs commandes, en trois requêtes au total.
     *
     * @param list<array<string, mixed>> $commandes lignes de lib_commandes
     * @return list<array<string, mixed>>
     */
    public function resumes(array $commandes): array
    {
        if ($commandes === []) {
            return [];
        }
        $base = $this->ctx->base();
        $ids = array_map(static fn (array $c) => (int) $c['id'], $commandes);
        $lignes = [];
        foreach ($base->lignes(
            'SELECT id, commande_id, quantite, quantite_allouee, quantite_remise, quantite_annulee, prix_unitaire_cents
               FROM lib_commande_lignes WHERE commande_id IN (' . Base::marques(count($ids)) . ') ORDER BY id',
            $ids
        ) as $ligne) {
            $lignes[(int) $ligne['commande_id']][] = $ligne;
        }
        $nonLus = [];
        foreach ($base->lignes(
            "SELECT commande_id, COUNT(*) AS n FROM lib_messages
              WHERE auteur = 'client' AND lu_le IS NULL AND commande_id IN (" . Base::marques(count($ids)) . ')
              GROUP BY commande_id',
            $ids
        ) as $ligne) {
            $nonLus[(int) $ligne['commande_id']] = (int) $ligne['n'];
        }

        return array_map(fn (array $c) => $this->resume($c, $lignes[(int) $c['id']] ?? [], $nonLus[(int) $c['id']] ?? 0), $commandes);
    }

    /** @param list<array<string, mixed>> $lignes */
    private function resume(array $c, array $lignes, int $nonLus): array
    {
        $articles = 0;
        $attente = 0;
        foreach ($lignes as $ligne) {
            $articles += (int) $ligne['quantite'] - (int) $ligne['quantite_annulee'];
            $attente += Commandes::enAttente($ligne);
        }
        $paye = (int) $c['paye_cents'];

        return [
            'id' => (int) $c['id'],
            'reference' => $c['reference'],
            'cree_le' => Horloge::iso($c['cree_le']),
            'canal' => $c['canal'],
            'statut' => $c['statut'],
            'statut_paiement' => $c['statut_paiement'],
            'partie_prete' => (int) $c['partie_prete'] === 1,
            'client' => [
                'id' => $c['client_id'] === null ? null : (int) $c['client_id'],
                'nom' => self::nomClient($c),
                'courriel' => $c['client_courriel'],
                'telephone' => $c['client_telephone'],
            ],
            'nb_articles' => $articles,
            'total_cents' => (int) $c['total_cents'],
            'paye_cents' => $paye,
            'reste_cents' => $c['statut'] === Commandes::ANNULEE ? 0 : max(0, Commandes::du($c, $lignes) - $paye),
            'prix_a_confirmer' => Commandes::sansPrix($lignes),
            'retrait_libelle' => $c['retrait_libelle'],
            'paiement_prevu' => $c['paiement_prevu'],
            'vue' => $c['vue_le'] !== null,
            'en_attente' => $attente,
            'messages_non_lus' => $nonLus,
        ];
    }

    /** « Marie Tremblay », ou « Client du comptoir » sans nom. */
    public static function nomClient(array $c): string
    {
        $nom = trim(($c['client_prenom'] ?? '') . ' ' . ($c['client_nom'] ?? ''));

        return $nom !== '' ? $nom : ($c['canal'] === 'comptoir' ? 'Client du comptoir' : 'Client');
    }

    /** Objet CommandeGestion (API 6.5). @return array<string, mixed> */
    public function gestion(array $commande, ?Identite $identite): array
    {
        $commandes = $this->ctx->commandes();
        $id = (int) $commande['id'];
        $objet = $commandes->pourClient($commande);
        $lignes = $commandes->lignes($id);
        $parId = [];
        foreach ($lignes as $ligne) {
            $parId[(int) $ligne['id']] = $ligne;
        }
        $peutCouts = $identite !== null && ($identite->peut('compta.voir') || $identite->peut('stock.gerer'));
        foreach ($objet['lignes'] as $i => $ligne) {
            $brute = $parId[$ligne['id']] ?? null;
            $objet['lignes'][$i]['quantite_allouee'] = $brute === null ? 0 : (int) $brute['quantite_allouee'];
            $objet['lignes'][$i]['cout_unitaire_cents'] = $brute === null || $brute['cout_unitaire_cents'] === null || !$peutCouts
                ? null : (int) $brute['cout_unitaire_cents'];
            $objet['lignes'][$i]['sans_stock'] = $brute !== null && (int) $brute['sans_stock'] === 1;
        }

        $base = $this->ctx->base();
        $paiements = $base->lignes(
            'SELECT p.*, u.nom AS utilisateur_nom,
                    (SELECT x.id FROM lib_paiements x WHERE x.annulation_de = p.id LIMIT 1) AS annule_par
               FROM lib_paiements p
               LEFT JOIN lib_utilisateurs u ON u.id = p.utilisateur_id
              WHERE p.commande_id = ?
              ORDER BY p.id',
            [$id]
        );
        $objet['paiements'] = array_map(static fn (array $p) => [
            'id' => (int) $p['id'],
            'type' => $p['type'],
            'mode' => $p['mode'],
            'montant_cents' => (int) $p['montant_cents'],
            'reference' => $p['reference'],
            'note' => $p['note'],
            'recu_le' => $p['recu_le'],
            'utilisateur' => $p['utilisateur_nom'],
            'annule' => $p['annule_par'] !== null,
            'annulation_de' => $p['annulation_de'] === null ? null : (int) $p['annulation_de'],
            'motif' => $p['motif'],
            'caisse_session_id' => $p['caisse_session_id'] === null ? null : (int) $p['caisse_session_id'],
        ], $paiements);

        $objet['messages'] = array_map(static fn (array $m) => [
            'id' => (int) $m['id'],
            'auteur' => $m['auteur'],
            'nom' => $m['auteur'] === 'equipe' ? ($m['utilisateur_nom'] ?? 'La librairie') : self::nomClient($commande),
            'texte' => $m['texte'],
            'date' => Horloge::iso($m['cree_le']),
            'utilisateur' => $m['utilisateur_nom'],
            'lu_le' => Horloge::iso($m['lu_le']),
        ], $this->ctx->messages()->pourCommande($id));

        $journal = $base->lignes(
            "SELECT * FROM lib_journal WHERE entite = 'commande' AND entite_id = ? ORDER BY id LIMIT 300",
            [$id]
        );
        $objet['historique'] = array_map(static fn (array $e) => [
            'date' => $e['date'],
            'texte' => $e['texte'],
            'utilisateur' => $e['utilisateur'],
        ], $this->ctx->service(TexteJournal::class)->rediger($journal));

        $objet['courriels'] = array_map(static fn (array $c) => [
            'type' => $c['type'],
            'statut' => $c['statut'],
            'envoye_le' => Horloge::iso($c['envoye_le']),
            'cree_le' => Horloge::iso($c['cree_le']),
        ], $base->lignes('SELECT type, statut, envoye_le, cree_le FROM lib_courriels WHERE commande_id = ? ORDER BY id', [$id]));

        $objet['id'] = $id;
        $objet['client']['id'] = $commande['client_id'] === null ? null : (int) $commande['client_id'];
        $objet['vue_le'] = Horloge::iso($commande['vue_le']);
        $objet['note_interne'] = $commande['note_interne'];
        $objet['marquee_prete'] = (int) $commande['marquee_prete'] === 1;
        $objet['remboursement_du_cents'] = $this->ctx->commandes()->remboursementDu($commande, $lignes);
        $objet['actions'] = self::actions($commande, $lignes, $identite);

        return $objet;
    }

    /** @return array{marquer_prete: bool, marquer_prete_partielle: bool, remettre: bool, annuler: bool, retour: bool} */
    public static function actions(array $commande, array $lignes, ?Identite $identite): array
    {
        $allouee = 0;
        $remise = 0;
        foreach ($lignes as $ligne) {
            $allouee += (int) $ligne['quantite_allouee'];
            $remise += (int) $ligne['quantite_remise'];
        }
        $statut = $commande['statut'];
        $gerer = $identite !== null && $identite->peut('commandes.gerer');

        return [
            'marquer_prete' => $gerer && $statut === Commandes::RECUE && $allouee > 0,
            'marquer_prete_partielle' => $gerer && $statut === Commandes::EN_ATTENTE && $allouee > 0 && (int) $commande['partie_prete'] === 0,
            'remettre' => $gerer && in_array($statut, [Commandes::RECUE, Commandes::PRETE, Commandes::EN_ATTENTE], true) && $allouee > 0,
            'annuler' => $gerer && !in_array($statut, [Commandes::ANNULEE, Commandes::REMISE], true),
            'retour' => $gerer && $remise > 0,
        ];
    }
}
