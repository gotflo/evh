<?php
declare(strict_types=1);

namespace Evh\Librairie\Gestion;

use Evh\Librairie\Commandes\Commandes;
use Evh\Librairie\Commandes\Paiements;
use Evh\Librairie\Socle\Base;
use Evh\Librairie\Socle\ErreurHttp;
use Evh\Librairie\Socle\Horloge;
use Evh\Librairie\Socle\Journal;
use Evh\Librairie\Socle\Reponse;
use Evh\Librairie\Socle\Validateur;
use Evh\Librairie\Stock\Remises;

/**
 * Commandes dans la gestion (API 6.5) : liste, détail, saisie téléphone,
 * préparation, remise, annulation, notes, messages, paiements, courriels,
 * retours, impression. Toute écriture : verrous (livres, puis commande),
 * version contrôlée (409 « version »), journal, pouls après le COMMIT.
 */
final class CommandesControleur extends ControleurGestion
{
    private const STATUTS_PAIEMENT = ['non_payee', 'partielle', 'payee', 'remboursee'];
    private const MAX_MONTANT = 10_000_000;

    /** GET commandes */
    public function liste(): array
    {
        $pagination = $this->pagination();
        $conditions = [];
        $params = [];
        if (($statut = $this->choixParametre('statut', Commandes::STATUTS)) !== null) {
            $conditions[] = 'c.statut = ?';
            $params[] = $statut;
        }
        if (($paiement = $this->choixParametre('paiement', self::STATUTS_PAIEMENT)) !== null) {
            $conditions[] = 'c.statut_paiement = ?';
            $params[] = $paiement;
        }
        if (($canal = $this->choixParametre('canal', Commandes::CANAUX)) !== null) {
            $conditions[] = 'c.canal = ?';
            $params[] = $canal;
        }
        if (($q = $this->recherche()) !== null) {
            $like = Base::like($q);
            // Un numéro se retrouve quelle que soit sa forme (4185550123 ou 418 555-0123).
            $chiffres = Base::chiffresRecherche($q);
            $conditions[] = "(c.reference LIKE ? OR c.client_courriel LIKE ? OR c.client_telephone LIKE ?
                              OR CONCAT_WS(' ', c.client_prenom, c.client_nom) LIKE ? OR c.client_nom LIKE ?"
                . ($chiffres !== null ? " OR REGEXP_REPLACE(COALESCE(c.client_telephone, ''), '[^0-9]', '') LIKE ?" : '') . ')';
            array_push($params, $like, $like, $like, $like, $like);
            if ($chiffres !== null) {
                $params[] = '%' . $chiffres . '%';
            }
        }
        if (($du = $this->dateParametre('du')) !== null) {
            $conditions[] = 'c.cree_le >= ?';
            $params[] = $du . ' 00:00:00';
        }
        if (($au = $this->dateParametre('au')) !== null) {
            $conditions[] = 'c.cree_le <= ?';
            $params[] = $au . ' 23:59:59';
        }
        $ordre = $this->choixParametre('tri', ['recentes', 'anciennes']) === 'anciennes' ? 'ASC' : 'DESC';
        $where = $conditions === [] ? '' : ' WHERE ' . implode(' AND ', $conditions);

        $base = $this->ctx->base();
        $total = (int) $base->valeur('SELECT COUNT(*) FROM lib_commandes c' . $where, $params);
        $commandes = $base->lignes(
            'SELECT c.* FROM lib_commandes c' . $where . " ORDER BY c.cree_le {$ordre}, c.id {$ordre} LIMIT " . $pagination['par_page'] . ' OFFSET ' . $pagination['decalage'],
            $params
        );
        $compteurs = array_fill_keys(Commandes::STATUTS, 0);
        foreach ($base->lignes('SELECT statut, COUNT(*) AS n FROM lib_commandes GROUP BY statut') as $ligne) {
            $compteurs[$ligne['statut']] = (int) $ligne['n'];
        }
        $compteurs['non_vues'] = (int) $base->valeur('SELECT COUNT(*) FROM lib_commandes WHERE vue_le IS NULL');
        $compteurs['messages_non_lus'] = (int) $base->valeur("SELECT COUNT(*) FROM lib_messages WHERE auteur = 'client' AND lu_le IS NULL");

        return [
            'commandes' => $this->vue()->resumes($commandes),
            'pagination' => self::infosPagination($pagination, $total),
            'compteurs' => $compteurs,
        ];
    }

    /** GET commandes/detail (première ouverture : vue_le ; messages du client lus avec commandes.gerer) */
    public function detail(): array
    {
        $id = $this->idParametre();
        $commandes = $this->ctx->commandes();
        $commande = $commandes->charger($id) ?? throw ErreurHttp::introuvable('Cette commande est introuvable.');
        if ($commande['vue_le'] === null
            && $this->ctx->base()->executer('UPDATE lib_commandes SET vue_le = ? WHERE id = ? AND vue_le IS NULL', [Horloge::maintenant(), $id]) > 0) {
            $this->ctx->signaler('commandes');
        }
        if ($this->peut('commandes.gerer')) {
            $this->ctx->messages()->marquerLus($id);
        }

        return ['commande' => $this->commande($id)];
    }

    /** GET commandes/impression (statut=prete ou ids=1,2,3) */
    public function impression(): array
    {
        $base = $this->ctx->base();
        $idsTexte = $this->requete->parametre('ids');
        if ($idsTexte !== null && $idsTexte !== '') {
            if (!preg_match('/^[0-9]{1,10}(,[0-9]{1,10}){0,99}$/', $idsTexte)) {
                throw ErreurHttp::validation(['ids' => 'Liste de commandes illisible (100 au plus).']);
            }
            $ids = array_values(array_unique(array_map('intval', explode(',', $idsTexte))));
            $lignes = $base->lignes('SELECT * FROM lib_commandes WHERE id IN (' . Base::marques(count($ids)) . ') ORDER BY cree_le, id', $ids);
        } else {
            $statut = $this->choixParametre('statut', Commandes::STATUTS) ?? Commandes::PRETE;
            $lignes = $base->lignes('SELECT * FROM lib_commandes WHERE statut = ? ORDER BY cree_le, id LIMIT 200', [$statut]);
        }
        $vue = $this->vue();

        return ['commandes' => array_map(fn (array $c) => $vue->gestion($c, $this->identite), $lignes)];
    }

    /** POST commandes/creer (saisie téléphone, idempotente) */
    public function creer(): Reponse
    {
        $corps = $this->corps();
        $v = $this->validateur();
        $notifier = $v->booleen('notifier', true);
        $noteInterne = $v->texte('note_interne', 1, 2000, false, true);
        $v->verifier();
        $courriel = $corps['client']['courriel'] ?? null;
        $aCourriel = is_string($courriel) && trim($courriel) !== '';
        $creation = $this->ctx->creation();
        try {
            $donnees = $creation->validerCorps($corps, $notifier, !$aCourriel);
        } catch (ErreurHttp $e) {
            if ($e->statut === 422 && !$aCourriel && isset($e->erreurs['telephone']) && !isset($corps['client']['telephone'])) {
                throw ErreurHttp::validation($e->erreurs + ['courriel' => 'Il faut au moins un courriel ou un téléphone pour joindre le client.']);
            }
            throw $e;
        }
        $resultat = $creation->creer($donnees, $corps, [
            'canal' => 'telephone',
            'route' => 'commandes/creer',
            'utilisateur_id' => $this->moi(),
            'notifier' => $notifier,
            'note_interne' => $noteInterne,
            'ignorer_fermeture' => true,
        ]);

        // 201 à la création, 200 au rejeu (même clé, même corps : API.md, « Idempotence »).
        return Reponse::json(['commande' => $this->commande($resultat['id'])], $resultat['rejeu'] ? 200 : 201);
    }

    /** POST commandes/preparer */
    public function preparer(): array
    {
        $v = $this->validateur();
        $id = $v->entier('id', 1, 2147483647);
        $version = $v->entier('version', 1, 2147483647);
        $partielle = $v->booleen('partielle');
        $notifier = $v->booleen('notifier', true);
        $v->verifier();

        $this->marquerPrete((int) $id, $version, $partielle, $notifier);

        return ['commande' => $this->commande((int) $id)];
    }

    /** POST commandes/preparer-groupe */
    public function preparerGroupe(): array
    {
        $v = $this->validateur();
        $ids = $v->liste('ids', 1, 100, 'ids', 'Choisissez entre 1 et 100 commandes.') ?? [];
        $notifier = $v->booleen('notifier', true);
        foreach ($ids as $id) {
            if (!is_int($id) || $id < 1) {
                $v->erreur('ids', 'Liste de commandes illisible.');
                break;
            }
        }
        $v->verifier();

        $modifiees = [];
        $refusees = [];
        foreach (array_values(array_unique($ids)) as $id) {
            $commande = $this->ctx->commandes()->charger($id);
            if ($commande === null) {
                $refusees[] = ['reference' => null, 'raison' => 'Commande introuvable.'];
                continue;
            }
            try {
                $this->marquerPrete($id, null, false, $notifier);
                $modifiees[] = $commande['reference'];
            } catch (ErreurHttp $e) {
                $refusees[] = ['reference' => $commande['reference'], 'raison' => $e->getMessage()];
            }
        }

        return ['modifiees' => $modifiees, 'refusees' => $refusees];
    }

    /** POST commandes/remettre */
    public function remettre(): array
    {
        $v = $this->validateur();
        $id = $v->entier('id', 1, 2147483647);
        $version = $v->entier('version', 1, 2147483647);
        $demandes = $v->present('lignes') ? $this->quantitesParLigne($v, 0) : null;
        $v->verifier();

        $this->ctx->service(Remises::class)->remettre((int) $id, (int) $version, $demandes, $this->moi());

        return ['commande' => $this->commande((int) $id)];
    }

    /** POST commandes/annuler (idempotent) */
    public function annuler(): array
    {
        $corps = $this->corps();
        $v = $this->validateur();
        $cle = $v->uuid('cle_idempotence');
        $id = $v->entier('id', 1, 2147483647);
        $version = $v->entier('version', 1, 2147483647);
        $motif = $v->texte('motif', 2, 500, true, true, null, 'le motif de l\'annulation');
        $notifier = $v->booleen('notifier', true);
        $remboursement = null;
        if ($v->present('remboursement')) {
            $remboursement = [
                'mode' => $v->choix('remboursement.mode', Paiements::MODES, true, 'remboursement'),
                'montant_cents' => $v->entier('remboursement.montant_cents', 0, self::MAX_MONTANT, true, 'remboursement'),
                'reference' => $v->texte('remboursement.reference', 1, 80, false, false, 'remboursement'),
            ];
        }
        $v->verifier();

        $this->ctx->annulation()->annuler((int) $id, [
            'acteur' => Journal::EQUIPE,
            'utilisateur_id' => $this->moi(),
            'motif' => $motif,
            'notifier' => $notifier,
            'version' => $version,
            'peut_rembourser' => $this->peut('commandes.annuler_payee') && $this->peut('paiements.rembourser'),
            'remboursement' => $remboursement,
            'cle_idempotence' => $cle,
            'corps' => $corps,
            'route' => 'commandes/annuler',
        ]);

        return ['commande' => $this->commande((int) $id)];
    }

    /** POST commandes/note */
    public function note(): array
    {
        $v = $this->validateur();
        $id = $v->entier('id', 1, 2147483647);
        $note = $v->texte('note_interne', 1, 2000, false, true);
        $v->verifier();

        $base = $this->ctx->base();
        $base->transaction(function () use ($base, $id, $note): void {
            $this->ctx->commandes()->charger((int) $id, true) ?? throw ErreurHttp::introuvable('Cette commande est introuvable.');
            $base->executer('UPDATE lib_commandes SET note_interne = ? WHERE id = ?', [$note, $id]);
            $this->ctx->commandes()->toucher((int) $id);
            $this->ctx->journal()->noter(Journal::EQUIPE, $this->moi(), 'commande.note', 'commande', (int) $id);
            $this->ctx->signaler('commandes');
        });

        return [];
    }

    /** POST commandes/message */
    public function message(): Reponse
    {
        $v = $this->validateur();
        $id = $v->entier('id', 1, 2147483647);
        $texte = $v->texte('texte', 1, 2000, true, true, null, 'votre message');
        $notifier = $v->booleen('notifier', true);
        $v->verifier();

        $this->ctx->messages()->ajouterEquipe((int) $id, $this->moi(), (string) $texte, $notifier);

        return Reponse::json(['commande' => $this->commande((int) $id)], 201);
    }

    /** POST commandes/paiement (idempotent ; remboursement : paiements.rembourser) */
    public function paiement(): array
    {
        $corps = $this->corps();
        $v = $this->validateur();
        $cle = $v->uuid('cle_idempotence');
        $commandeId = $v->entier('commande_id', 1, 2147483647);
        $type = $v->choix('type', Paiements::TYPES);
        $mode = $v->choix('mode', Paiements::MODES);
        $montant = $v->entier('montant_cents', 1, self::MAX_MONTANT);
        $recuLe = $v->date('recu_le', false);
        $reference = $v->texte('reference', 1, 80, false);
        $note = $v->texte('note', 1, 500, false, true);
        $recuCourriel = $v->booleen('recu_courriel');
        $v->verifier();
        if ($type === 'remboursement') {
            $this->exiger('paiements.rembourser');
        }

        $moi = $this->moi();
        $this->ctx->idempotence()->executer($cle, 'commandes/paiement', $corps, $moi, 'paiement', function () use ($commandeId, $type, $mode, $montant, $recuLe, $reference, $note, $recuCourriel, $moi): int {
            $commandes = $this->ctx->commandes();
            $commande = $commandes->charger((int) $commandeId, true) ?? throw ErreurHttp::introuvable('Cette commande est introuvable.');
            if ($type === 'encaissement') {
                // Lignes et paiements relus sous verrou : le reste à payer est celui du dernier état validé.
                $reste = max(0, Commandes::du($commande, $commandes->lignes((int) $commandeId, true)) - $commandes->totauxPaiements((int) $commandeId, true)['net']);
                if ($montant > $reste) {
                    throw ErreurHttp::validation(['montant_cents' => $reste === 0
                        ? 'Cette commande est déjà entièrement payée.'
                        : 'Le montant dépasse le reste à payer (' . Paiements::dollars($reste) . ').']);
                }
            }
            $paiementId = $this->ctx->paiements()->enregistrer((int) $commandeId, (string) $type, (string) $mode, (int) $montant, [
                'recu_le' => $recuLe,
                'reference' => $reference,
                'note' => $note,
                'utilisateur_id' => $moi,
            ]);
            if ($recuCourriel && $type === 'encaissement' && $commande['client_courriel'] !== null) {
                $this->ctx->courriels()->mettreEnFile('paiement', (string) $commande['client_courriel'], ['commande_id' => (int) $commandeId], ['paiement_id' => $paiementId]);
            }

            return $paiementId;
        });

        return ['commande' => $this->commande((int) $commandeId)];
    }

    /** POST commandes/paiement/annuler (contre-écriture datée du jour, idempotente) */
    public function annulerPaiement(): array
    {
        $corps = $this->corps();
        $v = $this->validateur();
        $cle = $v->uuid('cle_idempotence');
        $paiementId = $v->entier('paiement_id', 1, 2147483647);
        $motif = $v->texte('motif', 2, 500, true, true, null, 'le motif de l\'annulation');
        $v->verifier();

        $moi = $this->moi();
        $commandeId = null;
        $this->ctx->idempotence()->executer($cle, 'commandes/paiement/annuler', $corps, $moi, 'paiement', function () use ($paiementId, $motif, $moi, &$commandeId): int {
            $commandeId = $this->ctx->paiements()->annuler((int) $paiementId, (string) $motif, $moi);

            return (int) $paiementId;
        });
        $commandeId ??= (int) $this->ctx->base()->valeur('SELECT commande_id FROM lib_paiements WHERE id = ?', [$paiementId]);

        return ['commande' => $this->commande((int) $commandeId)];
    }

    /** POST commandes/courriel (confirmation ou prete ; 5 envois par heure et par commande) */
    public function courriel(): array
    {
        $v = $this->validateur();
        $id = $v->entier('id', 1, 2147483647);
        $type = $v->choix('type', ['confirmation', 'prete']);
        $v->verifier();

        $commande = $this->ctx->commandes()->charger((int) $id) ?? throw ErreurHttp::introuvable('Cette commande est introuvable.');
        if ($commande['client_courriel'] === null) {
            throw ErreurHttp::conflit("Cette commande n'a pas d'adresse courriel.", 'etat');
        }
        $partielle = $commande['statut'] === Commandes::EN_ATTENTE && (int) $commande['partie_prete'] === 1;
        if ($type === 'prete' && $commande['statut'] !== Commandes::PRETE && !$partielle) {
            throw ErreurHttp::conflit("Cette commande n'est pas prête : ce courriel n'a pas lieu d'être.", 'etat');
        }
        $this->ctx->limiteur()->exiger('courriel-commande', (string) $id, 5, 3600, 'Plusieurs courriels sont déjà partis pour cette commande. Réessayez dans une heure.');
        $this->ctx->base()->transaction(function () use ($id, $type, $commande, $partielle): void {
            $this->ctx->courriels()->mettreEnFile((string) $type, (string) $commande['client_courriel'], ['commande_id' => (int) $id], $type === 'prete' ? ['partielle' => $partielle] : []);
            $this->ctx->journal()->noter(Journal::EQUIPE, $this->moi(), 'commande.courriel', 'commande', (int) $id, ['type' => $type]);
            $this->ctx->signaler('commandes');
        });

        return [];
    }

    /** POST commandes/retour (idempotent ; remboursement : paiements.rembourser) */
    public function retour(): array
    {
        $corps = $this->corps();
        $v = $this->validateur();
        $cle = $v->uuid('cle_idempotence');
        $id = $v->entier('id', 1, 2147483647);
        $version = $v->entier('version', 1, 2147483647);
        $demandes = $this->quantitesParLigne($v, 1);
        $remettreEnStock = $v->booleen('remettre_en_stock', true);
        $remboursement = null;
        if ($v->present('remboursement')) {
            $remboursement = [
                'mode' => (string) $v->choix('remboursement.mode', Paiements::MODES, true, 'remboursement'),
                'montant_cents' => (int) $v->entier('remboursement.montant_cents', 0, self::MAX_MONTANT, true, 'remboursement'),
            ];
        }
        if ($demandes === []) {
            $v->erreur('lignes', 'Indiquez au moins un exemplaire rapporté.');
        }
        $v->verifier();
        if ($remboursement !== null && $remboursement['montant_cents'] > 0) {
            $this->exiger('paiements.rembourser');
        }

        $moi = $this->moi();
        $remises = $this->ctx->service(Remises::class);
        // Livres lus avant la transaction : aucune lecture ordinaire avant les verrous.
        $livreIds = $remises->livresDe((int) $id);
        $this->ctx->idempotence()->executer($cle, 'commandes/retour', $corps, $moi, 'commande', function () use ($remises, $livreIds, $id, $version, $demandes, $remettreEnStock, $remboursement, $moi): int {
            $remises->retourner((int) $id, (int) $version, $demandes, $remettreEnStock, $remboursement, $moi, $livreIds);

            return (int) $id;
        });

        return ['commande' => $this->commande((int) $id)];
    }

    // ---------------------------------------------------------------- aides

    /**
     * Marque une commande prête (ou sa partie disponible) dans une transaction.
     * Sans version (préparation groupée) : pas de contrôle de version.
     */
    private function marquerPrete(int $id, ?int $version, bool $partielle, bool $notifier): void
    {
        $remises = $this->ctx->service(Remises::class);
        // Livres lus avant la transaction ; tout le reste est relu sous verrou.
        $livreIds = $remises->livresDe($id);
        $this->ctx->base()->transaction(function () use ($remises, $livreIds, $id, $version, $partielle, $notifier): void {
            $commande = $remises->verrouiller($id, $livreIds);
            Remises::verifierVersion($commande, $version);
            $lignes = $this->ctx->commandes()->lignes($id, true);
            $allouee = array_sum(array_map(static fn (array $l) => (int) $l['quantite_allouee'], $lignes));
            $statut = $commande['statut'];
            $maintenant = Horloge::maintenant();

            if ($partielle) {
                if ($statut !== Commandes::EN_ATTENTE || $allouee === 0) {
                    throw ErreurHttp::conflit($statut === Commandes::RECUE
                        ? 'Tous les livres de cette commande sont là : marquez-la prête en entier.'
                        : "Aucune partie de cette commande n'est prête à remettre.", 'etat');
                }
                if ((int) $commande['partie_prete'] === 1) {
                    throw ErreurHttp::conflit('La partie disponible de cette commande est déjà marquée prête.', 'etat');
                }
                $this->ctx->base()->executer('UPDATE lib_commandes SET partie_prete = 1 WHERE id = ?', [$id]);
            } else {
                if ($statut === Commandes::EN_ATTENTE) {
                    throw ErreurHttp::conflit('Des livres de cette commande attendent encore du stock. Préparez la partie disponible, ou attendez la réception.', 'attente');
                }
                if ($statut !== Commandes::RECUE) {
                    throw ErreurHttp::conflit(match ($statut) {
                        Commandes::PRETE => 'Cette commande est déjà marquée prête.',
                        Commandes::REMISE => 'Cette commande a déjà été remise.',
                        default => 'Cette commande est annulée.',
                    }, 'etat');
                }
                $this->ctx->base()->executer('UPDATE lib_commandes SET marquee_prete = 1, prete_le = ? WHERE id = ?', [$maintenant, $id]);
            }
            // recalculer garde partie_prete tant que la commande attend du stock.
            $commande = $this->ctx->commandes()->recalculer($id);
            $this->ctx->journal()->noter(Journal::EQUIPE, $this->moi(), 'commande.preparer', 'commande', $id, ['partielle' => $partielle]);
            if ($notifier && $commande['client_courriel'] !== null) {
                $this->ctx->courriels()->mettreEnFile('prete', (string) $commande['client_courriel'], ['commande_id' => $id], ['partielle' => $partielle]);
            }
            $this->ctx->signaler('commandes');
        });
    }

    /**
     * Quantités par ligne [{ligne_id, quantite}] du corps.
     *
     * @return array<int, int> ligne_id => quantité
     */
    private function quantitesParLigne(Validateur $v, int $minimum): array
    {
        $lignes = $v->liste('lignes', 1, 100, 'lignes', 'Indiquez les livres concernés.') ?? [];
        $demandes = [];
        foreach ($lignes as $ligne) {
            $l = new Validateur(is_array($ligne) ? $ligne : []);
            $ligneId = $l->entier('ligne_id', 1, 2147483647);
            $quantite = $l->entier('quantite', $minimum, 999);
            if ($l->aDesErreurs()) {
                $v->erreur('lignes', 'Une des quantités est illisible.');
                return [];
            }
            if (isset($demandes[$ligneId])) {
                $v->erreur('lignes', 'Un même livre apparaît deux fois.');
                return [];
            }
            if ($quantite > 0) {
                $demandes[(int) $ligneId] = (int) $quantite;
            }
        }

        return $demandes;
    }

    /** @return array<string, mixed> CommandeGestion */
    private function commande(int $id): array
    {
        $commande = $this->ctx->commandes()->charger($id) ?? throw ErreurHttp::introuvable('Cette commande est introuvable.');

        return $this->vue()->gestion($commande, $this->identite);
    }

    private function vue(): VueCommande
    {
        return $this->ctx->service(VueCommande::class);
    }
}
