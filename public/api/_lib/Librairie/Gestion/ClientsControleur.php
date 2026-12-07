<?php
declare(strict_types=1);

namespace Evh\Librairie\Gestion;

use Evh\Librairie\Clients\GestionClients;
use Evh\Librairie\Socle\ErreurHttp;

/**
 * Clients, fils de messages et listes d'attente (API 6.7).
 */
final class ClientsControleur extends ControleurGestion
{
    /** GET clients */
    public function liste(): array
    {
        $pagination = $this->pagination();
        $resultat = $this->service()->liste($this->recherche(), $pagination['par_page'], $pagination['decalage']);

        return ['clients' => $resultat['clients'], 'pagination' => self::infosPagination($pagination, $resultat['total'])];
    }

    /** GET clients/detail */
    public function detail(): array
    {
        $detail = $this->service()->detail($this->idParametre());

        return [
            'client' => $detail['client'],
            'commandes' => $this->ctx->service(VueCommande::class)->resumes($detail['commandes']),
            'alertes' => $detail['alertes'],
        ];
    }

    /** POST clients/note */
    public function note(): array
    {
        $v = $this->validateur();
        $id = $v->entier('id', 1, 2147483647);
        $note = $v->texte('note_interne', 1, 2000, false, true);
        $v->verifier();
        $this->service()->noter((int) $id, $note, $this->moi());

        return [];
    }

    /** POST clients/anonymiser */
    public function anonymiser(): array
    {
        $v = $this->validateur();
        $id = $v->entier('id', 1, 2147483647);
        $confirmation = $v->brut('confirmation');
        if ($confirmation !== GestionClients::CONFIRMATION) {
            $v->erreur('confirmation', 'Écrivez ANONYMISER en majuscules pour confirmer.');
        }
        $v->verifier();
        $this->service()->anonymiser((int) $id, $this->moi());

        return [];
    }

    /** GET messages (?non_lus=1) */
    public function messages(): array
    {
        return ['fils' => $this->service()->fils($this->requete->parametre('non_lus') === '1')];
    }

    /** GET alertes */
    public function alertes(): array
    {
        return ['livres' => $this->service()->alertes()];
    }

    /** POST alertes/notifier */
    public function notifier(): array
    {
        $v = $this->validateur();
        $livreId = $v->entier('livre_id', 1, 2147483647);
        $v->verifier();

        return ['en_file' => $this->service()->notifier((int) $livreId, $this->moi())];
    }

    private function service(): GestionClients
    {
        return $this->ctx->service(GestionClients::class);
    }
}
