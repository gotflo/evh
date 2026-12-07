// Libellés français des valeurs renvoyées par l'API (voir server/librairie/API.md).

export const DISPONIBILITE = {
  en_stock: 'En stock',
  stock_limite: 'Derniers exemplaires',
  precommande: 'En précommande',
  a_paraitre: 'À paraître',
  epuise: 'Épuisé',
  disponible: 'Disponible',
};

export const STATUT_LIVRE = {
  brouillon: 'Brouillon',
  publie: 'Publié',
  archive: 'Archivé',
};

export const STATUT_COMMANDE = {
  recue: 'Reçue',
  en_attente_stock: 'En attente du livre',
  prete: 'Prête à récupérer',
  remise: 'Remise',
  annulee: 'Annulée',
};

export const STATUT_PAIEMENT = {
  non_payee: 'Non payée',
  partielle: 'Payée en partie',
  payee: 'Payée',
  remboursee: 'Remboursée',
};

export const CANAL = {
  en_ligne: 'En ligne',
  telephone: 'Par téléphone',
  comptoir: 'Au comptoir',
};

export const MODE_PAIEMENT = {
  comptant: 'Comptant',
  carte: 'Carte',
  interac: 'Virement Interac',
  cheque: 'Chèque',
  autre: 'Autre',
};

export const PAIEMENT_PREVU = {
  sur_place: 'Sur place, au retrait',
  interac: "Virement Interac à l'avance",
};

export const TYPE_PAIEMENT = {
  encaissement: 'Encaissement',
  remboursement: 'Remboursement',
};

export const TYPE_MOUVEMENT = {
  reception: 'Réception',
  vente: 'Vente',
  retour_client: "Retour d'un client",
  retour_fournisseur: 'Retour au fournisseur',
  ajustement: 'Ajustement',
  perte: 'Perte',
  don: 'Don',
  inventaire: 'Inventaire',
};

export const CATEGORIE_DEPENSE = {
  achat_livres: 'Achat de livres',
  transport: 'Transport et envoi',
  impression: 'Impression',
  materiel: 'Matériel',
  frais_bancaires: 'Frais bancaires',
  autre: 'Autre',
};

export const AUTEUR_MESSAGE = {
  client: 'Client',
  equipe: 'La librairie',
};

export const ROLE = {
  administrateur: 'Administrateur',
  gestionnaire: 'Gestionnaire',
  vendeur: 'Vendeur',
  comptable: 'Comptable',
};

/** Libellé d'une valeur, ou la valeur elle-même si elle est inconnue. */
export function libelle(table, valeur) {
  return table[valeur] ?? String(valeur ?? '');
}
