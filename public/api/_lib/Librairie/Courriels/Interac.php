<?php
declare(strict_types=1);

namespace Evh\Librairie\Courriels;

use Evh\Librairie\Commandes\Commandes;
use Evh\Librairie\Socle\Contexte;
use Evh\Librairie\Socle\Horloge;
use Evh\Librairie\Socle\Journal;

/**
 * Avis de virement Interac arrivés dans la boîte de la librairie.
 *
 * Un virement est enregistré tout seul seulement si tout concorde : avis
 * authentifié (signature DKIM du domaine interac.ca), argent déjà déposé,
 * une seule commande possible (numéro de commande ou numéro de téléphone
 * dans le message du virement, sinon nom et montant exact) et montant au
 * plus égal au reste à payer. Sinon, les membres avertis reçoivent un
 * courriel pour confirmer d'un clic dans la gestion.
 */
final class Interac
{
    public const DOMAINE = 'interac.ca';

    public function __construct(private readonly Contexte $ctx)
    {
    }

    /**
     * Lecture d'un avis Interac, ou null si le courriel n'en est pas un.
     *
     * @param array{de: ?string, sujet: string, texte: string} $courriel
     * @return array{montant_cents: int, expediteur: string, message: string, reference: ?string, depose: bool, officiel: bool}|null
     */
    public static function lire(array $courriel): ?array
    {
        $de = (string) ($courriel['de'] ?? '');
        $officiel = (bool) preg_match('/@([a-z0-9-]+\.)*' . preg_quote(self::DOMAINE, '/') . '$/', $de);
        $sujet = $courriel['sujet'];
        if (!$officiel && !preg_match('/\binterac\b/i', $sujet)) {
            return null;
        }
        $texte = $courriel['texte'];
        $montant = self::montant($sujet . "\n" . $texte);
        if ($montant === null) {
            return null;
        }

        return [
            'montant_cents' => $montant,
            'expediteur' => self::expediteur($sujet, $texte),
            'message' => self::messageDuVirement($texte),
            'reference' => preg_match('/(?:num[ée]ro\s+de\s+r[ée]f[ée]rence|reference\s+number|r[ée]f[ée]rence)\s*:?\s*([A-Za-z0-9]{8,30})\b/iu', $texte, $m) ? $m[1] : null,
            'depose' => (bool) preg_match('/d[ée]pos[ée]e?s?\s+automatiquement|automatiquement\s+d[ée]pos|a\s+[ée]t[ée]\s+d[ée]pos[ée]|ont\s+[ée]t[ée]\s+d[ée]pos[ée]s|automatically\s+deposited|ha(?:s|ve)\s+been\s+deposited/iu', $sujet . "\n" . $texte),
            'officiel' => $officiel,
        ];
    }

    /** « 1 234,56 $ » ou « $1,234.56 » en cents. */
    public static function montant(string $texte): ?int
    {
        if (preg_match('/(\d{1,3}(?:[ \x{00A0}\x{202F}]\d{3})*,\d{2})\s*\$/u', $texte, $m)) {
            $valeur = str_replace([' ', "\u{00A0}", "\u{202F}", ','], ['', '', '', '.'], $m[1]);
        } elseif (preg_match('/\$\s*(\d{1,3}(?:,\d{3})*\.\d{2})/', $texte, $m)) {
            $valeur = str_replace(',', '', $m[1]);
        } else {
            return null;
        }
        $cents = (int) round((float) $valeur * 100);

        return $cents > 0 ? $cents : null;
    }

    private static function expediteur(string $sujet, string $texte): string
    {
        foreach ([$sujet, $texte] as $source) {
            foreach (explode("\n", $source) as $ligne) {
                if (preg_match('/^(?:.*?:\s*)?(.{2,120}?)\s+(?:vous\s+a\s+envoy|has\s+sent\s+you|sent\s+you)/iu', trim($ligne), $m)) {
                    $morceaux = explode(',', $m[1]);

                    return trim(end($morceaux) ?: $m[1]);
                }
            }
        }

        return '';
    }

    private static function messageDuVirement(string $texte): string
    {
        $lignes = explode("\n", $texte);
        foreach ($lignes as $i => $ligne) {
            if (preg_match('/^\s*message\s*:\s*(.*)$/iu', $ligne, $m)) {
                $message = trim($m[1]);
                if ($message === '' && isset($lignes[$i + 1])) {
                    $message = trim($lignes[$i + 1]);
                }

                return mb_substr($message, 0, 400);
            }
        }

        return '';
    }

    /** Numéro de commande écrit dans un texte (« LIB-2026-0012 », « lib 2026 12 »...). */
    public static function referenceCommande(string $texte): ?string
    {
        if (preg_match('/\bLIB[\s._-]*(\d{4})[\s._-]*(\d{1,6})\b/i', $texte, $m)) {
            return sprintf('LIB-%s-%04d', $m[1], (int) $m[2]);
        }

        return null;
    }

    /** Numéro de téléphone nord-américain écrit dans un texte, en 10 chiffres. */
    public static function telephone(string $texte): ?string
    {
        if (preg_match('/(?<!\d)(?:\+?1[\s.-]?)?\(?(\d{3})\)?[\s.-]?(\d{3})[\s.-]?(\d{4})(?!\d)/', $texte, $m)) {
            return $m[1] . $m[2] . $m[3];
        }

        return null;
    }

    /**
     * Traite un avis : enregistre le paiement ou prévient l'équipe.
     *
     * @param array{montant_cents: int, expediteur: string, message: string, reference: ?string, depose: bool, officiel: bool} $avis
     * @return string « enregistre », « deja_enregistre » ou « a_confirmer »
     */
    public function traiter(array $avis, bool $authentifie, ?string $messageId): string
    {
        $base = $this->ctx->base();
        $referenceInterac = $avis['reference'] ?? ('courriel-' . substr(hash('sha256', (string) $messageId), 0, 16));
        if ($base->valeur("SELECT id FROM lib_paiements WHERE mode = 'interac' AND reference = ? LIMIT 1", [$referenceInterac]) !== null) {
            return 'deja_enregistre';
        }

        [$candidats, $sur, $raison] = $this->candidats($avis);
        $auto = $this->ctx->reglages()->automatisme('interac_auto');
        if ($sur !== null && $raison === null) {
            if (!$auto) {
                $raison = 'reglage';
            } elseif (!$authentifie || !$avis['officiel']) {
                $raison = 'non_authentifie';
            } elseif (!$avis['depose']) {
                $raison = 'a_accepter';
            }
        }

        if ($sur !== null && $raison === null) {
            $enregistre = $base->transaction(function () use ($base, $sur, $avis, $referenceInterac): bool {
                $commandes = $this->ctx->commandes();
                $commande = $commandes->charger($sur, true);
                if ($commande === null || $commande['statut'] === Commandes::ANNULEE) {
                    return false;
                }
                $reste = max(0, Commandes::du($commande, $commandes->lignes($sur, true)) - $commandes->totauxPaiements($sur, true)['net']);
                if ($avis['montant_cents'] > $reste
                    || $base->valeur("SELECT id FROM lib_paiements WHERE mode = 'interac' AND reference = ? LIMIT 1 FOR UPDATE", [$referenceInterac]) !== null) {
                    return false;
                }
                $paiementId = $this->ctx->paiements()->enregistrer($sur, 'encaissement', 'interac', $avis['montant_cents'], [
                    'reference' => $referenceInterac,
                    'note' => 'Virement Interac reconnu automatiquement' . ($avis['expediteur'] !== '' ? ' (envoyé par ' . mb_substr($avis['expediteur'], 0, 80) . ')' : ''),
                    'utilisateur_id' => null,
                    'acteur' => Journal::SYSTEME,
                ]);
                if ($commande['client_courriel'] !== null) {
                    $this->ctx->courriels()->mettreEnFile('paiement', (string) $commande['client_courriel'], ['commande_id' => $sur], ['paiement_id' => $paiementId]);
                }

                return true;
            });
            if ($enregistre) {
                return 'enregistre';
            }
            $raison = 'montant';
        }

        foreach ($this->ctx->reglages()->destinatairesEquipe() as $adresse) {
            $this->ctx->courriels()->mettreEnFile('equipe_interac', $adresse, ['commande_id' => count($candidats) === 1 ? $candidats[0] : null], [
                'raison' => $raison ?? 'aucune',
                'montant_cents' => $avis['montant_cents'],
                'expediteur' => mb_substr($avis['expediteur'], 0, 120),
                'message' => $avis['message'],
                'reference' => $avis['reference'],
                'depose' => $avis['depose'],
                'candidats' => implode(',', $candidats),
            ]);
        }
        $this->ctx->journal()->noter(Journal::SYSTEME, null, 'interac.a_confirmer', 'commande', count($candidats) === 1 ? $candidats[0] : null, [
            'montant_cents' => $avis['montant_cents'], 'raison' => $raison ?? 'aucune',
        ]);

        return 'a_confirmer';
    }

    /**
     * Commandes possibles pour un virement.
     *
     * @return array{0: list<int>, 1: ?int, 2: ?string} candidats, commande retenue, raison de ne pas enregistrer
     */
    private function candidats(array $avis): array
    {
        $base = $this->ctx->base();
        $texte = $avis['message'];
        $montant = $avis['montant_cents'];

        $reference = self::referenceCommande($texte);
        if ($reference !== null) {
            $commande = $base->ligne('SELECT id, statut FROM lib_commandes WHERE reference = ?', [$reference]);
            if ($commande === null) {
                return [[], null, 'reference_inconnue'];
            }
            $id = (int) $commande['id'];
            if ($commande['statut'] === Commandes::ANNULEE) {
                return [[$id], null, 'annulee'];
            }
            $reste = $this->reste($id);

            return [[$id], $id, $reste === 0 ? 'deja_payee' : ($montant > $reste ? 'montant' : null)];
        }

        $ouvertes = "statut NOT IN ('annulee') AND statut_paiement <> 'payee' AND cree_le >= ?";
        $depuis = Horloge::decale('-120 days');

        $telephone = self::telephone($texte);
        if ($telephone !== null) {
            $ids = array_map('intval', $base->colonne(
                "SELECT id FROM lib_commandes WHERE {$ouvertes}
                   AND RIGHT(REGEXP_REPLACE(COALESCE(client_telephone, ''), '[^0-9]', ''), 10) = ?
                 ORDER BY cree_le DESC LIMIT 5",
                [$depuis, $telephone]
            ));
            $ids = array_values(array_filter($ids, fn (int $id) => $this->reste($id) >= $montant));
            if (count($ids) === 1) {
                return [$ids, $ids[0], null];
            }
            $exacts = array_values(array_filter($ids, fn (int $id) => $this->reste($id) === $montant));
            if (count($exacts) === 1) {
                return [$ids, $exacts[0], null];
            }
            if ($ids !== []) {
                return [$ids, null, 'plusieurs'];
            }
        }

        // Nom de l'expéditeur et montant exact du reste à payer.
        $nom = self::nomNormalise($avis['expediteur']);
        if ($nom === '') {
            return [[], null, 'aucune'];
        }
        $trouves = [];
        foreach ($base->lignes(
            "SELECT id, client_prenom, client_nom FROM lib_commandes WHERE {$ouvertes} ORDER BY cree_le DESC LIMIT 300",
            [$depuis]
        ) as $c) {
            $complet = self::nomNormalise(($c['client_prenom'] ?? '') . ' ' . ($c['client_nom'] ?? ''));
            $inverse = self::nomNormalise(($c['client_nom'] ?? '') . ' ' . ($c['client_prenom'] ?? ''));
            if ($complet !== '' && ($nom === $complet || $nom === $inverse) && $this->reste((int) $c['id']) === $montant) {
                $trouves[] = (int) $c['id'];
            }
        }
        if (count($trouves) === 1) {
            return [$trouves, $trouves[0], null];
        }

        return [array_slice($trouves, 0, 5), null, $trouves === [] ? 'aucune' : 'plusieurs'];
    }

    private function reste(int $commandeId): int
    {
        $commandes = $this->ctx->commandes();
        $commande = $commandes->charger($commandeId);
        if ($commande === null) {
            return 0;
        }

        return max(0, Commandes::du($commande, $commandes->lignes($commandeId)) - (int) $commande['paye_cents']);
    }

    private static function nomNormalise(string $nom): string
    {
        $nom = mb_strtolower(trim($nom));
        $nom = strtr($nom, [
            'à' => 'a', 'â' => 'a', 'ä' => 'a', 'á' => 'a', 'ç' => 'c', 'é' => 'e', 'è' => 'e', 'ê' => 'e', 'ë' => 'e',
            'î' => 'i', 'ï' => 'i', 'í' => 'i', 'ô' => 'o', 'ö' => 'o', 'ó' => 'o', 'ù' => 'u', 'û' => 'u', 'ü' => 'u', 'ú' => 'u', 'ÿ' => 'y',
        ]);

        return trim(preg_replace('/[^a-z]+/', ' ', $nom) ?? '');
    }
}
