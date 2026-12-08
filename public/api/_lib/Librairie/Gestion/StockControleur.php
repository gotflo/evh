<?php
declare(strict_types=1);

namespace Evh\Librairie\Gestion;

use Evh\Librairie\Catalogue\Catalogue;
use Evh\Librairie\Catalogue\Edition;
use Evh\Librairie\Commandes\Paiements;
use Evh\Librairie\Socle\ErreurHttp;
use Evh\Librairie\Socle\Horloge;
use Evh\Librairie\Socle\Reponse;
use Evh\Librairie\Socle\Validateur;
use Evh\Librairie\Stock\Ajustements;
use Evh\Librairie\Stock\Mouvements;

/**
 * Stock (API 6.4) : état, mouvements, ajustements, inventaire, réceptions,
 * recalcul des réservations. Coûts et valeurs visibles seulement avec
 * compta.voir ou stock.gerer.
 */
final class StockControleur extends ControleurGestion
{
    /** GET stock */
    public function etat(): array
    {
        $couts = $this->voitCouts();
        $livres = $this->ctx->base()->lignes(Catalogue::SELECT . ' ORDER BY l.titre, l.id');
        $compteurs = $this->ctx->service(Edition::class)->compteurs(array_map(static fn (array $l) => (int) $l['id'], $livres));
        $exemplaires = 0;
        $valeur = 0;
        $lignes = [];
        foreach ($livres as $l) {
            $suivi = (int) $l['suivi_stock'] === 1;
            $physique = (int) $l['stock_physique'];
            $valeurLivre = $suivi ? max(0, $physique) * (int) $l['cout_moyen_cents'] : 0;
            if ($suivi) {
                $exemplaires += max(0, $physique);
                $valeur += $valeurLivre;
            }
            $lignes[] = [
                'livre_id' => (int) $l['id'],
                'titre' => $l['titre'],
                'auteur' => $l['auteur_nom'],
                'collection' => $l['collection'],
                'tome' => $l['tome'] === null ? null : (int) $l['tome'],
                'statut' => $l['statut'],
                'stock_physique' => $physique,
                'stock_reserve' => (int) $l['stock_reserve'],
                'disponible' => Catalogue::disponible($l),
                'seuil_alerte' => (int) $l['seuil_alerte'],
                'cout_moyen_cents' => $couts ? (int) $l['cout_moyen_cents'] : null,
                'valeur_cents' => $couts ? $valeurLivre : null,
                'en_attente' => $compteurs[(int) $l['id']]['en_attente'] ?? 0,
                'disponibilite' => Catalogue::disponibilite($l),
                'suivi_stock' => $suivi,
            ];
        }

        return ['livres' => $lignes, 'totaux' => ['exemplaires' => $exemplaires, 'valeur_cents' => $couts ? $valeur : null]];
    }

    /** GET stock/mouvements */
    public function mouvements(): array
    {
        $pagination = $this->pagination(50);
        $livreId = $this->requete->parametreEntier('livre_id');
        $du = $this->dateParametre('du');
        $au = $this->dateParametre('au');
        $resultat = $this->ctx->service(Mouvements::class)->liste([
            'livre_id' => $livreId !== null && $livreId > 0 ? $livreId : null,
            'type' => $this->choixParametre('type', Mouvements::TYPES),
            'du' => $du,
            'au' => $au,
        ], $pagination['par_page'], $pagination['decalage'], $this->voitCouts());

        return ['mouvements' => $resultat['lignes'], 'pagination' => self::infosPagination($pagination, $resultat['total'])];
    }

    /** POST stock/ajuster */
    public function ajuster(): array
    {
        $v = $this->validateur();
        $livreId = $v->entier('livre_id', 1, 2147483647);
        $type = $v->choix('type', Ajustements::TYPES);
        $quantite = $v->entier('quantite', -Ajustements::MAX_QUANTITE, Ajustements::MAX_QUANTITE);
        $note = $v->texte('note', 2, 500, true, false, null, 'le motif de l\'ajustement');
        $desallouer = $v->booleen('desallouer');
        $v->verifier();

        $resultat = $this->ctx->service(Ajustements::class)->ajuster((int) $livreId, (string) $type, (int) $quantite, (string) $note, $desallouer, $this->moi());
        $livre = $this->ctx->catalogue()->livre((int) $livreId);

        return [
            'livre' => $this->ctx->service(Edition::class)->objet($livre, $this->voitCouts()),
            'desallouees' => $resultat['desallouees'],
            'commandes_completees' => $resultat['commandes_completees'],
        ];
    }

    /** POST stock/inventaire */
    public function inventaire(): array
    {
        $v = $this->validateur();
        $lignes = $v->liste('lignes', 1, 2000, 'lignes', 'Comptez au moins un livre (2000 au plus).') ?? [];
        $note = $v->texte('note', 1, 500, false);
        $desallouer = $v->booleen('desallouer');
        $comptes = [];
        foreach ($lignes as $ligne) {
            $l = new Validateur(is_array($ligne) ? $ligne : []);
            $livreId = $l->entier('livre_id', 1, 2147483647);
            $compte = $l->entier('compte', 0, Ajustements::MAX_QUANTITE);
            if ($l->aDesErreurs()) {
                $v->erreur('lignes', 'Un des comptes est illisible (nombre entier, zéro ou plus).');
                break;
            }
            if (isset($comptes[$livreId])) {
                $v->erreur('lignes', 'Un même livre apparaît deux fois dans l\'inventaire.');
                break;
            }
            $comptes[(int) $livreId] = (int) $compte;
        }
        $v->verifier();

        return $this->ctx->service(Ajustements::class)->inventaire($comptes, $note, $desallouer, $this->moi());
    }

    /** POST stock/recalculer */
    public function recalculer(): array
    {
        return ['corriges' => $this->ctx->service(Ajustements::class)->recalculer($this->moi())];
    }

    /** GET receptions */
    public function receptions(): array
    {
        $pagination = $this->pagination();
        $base = $this->ctx->base();
        $total = (int) $base->valeur('SELECT COUNT(*) FROM lib_receptions');
        $lignes = $base->lignes(
            self::SELECT_RECEPTION . ' ORDER BY r.date_reception DESC, r.id DESC LIMIT ' . $pagination['par_page'] . ' OFFSET ' . $pagination['decalage']
        );

        return [
            'receptions' => array_map($this->objetReception(...), $lignes),
            'pagination' => self::infosPagination($pagination, $total),
        ];
    }

    /** GET receptions/detail */
    public function detailReception(): array
    {
        $base = $this->ctx->base();
        $ligne = $base->ligne(self::SELECT_RECEPTION . ' WHERE r.id = ?', [$this->idParametre()]) ?? throw ErreurHttp::introuvable('Cette réception est introuvable.');
        $couts = $this->voitCouts();
        $objet = $this->objetReception($ligne);
        $objet['lignes'] = array_map(static fn (array $l) => [
            'livre_id' => (int) $l['livre_id'],
            'titre' => $l['titre'],
            'collection' => $l['collection'],
            'tome' => $l['tome'] === null ? null : (int) $l['tome'],
            'quantite' => (int) $l['quantite'],
            'cout_unitaire_cents' => $couts ? (int) $l['cout_unitaire_cents'] : null,
        ], $base->lignes(
            'SELECT rl.livre_id, rl.quantite, rl.cout_unitaire_cents, l.titre, l.collection, l.tome
               FROM lib_reception_lignes rl JOIN lib_livres l ON l.id = rl.livre_id
              WHERE rl.reception_id = ? ORDER BY rl.id',
            [(int) $ligne['id']]
        ));

        return ['reception' => $objet];
    }

    /** @return array<string, mixed> */
    private function objetReception(array $r): array
    {
        return [
            'id' => (int) $r['id'],
            'date' => $r['date_reception'],
            'fournisseur' => $r['fournisseur_nom'],
            'fournisseur_id' => $r['fournisseur_id'] === null ? null : (int) $r['fournisseur_id'],
            'reference_facture' => $r['reference_facture'],
            'note' => $r['note'],
            'total_cents' => $this->voitCouts() ? (int) $r['total_cents'] : null,
            'nb_exemplaires' => (int) $r['nb_exemplaires'],
            'depense_id' => $r['depense_id'] === null ? null : (int) $r['depense_id'],
            'utilisateur' => $r['utilisateur_nom'],
            'cree_le' => Horloge::iso($r['cree_le']),
        ];
    }

    /** POST receptions/enregistrer */
    public function enregistrerReception(): Reponse
    {
        $corps = $this->corps();
        $v = $this->validateur();
        $cle = $v->uuid('cle_idempotence');
        $date = $v->date('date');
        $fournisseurId = $v->entier('fournisseur_id', 1, 2147483647, false);
        $reference = $v->texte('reference_facture', 1, 80, false);
        $note = $v->texte('note', 1, 500, false, true);
        $creerDepense = $v->booleen('creer_depense');
        $mode = $v->choix('mode_paiement', Paiements::MODES, false);
        $lignesBrutes = $v->liste('lignes', 1, 200, 'lignes', 'Ajoutez entre 1 et 200 livres à la réception.') ?? [];
        if ($date !== null && ($date > Horloge::aujourdhui() || $date < substr(Horloge::decale('-2 years'), 0, 10))) {
            $v->erreur('date', "La date doit être aujourd'hui ou dans les deux dernières années.");
        }
        $lignes = [];
        $vus = [];
        foreach ($lignesBrutes as $ligne) {
            $l = new Validateur(is_array($ligne) ? $ligne : []);
            $livreId = $l->entier('livre_id', 1, 2147483647);
            $quantite = $l->entier('quantite', 1, 10000);
            $cout = $l->entier('cout_unitaire_cents', 0, Edition::PRIX_MAX);
            if ($l->aDesErreurs()) {
                $v->erreur('lignes', 'Une des lignes est illisible (quantité de 1 à 10000, coût en cents).');
                break;
            }
            if (isset($vus[$livreId])) {
                $v->erreur('lignes', 'Un même livre apparaît deux fois : regroupez les quantités.');
                break;
            }
            $vus[$livreId] = true;
            $lignes[] = ['livre_id' => (int) $livreId, 'quantite' => (int) $quantite, 'cout_unitaire_cents' => (int) $cout];
        }
        $v->verifier();
        if ($fournisseurId !== null && $this->ctx->base()->valeur('SELECT id FROM lib_fournisseurs WHERE id = ?', [$fournisseurId]) === null) {
            throw ErreurHttp::validation(['fournisseur_id' => 'Ce fournisseur est introuvable.']);
        }
        $total = 0;
        foreach ($lignes as $ligne) {
            $total += $ligne['quantite'] * $ligne['cout_unitaire_cents'];
        }
        if ($total > 2_000_000_000) {
            throw ErreurHttp::validation(['lignes' => 'Le total de cette réception est trop élevé.']);
        }

        $resultat = $this->ctx->receptions()->enregistrer([
            'date' => $date,
            'fournisseur_id' => $fournisseurId,
            'reference_facture' => $reference,
            'note' => $note,
            'lignes' => $lignes,
            'creer_depense' => $creerDepense,
            'mode_paiement' => $mode,
        ], $this->moi(), $cle, $corps);

        return Reponse::json([
            'reception_id' => $resultat['reception_id'],
            'commandes_completees' => $resultat['commandes_completees'],
            'commandes_pretes' => $resultat['commandes_pretes'],
            'alertes_en_file' => $resultat['alertes_en_file'],
        ], $resultat['rejeu'] ? 200 : 201); // 200 au rejeu (API.md, « Idempotence »)
    }

    private const SELECT_RECEPTION = 'SELECT r.*, f.nom AS fournisseur_nom, u.nom AS utilisateur_nom,
            (SELECT COALESCE(SUM(rl.quantite), 0) FROM lib_reception_lignes rl WHERE rl.reception_id = r.id) AS nb_exemplaires
          FROM lib_receptions r
          LEFT JOIN lib_fournisseurs f ON f.id = r.fournisseur_id
          LEFT JOIN lib_utilisateurs u ON u.id = r.utilisateur_id';
}
