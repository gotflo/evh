<?php
declare(strict_types=1);

namespace Evh\Librairie\Gestion;

use Evh\Librairie\Socle\Controleur;
use Evh\Librairie\Socle\ErreurHttp;
use Evh\Librairie\Socle\Horloge;

/**
 * Outils communs aux contrôleurs de la gestion : pagination,
 * période (du, au), visibilité des coûts, identifiant de la personne connectée.
 */
abstract class ControleurGestion extends Controleur
{
    protected const PAR_PAGE = 25;
    protected const PAR_PAGE_MAX = 100;

    /** @return array{page: int, par_page: int, decalage: int} */
    protected function pagination(int $parDefaut = self::PAR_PAGE): array
    {
        $page = max(1, min(100000, $this->requete->parametreEntier('page') ?? 1));
        $parPage = $this->requete->parametreEntier('par_page') ?? $parDefaut;
        $parPage = max(1, min(self::PAR_PAGE_MAX, $parPage));

        return ['page' => $page, 'par_page' => $parPage, 'decalage' => ($page - 1) * $parPage];
    }

    /** @return array{page: int, par_page: int, total: int, pages: int} */
    protected static function infosPagination(array $pagination, int $total): array
    {
        return [
            'page' => $pagination['page'],
            'par_page' => $pagination['par_page'],
            'total' => $total,
            'pages' => max(1, (int) ceil($total / $pagination['par_page'])),
        ];
    }

    /**
     * Date facultative lue dans l'adresse (AAAA-MM-JJ), ou 422.
     */
    protected function dateParametre(string $nom): ?string
    {
        $valeur = $this->requete->parametre($nom);
        if ($valeur === null || $valeur === '') {
            return null;
        }
        if (!Horloge::dateValide($valeur)) {
            throw ErreurHttp::validation([$nom => "Cette date n'est pas valide (format AAAA-MM-JJ)."]);
        }

        return $valeur;
    }

    /**
     * Période du, au (dates incluses). Par défaut : du premier du mois à
     * aujourd'hui. Au plus 5 ans d'écart.
     *
     * @return array{du: string, au: string}
     */
    protected function periode(?string $duDefaut = null, ?string $auDefaut = null): array
    {
        $du = $this->dateParametre('du') ?? $duDefaut ?? date('Y-m-01');
        $au = $this->dateParametre('au') ?? $auDefaut ?? Horloge::aujourdhui();
        if ($du > $au) {
            throw ErreurHttp::validation(['au' => 'La date de fin doit suivre la date de début.']);
        }
        if (Horloge::joursEntre($du, $au) > 1830) {
            throw ErreurHttp::validation(['au' => 'Choisissez une période de cinq ans au plus.']);
        }

        return ['du' => $du, 'au' => $au];
    }

    /** Coûts et valeurs du stock visibles (compta.voir ou stock.gerer). */
    protected function voitCouts(): bool
    {
        return $this->peut('compta.voir') || $this->peut('stock.gerer');
    }

    /** Identifiant de la personne connectée (toujours présent sur une route avec session). */
    protected function moi(): int
    {
        return (int) $this->utilisateurId();
    }

    /** Texte de recherche (?q=), nettoyé et borné, ou null. */
    protected function recherche(): ?string
    {
        $q = $this->requete->parametre('q');
        if ($q === null) {
            return null;
        }
        $q = mb_substr(trim((string) preg_replace('/\s+/u', ' ', $q)), 0, 100);

        return $q === '' || !mb_check_encoding($q, 'UTF-8') ? null : $q;
    }

    /** Choix facultatif lu dans l'adresse, ou 422 s'il n'est pas dans la liste. @param list<string> $valeurs */
    protected function choixParametre(string $nom, array $valeurs): ?string
    {
        $valeur = $this->requete->parametre($nom);
        if ($valeur === null || $valeur === '') {
            return null;
        }
        if (!in_array($valeur, $valeurs, true)) {
            throw ErreurHttp::validation([$nom => 'Choisissez une option dans la liste.']);
        }

        return $valeur;
    }
}
