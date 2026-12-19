<?php
declare(strict_types=1);

namespace Evh\Librairie\Gestion;

use Evh\Librairie\Socle\Controleur;
use Evh\Librairie\Socle\Horloge;
use Evh\Librairie\Socle\Reponse;

/**
 * Pouls de la gestion (API 6.2), interrogé toutes les 4 s quand l'onglet est
 * visible : compteurs du fichier, plus une seule requête SQL pour les
 * nombres à afficher. Réponse 304 vide quand rien n'a changé.
 */
final class PoulsControleur extends Controleur
{
    public function pouls(): Reponse
    {
        $pouls = $this->ctx->pouls()->lire();
        $nombres = $this->ctx->base()->ligne(
            "SELECT (SELECT COUNT(*) FROM lib_commandes WHERE vue_le IS NULL) AS non_vues,
                    (SELECT COUNT(*) FROM lib_commandes WHERE statut = 'recue') AS a_preparer,
                    (SELECT COUNT(*) FROM lib_messages WHERE auteur = 'client' AND lu_le IS NULL) AS messages_non_lus,
                    (SELECT MAX(id) FROM lib_commandes WHERE canal <> 'comptoir') AS derniere_id"
        );
        $derniere = null;
        if ($nombres['derniere_id'] !== null) {
            $commande = $this->ctx->base()->ligne(
                'SELECT id, reference, client_prenom, client_nom, total_cents, cree_le,
                        EXISTS (SELECT 1 FROM lib_commande_lignes l WHERE l.commande_id = lib_commandes.id AND l.prix_unitaire_cents IS NULL) AS sans_prix
                   FROM lib_commandes WHERE id = ?',
                [(int) $nombres['derniere_id']]
            );
            $derniere = [
                'id' => (int) $commande['id'],
                'reference' => $commande['reference'],
                'client' => trim(($commande['client_prenom'] ?? '') . ' ' . ($commande['client_nom'] ?? '')),
                // Sans montant tant qu'un prix manque : l'avis à l'écran ne dit pas « 0,00 $ ».
                'total_cents' => (int) $commande['sans_prix'] === 1 ? null : (int) $commande['total_cents'],
                'cree_le' => Horloge::iso($commande['cree_le']),
            ];
        }

        $donnees = [
            'commandes' => $pouls['commandes'],
            'catalogue' => $pouls['catalogue'],
            'stock' => $pouls['stock'],
            'compta' => $pouls['compta'],
            'reglages' => $pouls['reglages'],
            'equipe' => $pouls['equipe'],
            'messages' => $pouls['messages'],
            'non_vues' => (int) $nombres['non_vues'],
            'a_preparer' => (int) $nombres['a_preparer'],
            'messages_non_lus' => (int) $nombres['messages_non_lus'],
            'jour' => Horloge::aujourdhui(),
            'derniere' => $derniere,
        ];
        $etag = '"' . substr(hash('sha256', $pouls['epoque'] . '|' . json_encode($donnees)), 0, 32) . '"';
        $entetes = ['ETag' => $etag, 'Cache-Control' => 'no-cache'];
        if ($this->requete->siAucuneCorrespondance() === $etag) {
            return Reponse::vide(304, $entetes);
        }

        return Reponse::json($donnees, 200, $entetes);
    }
}
