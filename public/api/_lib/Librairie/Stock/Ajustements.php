<?php
declare(strict_types=1);

namespace Evh\Librairie\Stock;

use Evh\Librairie\Socle\Contexte;
use Evh\Librairie\Socle\ErreurHttp;
use Evh\Librairie\Socle\Journal;

/**
 * Ajustements du stock physique (perte, don, correction, retour au
 * fournisseur), inventaire physique et recalcul des réservations (PLAN 5.5).
 *
 * Une baisse qui ferait passer le physique sous le réservé est refusée
 * (409 « sous_reserve »), sauf avec « desallouer » : les réservations des
 * commandes les plus récentes sont alors retirées (Stock\Attribution).
 * Toute hausse du disponible relance l'attribution aux précommandes.
 */
final class Ajustements
{
    public const TYPES = ['ajustement', 'perte', 'don', 'retour_fournisseur'];
    public const MAX_QUANTITE = 100000;

    public function __construct(private readonly Contexte $ctx)
    {
    }

    /**
     * @return array{desallouees: list<string>, commandes_completees: list<string>}
     */
    public function ajuster(int $livreId, string $type, int $quantite, string $note, bool $desallouer, int $utilisateurId): array
    {
        if (!in_array($type, self::TYPES, true) || $quantite === 0) {
            throw ErreurHttp::validation(['quantite' => 'Indiquez une quantité différente de zéro.']);
        }
        if ($type !== 'ajustement' && $quantite > 0) {
            throw ErreurHttp::validation(['quantite' => 'Une perte, un don ou un retour au fournisseur retire des exemplaires : la quantité doit être négative.']);
        }

        return $this->ctx->base()->transaction(function () use ($livreId, $type, $quantite, $note, $desallouer, $utilisateurId): array {
            $livre = $this->ctx->catalogue()->livresParIds([$livreId], true)[$livreId] ?? throw ErreurHttp::introuvable('Ce livre est introuvable.');
            if ((int) $livre['suivi_stock'] === 0) {
                throw ErreurHttp::conflit('Ce livre ne suit pas le stock : aucun ajustement n\'est nécessaire.', 'sans_stock');
            }
            $avant = (int) $livre['stock_physique'];
            $apres = $avant + $quantite;
            if ($apres < 0) {
                throw ErreurHttp::validation(['quantite' => "Il n'y a que {$avant} exemplaire" . ($avant > 1 ? 's' : '') . ' en stock.']);
            }
            $desallouees = [];
            if ($apres < (int) $livre['stock_reserve']) {
                if (!$desallouer) {
                    throw self::sousReserve([['livre_id' => $livreId, 'titre' => $livre['titre'], 'physique' => $apres, 'reserve' => (int) $livre['stock_reserve']]]);
                }
                $desallouees = $this->ctx->attribution()->liberer($livreId, $apres, $utilisateurId);
            }
            $this->ctx->base()->executer('UPDATE lib_livres SET stock_physique = ? WHERE id = ?', [$apres, $livreId]);
            $this->ctx->service(Mouvements::class)->noter($livreId, $type, $quantite, $apres, (int) $livre['cout_moyen_cents'], $utilisateurId, $note);
            $this->ctx->journal()->noter(Journal::EQUIPE, $utilisateurId, 'stock.ajuster', 'livre', $livreId, [
                'type' => $type, 'quantite' => $quantite, 'avant' => $avant, 'apres' => $apres, 'desallouees' => count($desallouees),
            ]);
            $completees = [];
            if ($quantite > 0) {
                $completees = $this->ctx->attribution()->servir($livreId, $utilisateurId)['completees'];
            }
            $this->ctx->signaler('stock', 'catalogue');

            return ['desallouees' => $desallouees, 'commandes_completees' => $completees];
        });
    }

    /**
     * Inventaire physique : chaque compte remplace le stock physique ; l'écart
     * devient un mouvement « inventaire ».
     *
     * @param array<int, int> $comptes livre_id => exemplaires comptés
     * @return array{ecarts: list<array{livre_id: int, avant: int, apres: int}>, commandes_completees: list<string>, desallouees: list<string>}
     */
    public function inventaire(array $comptes, ?string $note, bool $desallouer, int $utilisateurId): array
    {
        return $this->ctx->base()->transaction(function () use ($comptes, $note, $desallouer, $utilisateurId): array {
            $livres = $this->ctx->catalogue()->livresParIds(array_keys($comptes), true);
            $sousReserve = [];
            foreach ($comptes as $livreId => $compte) {
                $livre = $livres[$livreId] ?? throw ErreurHttp::validation(['lignes' => 'Un des livres de l\'inventaire est introuvable.']);
                if ((int) $livre['suivi_stock'] === 0) {
                    throw ErreurHttp::validation(['lignes' => '« ' . $livre['titre'] . ' » ne suit pas le stock : retirez-le de l\'inventaire.']);
                }
                if ($compte < (int) $livre['stock_reserve'] && $compte < (int) $livre['stock_physique']) {
                    $sousReserve[] = ['livre_id' => $livreId, 'titre' => $livre['titre'], 'physique' => $compte, 'reserve' => (int) $livre['stock_reserve']];
                }
            }
            if ($sousReserve !== [] && !$desallouer) {
                throw self::sousReserve($sousReserve);
            }

            $mouvements = $this->ctx->service(Mouvements::class);
            $ecarts = [];
            $desallouees = [];
            $hausses = [];
            foreach ($comptes as $livreId => $compte) {
                $livre = $livres[$livreId];
                $avant = (int) $livre['stock_physique'];
                if ($compte === $avant) {
                    continue;
                }
                if ($compte < (int) $livre['stock_reserve'] && $compte < $avant) {
                    array_push($desallouees, ...$this->ctx->attribution()->liberer($livreId, $compte, $utilisateurId));
                }
                $this->ctx->base()->executer('UPDATE lib_livres SET stock_physique = ? WHERE id = ?', [$compte, $livreId]);
                $mouvements->noter($livreId, 'inventaire', $compte - $avant, $compte, (int) $livre['cout_moyen_cents'], $utilisateurId, $note);
                $ecarts[] = ['livre_id' => $livreId, 'avant' => $avant, 'apres' => $compte];
                if ($compte > $avant) {
                    $hausses[] = $livreId;
                }
            }
            $completees = [];
            foreach ($hausses as $livreId) {
                array_push($completees, ...$this->ctx->attribution()->servir($livreId, $utilisateurId)['completees']);
            }
            $this->ctx->journal()->noter(Journal::EQUIPE, $utilisateurId, 'stock.inventaire', 'stock', null, [
                'livres' => count($comptes), 'ecarts' => count($ecarts), 'desallouees' => count($desallouees),
            ]);
            if ($ecarts !== []) {
                $this->ctx->signaler('stock', 'catalogue');
            }

            return [
                'ecarts' => $ecarts,
                'commandes_completees' => array_values(array_unique($completees)),
                'desallouees' => array_values(array_unique($desallouees)),
            ];
        });
    }

    /**
     * Recalcule le réservé de tous les livres à partir des lignes, puis sert
     * les précommandes des livres dont le disponible a augmenté.
     *
     * @return list<array{livre_id: int, avant: int, apres: int}>
     */
    public function recalculer(int $utilisateurId): array
    {
        return $this->ctx->base()->transaction(function () use ($utilisateurId): array {
            // Tous les livres verrouillés d'abord, par id croissant, comme toute
            // écriture du stock : lecture verrouillante, jamais une lecture
            // ordinaire avant les verrous (revue securite-gestion G2). Une
            // réservation en cours d'écriture ailleurs est donc validée avant
            // que les quantités allouées soient additionnées.
            $this->ctx->base()->colonne('SELECT id FROM lib_livres ORDER BY id FOR UPDATE');
            $corriges = $this->ctx->attribution()->recalculerReserve();
            foreach ($corriges as $correction) {
                if ($correction['apres'] < $correction['avant']) {
                    $this->ctx->attribution()->servir($correction['livre_id'], $utilisateurId);
                }
            }
            $this->ctx->journal()->noter(Journal::EQUIPE, $utilisateurId, 'stock.recalculer', 'stock', null, ['corriges' => count($corriges)]);
            $this->ctx->signaler('stock', 'catalogue');

            return $corriges;
        });
    }

    /** @param list<array<string, mixed>> $livres */
    private static function sousReserve(array $livres): ErreurHttp
    {
        $message = count($livres) === 1
            ? 'Des exemplaires de « ' . $livres[0]['titre'] . ' » sont réservés pour des commandes. Confirmez pour retirer ces réservations (les commandes les plus récentes repasseront en attente).'
            : 'Des exemplaires de plusieurs livres sont réservés pour des commandes. Confirmez pour retirer ces réservations (les commandes les plus récentes repasseront en attente).';

        return ErreurHttp::conflit($message, 'sous_reserve', ['livres' => $livres]);
    }
}
