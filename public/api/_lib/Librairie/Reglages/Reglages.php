<?php
declare(strict_types=1);

namespace Evh\Librairie\Reglages;

use Evh\Librairie\Socle\Contexte;
use Evh\Librairie\Socle\Horloge;
use Evh\Librairie\Socle\Base;
use Evh\Librairie\Socle\Journal;
use Evh\Librairie\Socle\Permissions;
use Evh\Librairie\Socle\Validateur;

/**
 * Réglages de la librairie (API 2 « ReglagesPublics » et API 6.9 « Reglages »).
 * Les valeurs par défaut vivent ici ; lib_reglages ne garde que ce que
 * l'équipe a modifié (une ligne par clé, valeur en JSON).
 *
 * Les clés « etat.* » de lib_reglages ne sont pas des réglages : ce sont des
 * repères des tâches automatiques (dernier résumé du matin, dernier bilan
 * mensuel...). Elles ne sortent jamais par l'API.
 */
final class Reglages
{
    public const MODES_SUR_PLACE = ['comptant', 'carte', 'interac', 'cheque', 'autre'];
    public const PAIEMENTS_PREVUS = ['sur_place', 'interac'];
    /** Membres qui reçoivent les courriels de l'équipe (et membres du bilan). */
    public const MAX_MEMBRES = 5;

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
            // Membres de l'équipe (identifiants) qui reçoivent les courriels de
            // la librairie à l'adresse de leur compte.
            'membres_avertis' => [],
            // Membres qui reçoivent le bilan du mois ; vide : les comptables.
            'bilan_membres' => [],
            'automatismes' => [
                'prete_auto' => true,
                'annulation_oubli' => true,
                'resume_matin' => true,
                'bilan_mensuel' => true,
                'interac_auto' => true,
            ],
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

    /** Une tâche automatique est-elle active ? (clé absente : valeur par défaut). */
    public function automatisme(string $cle): bool
    {
        $valeurs = $this->valeur('automatismes');

        return (bool) ($valeurs[$cle] ?? self::defauts()['automatismes'][$cle] ?? false);
    }

    /**
     * Adresses qui reçoivent les courriels de l'équipe : l'adresse de
     * connexion des membres choisis (comptes actifs), puis les adresses en plus.
     *
     * @return list<string>
     */
    public function destinatairesEquipe(): array
    {
        $adresses = array_column($this->membresParIds((array) $this->valeur('membres_avertis')), 'courriel');
        foreach ((array) $this->valeur('notifications_equipe') as $adresse) {
            $adresses[] = mb_strtolower((string) $adresse);
        }

        return array_values(array_unique(array_map('mb_strtolower', $adresses)));
    }

    /**
     * Destinataires du bilan du mois : les membres choisis qui voient la
     * comptabilité ; personne de choisi, les comptables actifs, sinon les
     * membres avertis qui voient la comptabilité.
     *
     * @return list<string>
     */
    public function destinatairesBilan(): array
    {
        $membres = $this->membresParIds((array) $this->valeur('bilan_membres'), 'compta.voir');
        if ($membres === [] && (array) $this->valeur('bilan_membres') === []) {
            $comptables = $this->ctx->base()->colonne('SELECT id FROM lib_utilisateurs WHERE role = ? AND actif = 1 ORDER BY id', [Permissions::COMPTABLE]);
            $membres = $this->membresParIds($comptables, 'compta.voir');
            if ($membres === []) {
                $membres = $this->membresParIds((array) $this->valeur('membres_avertis'), 'compta.voir');
            }
        }

        return array_values(array_unique(array_map(static fn (array $m) => mb_strtolower((string) $m['courriel']), $membres)));
    }

    /**
     * Membres actifs de l'équipe, pour choisir qui reçoit les courriels.
     *
     * @return list<array{id: int, nom: string, courriel: string, role: string, role_libelle: string, compta: bool, invitation: bool}>
     */
    public function membresActifs(): array
    {
        return array_map(static fn (array $u) => [
            'id' => (int) $u['id'],
            'nom' => (string) $u['nom'],
            'courriel' => (string) $u['courriel'],
            'role' => (string) $u['role'],
            'role_libelle' => Permissions::LIBELLES[$u['role']] ?? (string) $u['role'],
            'compta' => Permissions::a((string) $u['role'], 'compta.voir'),
            'invitation' => $u['mot_de_passe_hash'] === null,
        ], $this->ctx->base()->lignes('SELECT id, nom, courriel, role, mot_de_passe_hash FROM lib_utilisateurs WHERE actif = 1 ORDER BY nom, id'));
    }

    /**
     * Membres actifs parmi des identifiants (ordre des identifiants gardé).
     *
     * @param array<mixed> $ids
     * @return list<array{id: int, courriel: string, role: string}>
     */
    private function membresParIds(array $ids, ?string $permission = null): array
    {
        $ids = array_values(array_unique(array_filter(array_map('intval', $ids), static fn (int $id) => $id > 0)));
        if ($ids === []) {
            return [];
        }
        $lignes = $this->ctx->base()->lignes(
            'SELECT id, courriel, role FROM lib_utilisateurs WHERE actif = 1 AND id IN (' . Base::marques(count($ids)) . ')',
            $ids
        );
        $parId = [];
        foreach ($lignes as $ligne) {
            if ($permission === null || Permissions::a((string) $ligne['role'], $permission)) {
                $parId[(int) $ligne['id']] = ['id' => (int) $ligne['id'], 'courriel' => (string) $ligne['courriel'], 'role' => (string) $ligne['role']];
            }
        }

        return array_values(array_filter(array_map(static fn (int $id) => $parId[$id] ?? null, $ids)));
    }

    /** Repère d'une tâche automatique (clé « etat.* »), ou null. */
    public function etat(string $cle): ?string
    {
        $valeur = $this->ctx->base()->valeur('SELECT valeur FROM lib_reglages WHERE cle = ?', ['etat.' . $cle]);

        return is_string($valeur) ? (json_decode($valeur, true) ?? null) : null;
    }

    /**
     * Pose un repère seulement s'il vaut encore $attendu : deux tâches lancées
     * en même temps ne font jamais le même travail deux fois.
     *
     * @return bool true si le repère a été posé par cet appel
     */
    public function poserEtat(string $cle, string $valeur, ?string $attendu): bool
    {
        $base = $this->ctx->base();
        $json = json_encode($valeur, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        if ($attendu === null) {
            return $base->executer(
                'INSERT IGNORE INTO lib_reglages (cle, valeur, modifie_le, modifie_par) VALUES (?, ?, ?, NULL)',
                ['etat.' . $cle, $json, Horloge::maintenant()]
            ) === 1;
        }

        return $base->executer(
            'UPDATE lib_reglages SET valeur = ?, modifie_le = ? WHERE cle = ? AND valeur = ?',
            [$json, Horloge::maintenant(), 'etat.' . $cle, json_encode($attendu, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES)]
        ) === 1;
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
        if (array_key_exists('membres_avertis', $partiel)) {
            $propres['membres_avertis'] = $this->validerMembres($v, 'membres_avertis', null);
        }
        if (array_key_exists('bilan_membres', $partiel)) {
            $propres['bilan_membres'] = $this->validerMembres($v, 'bilan_membres', 'compta.voir');
        }
        if (array_key_exists('automatismes', $partiel)) {
            if (!is_array($partiel['automatismes'])) {
                $v->erreur('automatismes', 'Réglage mal formé.');
            } else {
                $automatismes = [];
                foreach (self::defauts()['automatismes'] as $cle => $defaut) {
                    $automatismes[$cle] = $v->booleen('automatismes.' . $cle, $defaut, 'automatismes.' . $cle);
                }
                $propres['automatismes'] = $automatismes;
            }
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

    /**
     * Liste de membres : identifiants de comptes actifs (et qui voient la
     * comptabilité pour le bilan), sans doublon.
     *
     * @return list<int>
     */
    private function validerMembres(Validateur $v, string $cle, ?string $permission): array
    {
        $liste = $v->liste($cle, 0, self::MAX_MEMBRES, $cle, 'Choisissez au plus ' . self::MAX_MEMBRES . ' personnes.') ?? [];
        $ids = [];
        foreach ($liste as $id) {
            if (!is_int($id) || $id <= 0) {
                $v->erreur($cle, 'Membre inconnu.');
                return [];
            }
            $ids[] = $id;
        }
        $ids = array_values(array_unique($ids));
        if (count($this->membresParIds($ids, $permission)) !== count($ids)) {
            $v->erreur($cle, $permission === null
                ? "Une des personnes choisies n'a plus accès à la gestion."
                : "Une des personnes choisies n'a pas accès à la comptabilité.");
        }

        return $ids;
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
