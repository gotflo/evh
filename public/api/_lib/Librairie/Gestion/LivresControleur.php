<?php
declare(strict_types=1);

namespace Evh\Librairie\Gestion;

use Evh\Librairie\Catalogue\Catalogue;
use Evh\Librairie\Catalogue\Edition;
use Evh\Librairie\Catalogue\ImportCsv;
use Evh\Librairie\Socle\ErreurHttp;
use Evh\Librairie\Socle\Reponse;
use Evh\Librairie\Stock\Mouvements;

/**
 * Catalogue de la gestion (API 6.3) : livres, couvertures, statuts, livre du
 * moment, duplication, import CSV.
 */
final class LivresControleur extends ControleurGestion
{
    private const DISPONIBILITES = [
        Catalogue::EN_STOCK, Catalogue::STOCK_LIMITE, Catalogue::PRECOMMANDE, Catalogue::A_PARAITRE, Catalogue::EPUISE, Catalogue::DISPONIBLE,
    ];

    /** GET livres */
    public function liste(): array
    {
        $edition = $this->edition();
        $categorie = $this->requete->parametreEntier('categorie_id');
        $auteur = $this->requete->parametreEntier('auteur_id');
        $livres = $edition->liste([
            'q' => $this->recherche(),
            'statut' => $this->choixParametre('statut', Edition::STATUTS),
            'disponibilite' => $this->choixParametre('disponibilite', self::DISPONIBILITES),
            'categorie_id' => $categorie !== null && $categorie > 0 ? $categorie : null,
            'auteur_id' => $auteur !== null && $auteur > 0 ? $auteur : null,
        ]);

        return ['livres' => $edition->objets($livres, $this->voitCouts())];
    }

    /** GET livres/detail */
    public function detail(): array
    {
        $livre = $this->ctx->catalogue()->livre($this->idParametre()) ?? throw ErreurHttp::introuvable('Ce livre est introuvable.');
        $couts = $this->voitCouts();

        return [
            'livre' => $this->edition()->objet($livre, $couts),
            'mouvements' => $this->ctx->service(Mouvements::class)->derniers((int) $livre['id'], 20, $couts),
            'doublons' => $this->edition()->doublons((string) $livre['titre'], $livre['auteur_id'] === null ? null : (int) $livre['auteur_id'], (int) $livre['id']),
        ];
    }

    /** POST livres/enregistrer (création 201, modification 200) */
    public function enregistrer(): Reponse
    {
        $corps = $this->corps();
        $edition = $this->edition();
        $creation = !array_key_exists('id', $corps) || $corps['id'] === null;
        $donnees = $edition->valider($corps, $creation);
        if ($creation) {
            $resultat = $edition->creer($donnees, $this->moi());
            $id = $resultat['id'];
            $avertissements = $resultat['avertissements'];
        } else {
            $id = (int) $donnees['id'];
            $avertissements = $edition->modifier($donnees, $this->moi(), $this->voitCouts());
        }

        return Reponse::json(['livre' => $this->livre($id), 'avertissements' => $avertissements], $creation ? 201 : 200);
    }

    /** POST livres/couverture (multipart : id, fichier) */
    public function couverture(): array
    {
        $id = (int) ($this->requete->champ('id') ?? '');
        if ($id < 1) {
            throw ErreurHttp::validation(['id' => 'Livre inconnu.']);
        }
        $fichier = $this->requete->fichier('fichier');
        if ($fichier === null || $fichier['error'] === UPLOAD_ERR_NO_FILE) {
            throw ErreurHttp::validation(['fichier' => "Aucune image n'a été reçue."]);
        }
        if (in_array($fichier['error'], [UPLOAD_ERR_INI_SIZE, UPLOAD_ERR_FORM_SIZE], true)) {
            throw ErreurHttp::validation(['fichier' => 'Cette image est trop lourde (8 Mo au maximum).']);
        }
        if ($fichier['error'] !== UPLOAD_ERR_OK || !is_uploaded_file($fichier['tmp_name'])) {
            throw ErreurHttp::validation(['fichier' => "L'image n'a pas été reçue en entier. Réessayez."]);
        }
        $this->edition()->changerCouverture($id, $fichier['tmp_name'], $this->moi());

        return ['livre' => $this->livre($id)];
    }

    /** POST livres/couverture/retirer */
    public function retirerCouverture(): array
    {
        $id = $this->idCorps();
        $this->edition()->retirerCouverture($id, $this->moi());

        return ['livre' => $this->livre($id)];
    }

    /** POST livres/statut */
    public function statut(): array
    {
        $v = $this->validateur();
        $ids = $v->liste('ids', 1, 500, 'ids', 'Choisissez entre 1 et 500 livres.') ?? [];
        $statut = $v->choix('statut', Edition::STATUTS);
        $propres = [];
        foreach ($ids as $id) {
            if (!is_int($id) || $id < 1) {
                $v->erreur('ids', 'Liste de livres illisible.');
                break;
            }
            $propres[$id] = $id;
        }
        $v->verifier();

        return ['modifies' => $this->edition()->changerStatut(array_values($propres), (string) $statut, $this->moi())];
    }

    /** POST livres/vedette ({"id": null} pour aucun) */
    public function vedette(): array
    {
        $v = $this->validateur();
        $id = $v->entier('id', 1, 2147483647, false);
        $v->verifier();
        $this->edition()->choisirVedette($id, $this->moi());

        return [];
    }

    /** POST livres/dupliquer */
    public function dupliquer(): Reponse
    {
        $id = $this->edition()->dupliquer($this->idCorps(), $this->moi());

        return Reponse::json(['livre' => $this->livre($id)], 201);
    }

    /** POST livres/import/apercu (multipart : fichier) */
    public function importApercu(): array
    {
        $fichier = $this->requete->fichier('fichier');
        if ($fichier === null || $fichier['error'] === UPLOAD_ERR_NO_FILE) {
            throw ErreurHttp::validation(['fichier' => "Aucun fichier n'a été reçu."]);
        }
        if (in_array($fichier['error'], [UPLOAD_ERR_INI_SIZE, UPLOAD_ERR_FORM_SIZE], true) || $fichier['size'] > ImportCsv::MAX_OCTETS) {
            throw ErreurHttp::validation(['fichier' => 'Le fichier dépasse 1 Mo. Découpez-le en plusieurs parties.']);
        }
        if ($fichier['error'] !== UPLOAD_ERR_OK || !is_uploaded_file($fichier['tmp_name'])) {
            throw ErreurHttp::validation(['fichier' => "Le fichier n'a pas été reçu en entier. Réessayez."]);
        }

        return $this->ctx->service(ImportCsv::class)->apercu($fichier['tmp_name']);
    }

    /** POST livres/import/valider (idempotent : cle_idempotence exigée, API 8) */
    public function importValider(): array
    {
        $corps = $this->corps();
        $v = $this->validateur();
        $lignes = $v->liste('lignes', 1, ImportCsv::MAX_LIGNES, 'lignes', 'Choisissez entre 1 et ' . ImportCsv::MAX_LIGNES . ' livres à importer.');
        $cle = $v->uuid('cle_idempotence');
        $v->verifier();

        return ['crees' => $this->ctx->service(ImportCsv::class)->valider($lignes ?? [], (string) $cle, $corps, $this->moi())];
    }

    private function edition(): Edition
    {
        return $this->ctx->service(Edition::class);
    }

    /** @return array<string, mixed> LivreGestion */
    private function livre(int $id): array
    {
        $livre = $this->ctx->catalogue()->livre($id) ?? throw ErreurHttp::introuvable('Ce livre est introuvable.');

        return $this->edition()->objet($livre, $this->voitCouts());
    }
}
