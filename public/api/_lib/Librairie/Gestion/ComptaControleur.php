<?php
declare(strict_types=1);

namespace Evh\Librairie\Gestion;

use Evh\Librairie\Commandes\Paiements;
use Evh\Librairie\Compta\Compta;
use Evh\Librairie\Compta\Depenses;
use Evh\Librairie\Exports\Csv;
use Evh\Librairie\Socle\ErreurHttp;
use Evh\Librairie\Socle\Reponse;

/**
 * Comptabilité et exports (API 6.8).
 */
final class ComptaControleur extends ControleurGestion
{
    /** GET compta/resume */
    public function resume(): array
    {
        $periode = $this->periode();

        return $this->ctx->service(Compta::class)->resume($periode['du'], $periode['au']);
    }

    /** GET compta/paiements */
    public function paiements(): array
    {
        $periode = $this->periode();
        $pagination = $this->pagination();
        $resultat = $this->ctx->service(Compta::class)->paiements([
            'du' => $periode['du'],
            'au' => $periode['au'],
            'mode' => $this->choixParametre('mode', Paiements::MODES),
            'type' => $this->choixParametre('type', Paiements::TYPES),
        ], $pagination['par_page'], $pagination['decalage']);

        return [
            'paiements' => $resultat['paiements'],
            'pagination' => self::infosPagination($pagination, $resultat['total']),
            'totaux' => $resultat['totaux'],
        ];
    }

    /** GET compta/depenses */
    public function depenses(): array
    {
        $periode = $this->periode();
        $pagination = $this->pagination();
        $resultat = $this->depensesService()->liste([
            'du' => $periode['du'],
            'au' => $periode['au'],
            'categorie' => $this->choixParametre('categorie', Compta::CATEGORIES),
        ], $pagination['par_page'], $pagination['decalage']);

        return [
            'depenses' => $resultat['depenses'],
            'pagination' => self::infosPagination($pagination, $resultat['total']),
            'total_cents' => $resultat['total_cents'],
        ];
    }

    /** POST compta/depenses/enregistrer (multipart, idempotent) */
    public function enregistrerDepense(): Reponse
    {
        $champs = [];
        foreach (['cle_idempotence', 'date', 'categorie', 'libelle', 'montant_cents', 'mode', 'fournisseur_id', 'reference'] as $nom) {
            $champs[$nom] = $this->requete->champ($nom);
        }
        $resultat = $this->depensesService()->enregistrer($champs, $this->requete->fichier('piece'), $this->moi());

        return Reponse::json(['depense' => $this->depensesService()->charger($resultat['id'])], $resultat['rejeu'] ? 200 : 201);
    }

    /** POST compta/depenses/annuler (idempotent) */
    public function annulerDepense(): array
    {
        $corps = $this->corps();
        $v = $this->validateur();
        $cle = $v->uuid('cle_idempotence');
        $id = $v->entier('id', 1, 2147483647);
        $motif = $v->texte('motif', 2, 500, true, true, null, 'le motif de l\'annulation');
        $v->verifier();
        $this->depensesService()->annuler((int) $id, (string) $motif, $cle, $corps, $this->moi());

        return [];
    }

    /** GET compta/piece (téléchargement) */
    public function piece(): Reponse
    {
        return $this->depensesService()->piece($this->idParametre());
    }

    /** GET export (type=clients : clients.gerer ; autres : exports ; coordonnées des clients : clients.gerer) */
    public function export(): Reponse
    {
        $type = $this->requete->parametre('type');
        if (!is_string($type) || !in_array($type, Csv::TYPES, true)) {
            throw ErreurHttp::validation(['type' => "Type d'export inconnu."]);
        }
        $this->exiger($type === 'clients' ? 'clients.gerer' : 'exports');
        $periode = $this->periode();

        return $this->ctx->service(Csv::class)->exporter($type, $periode['du'], $periode['au'], $this->moi(), $this->peut('clients.gerer'));
    }

    private function depensesService(): Depenses
    {
        return $this->ctx->service(Depenses::class);
    }
}
