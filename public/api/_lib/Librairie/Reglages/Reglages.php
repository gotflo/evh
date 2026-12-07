<?php
declare(strict_types=1);

namespace Evh\Librairie\Reglages;

use Evh\Librairie\Socle\Contexte;
use Evh\Librairie\Socle\Horloge;
use Evh\Librairie\Socle\Journal;
use Evh\Librairie\Socle\Validateur;

/**
 * Réglages de la librairie (API 2 « ReglagesPublics » et API 6.9 « Reglages »).
 * Les valeurs par défaut vivent ici ; lib_reglages ne garde que ce que
 * l'équipe a modifié (une ligne par clé, valeur en JSON).
 */
final class Reglages
{
    public const MODES_SUR_PLACE = ['comptant', 'carte', 'interac', 'cheque', 'autre'];
    public const PAIEMENTS_PREVUS = ['sur_place', 'interac'];

    /** @var array<string, mixed>|null */
    private ?array $cache = null;

    public function __construct(private readonly Contexte $ctx)
    {
    }

    /** @return array<string, mixed> */
    public static function defauts(): array
    {
        return [
            'boutique_ouverte' => true,
            'message' => null,
            'nom' => "Librairie Vases d'Honneur Chicoutimi",
            'contact' => ['courriel' => 'contact@evhca.com', 'telephone' => '(438) 350-3229'],
            'modes_retrait' => [
                ['cle' => 'eglise', 'libelle' => "À l'église, après le culte du dimanche", 'details' => '70 Rue Racine Est, Chicoutimi', 'actif' => true],
            ],
            'paiement' => [
                'sur_place' => ['actif' => true, 'modes' => ['comptant', 'carte', 'interac']],
                'interac' => ['actif' => false, 'courriel' => null, 'consignes' => 'Inscrivez votre numéro de commande dans le message du virement.'],
            ],
            'limite_par_livre' => 10,
            'delai_retrait_jours' => 21,
            'annulation_client' => true,
            'courriel_reponse' => null,
            'notifications_equipe' => [],
            'rabais_max_vendeur_pct' => 10,
        ];
    }

    /** Réglages complets (objet « Reglages » de la gestion). @return array<string, mixed> */
    public function tous(): array
    {
        if ($this->cache !== null) {
            return $this->cache;
        }
        $valeurs = self::defauts();
        foreach ($this->ctx->base()->lignes('SELECT cle, valeur FROM lib_reglages') as $ligne) {
            if (!array_key_exists($ligne['cle'], $valeurs)) {
                continue;
            }
            $valeur = json_decode((string) $ligne['valeur'], true);
            if (json_last_error() === JSON_ERROR_NONE) {
                $valeurs[$ligne['cle']] = $valeur;
            }
        }

        return $this->cache = $valeurs;
    }

    public function valeur(string $cle): mixed
    {
        return $this->tous()[$cle] ?? null;
    }

    /** Objet « ReglagesPublics » (API 2). @return array<string, mixed> */
    public function publics(): array
    {
        $r = $this->tous();
        $interac = $r['paiement']['interac'];
        $interacActif = $this->interacActif();

        return [
            'boutique_ouverte' => (bool) $r['boutique_ouverte'],
            'message' => $r['message'],
            'nom' => $r['nom'],
            'contact' => [
                'courriel' => $r['contact']['courriel'] ?? null,
                'telephone' => $r['contact']['telephone'] ?? null,
            ],
            'modes_retrait' => array_values(array_map(
                static fn (array $m) => ['cle' => $m['cle'], 'libelle' => $m['libelle'], 'details' => $m['details'] ?? null],
                $this->modesRetraitActifs()
            )),
            'paiement' => [
                'sur_place' => ['actif' => (bool) $r['paiement']['sur_place']['actif'], 'modes' => array_values($r['paiement']['sur_place']['modes'])],
                'interac' => [
                    'actif' => $interacActif,
                    'courriel' => $interacActif ? $interac['courriel'] : null,
                    'consignes' => $interac['consignes'] ?? null,
                ],
            ],
            'limite_par_livre' => (int) $r['limite_par_livre'],
            'delai_retrait_jours' => (int) $r['delai_retrait_jours'],
            'annulation_client' => (bool) $r['annulation_client'],
        ];
    }

    public function boutiqueOuverte(): bool
    {
        return (bool) $this->valeur('boutique_ouverte');
    }

    /** @return list<array{cle: string, libelle: string, details: ?string, actif: bool}> */
    public function modesRetraitActifs(): array
    {
        return array_values(array_filter($this->tous()['modes_retrait'], static fn (array $m) => !empty($m['actif'])));
    }

    /** @return array{cle: string, libelle: string, details: ?string, actif: bool}|null */
    public function modeRetrait(string $cle): ?array
    {
        foreach ($this->modesRetraitActifs() as $mode) {
            if ($mode['cle'] === $cle) {
                return $mode;
            }
        }

        return null;
    }

    /** Virement Interac à l'avance : actif seulement si une adresse est saisie. */
    public function interacActif(): bool
    {
        $interac = $this->tous()['paiement']['interac'];

        return !empty($interac['actif']) && !empty($interac['courriel']);
    }

    /** Modes de paiement prévus proposés au public. @return list<string> */
    public function paiementsPrevusActifs(): array
    {
        $modes = [];
        if (!empty($this->tous()['paiement']['sur_place']['actif'])) {
            $modes[] = 'sur_place';
        }
        if ($this->interacActif()) {
            $modes[] = 'interac';
        }

        return $modes;
    }

    /** Adresse de réponse des courriels (courriel_reponse, sinon le contact). */
    public function adresseReponse(): ?string
    {
        $r = $this->tous();

        return $r['courriel_reponse'] ?: ($r['contact']['courriel'] ?? null);
    }

    /**
     * Enregistre des réglages (partiel accepté : seules les clés envoyées
     * changent ; un objet envoyé remplace l'objet entier de sa clé).
     *
     * @param array<string, mixed> $partiel
     * @return array<string, mixed> réglages complets après enregistrement
     */
    public function enregistrer(array $partiel, int $utilisateurId): array
    {
        $propres = $this->valider($partiel);
        if ($propres === []) {
            return $this->tous();
        }

        $base = $this->ctx->base();
        $maintenant = Horloge::maintenant();
        $base->transaction(function () use ($base, $propres, $maintenant, $utilisateurId): void {
            foreach ($propres as $cle => $valeur) {
                $base->executer(
                    'INSERT INTO lib_reglages (cle, valeur, modifie_le, modifie_par) VALUES (?, ?, ?, ?)
                     ON DUPLICATE KEY UPDATE valeur = VALUES(valeur), modifie_le = VALUES(modifie_le), modifie_par = VALUES(modifie_par)',
                    [$cle, json_encode($valeur, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), $maintenant, $utilisateurId]
                );
            }
            $this->ctx->journal()->noter(Journal::EQUIPE, $utilisateurId, 'reglages.modifier', 'reglages', null, ['cles' => array_keys($propres)]);
            $this->ctx->signaler('reglages', 'catalogue');
        });
        $this->cache = null;

        return $this->tous();
    }

    /**
     * @param array<string, mixed> $partiel
     * @return array<string, mixed>
     */
    private function valider(array $partiel): array
    {
        $v = new Validateur($partiel);
        $propres = [];

        if (array_key_exists('boutique_ouverte', $partiel)) {
            $propres['boutique_ouverte'] = $v->booleen('boutique_ouverte');
        }
        if (array_key_exists('message', $partiel)) {
            $propres['message'] = $v->texte('message', 1, 300, false, true);
        }
        if (array_key_exists('nom', $partiel)) {
            $propres['nom'] = $v->texte('nom', 2, 120);
        }
        if (array_key_exists('contact', $partiel)) {
            $propres['contact'] = [
                'courriel' => $v->courriel('contact.courriel', false, 'contact.courriel'),
                'telephone' => $v->telephone('contact.telephone', false, 'contact.telephone'),
            ];
        }
        if (array_key_exists('modes_retrait', $partiel)) {
            $modes = [];
            $liste = $v->liste('modes_retrait', 1, 10, 'modes_retrait', 'Indiquez entre 1 et 10 lieux de retrait.') ?? [];
            foreach ($liste as $i => $mode) {
                if (!is_array($mode)) {
                    $v->erreur('modes_retrait', 'Lieu de retrait mal formé.');
                    continue;
                }
                $vm = new Validateur($mode);
                $cle = $vm->texte('cle', 2, 40, true, false, 'cle');
                if ($cle !== null && !preg_match('/^[a-z0-9-]{2,40}$/', $cle)) {
                    $vm->erreur('cle', 'Lettres minuscules, chiffres et tirets seulement.');
                }
                $propre = [
                    'cle' => $cle,
                    'libelle' => $vm->texte('libelle', 2, 150, true, false, 'libelle', 'le nom du lieu de retrait'),
                    'details' => $vm->texte('details', 1, 300, false),
                    'actif' => $vm->booleen('actif', true),
                ];
                foreach ($vm->erreurs() as $champ => $message) {
                    $v->erreur("modes_retrait.{$i}.{$champ}", $message);
                }
                $modes[] = $propre;
            }
            $cles = array_column($modes, 'cle');
            if (count($cles) !== count(array_unique($cles))) {
                $v->erreur('modes_retrait', 'Deux lieux de retrait ont la même clé.');
            }
            if ($modes !== [] && !in_array(true, array_column($modes, 'actif'), true)) {
                $v->erreur('modes_retrait', 'Gardez au moins un lieu de retrait actif.');
            }
            $propres['modes_retrait'] = $modes;
        }
        if (array_key_exists('paiement', $partiel)) {
            $modesSurPlace = $v->brut('paiement.sur_place.modes');
            if (!is_array($modesSurPlace) || array_diff($modesSurPlace, self::MODES_SUR_PLACE) !== []) {
                $v->erreur('paiement.sur_place.modes', 'Modes de paiement sur place inconnus.');
                $modesSurPlace = [];
            }
            $paiement = [
                'sur_place' => [
                    'actif' => $v->booleen('paiement.sur_place.actif', false, 'paiement.sur_place.actif'),
                    'modes' => array_values(array_unique(array_map('strval', $modesSurPlace))),
                ],
                'interac' => [
                    'actif' => $v->booleen('paiement.interac.actif', false, 'paiement.interac.actif'),
                    'courriel' => $v->courriel('paiement.interac.courriel', false, 'paiement.interac.courriel'),
                    'consignes' => $v->texte('paiement.interac.consignes', 1, 300, false, true, 'paiement.interac.consignes'),
                ],
            ];
            if ($paiement['interac']['actif'] && $paiement['interac']['courriel'] === null) {
                $v->erreur('paiement.interac.courriel', "Indiquez l'adresse qui reçoit les virements Interac.");
            }
            if (!$paiement['sur_place']['actif'] && !$paiement['interac']['actif']) {
                $v->erreur('paiement', 'Gardez au moins un mode de paiement actif.');
            }
            $propres['paiement'] = $paiement;
        }
        if (array_key_exists('limite_par_livre', $partiel)) {
            $propres['limite_par_livre'] = $v->entier('limite_par_livre', 1, 100);
        }
        if (array_key_exists('delai_retrait_jours', $partiel)) {
            $propres['delai_retrait_jours'] = $v->entier('delai_retrait_jours', 1, 120);
        }
        if (array_key_exists('annulation_client', $partiel)) {
            $propres['annulation_client'] = $v->booleen('annulation_client');
        }
        if (array_key_exists('courriel_reponse', $partiel)) {
            $propres['courriel_reponse'] = $v->courriel('courriel_reponse', false);
        }
        if (array_key_exists('notifications_equipe', $partiel)) {
            $adresses = [];
            foreach ($v->liste('notifications_equipe', 0, 10, 'notifications_equipe', 'Dix adresses au plus.') ?? [] as $adresse) {
                $propre = is_string($adresse) ? Validateur::normaliserCourriel($adresse) : null;
                if ($propre === null) {
                    $v->erreur('notifications_equipe', "Une des adresses n'est pas valide.");
                    continue;
                }
                $adresses[] = $propre;
            }
            $propres['notifications_equipe'] = array_values(array_unique($adresses));
        }
        if (array_key_exists('rabais_max_vendeur_pct', $partiel)) {
            $propres['rabais_max_vendeur_pct'] = $v->entier('rabais_max_vendeur_pct', 0, 100);
        }

        foreach (array_keys($partiel) as $cle) {
            // Aucune taxe sur la librairie (décision de l'église du 2026-12-05) :
            // il n'y a pas de réglage de taxe, un champ « taxes » reçu est ignoré.
            if ($cle !== 'taxes' && !array_key_exists($cle, self::defauts())) {
                $v->erreur((string) $cle, 'Réglage inconnu.');
            }
        }
        $v->verifier();

        return $propres;
    }

    /** Division entière arrondie au plus proche, demi vers le haut (valeurs positives ou négatives). */
    public static function arrondi(int $numerateur, int $denominateur): int
    {
        if ($denominateur <= 0) {
            throw new \InvalidArgumentException('Dénominateur invalide');
        }
        $signe = $numerateur < 0 ? -1 : 1;

        return $signe * intdiv(2 * abs($numerateur) + $denominateur, 2 * $denominateur);
    }

    public function viderCache(): void
    {
        $this->cache = null;
    }
}
