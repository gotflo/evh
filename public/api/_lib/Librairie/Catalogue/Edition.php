<?php
declare(strict_types=1);

namespace Evh\Librairie\Catalogue;

use Evh\Librairie\Socle\Base;
use Evh\Librairie\Socle\Contexte;
use Evh\Librairie\Socle\ErreurHttp;
use Evh\Librairie\Socle\Horloge;
use Evh\Librairie\Socle\Journal;
use Evh\Librairie\Socle\Validateur;

/**
 * Édition du catalogue par l'équipe (API 6.3) : objet LivreGestion, liste,
 * création et modification (version, 409), couverture, statut, livre du
 * moment, duplication, détection des doublons (même titre et même auteur).
 */
final class Edition
{
    public const STATUTS = ['brouillon', 'publie', 'archive'];
    public const PRIX_MAX = 500000;

    /** Colonnes reprises telles quelles à la création, à la modification et (sauf l'ISBN) à la duplication. */
    private const COPIABLES = [
        'sous_titre', 'auteur_id', 'categorie_id', 'collection', 'tome', 'editeur', 'isbn', 'pages', 'langue', 'format',
        'date_sortie', 'description', 'prix_cents', 'prix_barre_cents', 'cout_moyen_cents', 'seuil_alerte', 'suivi_stock',
        'precommande_ouverte', 'limite_par_commande',
    ];

    public function __construct(private readonly Contexte $ctx)
    {
    }

    // ---------------------------------------------------------------- lecture

    /**
     * Objets LivreGestion de plusieurs livres (compteurs chargés en deux requêtes).
     *
     * @param list<array<string, mixed>> $livres lignes de Catalogue::SELECT
     * @return list<array<string, mixed>>
     */
    public function objets(array $livres, bool $couts): array
    {
        $compteurs = $this->compteurs(array_map(static fn (array $l) => (int) $l['id'], $livres));

        return array_map(fn (array $l) => $this->objet($l, $couts, $compteurs[(int) $l['id']] ?? null), $livres);
    }

    /** Objet LivreGestion. @return array<string, mixed> */
    public function objet(array $livre, bool $couts, ?array $compteurs = null): array
    {
        $compteurs ??= $this->compteurs([(int) $livre['id']])[(int) $livre['id']] ?? ['en_attente' => 0, 'alertes' => 0];
        $objet = $this->ctx->catalogue()->fiche($livre, false);
        $objet['limite_par_commande'] = $livre['limite_par_commande'] === null ? null : (int) $livre['limite_par_commande'];

        return $objet + [
            'statut' => $livre['statut'],
            'suivi_stock' => (int) $livre['suivi_stock'] === 1,
            'precommande_ouverte' => (int) $livre['precommande_ouverte'] === 1,
            'stock_physique' => (int) $livre['stock_physique'],
            'stock_reserve' => (int) $livre['stock_reserve'],
            'disponible' => Catalogue::disponible($livre),
            'seuil_alerte' => (int) $livre['seuil_alerte'],
            'cout_moyen_cents' => $couts ? (int) $livre['cout_moyen_cents'] : null,
            'en_attente' => $compteurs['en_attente'] ?? 0,
            'alertes_en_attente' => $compteurs['alertes'] ?? 0,
            'version' => (int) $livre['version'],
            'cree_le' => Horloge::iso($livre['cree_le']),
            'modifie_le' => Horloge::iso($livre['modifie_le']),
            'auteur_id' => $livre['auteur_id'] === null ? null : (int) $livre['auteur_id'],
            'categorie_id' => $livre['categorie_id'] === null ? null : (int) $livre['categorie_id'],
        ];
    }

    /**
     * Exemplaires en précommande et personnes en liste d'attente, par livre.
     *
     * @param list<int> $ids
     * @return array<int, array{en_attente: int, alertes: int}>
     */
    public function compteurs(array $ids): array
    {
        $resultat = [];
        foreach ($ids as $id) {
            $resultat[$id] = ['en_attente' => 0, 'alertes' => 0];
        }
        if ($ids === []) {
            return $resultat;
        }
        $base = $this->ctx->base();
        $marques = Base::marques(count($ids));
        foreach ($base->lignes(
            "SELECT cl.livre_id, SUM(cl.quantite - cl.quantite_allouee - cl.quantite_remise - cl.quantite_annulee) AS n
               FROM lib_commande_lignes cl JOIN lib_commandes c ON c.id = cl.commande_id
              WHERE c.statut <> 'annulee' AND cl.livre_id IN ({$marques})
              GROUP BY cl.livre_id",
            $ids
        ) as $ligne) {
            $resultat[(int) $ligne['livre_id']]['en_attente'] = max(0, (int) $ligne['n']);
        }
        foreach ($base->lignes(
            "SELECT livre_id, COUNT(*) AS n FROM lib_alertes
              WHERE notifiee_le IS NULL AND retiree_le IS NULL AND livre_id IN ({$marques})
              GROUP BY livre_id",
            $ids
        ) as $ligne) {
            $resultat[(int) $ligne['livre_id']]['alertes'] = (int) $ligne['n'];
        }

        return $resultat;
    }

    /**
     * Livres filtrés (sans pagination), triés par titre.
     *
     * @param array{q?: ?string, statut?: ?string, disponibilite?: ?string, categorie_id?: ?int, auteur_id?: ?int} $filtres
     * @return list<array<string, mixed>>
     */
    public function liste(array $filtres): array
    {
        $conditions = [];
        $params = [];
        if (!empty($filtres['q'])) {
            $like = Base::like($filtres['q']);
            $conditions[] = '(l.titre LIKE ? OR l.sous_titre LIKE ? OR l.isbn LIKE ? OR l.collection LIKE ? OR a.nom LIKE ? OR l.editeur LIKE ?)';
            array_push($params, $like, $like, Base::like((string) preg_replace('/[\s-]+/', '', $filtres['q'])), $like, $like, $like);
        }
        if (!empty($filtres['statut'])) {
            $conditions[] = 'l.statut = ?';
            $params[] = $filtres['statut'];
        }
        if (!empty($filtres['categorie_id'])) {
            $conditions[] = 'l.categorie_id = ?';
            $params[] = (int) $filtres['categorie_id'];
        }
        if (!empty($filtres['auteur_id'])) {
            $conditions[] = 'l.auteur_id = ?';
            $params[] = (int) $filtres['auteur_id'];
        }
        $sql = Catalogue::SELECT . ($conditions === [] ? '' : ' WHERE ' . implode(' AND ', $conditions)) . ' ORDER BY l.titre, l.id';
        $livres = $this->ctx->base()->lignes($sql, $params);
        if (!empty($filtres['disponibilite'])) {
            $livres = array_values(array_filter($livres, static fn (array $l) => Catalogue::disponibilite($l) === $filtres['disponibilite']));
        }

        return $livres;
    }

    /**
     * Livres au titre proche (même titre une fois simplifié) et du même auteur.
     *
     * @return list<array{id: int, titre: string}>
     */
    public function doublons(string $titre, ?int $auteurId, ?int $sauf = null): array
    {
        return self::doublonsDans($this->indexTitres(), $titre, $auteurId, $sauf);
    }

    /**
     * Tout le catalogue rangé par titre simplifié, lu en une requête : l'aperçu
     * d'un import cherche les doublons de ses 500 lignes dans le même index.
     *
     * @return array<string, list<array{id: int, titre: string, auteur_id: ?int}>>
     */
    public function indexTitres(): array
    {
        $index = [];
        foreach ($this->ctx->base()->lignes('SELECT id, titre, auteur_id FROM lib_livres ORDER BY id') as $ligne) {
            $index[Catalogue::slug((string) $ligne['titre'])][] = [
                'id' => (int) $ligne['id'],
                'titre' => (string) $ligne['titre'],
                'auteur_id' => $ligne['auteur_id'] === null ? null : (int) $ligne['auteur_id'],
            ];
        }

        return $index;
    }

    /**
     * Doublons possibles d'un titre dans un index (indexTitres) : même titre
     * simplifié et, si l'auteur est connu, même auteur ou livre sans auteur.
     *
     * @param array<string, list<array{id: int, titre: string, auteur_id: ?int}>> $index
     * @return list<array{id: int, titre: string}>
     */
    public static function doublonsDans(array $index, string $titre, ?int $auteurId, ?int $sauf = null): array
    {
        $cle = Catalogue::slug($titre);
        if ($cle === '') {
            return [];
        }
        $trouves = [];
        foreach ($index[$cle] ?? [] as $livre) {
            if ($livre['id'] === $sauf || ($auteurId !== null && $livre['auteur_id'] !== null && $livre['auteur_id'] !== $auteurId)) {
                continue;
            }
            $trouves[] = ['id' => $livre['id'], 'titre' => $livre['titre']];
        }

        return $trouves;
    }

    // ---------------------------------------------------------------- écriture

    /**
     * Valide le corps de livres/enregistrer.
     *
     * @param array<string, mixed> $corps
     * @return array<string, mixed> colonnes propres (et « id », « version », « slug » éventuels)
     */
    public function valider(array $corps, bool $creation): array
    {
        $v = new Validateur($corps);
        $d = [
            'titre' => $v->texte('titre', 1, 200, true, false, null, 'le titre'),
            'sous_titre' => $v->texte('sous_titre', 1, 200, false),
            'auteur_id' => $v->entier('auteur_id', 1, 2147483647, false),
            'categorie_id' => $v->entier('categorie_id', 1, 2147483647, false),
            'collection' => $v->texte('collection', 1, 120, false),
            'tome' => $v->entier('tome', 1, 999, false),
            'editeur' => $v->texte('editeur', 1, 120, false),
            'isbn' => self::isbn($v),
            'pages' => $v->entier('pages', 1, 10000, false),
            'langue' => $v->texte('langue', 2, 5, false) ?? 'fr',
            'format' => $v->texte('format', 1, 60, false),
            'date_sortie' => $v->date('date_sortie', false),
            'description' => $v->texte('description', 1, 10000, false, true),
            // Prix facultatif : sans lui, le site affiche « Prix à confirmer ».
            'prix_cents' => $v->entier('prix_cents', 0, self::PRIX_MAX, false),
            'prix_barre_cents' => $v->entier('prix_barre_cents', 1, self::PRIX_MAX, false),
            'seuil_alerte' => $v->entier('seuil_alerte', 0, 1000, false) ?? 3,
            'suivi_stock' => $v->booleen('suivi_stock', true),
            'precommande_ouverte' => $v->booleen('precommande_ouverte', true),
            'limite_par_commande' => $v->entier('limite_par_commande', 1, 999, false),
            'statut' => $v->choix('statut', self::STATUTS, false) ?? 'brouillon',
            'vedette' => $v->booleen('vedette'),
        ];
        if (!preg_match('/^[a-z]{2,5}$/', (string) $d['langue'])) {
            $v->erreur('langue', 'Langue inconnue.');
        }
        if ($d['date_sortie'] !== null && ($d['date_sortie'] < '1900-01-01' || $d['date_sortie'] > (string) (((int) date('Y')) + 10) . '-12-31')) {
            $v->erreur('date_sortie', 'Cette date de sortie semble fausse.');
        }
        if ($d['prix_barre_cents'] !== null && $d['prix_cents'] !== null && $d['prix_barre_cents'] <= $d['prix_cents']) {
            $v->erreur('prix_barre_cents', 'Le prix barré doit être plus élevé que le prix de vente.');
        }
        if ($d['prix_barre_cents'] !== null && $d['prix_cents'] === null && !isset($v->erreurs()['prix_cents'])) {
            $v->erreur('prix_barre_cents', 'Entrez d\'abord le prix de vente.');
        }
        if ($creation) {
            $d['cout_moyen_cents'] = $v->entier('cout_moyen_cents', 0, self::PRIX_MAX, false) ?? 0;
        } else {
            $d['id'] = $v->entier('id', 1, 2147483647);
            $d['version'] = $v->entier('version', 1, 2147483647);
        }
        if ($v->present('slug')) {
            $slug = $v->texte('slug', 1, 190, false);
            if ($slug !== null && !preg_match('/^[a-z0-9]+(-[a-z0-9]+)*$/', $slug)) {
                $v->erreur('slug', 'Lettres minuscules sans accent, chiffres et tirets seulement.');
            }
            $d['slug'] = $slug;
        }
        $v->verifier();

        $base = $this->ctx->base();
        if ($d['auteur_id'] !== null && $base->valeur('SELECT id FROM lib_auteurs WHERE id = ?', [$d['auteur_id']]) === null) {
            throw ErreurHttp::validation(['auteur_id' => 'Cet auteur est introuvable.']);
        }
        if ($d['categorie_id'] !== null && $base->valeur('SELECT id FROM lib_categories WHERE id = ?', [$d['categorie_id']]) === null) {
            throw ErreurHttp::validation(['categorie_id' => 'Cette catégorie est introuvable.']);
        }

        return $d;
    }

    /**
     * Crée un livre.
     *
     * @param array<string, mixed> $d résultat de valider(..., true)
     * @return array{id: int, avertissements: list<string>}
     */
    public function creer(array $d, int $utilisateurId, string $action = 'livre.creer'): array
    {
        $base = $this->ctx->base();
        $avertissements = $this->avertissements($d['titre'], $d['auteur_id'], null, $d['isbn'] ?? null);

        $id = $base->transaction(function () use ($base, $d, $utilisateurId, $action): int {
            $maintenant = Horloge::maintenant();
            $slug = $d['slug'] ?? null;
            if ($slug !== null && $this->slugPris($slug, null)) {
                throw ErreurHttp::validation(['slug' => 'Cette adresse est déjà utilisée par un autre livre.']);
            }
            $slug ??= $this->slugLibre((string) $d['titre'], null);
            if ($d['vedette']) {
                $base->executer('UPDATE lib_livres SET vedette = 0, version = version + 1 WHERE vedette = 1');
            }
            $colonnes = array_intersect_key($d, array_flip([...self::COPIABLES, 'titre', 'statut', 'vedette']));
            $id = $base->inserer('lib_livres', $colonnes + [
                'slug' => $slug,
                'stock_physique' => 0,
                'stock_reserve' => 0,
                'version' => 1,
                'cree_le' => $maintenant,
                'modifie_le' => $maintenant,
                'publie_le' => $d['statut'] === 'publie' ? $maintenant : null,
            ]);
            $this->ctx->journal()->noter(Journal::EQUIPE, $utilisateurId, $action, 'livre', $id, ['statut' => $d['statut'], 'prix_cents' => $d['prix_cents']]);
            $this->ctx->signaler('catalogue', 'stock');

            return $id;
        });

        return ['id' => $id, 'avertissements' => $avertissements];
    }

    /**
     * Modifie un livre (version exigée : 409 si quelqu'un l'a changé entre-temps).
     *
     * @param array<string, mixed> $d résultat de valider(..., false)
     * @return list<string> avertissements
     */
    public function modifier(array $d, int $utilisateurId, bool $couts): array
    {
        $base = $this->ctx->base();
        $id = (int) $d['id'];
        $avertissements = $this->avertissements($d['titre'], $d['auteur_id'], $id, $d['isbn'] ?? null);

        $base->transaction(function () use ($base, $d, $id, $utilisateurId, $couts): void {
            $livre = $this->ctx->catalogue()->livresParIds([$id], true)[$id] ?? throw ErreurHttp::introuvable('Ce livre est introuvable.');
            if ((int) $livre['version'] !== (int) $d['version']) {
                throw ErreurHttp::conflit("Ce livre vient d'être modifié par quelqu'un d'autre.", 'version', ['actuel' => $this->objet($livre, $couts)]);
            }
            if ((int) $livre['suivi_stock'] === 1 && !$d['suivi_stock']) {
                $attente = $this->compteurs([$id])[$id]['en_attente'];
                if ((int) $livre['stock_reserve'] > 0 || $attente > 0) {
                    throw ErreurHttp::conflit('Des exemplaires de ce livre sont réservés ou attendus par des commandes : le suivi du stock ne peut pas être retiré pour le moment.', 'etat');
                }
            }
            $slug = $livre['slug'];
            if (isset($d['slug']) && $d['slug'] !== null && $d['slug'] !== $livre['slug']) {
                if ($this->slugPris($d['slug'], $id)) {
                    throw ErreurHttp::validation(['slug' => 'Cette adresse est déjà utilisée par un autre livre.']);
                }
                $slug = $d['slug'];
            }
            $statut = $d['statut'];
            $vedette = $d['vedette'] && $statut !== 'archive';
            if ($vedette && (int) $livre['vedette'] !== 1) {
                $base->executer('UPDATE lib_livres SET vedette = 0, version = version + 1 WHERE vedette = 1 AND id <> ?', [$id]);
            }
            $nouveau = array_intersect_key($d, array_flip(array_diff(self::COPIABLES, ['cout_moyen_cents']))) + [
                'titre' => $d['titre'],
                'statut' => $statut,
                'vedette' => $vedette ? 1 : 0,
                'slug' => $slug,
            ];
            $changes = [];
            foreach ($nouveau as $colonne => $valeur) {
                $actuel = $livre[$colonne];
                $propre = is_bool($valeur) ? (int) $valeur : $valeur;
                if ((string) ($actuel ?? "\0") !== (string) ($propre ?? "\0")) {
                    $changes[] = $colonne;
                }
                $nouveau[$colonne] = $propre;
            }
            $maintenant = Horloge::maintenant();
            $assignations = implode(', ', array_map(static fn (string $c) => $c . ' = ?', array_keys($nouveau)));
            $base->executer(
                'UPDATE lib_livres SET ' . $assignations . ', publie_le = COALESCE(publie_le, ?), version = version + 1, modifie_le = ? WHERE id = ?',
                [...array_values($nouveau), $statut === 'publie' ? $maintenant : null, $maintenant, $id]
            );
            if (in_array('prix_cents', $changes, true)) {
                $this->ctx->journal()->noter(Journal::EQUIPE, $utilisateurId, 'livre.prix', 'livre', $id, ['avant' => Catalogue::prix($livre), 'apres' => $nouveau['prix_cents']]);
                // Les réservations prises avant que le prix soit fixé le reçoivent maintenant.
                if ($nouveau['prix_cents'] !== null) {
                    $this->ctx->commandes()->fixerPrix($id, (int) $nouveau['prix_cents'], $utilisateurId);
                }
            }
            if (in_array('statut', $changes, true)) {
                $this->ctx->journal()->noter(Journal::EQUIPE, $utilisateurId, 'livre.statut', 'livre', $id, ['statut' => $statut]);
            }
            $autres = array_values(array_diff($changes, ['prix_cents', 'statut']));
            if ($autres !== []) {
                $this->ctx->journal()->noter(Journal::EQUIPE, $utilisateurId, 'livre.modifier', 'livre', $id, ['champs' => $autres]);
            }
            $this->ctx->signaler('catalogue', 'stock');
            // Disponibilité qui change (date de sortie, précommandes, suivi) : la liste d'attente peut être prévenue.
            if ($statut === 'publie') {
                $this->ctx->attribution()->servir($id, $utilisateurId);
            }
        });

        return $avertissements;
    }

    /** Change le statut de plusieurs livres. Renvoie le nombre de livres modifiés. @param list<int> $ids */
    public function changerStatut(array $ids, string $statut, int $utilisateurId): int
    {
        $base = $this->ctx->base();

        return (int) $base->transaction(function () use ($base, $ids, $statut, $utilisateurId): int {
            $livres = $this->ctx->catalogue()->livresParIds($ids, true);
            $maintenant = Horloge::maintenant();
            $modifies = 0;
            foreach ($livres as $id => $livre) {
                if ($livre['statut'] === $statut) {
                    continue;
                }
                $base->executer(
                    'UPDATE lib_livres SET statut = ?, vedette = IF(? = ?, 0, vedette), publie_le = COALESCE(publie_le, ?), version = version + 1, modifie_le = ? WHERE id = ?',
                    [$statut, $statut, 'archive', $statut === 'publie' ? $maintenant : null, $maintenant, $id]
                );
                $this->ctx->journal()->noter(Journal::EQUIPE, $utilisateurId, 'livre.statut', 'livre', $id, ['statut' => $statut]);
                $modifies++;
            }
            if ($modifies > 0) {
                $this->ctx->signaler('catalogue');
            }

            return $modifies;
        });
    }

    /** Choisit le livre du moment (null : aucun, la vitrine choisit seule). */
    public function choisirVedette(?int $id, int $utilisateurId): void
    {
        $base = $this->ctx->base();
        $base->transaction(function () use ($base, $id, $utilisateurId): void {
            if ($id !== null) {
                $livre = $this->ctx->catalogue()->livresParIds([$id], true)[$id] ?? throw ErreurHttp::introuvable('Ce livre est introuvable.');
                if ($livre['statut'] !== 'publie') {
                    throw ErreurHttp::conflit('Publiez d\'abord ce livre pour en faire le livre du moment.', 'etat');
                }
            }
            $maintenant = Horloge::maintenant();
            $base->executer('UPDATE lib_livres SET vedette = 0, version = version + 1, modifie_le = ? WHERE vedette = 1 AND id <> ?', [$maintenant, $id ?? 0]);
            if ($id !== null) {
                $base->executer('UPDATE lib_livres SET vedette = 1, version = version + 1, modifie_le = ? WHERE id = ? AND vedette = 0', [$maintenant, $id]);
            }
            $this->ctx->journal()->noter(Journal::EQUIPE, $utilisateurId, 'livre.vedette', $id === null ? null : 'livre', $id);
            $this->ctx->signaler('catalogue');
        });
    }

    /** Copie un livre en brouillon (stock 0, sans couverture ni livre du moment). Renvoie l'id créé. */
    public function dupliquer(int $id, int $utilisateurId): int
    {
        $livre = $this->ctx->catalogue()->livre($id) ?? throw ErreurHttp::introuvable('Ce livre est introuvable.');
        // Sans l'ISBN : chaque livre a le sien, et la caisse retrouve un livre par son code-barres.
        $donnees = array_intersect_key($livre, array_flip(array_diff(self::COPIABLES, ['isbn'])));
        $donnees['titre'] = mb_substr($livre['titre'] . ' (copie)', 0, 200);
        $donnees['statut'] = 'brouillon';
        $donnees['vedette'] = false;

        return $this->creer($donnees, $utilisateurId, 'livre.dupliquer')['id'];
    }

    /** Remplace la couverture d'un livre par l'image envoyée (traitée par le socle). */
    public function changerCouverture(int $id, string $fichier, int $utilisateurId): void
    {
        if ($this->ctx->catalogue()->livre($id) === null) {
            throw ErreurHttp::introuvable('Ce livre est introuvable.');
        }
        $couvertures = $this->ctx->couvertures();
        $produit = $couvertures->traiter($id, $fichier);
        try {
            $ancienne = $this->ecrireCouverture($id, $produit['couverture'], $produit['couverture_couleur'], $produit['couverture_ratio'], $utilisateurId, 'livre.couverture');
        } catch (\Throwable $e) {
            $couvertures->supprimerFichiers($produit['couverture']);
            throw $e;
        }
        $couvertures->supprimerFichiers($ancienne);
    }

    public function retirerCouverture(int $id, int $utilisateurId): void
    {
        if ($this->ctx->catalogue()->livre($id) === null) {
            throw ErreurHttp::introuvable('Ce livre est introuvable.');
        }
        $ancienne = $this->ecrireCouverture($id, null, null, null, $utilisateurId, 'livre.couverture_retiree');
        $this->ctx->couvertures()->supprimerFichiers($ancienne);
    }

    /** @return string|null base de l'ancienne couverture */
    private function ecrireCouverture(int $id, ?string $base, ?string $couleur, ?float $ratio, int $utilisateurId, string $action): ?string
    {
        $bd = $this->ctx->base();

        return $bd->transaction(function () use ($bd, $id, $base, $couleur, $ratio, $utilisateurId, $action): ?string {
            $ancienne = $bd->valeur('SELECT couverture FROM lib_livres WHERE id = ? FOR UPDATE', [$id]);
            $bd->executer(
                'UPDATE lib_livres SET couverture = ?, couverture_couleur = ?, couverture_ratio = ?, version = version + 1, modifie_le = ? WHERE id = ?',
                [$base, $couleur, $ratio === null ? null : number_format($ratio, 3, '.', ''), Horloge::maintenant(), $id]
            );
            $this->ctx->journal()->noter(Journal::EQUIPE, $utilisateurId, $action, 'livre', $id);
            $this->ctx->signaler('catalogue');

            return is_string($ancienne) ? $ancienne : null;
        });
    }

    // ---------------------------------------------------------------- aides

    /** @return list<string> */
    private function avertissements(string $titre, ?int $auteurId, ?int $sauf, ?string $isbn = null): array
    {
        $avertissements = array_map(
            static fn (array $d) => 'Un livre au titre proche existe déjà : « ' . $d['titre'] . ' ».',
            $this->doublons($titre, $auteurId, $sauf)
        );
        // Deux livres au même ISBN : le code-barres lu en caisse ne saurait pas lequel vendre.
        if ($isbn !== null && $isbn !== '') {
            $autre = $this->ctx->base()->valeur('SELECT titre FROM lib_livres WHERE isbn = ? AND id <> ? ORDER BY id LIMIT 1', [$isbn, $sauf ?? 0]);
            if ($autre !== null) {
                $avertissements[] = 'Ce numéro ISBN est déjà celui de « ' . $autre . ' ». Vérifiez-le : en caisse, le code-barres doit désigner un seul livre.';
            }
        }

        return $avertissements;
    }

    private function slugPris(string $slug, ?int $sauf): bool
    {
        return $this->ctx->base()->valeur('SELECT id FROM lib_livres WHERE slug = ? AND id <> ?', [$slug, $sauf ?? 0]) !== null;
    }

    /** Slug tiré du titre, rendu unique par un suffixe (-2, -3...). */
    private function slugLibre(string $titre, ?int $sauf): string
    {
        $racine = Catalogue::slug($titre);
        if ($racine === '') {
            $racine = 'livre';
        }
        $racine = rtrim(substr($racine, 0, 180), '-');
        $slug = $racine;
        for ($n = 2; $this->slugPris($slug, $sauf); $n++) {
            $slug = $racine . '-' . $n;
        }

        return $slug;
    }

    /** ISBN facultatif : 10 ou 13 caractères une fois les tirets et espaces retirés, clé de contrôle vérifiée. */
    private static function isbn(Validateur $v): ?string
    {
        $brut = $v->texte('isbn', 1, 20, false);
        if ($brut === null) {
            return null;
        }
        $isbn = strtoupper((string) preg_replace('/[\s-]+/', '', $brut));
        if (!self::isbnValide($isbn)) {
            $v->erreur('isbn', "Cet ISBN n'est pas valide (10 ou 13 chiffres, vérifiez les chiffres saisis).");
            return null;
        }

        return $isbn;
    }

    public static function isbnValide(string $isbn): bool
    {
        if (preg_match('/^[0-9]{13}$/', $isbn)) {
            $somme = 0;
            for ($i = 0; $i < 12; $i++) {
                $somme += (int) $isbn[$i] * ($i % 2 === 0 ? 1 : 3);
            }

            return (10 - $somme % 10) % 10 === (int) $isbn[12];
        }
        if (preg_match('/^[0-9]{9}[0-9X]$/', $isbn)) {
            $somme = 0;
            for ($i = 0; $i < 10; $i++) {
                $somme += ($isbn[$i] === 'X' ? 10 : (int) $isbn[$i]) * (10 - $i);
            }

            return $somme % 11 === 0;
        }

        return false;
    }
}
