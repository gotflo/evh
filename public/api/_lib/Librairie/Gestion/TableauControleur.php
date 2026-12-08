<?php
declare(strict_types=1);

namespace Evh\Librairie\Gestion;

use Evh\Librairie\Commandes\Commandes;
use Evh\Librairie\Compta\Compta;
use Evh\Librairie\Socle\Horloge;

/**
 * Tableau de bord (API 6.2). Les champs financiers sont à null sans
 * compta.voir, sauf les ventes du jour (utiles à la caisse).
 */
final class TableauControleur extends ControleurGestion
{
    private const PERIODES = ['jour', 'semaine', 'mois', 'annee'];

    /** GET tableau (?periode=jour|semaine|mois|annee) */
    public function tableau(): array
    {
        $periode = $this->choixParametre('periode', self::PERIODES) ?? 'jour';
        $aujourdhui = Horloge::aujourdhui();
        [$du, $duAvant, $auAvant] = self::bornes($periode, $aujourdhui);
        $base = $this->ctx->base();
        $compta = $this->peut('compta.voir');
        $ventesVisibles = $compta || $periode === 'jour';

        $ventes = $base->ligne(
            "SELECT COALESCE(SUM(montant_net_cents), 0) AS montant, COUNT(DISTINCT CASE WHEN type = 'remise' THEN commande_id END) AS nb
               FROM lib_ventes WHERE jour BETWEEN ? AND ?",
            [$du, $aujourdhui]
        );
        $avant = (int) $base->valeur('SELECT COALESCE(SUM(montant_net_cents), 0) FROM lib_ventes WHERE jour BETWEEN ? AND ?', [$duAvant, $auAvant]);
        $encaisse = (int) $base->valeur(
            "SELECT COALESCE(SUM(CASE WHEN type = 'encaissement' THEN montant_cents ELSE -montant_cents END), 0) FROM lib_paiements WHERE recu_le BETWEEN ? AND ?",
            [$du, $aujourdhui]
        );
        $statuts = [];
        foreach ($base->lignes('SELECT statut, COUNT(*) AS n FROM lib_commandes WHERE statut IN (?, ?, ?) GROUP BY statut', [Commandes::RECUE, Commandes::PRETE, Commandes::EN_ATTENTE]) as $ligne) {
            $statuts[$ligne['statut']] = (int) $ligne['n'];
        }
        $comptaService = $this->ctx->service(Compta::class);

        $faibles = $base->lignes(
            "SELECT l.id, l.titre, l.collection, l.tome, l.stock_physique, l.stock_reserve, l.seuil_alerte FROM lib_livres l
              WHERE l.statut = 'publie' AND l.suivi_stock = 1 AND l.stock_physique - l.stock_reserve <= l.seuil_alerte
              ORDER BY l.stock_physique - l.stock_reserve, l.titre LIMIT 20"
        );
        $nbFaibles = (int) $base->valeur(
            "SELECT COUNT(*) FROM lib_livres WHERE statut = 'publie' AND suivi_stock = 1 AND stock_physique - stock_reserve <= seuil_alerte"
        );

        return [
            'periode' => ['du' => $du, 'au' => $aujourdhui],
            'chiffres' => [
                'ventes_cents' => $ventesVisibles ? (int) $ventes['montant'] : null,
                'ventes_precedente_cents' => $compta ? $avant : null,
                'nb_ventes' => $ventesVisibles ? (int) $ventes['nb'] : null,
                'encaisse_cents' => $compta ? $encaisse : null,
                'commandes_a_preparer' => $statuts[Commandes::RECUE] ?? 0,
                'commandes_pretes' => $statuts[Commandes::PRETE] ?? 0,
                'commandes_en_attente_stock' => $statuts[Commandes::EN_ATTENTE] ?? 0,
                'a_recevoir_cents' => $compta ? $comptaService->soldes($aujourdhui)['a_recevoir'] : null,
                'messages_non_lus' => (int) $base->valeur("SELECT COUNT(*) FROM lib_messages WHERE auteur = 'client' AND lu_le IS NULL"),
                'livres_stock_faible' => $nbFaibles,
                'valeur_stock_cents' => $compta ? $comptaService->valeurStock() : null,
            ],
            'serie' => array_map(static fn (array $j) => $compta ? $j : ['ventes_cents' => null] + $j, $this->serie($aujourdhui)),
            'meilleurs' => array_map(static fn (array $l) => [
                'livre_id' => (int) $l['livre_id'],
                'titre' => $l['titre'],
                'collection' => $l['collection'],
                'tome' => $l['tome'] === null ? null : (int) $l['tome'],
                'quantite' => (int) $l['quantite'],
                'ventes_cents' => $compta ? (int) $l['nettes'] : null,
            ], $base->lignes(
                'SELECT v.livre_id, l.titre, l.collection, l.tome, SUM(v.quantite) AS quantite, SUM(v.montant_net_cents) AS nettes
                   FROM lib_ventes v JOIN lib_livres l ON l.id = v.livre_id
                  WHERE v.jour BETWEEN ? AND ?
                  GROUP BY v.livre_id, l.titre, l.collection, l.tome
                 HAVING SUM(v.quantite) > 0
                  ORDER BY quantite DESC, nettes DESC LIMIT 5',
                [$du, $aujourdhui]
            )),
            'stock_faible' => array_map(static fn (array $l) => [
                'livre_id' => (int) $l['id'],
                'titre' => $l['titre'],
                'collection' => $l['collection'],
                'tome' => $l['tome'] === null ? null : (int) $l['tome'],
                'disponible' => max(0, (int) $l['stock_physique'] - (int) $l['stock_reserve']),
                'seuil' => (int) $l['seuil_alerte'],
            ], $faibles),
            'a_paraitre' => $this->aParaitre($aujourdhui),
            'activite' => array_map(static fn (array $e) => [
                'date' => $e['date'],
                'texte' => $e['texte'],
                'utilisateur' => $e['utilisateur'],
            ], $this->ctx->service(TexteJournal::class)->rediger($base->lignes(
                "SELECT * FROM lib_journal WHERE acteur <> 'systeme' AND action NOT LIKE 'auth.%' AND action <> 'client.connexion' ORDER BY id DESC LIMIT 15"
            ), $compta)),
        ];
    }

    /**
     * Début de la période et période précédente équivalente (même durée écoulée).
     *
     * @return array{0: string, 1: string, 2: string}
     */
    private static function bornes(string $periode, string $aujourdhui): array
    {
        $jour = new \DateTimeImmutable($aujourdhui);
        [$debut, $debutAvant] = match ($periode) {
            'semaine' => [$jour->modify('monday this week'), $jour->modify('monday this week')->modify('-7 days')],
            'mois' => [$jour->modify('first day of this month'), $jour->modify('first day of last month')],
            'annee' => [$jour->setDate((int) $jour->format('Y'), 1, 1), $jour->setDate((int) $jour->format('Y') - 1, 1, 1)],
            default => [$jour, $jour->modify('-1 day')],
        };
        $ecoule = (int) $debut->diff($jour)->days;
        $finAvant = $debutAvant->modify('+' . $ecoule . ' days');
        if ($finAvant >= $debut) {
            $finAvant = $debut->modify('-1 day');
        }

        return [$debut->format('Y-m-d'), $debutAvant->format('Y-m-d'), $finAvant->format('Y-m-d')];
    }

    /** 30 derniers jours, jours vides compris. @return list<array{date: string, ventes_cents: int, nb: int}> */
    private function serie(string $aujourdhui): array
    {
        $debut = (new \DateTimeImmutable($aujourdhui))->modify('-29 days');
        $parJour = [];
        foreach ($this->ctx->base()->lignes(
            "SELECT jour, SUM(montant_net_cents) AS montant, COUNT(DISTINCT CASE WHEN type = 'remise' THEN commande_id END) AS nb
               FROM lib_ventes WHERE jour BETWEEN ? AND ? GROUP BY jour",
            [$debut->format('Y-m-d'), $aujourdhui]
        ) as $ligne) {
            $parJour[$ligne['jour']] = ['ventes_cents' => (int) $ligne['montant'], 'nb' => (int) $ligne['nb']];
        }
        $serie = [];
        for ($i = 0; $i < 30; $i++) {
            $date = $debut->modify('+' . $i . ' days')->format('Y-m-d');
            $serie[] = ['date' => $date] + ($parJour[$date] ?? ['ventes_cents' => 0, 'nb' => 0]);
        }

        return $serie;
    }

    /** Livres à paraître avec le nombre d'exemplaires réservés. @return list<array<string, mixed>> */
    private function aParaitre(string $aujourdhui): array
    {
        $livres = $this->ctx->base()->lignes(
            "SELECT l.id, l.titre, l.collection, l.tome, l.date_sortie,
                    (SELECT COALESCE(SUM(cl.quantite - cl.quantite_remise - cl.quantite_annulee), 0)
                       FROM lib_commande_lignes cl JOIN lib_commandes c ON c.id = cl.commande_id
                      WHERE cl.livre_id = l.id AND c.statut <> 'annulee') AS reservations
               FROM lib_livres l
              WHERE l.statut = 'publie' AND l.date_sortie IS NOT NULL AND l.date_sortie > ?
              ORDER BY l.date_sortie, l.titre LIMIT 10",
            [$aujourdhui]
        );

        return array_map(static fn (array $l) => [
            'livre_id' => (int) $l['id'],
            'titre' => $l['titre'],
            'collection' => $l['collection'],
            'tome' => $l['tome'] === null ? null : (int) $l['tome'],
            'date_sortie' => $l['date_sortie'],
            'reservations' => (int) $l['reservations'],
        ], $livres);
    }
}
