<?php
declare(strict_types=1);

namespace Evh\Librairie\Courriels;

use Evh\Librairie\Automatismes\Automatismes;
use Evh\Librairie\Commandes\Commandes;
use Evh\Librairie\Compta\Compta;
use Evh\Librairie\Exports\Csv;
use Evh\Librairie\Socle\Contexte;
use Evh\MailMessage;

/**
 * Courriels aux membres de l'équipe qui ne portent pas sur une seule
 * commande : résumé du matin, bilan du mois, virement Interac à confirmer,
 * courriel reçu transmis. Mise en page commune avec Gabarits::composer().
 */
final class GabaritsEquipe
{
    public const TYPES = ['equipe_resume', 'equipe_bilan', 'equipe_interac', 'equipe_courriel'];

    private const MOIS = [
        1 => 'janvier', 'février', 'mars', 'avril', 'mai', 'juin',
        'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre',
    ];

    private const MODES = [
        'comptant' => 'Comptant', 'carte' => 'Carte', 'interac' => 'Virement Interac', 'cheque' => 'Chèque', 'autre' => 'Autre',
    ];

    public function __construct(private readonly Contexte $ctx)
    {
    }

    /** @param array<string, mixed> $p */
    public function rendre(string $type, string $a, array $p, ?int $commandeId): ?MailMessage
    {
        return match ($type) {
            'equipe_resume' => $this->resume($a),
            'equipe_bilan' => $this->bilan($a, (string) ($p['mois'] ?? '')),
            'equipe_interac' => $this->interac($a, $p, $commandeId),
            'equipe_courriel' => $this->courrielRecu($a, $p, $commandeId),
            default => null,
        };
    }

    // ---------------------------------------------------------------- résumé du matin

    private function resume(string $a): ?MailMessage
    {
        $d = $this->ctx->service(Automatismes::class)->donneesResume();
        if ($d['a_faire'] === 0) {
            return null;
        }
        $liens = $this->ctx->liens();
        $commande = static fn (array $c, ?string $action = null) => $liens->gestion('commandes?commande=' . $c['commande_id'] . ($action !== null ? '&action=' . $action : ''));

        $blocs = [['texte', $this->bonjour($a) . ' voici ce qui attend à la librairie ce matin.']];
        $titres = [];
        if ($d['messages'] !== []) {
            $titres[] = self::nombre(count($d['messages']), 'message sans réponse', 'messages sans réponse');
            $blocs[] = ['liste', 'Messages sans réponse', array_map(static fn (array $m) => [
                $m['reference'] . ', ' . $m['nom'] . ', le ' . Gabarits::date($m['depuis']) . ' : « ' . $m['extrait'] . ' »',
                $commande($m, 'repondre'),
            ], $d['messages'])];
        }
        if ($d['a_preparer'] !== []) {
            $titres[] = self::nombre(count($d['a_preparer']), 'commande à préparer', 'commandes à préparer');
            $blocs[] = ['liste', 'Commandes à préparer', array_map(static fn (array $c) => [
                $c['reference'] . ', ' . $c['nom'] . ', reçue le ' . Gabarits::date($c['depuis']),
                $commande($c, 'preparer'),
            ], $d['a_preparer'])];
        }
        if ($d['virements'] !== []) {
            $titres[] = self::nombre(count($d['virements']), 'virement attendu', 'virements attendus');
            $blocs[] = ['liste', 'Virements Interac attendus', array_map(static fn (array $c) => [
                $c['reference'] . ', ' . $c['nom'] . ' : ' . Gabarits::prix($c['reste_cents']) . ', commande du ' . Gabarits::date($c['depuis']),
                $commande($c, 'encaisser'),
            ], $d['virements'])];
            $blocs[] = ['petit', 'Le virement est arrivé ? Le lien ouvre la commande avec le paiement déjà rempli : il reste à confirmer.'];
        }
        if ($d['a_appeler'] !== []) {
            $titres[] = self::nombre(count($d['a_appeler']), 'client à appeler', 'clients à appeler');
            $blocs[] = ['liste', 'Clients à appeler', array_map(static fn (array $c) => [
                $c['nom'] . ($c['telephone'] !== null ? ' au ' . $c['telephone'] : ' (pas de numéro)') . ' : ' . $c['reference'] . ', ' . $c['raison'],
                $c['telephone'] !== null ? (Gabarits::lienTelephone($c['telephone']) ?? $commande($c)) : $commande($c),
            ], $d['a_appeler'])];
        }
        if ($d['caisse'] !== null) {
            $titres[] = 'caisse restée ouverte';
            $blocs[] = ['liste', 'Caisse', [['La caisse est ouverte depuis le ' . Gabarits::date($d['caisse']) . ' : pensez à la fermer après avoir compté.', $liens->gestion('caisse')]]];
        }
        if ($d['annulations_prevues'] !== []) {
            $blocs[] = ['liste', 'Annulations prévues', array_map(static fn (array $c) => [
                $c['reference'] . ', ' . $c['nom'] . ' : annulée le ' . Gabarits::date($c['limite']) . ' si personne ne se manifeste',
                $commande($c),
            ], $d['annulations_prevues'])];
        }
        if ($d['livres_attendus'] !== []) {
            $blocs[] = ['liste', 'Livres attendus par des clients', array_map(static fn (array $l) => [
                '« ' . $l['titre'] . ' » : ' . self::nombre($l['quantite'], 'exemplaire', 'exemplaires') . ' pour ' . self::nombre($l['commandes'], 'commande', 'commandes'),
                null,
            ], $d['livres_attendus'])];
        }

        $fait = [];
        if ($d['fait']['pretes'] > 0) {
            $fait[] = self::nombre($d['fait']['pretes'], 'commande marquée prête', 'commandes marquées prêtes') . ' (client prévenu)';
        }
        foreach ($d['fait']['virements'] as $v) {
            $fait[] = 'virement de ' . Gabarits::prix($v['montant_cents']) . ' enregistré pour ' . $v['reference'];
        }
        if ($d['fait']['avis'] > 0) {
            $fait[] = self::nombre($d['fait']['avis'], 'dernier avis envoyé', 'derniers avis envoyés') . ' avant annulation';
        }
        if ($d['fait']['annulees'] !== []) {
            $fait[] = 'commande' . (count($d['fait']['annulees']) > 1 ? 's' : '') . ' oubliée' . (count($d['fait']['annulees']) > 1 ? 's' : '') . ' annulée' . (count($d['fait']['annulees']) > 1 ? 's' : '') . ' : ' . implode(', ', $d['fait']['annulees']);
        }
        if ($d['fait']['rappels'] > 0) {
            $fait[] = self::nombre($d['fait']['rappels'], 'rappel de retrait envoyé', 'rappels de retrait envoyés');
        }
        if ($fait !== []) {
            $blocs[] = ['encadre', 'Fait tout seul depuis hier', array_map(static fn (string $f) => mb_strtoupper(mb_substr($f, 0, 1)) . mb_substr($f, 1) . '.', $fait)];
        }
        $blocs[] = ['bouton', $liens->gestion(''), 'Ouvrir la gestion'];
        $blocs[] = ['petit', 'Vous recevez ce résumé parce que vous êtes coché dans Réglages, Courriels de l\'équipe. Il part seulement les jours où quelque chose attend.'];

        $sujet = 'Ce matin à la librairie : ' . implode(', ', $titres);

        return $this->gabarits()->composer($a, $sujet, 'Le résumé du matin', $blocs);
    }

    // ---------------------------------------------------------------- bilan du mois

    private function bilan(string $a, string $mois): ?MailMessage
    {
        if (!preg_match('/^\d{4}-(0[1-9]|1[0-2])$/', $mois)) {
            return null;
        }
        [$du, $au] = Automatismes::bornesMois($mois);
        $r = $this->ctx->service(Compta::class)->resume($du, $au);
        $nomMois = self::MOIS[(int) substr($mois, 5, 2)] . ' ' . substr($mois, 0, 4);

        $parMode = [];
        foreach ($r['encaissements']['par_mode'] as $mode => $cents) {
            if ($cents > 0) {
                $parMode[] = (self::MODES[$mode] ?? $mode) . ' : ' . Gabarits::prix($cents);
            }
        }
        $meilleurs = array_slice($r['par_livre'], 0, 5);

        $blocs = [
            ['texte', $this->bonjour($a) . ' voici le bilan de la librairie pour ' . $nomMois . '.'],
            ['encadre', 'Ventes', [
                'Ventes : ' . Gabarits::prix($r['ventes']['nettes_cents']) . ($r['ventes']['rabais_cents'] > 0 ? ' (après ' . Gabarits::prix($r['ventes']['rabais_cents']) . ' de rabais)' : ''),
                self::nombre($r['ventes']['nb_exemplaires'], 'livre remis', 'livres remis') . ', ' . self::nombre($r['ventes']['nb_commandes'], 'commande', 'commandes'),
                'Marge brute : ' . Gabarits::prix($r['ventes']['marge_brute_cents']),
            ]],
            ['encadre', 'Argent', array_merge(
                ['Reçu : ' . Gabarits::prix($r['encaissements']['total_cents'])],
                $parMode,
                [
                    'Remboursé : ' . Gabarits::prix($r['remboursements_cents']),
                    'Dépenses : ' . Gabarits::prix($r['depenses']['total_cents']),
                    'Résultat du mois (reçu moins remboursé et dépensé) : ' . Gabarits::prix($r['resultat_tresorerie_cents']),
                ]
            )],
            ['encadre', 'À la fin du mois', [
                'À recevoir des clients : ' . Gabarits::prix($r['a_recevoir_cents']),
                'Acomptes détenus pour des clients : ' . Gabarits::prix($r['acomptes_cents']),
                'Valeur du stock (au coût) aujourd\'hui : ' . Gabarits::prix($r['valeur_stock_cents']),
            ]],
        ];
        if ($meilleurs !== []) {
            $blocs[] = ['liste', 'Les plus vendus', array_map(static fn (array $l) => [
                '« ' . \Evh\Librairie\Catalogue\Catalogue::titreAvecSerie($l) . ' » : ' . self::nombre($l['quantite'], 'exemplaire', 'exemplaires') . ', ' . Gabarits::prix($l['ventes_cents']),
                null,
            ], $meilleurs)];
        }

        $pieces = [];
        $absents = [];
        $csv = $this->ctx->service(Csv::class);
        foreach (['ventes' => 'ventes', 'paiements' => 'paiements', 'depenses' => 'dépenses'] as $type => $libelle) {
            $contenu = $csv->contenu($type, $du, $au);
            if ($contenu === null) {
                $absents[] = $libelle;
                continue;
            }
            $pieces[] = ['name' => 'librairie-' . $type . '-' . $mois . '.csv', 'content' => $contenu['contenu'], 'type' => 'text/csv; charset=utf-8'];
        }
        $blocs[] = ['texte', 'Le détail des ventes, des paiements et des dépenses est joint en fichiers CSV, à ouvrir avec Excel, Numbers ou LibreOffice.'
            . ($absents !== [] ? ' Trop long pour être joint : ' . implode(', ', $absents) . ' (exportez-le depuis la comptabilité).' : '')];
        $blocs[] = ['bouton', $this->ctx->liens()->gestion('compta'), 'Ouvrir la comptabilité'];
        $blocs[] = ['petit', 'Bilan envoyé tout seul le 1er de chaque mois. Les destinataires se choisissent dans Réglages, Courriels de l\'équipe.'];

        return $this->gabarits()->composer($a, 'Bilan de la librairie : ' . $nomMois, 'Bilan de ' . $nomMois, $blocs, [], null, $pieces);
    }

    // ---------------------------------------------------------------- virement à confirmer

    /** @param array<string, mixed> $p */
    private function interac(string $a, array $p, ?int $commandeId): ?MailMessage
    {
        $montant = (int) ($p['montant_cents'] ?? 0);
        if ($montant <= 0) {
            return null;
        }
        $expediteur = trim((string) ($p['expediteur'] ?? '')) ?: 'Quelqu\'un';
        $depose = (bool) ($p['depose'] ?? false);
        $reference = (string) ($p['reference'] ?? '');

        $raison = match ((string) ($p['raison'] ?? 'aucune')) {
            'reference_inconnue' => 'Le numéro de commande écrit dans le message ne correspond à aucune commande.',
            'annulee' => 'La commande indiquée dans le message est annulée.',
            'deja_payee' => 'La commande indiquée est déjà entièrement payée : c\'est peut-être un deuxième envoi.',
            'montant' => 'Le montant dépasse ce qui reste à payer sur la commande.',
            'plusieurs' => 'Plusieurs commandes pourraient correspondre : choisissez la bonne.',
            'non_authentifie' => 'Cet avis n\'a pas pu être authentifié comme venant d\'Interac : vérifiez dans votre compte bancaire que l\'argent est bien arrivé avant de l\'enregistrer.',
            'a_accepter' => 'L\'argent n\'a pas été déposé automatiquement : acceptez d\'abord le virement depuis votre banque, puis enregistrez-le.',
            'reglage' => 'L\'enregistrement automatique des virements est coupé dans les réglages.',
            default => 'Aucune commande ne correspond clairement à ce virement (pas de numéro de commande ni de téléphone reconnu dans le message).',
        };

        $details = array_values(array_filter([
            'Montant : ' . Gabarits::prix($montant),
            'Envoyé par : ' . $expediteur,
            ($p['message'] ?? '') !== '' ? 'Message du virement : « ' . $p['message'] . ' »' : 'Pas de message avec le virement',
            $reference !== '' ? 'Numéro de référence Interac : ' . $reference : null,
        ]));
        $blocs = [
            ['texte', $expediteur . ' a envoyé ' . Gabarits::prix($montant) . ' par virement Interac.' . ($depose ? ' L\'argent est déposé.' : '')],
            ['encadre', 'Le virement', $details],
            ['texte', $raison],
        ];

        $ids = array_values(array_filter(array_map('intval', explode(',', (string) ($p['candidats'] ?? '')))));
        if ($ids === [] && $commandeId !== null) {
            $ids = [$commandeId];
        }
        $commandes = $this->ctx->commandes();
        $boutons = 0;
        foreach (array_slice($ids, 0, 5) as $id) {
            $c = $commandes->charger($id);
            if ($c === null || $c['statut'] === Commandes::ANNULEE) {
                continue;
            }
            $reste = max(0, Commandes::du($c, $commandes->lignes($id)) - (int) $c['paye_cents']);
            $nom = trim(($c['client_prenom'] ?? '') . ' ' . ($c['client_nom'] ?? ''));
            if ($reste <= 0) {
                continue;
            }
            $route = 'commandes?commande=' . $id . '&action=encaisser&montant=' . min($montant, $reste) . '&mode=interac' . ($reference !== '' ? '&reference=' . rawurlencode($reference) : '');
            $blocs[] = [$boutons === 0 ? 'bouton' : 'bouton2', $this->ctx->liens()->gestion($route),
                'Enregistrer pour ' . $c['reference'] . ($nom !== '' ? ' (' . $nom . ', reste ' . Gabarits::prix($reste) . ')' : '')];
            $boutons++;
        }
        if ($boutons === 0) {
            $blocs[] = ['bouton', $this->ctx->liens()->gestion('commandes'), 'Chercher la commande'];
            $blocs[] = ['petit', 'Ouvrez la commande concernée, puis « Encaisser », mode Interac, avec le numéro de référence ci-dessus.'];
        } else {
            $blocs[] = ['petit', 'Le bouton ouvre la commande avec le paiement déjà rempli : vérifiez, puis confirmez.'];
        }

        return $this->gabarits()->composer($a, $depose
            ? 'Virement Interac de ' . $expediteur . ' (' . Gabarits::prix($montant) . ') à confirmer'
            : 'Virement Interac de ' . $expediteur . ' (' . Gabarits::prix($montant) . ') à accepter', 'Virement à confirmer', $blocs);
    }

    // ---------------------------------------------------------------- courriel transmis

    /** @param array<string, mixed> $p */
    private function courrielRecu(string $a, array $p, ?int $commandeId): ?MailMessage
    {
        $de = (string) ($p['de'] ?? '');
        if (!filter_var($de, FILTER_VALIDATE_EMAIL)) {
            return null;
        }
        $nom = trim((string) ($p['de_nom'] ?? ''));
        $qui = $nom !== '' ? $nom . ' (' . $de . ')' : $de;
        $sujet = trim((string) ($p['sujet'] ?? ''));
        $blocs = [
            ['texte', $qui . ' a écrit à la librairie' . ($sujet !== '' ? ', sujet « ' . $sujet . ' »' : '') . ' :'],
            ['citation', (string) ($p['texte'] ?? '')],
        ];
        $commande = $commandeId !== null ? $this->ctx->commandes()->charger($commandeId) : null;
        if ($commande !== null) {
            $blocs[] = ['texte', 'Ce courriel semble concerner la commande ' . $commande['reference'] . '.'];
            $blocs[] = ['bouton2', $this->ctx->liens()->gestion('commandes?commande=' . $commandeId), 'Ouvrir la commande ' . $commande['reference']];
        }
        $blocs[] = ['texte', 'Pour lui répondre, répondez simplement à ce courriel : votre réponse part directement à ' . $de . '.'];

        return $this->gabarits()->composer(
            $a,
            'Courriel reçu de ' . ($nom !== '' ? $nom : $de) . ($sujet !== '' ? ' : ' . $sujet : ''),
            'Courriel reçu',
            $blocs,
            [],
            $de
        );
    }

    // ---------------------------------------------------------------- outils

    private function gabarits(): Gabarits
    {
        return $this->ctx->service(Gabarits::class);
    }

    /** « Bonjour Florent, » si l'adresse est celle d'un membre. */
    private function bonjour(string $a): string
    {
        $membre = $this->ctx->equipe()->parCourriel($a);
        $prenom = $membre !== null ? trim(explode(' ', trim((string) $membre['nom']))[0]) : '';

        return $prenom !== '' ? 'Bonjour ' . $prenom . ',' : 'Bonjour,';
    }

    private static function nombre(int $n, string $un, string $plusieurs): string
    {
        return $n . ' ' . ($n > 1 ? $plusieurs : $un);
    }
}
