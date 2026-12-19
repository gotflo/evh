<?php
declare(strict_types=1);

namespace Evh\Librairie\Courriels;

use Evh\Librairie\Catalogue\Catalogue;
use Evh\Librairie\Commandes\Commandes;
use Evh\Librairie\Socle\Contexte;
use Evh\Librairie\Socle\Horloge;
use Evh\Librairie\Socle\Permissions;
use Evh\Librairie\Socle\Securite;
use Evh\MailMessage;

/**
 * Gabarits de tous les courriels de la librairie (API 7), rendus au moment
 * de l'envoi. Chaque courriel est composé de blocs, rendus une fois en HTML
 * (toutes les valeurs échappées) et une fois en texte brut.
 *
 * Blocs : ['texte', s], ['reference', libellé, valeur], ['livres', lignes, totaux],
 * ['encadre', titre, list<s>], ['bouton', url, libellé], ['citation', s],
 * ['petit', s], ['signature'], ['bouton2', url, libellé] (bouton secondaire),
 * ['liste', titre, list<array{0: texte, 1: ?url}>].
 */
final class Gabarits
{
    private const MOIS = [
        1 => 'janvier', 'février', 'mars', 'avril', 'mai', 'juin',
        'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre',
    ];

    private const MODES = [
        'comptant' => 'comptant',
        'carte' => 'carte',
        'interac' => 'Interac',
        'cheque' => 'chèque',
        'autre' => 'autre mode',
    ];

    private const FISCAL = "Reçu de vente. Ce document n'est pas un reçu pour fins d'impôt.";

    /** Commande du courriel en cours de rendu : identifiant signé et adresse de réponse. */
    private ?int $commandeEnCours = null;

    public function __construct(private readonly Contexte $ctx)
    {
    }

    /** Courriel de la file, ou null s'il n'a plus d'objet. */
    public function rendreFile(array $courriel): ?MailMessage
    {
        $destinataire = (string) $courriel['destinataire'];
        if (str_ends_with($destinataire, '.invalid')) {
            return null;
        }
        $p = json_decode((string) ($courriel['parametres'] ?? ''), true);
        $p = is_array($p) ? $p : [];

        if ($courriel['type'] === 'alerte_dispo') {
            return $this->alerteDispo($destinataire, (int) $courriel['alerte_id']);
        }
        if (in_array($courriel['type'], GabaritsEquipe::TYPES, true)) {
            // Identifiant non signé : la réponse d'un membre ne part jamais au client.
            return $this->ctx->service(GabaritsEquipe::class)->rendre(
                (string) $courriel['type'],
                $destinataire,
                $p,
                $courriel['commande_id'] === null ? null : (int) $courriel['commande_id']
            );
        }

        $commande = $courriel['commande_id'] === null ? null : $this->ctx->commandes()->charger((int) $courriel['commande_id']);
        if ($commande === null) {
            return null;
        }

        $this->commandeEnCours = (int) $commande['id'];
        try {
            return $this->rendreCommande((string) $courriel['type'], $destinataire, $commande, $p);
        } finally {
            $this->commandeEnCours = null;
        }
    }

    /** @param array<string, mixed> $commande @param array<string, mixed> $p */
    private function rendreCommande(string $type, string $destinataire, array $commande, array $p): ?MailMessage
    {
        return match ($type) {
            'confirmation' => $this->confirmation($destinataire, $commande),
            'equipe_nouvelle' => $this->equipeNouvelle($destinataire, $commande),
            'prete' => $this->prete($destinataire, $commande, (bool) ($p['partielle'] ?? false)),
            'annulee' => $this->annulee($destinataire, $commande, (string) ($p['par'] ?? 'equipe'), (int) ($p['rembourse_cents'] ?? 0), (string) ($p['rembourse_mode'] ?? '')),
            'paiement' => $this->paiement($destinataire, $commande, (int) ($p['paiement_id'] ?? 0)),
            'recu_caisse' => $this->recuCaisse($destinataire, $commande, (int) ($p['monnaie_cents'] ?? 0)),
            'message' => $this->messageEquipe($destinataire, $commande, (int) ($p['message_id'] ?? 0)),
            'equipe_message' => $this->messageClient($destinataire, $commande, (int) ($p['message_id'] ?? 0)),
            'equipe_annulee' => $this->equipeAnnulee($destinataire, $commande),
            'rappel_retrait' => $this->rappelRetrait($destinataire, $commande),
            'dernier_avis' => $this->dernierAvis($destinataire, $commande, (string) ($p['limite'] ?? '')),
            default => throw new \RuntimeException('Type de courriel inconnu : ' . $type),
        };
    }

    /** Courriel envoyé tout de suite, hors file. @param array<string, mixed> $p */
    public function rendreImmediat(string $type, string $destinataire, array $p): MailMessage
    {
        return match ($type) {
            'code_client' => $this->codeClient($destinataire, (string) $p['code']),
            'code_gestion' => $this->codeGestion($destinataire, (string) $p['code'], (string) $p['nom']),
            'avertissement_securite' => $this->avertissementSecurite($destinataire, (string) $p['nom']),
            'invitation' => $this->invitation($destinataire, (string) $p['jeton'], (string) $p['nom'], (string) $p['role']),
            'reinitialisation' => $this->reinitialisation($destinataire, (string) $p['jeton'], (string) $p['nom']),
            'alerte_confirmation' => $this->alerteConfirmation($destinataire, (string) $p['jeton'], Catalogue::titreAvecSerie($p)),
            default => throw new \RuntimeException('Type de courriel immédiat inconnu : ' . $type),
        };
    }

    // ---------------------------------------------------------------- client

    private function confirmation(string $a, array $c): MailMessage
    {
        $lignes = $this->ctx->commandes()->lignes((int) $c['id']);
        $attendus = array_values(array_filter($lignes, static fn (array $l) => Commandes::enAttente($l) > 0));
        // Tous les livres étaient là : la commande est prête dès sa réception.
        $prete = $c['statut'] === Commandes::PRETE;
        $blocs = [
            ['texte', $this->bonjour($c)],
            ['texte', $prete
                ? 'Merci pour votre réservation. Bonne nouvelle : tous vos livres sont en stock, ils vous sont réservés dès maintenant.'
                : 'Merci pour votre réservation. Nous l\'avons bien reçue et nous la préparons avec soin.'],
            ['reference', 'Votre numéro de commande', $c['reference']],
            ['livres', $this->lignesLivres($lignes, static fn (array $l) => (int) $l['quantite']), $this->totaux($c)],
        ];
        if ($attendus !== []) {
            $blocs[] = ['encadre', 'Livres attendus', [
                (count($attendus) > 1 ? 'Ces livres ne sont pas encore arrivés : ' : "Ce livre n'est pas encore arrivé : ") . $this->titres($attendus, true) . '.',
                count($attendus) > 1
                    ? 'Ils vous sont réservés. Nous vous écrirons dès qu\'ils seront là.'
                    : 'Il vous est réservé. Nous vous écrirons dès qu\'il sera là.',
            ]];
        }
        $blocs[] = ['encadre', 'Retrait', [...$this->retrait($c), $prete
            ? 'Votre commande est prête : vous pouvez venir la chercher dès maintenant.'
            : 'Nous vous écrivons quand votre commande est prête : attendez ce courriel avant de vous déplacer.']];
        $blocs[] = ['encadre', 'Paiement', $this->consignesPaiement($c)];
        $blocs[] = ['bouton', $this->lienSuivi($c), 'Suivre ma commande'];
        $blocs[] = ['texte', 'Sur cette page, vous voyez où en est votre commande et vous pouvez nous écrire'
            . ($this->ctx->reglages()->valeur('annulation_client')
                ? ($prete ? ', ou l\'annuler si vous changez d\'avis avant de venir la chercher.' : ', ou l\'annuler tant qu\'elle n\'est pas prête.')
                : '.')];
        $blocs[] = ['petit', $this->question()];
        $blocs[] = ['signature'];

        return $prete
            ? $this->message($a, 'Votre commande ' . $c['reference'] . ' est reçue et prête', 'Commande reçue et prête', $blocs)
            : $this->message($a, 'Votre commande ' . $c['reference'] . ' est bien reçue', 'Commande bien reçue', $blocs);
    }

    private function prete(string $a, array $c, bool $partielle): MailMessage
    {
        $lignes = $this->ctx->commandes()->lignes((int) $c['id']);
        $pretes = array_values(array_filter($lignes, static fn (array $l) => (int) $l['quantite_allouee'] > 0));
        $attendus = array_values(array_filter($lignes, static fn (array $l) => Commandes::enAttente($l) > 0));
        $partielle = $partielle && $attendus !== [];

        $blocs = [['texte', $this->bonjour($c)]];
        if ($partielle) {
            $blocs[] = ['texte', 'Une partie de votre commande ' . $c['reference'] . ' est prête. Vous pouvez venir chercher ces livres dès maintenant :'];
            $blocs[] = ['livres', $this->lignesLivres($pretes, static fn (array $l) => (int) $l['quantite_allouee']), []];
            $blocs[] = ['encadre', count($attendus) > 1 ? 'Encore attendus' : 'Encore attendu', [
                $this->titres($attendus, true) . '.',
                (count($attendus) > 1 ? 'Nous vous écrirons dès leur arrivée.' : 'Nous vous écrirons dès son arrivée.')
                    . ' Vous pouvez aussi attendre d\'avoir tout pour vous déplacer une seule fois.',
            ]];
        } else {
            $blocs[] = ['texte', 'Bonne nouvelle : votre commande ' . $c['reference'] . ' est prête. Elle vous attend à la table de la librairie.'];
            $blocs[] = ['livres', $this->lignesLivres($pretes, static fn (array $l) => (int) $l['quantite_allouee']), []];
        }
        $blocs[] = ['encadre', 'Où la récupérer', $this->retrait($c)];
        $blocs[] = ['texte', $this->phrasePaiement($c)];
        $blocs[] = ['bouton', $this->lienSuivi($c), 'Voir ma commande'];
        $blocs[] = ['petit', $this->question()];
        $blocs[] = ['signature'];

        $sujet = $partielle ? 'Une partie de votre commande ' . $c['reference'] . ' est prête' : 'Votre commande ' . $c['reference'] . ' est prête';

        return $this->message($a, $sujet, $partielle ? 'Une partie est prête' : 'Votre commande est prête', $blocs);
    }

    private function annulee(string $a, array $c, string $par, int $rembourse, string $mode = ''): MailMessage
    {
        $lignes = $this->ctx->commandes()->lignes((int) $c['id']);
        $remis = array_filter($lignes, static fn (array $l) => (int) $l['quantite_remise'] > 0);
        $blocs = [
            ['texte', $this->bonjour($c)],
            ['texte', match ($par) {
                'client' => 'Comme vous nous l\'avez demandé, votre commande ' . $c['reference'] . ' est annulée.',
                'systeme' => 'Votre commande ' . $c['reference'] . ' vous attendait depuis le ' . self::date((string) ($c['prete_le'] ?? $c['cree_le'])) . '. Comme annoncé dans notre dernier courriel, nous l\'avons annulée et les livres sont de nouveau en vente.',
                default => 'Votre commande ' . $c['reference'] . ' a été annulée par l\'équipe de la librairie.',
            }],
        ];
        if ($par === 'systeme') {
            $blocs[] = ['texte', 'Vous pouvez repasser commande quand vous voulez, ce sera avec plaisir.'];
        }
        if ($remis !== []) {
            $blocs[] = ['texte', 'Les livres qui vous ont déjà été remis restent les vôtres.'];
        }
        if ($rembourse > 0) {
            $moyen = match ($mode) {
                'comptant' => ' en argent comptant',
                'carte' => ' sur votre carte',
                'interac' => ' par virement Interac',
                'cheque' => ' par chèque',
                default => '',
            };
            $blocs[] = ['texte', 'Nous vous remboursons ' . self::prix($rembourse) . $moyen . '.'];
        }
        $blocs[] = ['texte', 'Si c\'est une erreur, ou pour toute question, répondez simplement à ce courriel.'];
        $blocs[] = ['bouton', $this->lienSuivi($c), 'Voir ma commande'];
        $blocs[] = ['signature'];

        return $this->message($a, 'Votre commande ' . $c['reference'] . ' est annulée', 'Commande annulée', $blocs);
    }

    private function paiement(string $a, array $c, int $paiementId): ?MailMessage
    {
        $p = $this->ctx->base()->ligne('SELECT * FROM lib_paiements WHERE id = ? AND commande_id = ?', [$paiementId, (int) $c['id']]);
        if ($p === null) {
            return null;
        }
        $lignes = $this->ctx->commandes()->lignes((int) $c['id']);
        $reste = max(0, Commandes::du($c, $lignes) - (int) $c['paye_cents']);
        $blocs = [
            ['texte', $this->bonjour($c)],
            ['texte', 'Nous avons bien reçu votre paiement. Merci.'],
            ['encadre', 'Reçu', [
                'Montant : ' . self::prix((int) $p['montant_cents']),
                'Mode : ' . ucfirst(self::MODES[$p['mode']] ?? $p['mode']),
                'Date : ' . self::date((string) $p['recu_le']),
                'Commande : ' . $c['reference'],
                'Total de la commande : ' . (Commandes::sansPrix($lignes) ? 'à confirmer' : self::prix(Commandes::du($c, $lignes))),
                'Déjà payé : ' . self::prix((int) $c['paye_cents']),
                'Reste à payer : ' . (Commandes::sansPrix($lignes) ? 'à confirmer' : self::prix($reste)),
            ]],
            ['bouton', $this->lienSuivi($c), 'Voir ma commande'],
            ['petit', self::FISCAL],
            ['signature'],
        ];

        return $this->message($a, 'Reçu de paiement, commande ' . $c['reference'], 'Paiement reçu', $blocs);
    }

    private function recuCaisse(string $a, array $c, int $monnaie): MailMessage
    {
        $lignes = $this->ctx->commandes()->lignes((int) $c['id']);
        $remis = array_values(array_filter($lignes, static fn (array $l) => (int) $l['quantite_remise'] > 0));
        $quantites = [];
        foreach ($remis as $l) {
            $quantites[(int) $l['id']] = (int) $l['quantite_remise'];
        }
        $paiements = [];
        foreach ($this->ctx->commandes()->paiementsActifs((int) $c['id']) as $p) {
            $paiements[] = ($p['type'] === 'remboursement' ? 'Remboursement' : ucfirst(self::MODES[$p['mode']] ?? $p['mode'])) . ' : ' . self::prix((int) $p['montant_cents']);
        }
        if ($monnaie > 0) {
            $paiements[] = 'Monnaie rendue : ' . self::prix($monnaie);
        }
        $reste = max(0, Commandes::du($c, $lignes) - (int) $c['paye_cents']);
        if ($reste > 0) {
            $paiements[] = 'Reste à payer : ' . self::prix($reste);
        }

        $blocs = [
            ['texte', $this->bonjour($c)],
            ['texte', 'Merci pour votre achat à la table de la librairie. Voici votre reçu.'],
            ['reference', 'Numéro de commande', $c['reference']],
            ['livres', $this->lignesLivres($remis, static fn (array $l) => (int) $l['quantite_remise']), [['Total', self::prix(Commandes::montantTtc($c, $lignes, $quantites))]]],
            ['encadre', 'Paiement', $paiements === [] ? ['Aucun paiement enregistré.'] : $paiements],
            ['bouton', $this->lienSuivi($c), 'Voir ma commande'],
            ['petit', self::FISCAL],
            ['signature'],
        ];

        return $this->message($a, 'Votre reçu de la librairie (' . $c['reference'] . ')', 'Votre reçu', $blocs);
    }

    private function messageEquipe(string $a, array $c, int $messageId): ?MailMessage
    {
        $texte = $this->ctx->base()->valeur("SELECT texte FROM lib_messages WHERE id = ? AND commande_id = ? AND auteur = 'equipe'", [$messageId, (int) $c['id']]);
        if (!is_string($texte)) {
            return null;
        }
        $blocs = [
            ['texte', $this->bonjour($c)],
            ['texte', 'L\'équipe de la librairie vous a écrit au sujet de votre commande ' . $c['reference'] . ' :'],
            ['citation', $texte],
            ['texte', $this->boite()->active()
                ? 'Pour répondre, répondez simplement à ce courriel : votre réponse arrive directement dans le fil de votre commande.'
                : 'Pour répondre, utilisez le fil de messages de votre commande : la réponse arrive directement à l\'équipe.'],
            ['bouton', $this->lienSuivi($c), 'Lire et répondre'],
            ['signature'],
        ];

        return $this->message($a, 'Message de la librairie au sujet de votre commande ' . $c['reference'], 'Un message pour vous', $blocs);
    }

    private function rappelRetrait(string $a, array $c): ?MailMessage
    {
        if ($c['statut'] !== Commandes::PRETE) {
            return null;
        }
        $blocs = [
            ['texte', $this->bonjour($c)],
            ['texte', 'Petit rappel : votre commande ' . $c['reference'] . ' est prête depuis le ' . self::date((string) $c['prete_le']) . '. Elle vous attend :'],
            ['encadre', 'Où la récupérer', $this->retrait($c)],
            ['texte', $this->phrasePaiement($c)],
            ['texte', 'Si vous ne pouvez pas passer bientôt, écrivez-nous' . $this->ouAppelez() . ' : nous trouverons une solution ensemble.'],
            ['bouton', $this->lienSuivi($c), 'Voir ma commande'],
            ['signature'],
        ];

        return $this->message($a, 'Vos livres vous attendent (' . $c['reference'] . ')', 'Vos livres vous attendent', $blocs);
    }

    /** Commande prête oubliée : dernier avis avant l'annulation automatique. */
    private function dernierAvis(string $a, array $c, string $limite): ?MailMessage
    {
        if ($c['statut'] !== Commandes::PRETE || !Horloge::dateValide($limite)) {
            return null;
        }
        $blocs = [
            ['texte', $this->bonjour($c)],
            ['texte', 'Votre commande ' . $c['reference'] . ' vous attend depuis le ' . self::date((string) $c['prete_le']) . '. Nous gardons vos livres de côté encore quelques jours, jusqu\'au ' . self::date($limite) . '.'],
            ['texte', 'Sans nouvelles de vous d\'ici là, nous annulerons la commande et remettrons les livres en vente pour d\'autres lecteurs.'],
            ['encadre', 'Où la récupérer', $this->retrait($c)],
            ['texte', $this->phrasePaiement($c)],
            ['texte', 'Vous ne pouvez pas venir d\'ici là, ou vous voulez la garder plus longtemps ? Répondez simplement à ce courriel' . $this->ouAppelez() . ' : nous trouverons une solution ensemble.'],
            ['bouton', $this->lienSuivi($c), 'Voir ma commande'],
            ['signature'],
        ];

        return $this->message($a, 'Vos livres vous attendent encore jusqu\'au ' . self::date($limite) . ' (' . $c['reference'] . ')', 'Dernier rappel', $blocs);
    }

    private function alerteDispo(string $a, int $alerteId): ?MailMessage
    {
        $base = $this->ctx->base();
        $alerte = $base->ligne(
            "SELECT al.*, l.titre, l.collection, l.tome, l.slug, l.statut AS livre_statut, au.nom AS auteur_nom
               FROM lib_alertes al
               JOIN lib_livres l ON l.id = al.livre_id
               LEFT JOIN lib_auteurs au ON au.id = l.auteur_id
              WHERE al.id = ?",
            [$alerteId]
        );
        if ($alerte === null || $alerte['retiree_le'] !== null || $alerte['livre_statut'] !== 'publie') {
            return null;
        }
        // Jeton de retrait neuf à chaque envoi : il remplace le précédent.
        $jeton = Securite::jeton();
        $base->executer('UPDATE lib_alertes SET jeton_hash = ? WHERE id = ?', [Securite::hachage($jeton), $alerteId]);
        $retrait = $this->ctx->liens()->alerteRetirer($jeton);

        $blocs = [
            // Jamais de texte saisi par le public dans ce courriel (API 8, 2026-12-05).
            ['texte', 'Bonjour,'],
            ['texte', 'Vous nous aviez demandé de vous prévenir : « ' . Catalogue::titreAvecSerie($alerte) . ' »'
                . ($alerte['auteur_nom'] ? ', par ' . $alerte['auteur_nom'] . ',' : '')
                . ' est maintenant disponible à la librairie de l\'église.'],
            ['texte', 'Vous pouvez le réserver en ligne, puis le récupérer à l\'église.'],
            ['bouton', $this->ctx->liens()->livre((string) $alerte['slug']), 'Voir le livre'],
            ['petit', 'Vous recevez ce courriel une seule fois, parce que vous avez demandé à être prévenu pour ce livre. Pour retirer votre demande : ' . $retrait],
            ['signature'],
        ];

        return $this->message($a, '« ' . Catalogue::titreAvecSerie($alerte) . ' » est disponible à la librairie', 'Le livre est arrivé', $blocs, ['List-Unsubscribe' => '<' . $retrait . '>']);
    }

    /**
     * Confirmation d'une demande « Prévenez-moi » faite sans être connecté.
     * Adresse non confirmée : aucun texte saisi par le public, seulement le
     * titre du livre tiré du catalogue.
     */
    private function alerteConfirmation(string $a, string $jeton, string $titre): MailMessage
    {
        $blocs = [
            ['texte', 'Bonjour,'],
            ['texte', 'Vous avez demandé à être prévenu quand « ' . $titre . ' » sera disponible à la librairie de l\'église Vases d\'Honneur Chicoutimi.'],
            ['texte', 'Pour confirmer votre demande, ouvrez ce lien. Il est valable 7 jours et ne sert qu\'une fois.'],
            ['bouton', $this->ctx->liens()->alerteConfirmer($jeton), 'Confirmer ma demande'],
            ['petit', 'Si vous n\'avez rien demandé, ignorez simplement ce courriel : sans confirmation, nous ne vous écrirons pas.'],
            ['signature'],
        ];

        return $this->message($a, 'Confirmez votre demande pour « ' . $titre . ' »', 'Confirmez votre demande', $blocs);
    }

    // ---------------------------------------------------------------- équipe

    /** Le client a annulé lui-même sa commande depuis sa page de suivi. */
    private function equipeAnnulee(string $a, array $c): MailMessage
    {
        $lignes = array_values(array_filter(
            $this->ctx->commandes()->lignes((int) $c['id']),
            static fn (array $l) => (int) $l['quantite_annulee'] > 0
        ));
        $nom = trim(($c['client_prenom'] ?? '') . ' ' . ($c['client_nom'] ?? ''));
        $blocs = [
            ['texte', ($nom !== '' ? $nom : 'Le client') . ' a annulé sa commande depuis sa page de suivi. Les livres qui lui étaient réservés sont de nouveau en vente.'],
            ['reference', 'Commande', $c['reference']],
        ];
        if ($lignes !== []) {
            $blocs[] = ['livres', $this->lignesLivres($lignes, static fn (array $l) => (int) $l['quantite_annulee']), []];
        }
        $blocs[] = ['texte', 'Si vous aviez déjà mis ces livres de côté, remettez-les simplement avec les autres.'];
        $blocs[] = ['bouton', $this->lienGestion($c), 'Ouvrir la commande'];
        array_push($blocs, ...$this->contactClient($c));

        return $this->message(
            $a,
            'Commande ' . $c['reference'] . ' annulée par le client' . ($nom !== '' ? ' (' . $nom . ')' : ''),
            'Commande annulée',
            $blocs,
            [],
            $this->repondreEquipe($c)
        );
    }

    private function equipeNouvelle(string $a, array $c): MailMessage
    {
        $lignes = $this->ctx->commandes()->lignes((int) $c['id']);
        $nom = trim(($c['client_prenom'] ?? '') . ' ' . ($c['client_nom'] ?? ''));
        $client = array_values(array_filter([
            $nom !== '' ? 'Nom : ' . $nom : null,
            $c['client_courriel'] ? 'Courriel : ' . $c['client_courriel'] : null,
            $c['client_telephone'] ? 'Téléphone : ' . $c['client_telephone'] : null,
        ]));
        $livres = $this->lignesLivres($lignes, static fn (array $l) => (int) $l['quantite']);
        foreach ($lignes as $i => $l) {
            $attente = Commandes::enAttente($l);
            if ($attente > 0) {
                $livres[$i][1] .= ', dont ' . $attente . ' en attente du livre';
            }
        }
        $blocs = [
            ['texte', 'Une nouvelle commande vient d\'arriver' . ($c['canal'] === 'telephone' ? ' (prise au téléphone)' : '') . '.'],
            ['reference', 'Commande', $c['reference']],
            ['encadre', 'Client', $client],
            ['livres', $livres, $this->totaux($c)],
            ['encadre', 'Retrait et paiement', [
                (string) $c['retrait_libelle'],
                $c['paiement_prevu'] === 'interac' ? 'Paiement prévu : virement Interac à l\'avance' : 'Paiement prévu : sur place, au retrait',
            ]],
        ];
        if ($c['note_client']) {
            $blocs[] = ['texte', 'Note du client :'];
            $blocs[] = ['citation', (string) $c['note_client']];
        }
        if ($c['statut'] === Commandes::PRETE) {
            $blocs[] = ['texte', 'Tous les livres sont en stock : la commande est marquée prête et le client le sait déjà. Il reste à mettre ses livres de côté avant le retrait.'];
        }
        $blocs[] = ['bouton', $this->lienGestion($c), 'Ouvrir la commande'];
        if ($c['statut'] === Commandes::RECUE) {
            $blocs[] = ['bouton2', $this->lienGestion($c, 'preparer'), 'Marquer prête'];
        }
        if ($c['paiement_prevu'] === 'interac' && $c['statut_paiement'] !== 'payee' && $c['statut'] !== Commandes::ANNULEE) {
            $blocs[] = ['bouton2', $this->lienGestion($c, 'encaisser'), 'Enregistrer le virement reçu'];
        }
        array_push($blocs, ...$this->contactClient($c));

        return $this->message(
            $a,
            'Nouvelle commande ' . $c['reference'] . ($nom !== '' ? ' (' . $nom . ')' : ''),
            'Nouvelle commande',
            $blocs,
            [],
            $this->repondreEquipe($c)
        );
    }

    private function messageClient(string $a, array $c, int $messageId): ?MailMessage
    {
        $texte = $this->ctx->base()->valeur("SELECT texte FROM lib_messages WHERE id = ? AND commande_id = ? AND auteur = 'client'", [$messageId, (int) $c['id']]);
        if (!is_string($texte)) {
            return null;
        }
        $nom = trim(($c['client_prenom'] ?? '') . ' ' . ($c['client_nom'] ?? '')) ?: 'Un client';
        $blocs = [
            ['texte', $nom . ' a écrit au sujet de la commande ' . $c['reference'] . ' :'],
            ['citation', $texte],
            ['texte', $this->boite()->active()
                ? 'Pour lui répondre, répondez simplement à ce courriel : votre réponse est ajoutée au fil de la commande et lui est envoyée.'
                : 'Répondez depuis la gestion : la réponse reste dans le fil de la commande et le client la voit dans son suivi.'],
            ['bouton', $this->lienGestion($c, 'repondre'), 'Répondre dans la gestion'],
            ...$this->contactClient($c),
        ];

        return $this->message($a, 'Message de ' . $nom . ' (' . $c['reference'] . ')', 'Nouveau message', $blocs, [], $this->repondreEquipe($c));
    }

    private function codeClient(string $a, string $code): MailMessage
    {
        $blocs = [
            ['texte', 'Bonjour,'],
            ['texte', 'Voici votre code pour ouvrir « Mes commandes » à la librairie Vases d\'Honneur :'],
            ['reference', 'Votre code', $code],
            ['texte', 'Il est valable 10 minutes et ne sert qu\'une fois.'],
            ['petit', 'Si vous n\'avez rien demandé, ignorez simplement ce courriel : personne ne peut voir vos commandes sans ce code.'],
            ['signature'],
        ];

        // Jamais le code dans le sujet : il s'afficherait sur l'écran verrouillé.
        return $this->message($a, 'Votre code pour « Mes commandes »', 'Votre code de connexion', $blocs);
    }

    private function codeGestion(string $a, string $code, string $nom): MailMessage
    {
        $blocs = [
            ['texte', 'Bonjour ' . $nom . ','],
            ['texte', 'Voici votre code pour terminer la connexion à la gestion de la librairie :'],
            ['reference', 'Votre code', $code],
            ['texte', 'Il est valable 10 minutes et ne sert qu\'une fois.'],
            ['petit', 'Si ce n\'est pas vous qui essayez de vous connecter, quelqu\'un connaît peut-être votre mot de passe : changez-le dès que possible et prévenez l\'administrateur de la librairie.'],
        ];

        return $this->message($a, 'Votre code de connexion à la gestion', 'Code de connexion', $blocs);
    }

    private function avertissementSecurite(string $a, string $nom): MailMessage
    {
        $blocs = [
            ['texte', 'Bonjour ' . $nom . ','],
            ['texte', 'Plusieurs codes de connexion erronés viennent d\'être saisis pour votre compte de la gestion de la librairie. Par prudence, la connexion à votre compte est suspendue pour le moment (24 heures au plus).'],
            ['texte', 'Si c\'était vous, il suffit d\'attendre. Sinon, quelqu\'un connaît peut-être votre mot de passe : prévenez l\'administrateur de la librairie et choisissez un nouveau mot de passe.'],
            ['bouton', $this->ctx->liens()->gestion('oubli'), 'Choisir un nouveau mot de passe'],
        ];

        return $this->message($a, 'Connexion à votre compte suspendue', 'Connexion suspendue', $blocs);
    }

    private function invitation(string $a, string $jeton, string $nom, string $role): MailMessage
    {
        $blocs = [
            ['texte', 'Bonjour ' . $nom . ','],
            ['texte', 'Vous êtes invité à rejoindre l\'équipe de la librairie Vases d\'Honneur Chicoutimi, avec le rôle « ' . (Permissions::LIBELLES[$role] ?? $role) . ' ».'],
            ['texte', 'Pour choisir votre mot de passe, ouvrez ce lien. Il est valable 48 heures et ne sert qu\'une fois.'],
            ['bouton', $this->ctx->liens()->gestionJeton($jeton), 'Choisir mon mot de passe'],
            ['texte', 'Ensuite, vous vous connecterez avec votre courriel et votre mot de passe, puis avec un code reçu par courriel.'],
            ['petit', 'Si vous ne vous attendiez pas à cette invitation, ignorez simplement ce courriel.'],
        ];

        return $this->message($a, 'Invitation à la gestion de la librairie', 'Bienvenue dans l\'équipe', $blocs);
    }

    private function reinitialisation(string $a, string $jeton, string $nom): MailMessage
    {
        $blocs = [
            ['texte', 'Bonjour ' . $nom . ','],
            ['texte', 'Vous avez demandé un nouveau mot de passe pour la gestion de la librairie. Pour le choisir, ouvrez ce lien. Il est valable 48 heures et ne sert qu\'une fois.'],
            ['bouton', $this->ctx->liens()->gestionJeton($jeton), 'Choisir un nouveau mot de passe'],
            ['petit', 'Si vous n\'avez rien demandé, ignorez ce courriel : votre mot de passe actuel reste valable.'],
        ];

        return $this->message($a, 'Nouveau mot de passe pour la gestion de la librairie', 'Nouveau mot de passe', $blocs);
    }

    // ---------------------------------------------------------------- morceaux de texte

    private function bonjour(array $c): string
    {
        return $c['client_prenom'] ? 'Bonjour ' . $c['client_prenom'] . ',' : 'Bonjour,';
    }

    private function question(): string
    {
        return 'Une question ? Répondez simplement à ce courriel' . $this->ouAppelez() . '.';
    }

    /** « ou appelez-nous au ... » quand la librairie a un téléphone de contact. */
    private function ouAppelez(): string
    {
        $telephone = $this->ctx->reglages()->valeur('contact')['telephone'] ?? null;

        return $telephone ? ' ou appelez-nous au ' . $telephone : '';
    }

    /** @return list<string> */
    private function retrait(array $c): array
    {
        return array_values(array_filter([(string) $c['retrait_libelle'], $c['retrait_details'] ? (string) $c['retrait_details'] : null]));
    }

    /** @return list<string> */
    private function consignesPaiement(array $c): array
    {
        $reglages = $this->ctx->reglages();
        if (Commandes::sansPrix($this->ctx->commandes()->lignes((int) $c['id']))) {
            return [
                'Le prix n\'est pas encore fixé : il n\'y a rien à payer pour l\'instant.',
                'Vous verrez le montant sur la page de suivi de votre commande dès qu\'il sera connu.',
            ];
        }
        if ($c['paiement_prevu'] === 'interac' && $reglages->interacActif()) {
            $interac = $reglages->tous()['paiement']['interac'];

            return array_values(array_filter([
                'Par virement Interac, à l\'avance : envoyez ' . self::prix((int) $c['total_cents']) . ' à ' . $interac['courriel'] . '.',
                $interac['consignes'] ?: null,
                'Votre numéro de commande : ' . $c['reference'],
            ]));
        }
        $modes = $reglages->tous()['paiement']['sur_place']['modes'];
        $libelles = array_values(array_map(static fn (string $m) => self::MODES[$m] ?? $m, $modes));

        return ['Sur place, au moment du retrait' . ($libelles !== [] ? ' (' . self::liste($libelles, 'ou') . ')' : '') . '.'];
    }

    private function phrasePaiement(array $c): string
    {
        $lignes = $this->ctx->commandes()->lignes((int) $c['id']);
        if (Commandes::sansPrix($lignes)) {
            return 'Le prix n\'est pas encore fixé : l\'équipe vous le confirmera au plus tard au moment du retrait.';
        }
        $reste = max(0, Commandes::du($c, $lignes) - (int) $c['paye_cents']);
        if ($reste === 0) {
            return 'Votre commande est déjà payée. Merci.';
        }
        if ($c['paiement_prevu'] === 'interac' && $this->ctx->reglages()->interacActif()) {
            return 'Reste à payer : ' . self::prix($reste) . ', par virement Interac ou sur place.';
        }

        return 'Reste à payer : ' . self::prix($reste) . ', sur place au moment du retrait.';
    }

    /** @return list<array{0: string, 1: string}> */
    private function totaux(array $c): array
    {
        return [['Total', Commandes::sansPrix($this->ctx->commandes()->lignes((int) $c['id'])) ? 'À confirmer' : self::prix((int) $c['total_cents'])]];
    }

    /**
     * @param list<array<string, mixed>> $lignes
     * @param callable(array<string, mixed>): int $quantite
     * @return list<array{0: string, 1: string, 2: string}> titre, détail, montant
     */
    private function lignesLivres(array $lignes, callable $quantite): array
    {
        $resultat = [];
        foreach ($lignes as $l) {
            $q = $quantite($l);
            $resultat[] = [
                Catalogue::titreAvecSerie($l),
                ($l['auteur'] ? $l['auteur'] . ', ' : '') . $q . ' exemplaire' . ($q > 1 ? 's' : ''),
                $l['prix_unitaire_cents'] === null ? 'Prix à confirmer' : self::prix($q * (int) $l['prix_unitaire_cents']),
            ];
        }

        return $resultat;
    }

    /** « « Titre » (2) et « Autre » ». @param list<array<string, mixed>> $lignes */
    private function titres(array $lignes, bool $attente): string
    {
        $titres = array_map(static function (array $l) use ($attente): string {
            $q = $attente ? Commandes::enAttente($l) : (int) $l['quantite'];

            return '« ' . Catalogue::titreAvecSerie($l) . ' »' . ($q > 1 ? ' (' . $q . ' exemplaires)' : '');
        }, $lignes);

        return self::liste($titres, 'et');
    }

    private function lienSuivi(array $c): string
    {
        return $this->ctx->liens()->suivi((string) $c['reference'], $this->ctx->commandes()->creerJetonSuivi((int) $c['id']));
    }

    /** Lien vers la commande dans la gestion, avec une action à ouvrir (preparer, encaisser, repondre). */
    private function lienGestion(array $c, ?string $action = null): string
    {
        return $this->ctx->liens()->gestion('commandes?commande=' . (int) $c['id'] . ($action !== null ? '&action=' . $action : ''));
    }

    /** Bouton « Appeler » (lien tel:) quand le client a laissé un numéro. @return list<array<int, string>> */
    private function contactClient(array $c): array
    {
        $lien = self::lienTelephone((string) ($c['client_telephone'] ?? ''));
        if ($lien === null) {
            return [];
        }

        return [['bouton2', $lien, 'Appeler ' . (($c['client_prenom'] ?? '') !== '' ? $c['client_prenom'] : 'le client') . ' au ' . $c['client_telephone']]];
    }

    /** « tel:+14383503229 », ou null si le numéro n'en est pas un. */
    public static function lienTelephone(string $telephone): ?string
    {
        $chiffres = preg_replace('/\D+/', '', $telephone) ?? '';
        if (strlen($chiffres) === 10) {
            return 'tel:+1' . $chiffres;
        }
        if (strlen($chiffres) === 11 && $chiffres[0] === '1') {
            return 'tel:+' . $chiffres;
        }

        if (strlen($chiffres) >= 11 && strlen($chiffres) <= 15) {
            return 'tel:+' . $chiffres;
        }

        // Numéro local sans indicatif (7 chiffres) : composé tel quel.
        return strlen($chiffres) === 7 ? 'tel:' . $chiffres : null;
    }

    /**
     * Réponse d'un membre à un courriel de l'équipe : vers la boîte de la
     * librairie, qui l'envoie au client et la garde dans le fil ; sans boîte,
     * directement au client.
     */
    private function repondreEquipe(array $c): ?string
    {
        return $this->boite()->active() ? $this->boite()->adresse() : (($c['client_courriel'] ?? '') ?: null);
    }

    private function boite(): Boite
    {
        return $this->ctx->service(Boite::class);
    }

    /** @param list<string> $elements */
    private static function liste(array $elements, string $conjonction): string
    {
        if (count($elements) <= 1) {
            return $elements[0] ?? '';
        }
        $dernier = array_pop($elements);

        return implode(', ', $elements) . ' ' . $conjonction . ' ' . $dernier;
    }

    public static function prix(int $cents): string
    {
        return number_format($cents / 100, 2, ',', ' ') . ' $';
    }

    /** « 1er décembre 2026 ». */
    public static function date(string $date): string
    {
        $d = new \DateTimeImmutable(substr($date, 0, 10), new \DateTimeZone(Horloge::FUSEAU));
        $jour = (int) $d->format('j');

        return ($jour === 1 ? '1er' : (string) $jour) . ' ' . self::MOIS[(int) $d->format('n')] . ' ' . $d->format('Y');
    }

    // ---------------------------------------------------------------- mise en page

    /**
     * @param list<array<int, mixed>> $blocs
     * @param array<string, string> $entetes
     */
    private function message(string $a, string $sujet, string $titre, array $blocs, array $entetes = [], ?string $repondreA = null): MailMessage
    {
        return $this->composer($a, $sujet, $titre, $blocs, $entetes, $repondreA);
    }

    /**
     * Courriel complet. Lié à une commande, il porte un identifiant signé et,
     * si la boîte de la librairie est relevée, la réponse y arrive pour être
     * rangée dans le fil de la commande.
     *
     * @param list<array<int, mixed>> $blocs
     * @param array<string, string> $entetes
     * @param list<array{content: string, name: string, type?: string}> $pieces
     */
    public function composer(string $a, string $sujet, string $titre, array $blocs, array $entetes = [], ?string $repondreA = null, array $pieces = []): MailMessage
    {
        [$de, $nomExpediteur] = $this->ctx->courriels()->expediteur();
        $boite = $this->boite();
        $repondreA ??= $this->commandeEnCours !== null && $boite->active() ? $boite->adresse() : $this->ctx->reglages()->adresseReponse();

        return new MailMessage(
            to: [$a],
            subject: $sujet,
            html: $this->html($titre, $blocs),
            text: $this->texte($titre, $blocs),
            replyTo: $repondreA,
            attachments: $pieces,
            from: $de,
            fromName: $nomExpediteur,
            // Pas de réponse automatique (absence...) à un courriel de la librairie.
            headers: ['Auto-Submitted' => 'auto-generated'] + $entetes,
            messageId: $boite->messageId($this->commandeEnCours),
        );
    }

    /** @param list<array<int, mixed>> $blocs */
    private function html(string $titre, array $blocs): string
    {
        $p = 'margin:0 0 16px;font-size:15px;line-height:1.6;color:#33413e;';
        $corps = '';
        foreach ($blocs as $bloc) {
            $corps .= match ($bloc[0]) {
                'texte' => '<p style="' . $p . '">' . self::e($bloc[1]) . '</p>',
                'reference' => '<p style="' . $p . '">' . self::e($bloc[1]) . ' : <strong style="color:#0a4a44;font-size:17px;letter-spacing:0.5px;">' . self::e($bloc[2]) . '</strong></p>',
                'livres' => $this->htmlLivres($bloc[1], $bloc[2]),
                'encadre' => '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 20px;background:#fbf6ec;border:1px solid #ecd9b0;border-radius:12px;"><tr><td style="padding:16px 20px;">'
                    . '<p style="margin:0 0 8px;font-size:12px;letter-spacing:1px;text-transform:uppercase;color:#a5561b;font-weight:bold;">' . self::e($bloc[1]) . '</p>'
                    . implode('', array_map(static fn (string $l) => '<p style="margin:0 0 6px;font-size:15px;line-height:1.55;color:#33413e;">' . self::e($l) . '</p>', $bloc[2]))
                    . '</td></tr></table>',
                'bouton' => '<p style="margin:8px 0 22px;"><a href="' . self::e($bloc[1]) . '" style="display:inline-block;background:#0d5f57;color:#ffffff;text-decoration:none;font-weight:bold;font-size:15px;padding:12px 22px;border-radius:999px;">' . self::e($bloc[2]) . '</a></p>',
                'bouton2' => '<p style="margin:-10px 0 18px;"><a href="' . self::e($bloc[1]) . '" style="display:inline-block;background:#ffffff;color:#0d5f57;text-decoration:none;font-weight:bold;font-size:14px;padding:10px 18px;border-radius:999px;border:2px solid #0d5f57;">' . self::e($bloc[2]) . '</a></p>',
                'liste' => '<p style="margin:18px 0 8px;font-size:12px;letter-spacing:1px;text-transform:uppercase;color:#a5561b;font-weight:bold;">' . self::e($bloc[1]) . '</p>'
                    . '<ul style="margin:0 0 16px;padding-left:20px;">' . implode('', array_map(static fn (array $l) => '<li style="margin:0 0 8px;font-size:15px;line-height:1.5;color:#33413e;">'
                        . ($l[1] ?? null ? '<a href="' . self::e((string) $l[1]) . '" style="color:#0d5f57;">' . self::e($l[0]) . '</a>' : self::e($l[0])) . '</li>', $bloc[2])) . '</ul>',
                'citation' => '<p style="margin:0 0 18px;padding:12px 16px;border-left:3px solid #f0c419;background:#f7f5f0;font-size:15px;line-height:1.6;color:#1c2b29;white-space:pre-line;">' . self::e($bloc[1]) . '</p>',
                'petit' => '<p style="margin:0 0 14px;font-size:13px;line-height:1.5;color:#6b7774;">' . self::e($bloc[1]) . '</p>',
                'signature' => '<p style="margin:22px 0 0;font-size:15px;line-height:1.6;color:#33413e;">Que Dieu vous bénisse,<br><strong>L\'équipe de la librairie</strong></p>',
                default => '',
            };
        }
        $logo = $this->ctx->liens()->absolu('/img/logo/cropped-Sans-titre-3-1-180x180.png');

        return '<!DOCTYPE html><html lang="fr"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>' . self::e($titre) . '</title></head>'
            . '<body style="margin:0;padding:0;background:#f2f0ea;font-family:Arial,Helvetica,sans-serif;">'
            . '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f2f0ea;padding:24px 12px;"><tr><td align="center">'
            . '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:16px;overflow:hidden;">'
            . '<tr><td style="background:#0a4a44;background-image:linear-gradient(135deg,#0d5f57,#06302c);padding:22px 28px;">'
            . '<table role="presentation" cellpadding="0" cellspacing="0"><tr>'
            . '<td style="padding-right:14px;vertical-align:middle;"><img src="' . self::e($logo) . '" width="44" height="44" alt="Vases d\'Honneur" style="display:block;border-radius:50%;background:#ffffff;"></td>'
            . '<td style="vertical-align:middle;"><p style="margin:0 0 4px;font-size:12px;letter-spacing:2px;text-transform:uppercase;color:#f0c419;">Librairie Vases d\'Honneur</p>'
            . '<h1 style="margin:0;font-family:Georgia,serif;font-size:23px;font-weight:normal;color:#ffffff;">' . self::e($titre) . '</h1></td>'
            . '</tr></table></td></tr>'
            . '<tr><td style="height:4px;background:#d98a2b;background-image:linear-gradient(90deg,#f0c419,#d98a2b,#b5481f);"></td></tr>'
            . '<tr><td style="padding:28px;">' . $corps . '</td></tr>'
            . '<tr><td style="padding:18px 28px;background:#f7f5f0;font-size:12px;line-height:1.5;color:#7a857f;">'
            . self::e($this->piedDePage())
            . '</td></tr>'
            . '</table></td></tr></table></body></html>';
    }

    /**
     * @param list<array{0: string, 1: string, 2: string}> $livres
     * @param list<array{0: string, 1: string}> $totaux
     */
    private function htmlLivres(array $livres, array $totaux): string
    {
        $html = '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:4px 0 20px;border-collapse:collapse;font-size:14px;">';
        foreach ($livres as [$titre, $detail, $montant]) {
            $html .= '<tr><td style="padding:10px 10px 10px 0;border-bottom:1px solid #eef1f0;vertical-align:top;">'
                . '<span style="color:#1c2b29;font-weight:600;">' . self::e($titre) . '</span><br>'
                . '<span style="color:#6b7774;font-size:13px;">' . self::e($detail) . '</span></td>'
                . '<td style="padding:10px 0;border-bottom:1px solid #eef1f0;text-align:right;white-space:nowrap;vertical-align:top;color:#1c2b29;">' . self::e($montant) . '</td></tr>';
        }
        foreach ($totaux as $i => [$libelle, $montant]) {
            $fort = $i === count($totaux) - 1;
            $html .= '<tr><td style="padding:8px 10px 0 0;text-align:right;color:' . ($fort ? '#1c2b29;font-weight:bold' : '#6b7774') . ';">' . self::e($libelle) . '</td>'
                . '<td style="padding:8px 0 0;text-align:right;white-space:nowrap;color:' . ($fort ? '#0a4a44;font-weight:bold' : '#6b7774') . ';">' . self::e($montant) . '</td></tr>';
        }

        return $html . '</table>';
    }

    /** @param list<array<int, mixed>> $blocs */
    private function texte(string $titre, array $blocs): string
    {
        $texte = mb_strtoupper($titre) . "\n\n";
        foreach ($blocs as $bloc) {
            $texte .= match ($bloc[0]) {
                'texte', 'petit' => $bloc[1] . "\n\n",
                'reference' => $bloc[1] . ' : ' . $bloc[2] . "\n\n",
                // Titre déjà suivi de sa série entre parenthèses : pas de deuxième paire collée.
                'livres' => implode('', array_map(static fn (array $l) => '- ' . $l[0]
                    . (str_ends_with($l[0], ')') ? ', ' . $l[1] : ' (' . $l[1] . ')') . ' : ' . $l[2] . "\n", $bloc[1]))
                    . implode('', array_map(static fn (array $t) => $t[0] . ' : ' . $t[1] . "\n", $bloc[2])) . "\n",
                'encadre' => mb_strtoupper($bloc[1]) . "\n" . implode("\n", $bloc[2]) . "\n\n",
                'bouton', 'bouton2' => $bloc[2] . ' : ' . $bloc[1] . "\n\n",
                'liste' => mb_strtoupper($bloc[1]) . "\n" . implode('', array_map(static fn (array $l) => '- ' . $l[0] . (($l[1] ?? null) ? ' : ' . $l[1] : '') . "\n", $bloc[2])) . "\n",
                'citation' => '> ' . str_replace("\n", "\n> ", $bloc[1]) . "\n\n",
                'signature' => "Que Dieu vous bénisse,\nL'équipe de la librairie\n\n",
                default => '',
            };
        }

        return $texte . $this->piedDePage() . "\n";
    }

    private function piedDePage(): string
    {
        $contact = $this->ctx->reglages()->valeur('contact');
        $morceaux = array_filter([$contact['courriel'] ?? null, $contact['telephone'] ?? null]);

        return 'Librairie de l\'Église Vases d\'Honneur Chicoutimi, 70 Rue Racine Est, Chicoutimi (Québec) G7H 1P6'
            . ($morceaux !== [] ? '. ' . implode(', ', $morceaux) : '');
    }

    /**
     * Échappe un texte des courriels HTML. ENT_HTML401 donne &#039; pour
     * l'apostrophe : &apos; n'existe pas en HTML 4 et certains logiciels de
     * courriel l'affichent tel quel (évaluation finale E13).
     */
    private static function e(string $valeur): string
    {
        return htmlspecialchars($valeur, ENT_QUOTES | ENT_SUBSTITUTE | ENT_HTML401, 'UTF-8');
    }
}
