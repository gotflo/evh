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
 * Référentiels du catalogue (API 6.3) : auteurs, catégories, collections
 * (simple texte sur les livres) et fournisseurs. Création, renommage,
 * suppression seulement s'ils ne servent nulle part (409 sinon).
 */
final class Referentiels
{
    public function __construct(private readonly Contexte $ctx)
    {
    }

    /** Réponse de la route « referentiels » (sans le « ok »). @return array<string, mixed> */
    public function tout(): array
    {
        $base = $this->ctx->base();

        return [
            'auteurs' => array_map(static fn (array $a) => [
                'id' => (int) $a['id'], 'nom' => $a['nom'], 'slug' => $a['slug'], 'bio' => $a['bio'], 'nb_livres' => (int) $a['nb_livres'],
            ], $base->lignes('SELECT a.*, (SELECT COUNT(*) FROM lib_livres l WHERE l.auteur_id = a.id) AS nb_livres FROM lib_auteurs a ORDER BY a.nom')),
            'categories' => array_map(static fn (array $c) => [
                'id' => (int) $c['id'], 'nom' => $c['nom'], 'slug' => $c['slug'], 'description' => $c['description'],
                'ordre' => (int) $c['ordre'], 'nb_livres' => (int) $c['nb_livres'],
            ], $base->lignes('SELECT c.*, (SELECT COUNT(*) FROM lib_livres l WHERE l.categorie_id = c.id) AS nb_livres FROM lib_categories c ORDER BY c.ordre, c.nom')),
            'collections' => array_map(static fn (array $c) => ['nom' => $c['collection'], 'nb_livres' => (int) $c['n']], $base->lignes(
                "SELECT collection, COUNT(*) AS n FROM lib_livres WHERE collection IS NOT NULL AND collection <> '' GROUP BY collection ORDER BY collection"
            )),
            'fournisseurs' => array_map(self::fournisseur(...), $base->lignes(self::SELECT_FOURNISSEUR . ' ORDER BY f.nom')),
        ];
    }

    private const SELECT_FOURNISSEUR = 'SELECT f.*,
            (SELECT COUNT(*) FROM lib_receptions r WHERE r.fournisseur_id = f.id) AS nb_receptions,
            (SELECT COUNT(*) FROM lib_depenses d WHERE d.fournisseur_id = f.id) AS nb_depenses
          FROM lib_fournisseurs f';

    /** @return array<string, mixed> */
    public static function fournisseur(array $f): array
    {
        return [
            'id' => (int) $f['id'], 'nom' => $f['nom'], 'contact' => $f['contact'], 'courriel' => $f['courriel'],
            'telephone' => $f['telephone'], 'note' => $f['note'],
            'nb_receptions' => (int) ($f['nb_receptions'] ?? 0), 'nb_depenses' => (int) ($f['nb_depenses'] ?? 0),
        ];
    }

    // ---------------------------------------------------------------- auteurs

    /** @param array<string, mixed> $corps @return array<string, mixed> l'auteur enregistré */
    public function enregistrerAuteur(array $corps, int $utilisateurId): array
    {
        $v = new Validateur($corps);
        $id = $v->entier('id', 1, 2147483647, false);
        $nom = $v->texte('nom', 2, 120, true, false, null, 'le nom de l\'auteur');
        $bio = $v->texte('bio', 1, 5000, false, true);
        $v->verifier();
        $slug = self::slugOuErreur((string) $nom);

        $base = $this->ctx->base();
        $id = $this->enregistrer('lib_auteurs', $id, $slug, function (?int $id) use ($base, $nom, $bio, $slug): int {
            $maintenant = Horloge::maintenant();
            if ($id === null) {
                return $base->inserer('lib_auteurs', ['nom' => $nom, 'slug' => $slug, 'bio' => $bio, 'cree_le' => $maintenant, 'modifie_le' => $maintenant]);
            }
            $base->executer('UPDATE lib_auteurs SET nom = ?, slug = ?, bio = ?, modifie_le = ? WHERE id = ?', [$nom, $slug, $bio, $maintenant, $id]);

            return $id;
        }, 'Un auteur porte déjà ce nom.', 'auteur', $utilisateurId);

        $a = $base->ligne('SELECT a.*, (SELECT COUNT(*) FROM lib_livres l WHERE l.auteur_id = a.id) AS nb_livres FROM lib_auteurs a WHERE a.id = ?', [$id]);

        return ['id' => (int) $a['id'], 'nom' => $a['nom'], 'slug' => $a['slug'], 'bio' => $a['bio'], 'nb_livres' => (int) $a['nb_livres']];
    }

    public function supprimerAuteur(int $id, int $utilisateurId): void
    {
        $this->supprimer('lib_auteurs', $id, 'SELECT COUNT(*) FROM lib_livres WHERE auteur_id = ?', 'Cet auteur a encore des livres : changez d\'abord leur auteur.', 'auteur', $utilisateurId);
    }

    // ---------------------------------------------------------------- catégories

    /** @param array<string, mixed> $corps @return array<string, mixed> */
    public function enregistrerCategorie(array $corps, int $utilisateurId): array
    {
        $v = new Validateur($corps);
        $id = $v->entier('id', 1, 2147483647, false);
        $nom = $v->texte('nom', 2, 80, true, false, null, 'le nom de la catégorie');
        $description = $v->texte('description', 1, 500, false, true);
        $ordre = $v->entier('ordre', -1000, 1000, false);
        $v->verifier();
        $slug = self::slugOuErreur((string) $nom);

        $base = $this->ctx->base();
        $id = $this->enregistrer('lib_categories', $id, $slug, function (?int $id) use ($base, $nom, $description, $ordre, $slug): int {
            if ($id === null) {
                return $base->inserer('lib_categories', [
                    'nom' => $nom, 'slug' => $slug, 'description' => $description, 'ordre' => $ordre ?? 0, 'cree_le' => Horloge::maintenant(),
                ]);
            }
            $base->executer(
                'UPDATE lib_categories SET nom = ?, slug = ?, description = ?, ordre = COALESCE(?, ordre) WHERE id = ?',
                [$nom, $slug, $description, $ordre, $id]
            );

            return $id;
        }, 'Une catégorie porte déjà ce nom.', 'categorie', $utilisateurId);

        $c = $base->ligne('SELECT c.*, (SELECT COUNT(*) FROM lib_livres l WHERE l.categorie_id = c.id) AS nb_livres FROM lib_categories c WHERE c.id = ?', [$id]);

        return [
            'id' => (int) $c['id'], 'nom' => $c['nom'], 'slug' => $c['slug'], 'description' => $c['description'],
            'ordre' => (int) $c['ordre'], 'nb_livres' => (int) $c['nb_livres'],
        ];
    }

    public function supprimerCategorie(int $id, int $utilisateurId): void
    {
        $this->supprimer('lib_categories', $id, 'SELECT COUNT(*) FROM lib_livres WHERE categorie_id = ?', 'Cette catégorie contient encore des livres : changez d\'abord leur catégorie.', 'categorie', $utilisateurId);
    }

    // ---------------------------------------------------------------- fournisseurs

    /** @param array<string, mixed> $corps @return array<string, mixed> */
    public function enregistrerFournisseur(array $corps, int $utilisateurId): array
    {
        $v = new Validateur($corps);
        $id = $v->entier('id', 1, 2147483647, false);
        $donnees = [
            'nom' => $v->texte('nom', 2, 120, true, false, null, 'le nom du fournisseur'),
            'contact' => $v->texte('contact', 1, 120, false),
            'courriel' => $v->courriel('courriel', false),
            'telephone' => $v->telephone('telephone', false),
            'note' => $v->texte('note', 1, 1000, false, true),
        ];
        $v->verifier();

        $base = $this->ctx->base();
        $id = $base->transaction(function () use ($base, $id, $donnees, $utilisateurId): int {
            if ($id === null) {
                $id = $base->inserer('lib_fournisseurs', $donnees + ['cree_le' => Horloge::maintenant()]);
            } elseif ($base->executer(
                'UPDATE lib_fournisseurs SET nom = ?, contact = ?, courriel = ?, telephone = ?, note = ? WHERE id = ?',
                [...array_values($donnees), $id]
            ) === 0 && $base->valeur('SELECT id FROM lib_fournisseurs WHERE id = ?', [$id]) === null) {
                throw ErreurHttp::introuvable('Ce fournisseur est introuvable.');
            }
            $this->ctx->journal()->noter(Journal::EQUIPE, $utilisateurId, 'fournisseur.enregistrer', 'fournisseur', $id);
            $this->ctx->signaler('stock');

            return $id;
        });

        return self::fournisseur($base->ligne(self::SELECT_FOURNISSEUR . ' WHERE f.id = ?', [$id]));
    }

    public function supprimerFournisseur(int $id, int $utilisateurId): void
    {
        $this->supprimer(
            'lib_fournisseurs',
            $id,
            'SELECT (SELECT COUNT(*) FROM lib_receptions WHERE fournisseur_id = ?) + (SELECT COUNT(*) FROM lib_depenses WHERE fournisseur_id = ?)',
            'Ce fournisseur apparaît dans des réceptions ou des dépenses : il ne peut pas être supprimé.',
            'fournisseur',
            $utilisateurId,
            2
        );
    }

    // ---------------------------------------------------------------- aides

    private static function slugOuErreur(string $nom): string
    {
        $slug = Catalogue::slug($nom);
        if ($slug === '') {
            throw ErreurHttp::validation(['nom' => 'Le nom doit contenir au moins une lettre ou un chiffre.']);
        }

        return substr($slug, 0, 100);
    }

    /** Création ou renommage, avec refus d'un nom déjà pris (même slug). */
    private function enregistrer(string $table, ?int $id, string $slug, callable $ecriture, string $doublon, string $entite, int $utilisateurId): int
    {
        $base = $this->ctx->base();

        return (int) $base->transaction(function () use ($base, $table, $id, $slug, $ecriture, $doublon, $entite, $utilisateurId): int {
            if ($id !== null && $base->valeur("SELECT id FROM {$table} WHERE id = ? FOR UPDATE", [$id]) === null) {
                throw ErreurHttp::introuvable();
            }
            if ($base->valeur("SELECT id FROM {$table} WHERE slug = ? AND id <> ?", [$slug, $id ?? 0]) !== null) {
                throw ErreurHttp::conflit($doublon, 'doublon');
            }
            try {
                $id = $ecriture($id);
            } catch (\PDOException $e) {
                if (Base::estDoublon($e)) {
                    throw ErreurHttp::conflit($doublon, 'doublon');
                }
                throw $e;
            }
            $this->ctx->journal()->noter(Journal::EQUIPE, $utilisateurId, $entite . '.enregistrer', $entite, $id);
            $this->ctx->signaler('catalogue');

            return $id;
        });
    }

    private function supprimer(string $table, int $id, string $sqlUsage, string $message, string $entite, int $utilisateurId, int $nbParametres = 1): void
    {
        $base = $this->ctx->base();
        $base->transaction(function () use ($base, $table, $id, $sqlUsage, $message, $entite, $utilisateurId, $nbParametres): void {
            if ($base->valeur("SELECT id FROM {$table} WHERE id = ? FOR UPDATE", [$id]) === null) {
                throw ErreurHttp::introuvable();
            }
            if ((int) $base->valeur($sqlUsage, array_fill(0, $nbParametres, $id)) > 0) {
                throw ErreurHttp::conflit($message, 'utilise');
            }
            $base->executer("DELETE FROM {$table} WHERE id = ?", [$id]);
            $this->ctx->journal()->noter(Journal::EQUIPE, $utilisateurId, $entite . '.supprimer', $entite, $id);
            $this->ctx->signaler($entite === 'fournisseur' ? 'stock' : 'catalogue');
        });
    }
}
