// Données des numéros de téléphone : indicatifs des pays, formes d'écriture
// des pays les plus fréquents pour l'église, régions des indicatifs régionaux
// du Canada et des pays qui partagent le +1.

/** Indicatifs de pays (sans le 1 de l'Amérique du Nord, traité à part). */
export const PAYS = {
  7: 'Russie ou Kazakhstan',
  20: 'Égypte', 27: 'Afrique du Sud', 30: 'Grèce', 31: 'Pays-Bas', 32: 'Belgique', 33: 'France', 34: 'Espagne',
  36: 'Hongrie', 39: 'Italie', 40: 'Roumanie', 41: 'Suisse', 43: 'Autriche', 44: 'Royaume-Uni', 45: 'Danemark',
  46: 'Suède', 47: 'Norvège', 48: 'Pologne', 49: 'Allemagne', 51: 'Pérou', 52: 'Mexique', 53: 'Cuba',
  54: 'Argentine', 55: 'Brésil', 56: 'Chili', 57: 'Colombie', 58: 'Venezuela', 60: 'Malaisie', 61: 'Australie',
  62: 'Indonésie', 63: 'Philippines', 64: 'Nouvelle-Zélande', 65: 'Singapour', 66: 'Thaïlande', 81: 'Japon',
  82: 'Corée du Sud', 84: 'Viêt Nam', 86: 'Chine', 90: 'Turquie', 91: 'Inde', 92: 'Pakistan', 93: 'Afghanistan',
  94: 'Sri Lanka', 95: 'Birmanie', 98: 'Iran',
  211: 'Soudan du Sud', 212: 'Maroc', 213: 'Algérie', 216: 'Tunisie', 218: 'Libye', 220: 'Gambie', 221: 'Sénégal',
  222: 'Mauritanie', 223: 'Mali', 224: 'Guinée', 225: 'Côte d\'Ivoire', 226: 'Burkina Faso', 227: 'Niger',
  228: 'Togo', 229: 'Bénin', 230: 'Maurice', 231: 'Liberia', 232: 'Sierra Leone', 233: 'Ghana', 234: 'Nigeria',
  235: 'Tchad', 236: 'Centrafrique', 237: 'Cameroun', 238: 'Cap-Vert', 239: 'Sao Tomé-et-Principe',
  240: 'Guinée équatoriale', 241: 'Gabon', 242: 'Congo', 243: 'République démocratique du Congo', 244: 'Angola',
  245: 'Guinée-Bissau', 248: 'Seychelles', 249: 'Soudan', 250: 'Rwanda', 251: 'Éthiopie', 252: 'Somalie',
  253: 'Djibouti', 254: 'Kenya', 255: 'Tanzanie', 256: 'Ouganda', 257: 'Burundi', 258: 'Mozambique',
  260: 'Zambie', 261: 'Madagascar', 262: 'La Réunion ou Mayotte', 263: 'Zimbabwe', 264: 'Namibie', 265: 'Malawi',
  266: 'Lesotho', 267: 'Botswana', 268: 'Eswatini', 269: 'Comores', 290: 'Sainte-Hélène', 291: 'Érythrée',
  297: 'Aruba', 298: 'Îles Féroé', 299: 'Groenland', 350: 'Gibraltar', 351: 'Portugal', 352: 'Luxembourg',
  353: 'Irlande', 354: 'Islande', 355: 'Albanie', 356: 'Malte', 357: 'Chypre', 358: 'Finlande', 359: 'Bulgarie',
  370: 'Lituanie', 371: 'Lettonie', 372: 'Estonie', 373: 'Moldavie', 374: 'Arménie', 375: 'Biélorussie',
  376: 'Andorre', 377: 'Monaco', 378: 'Saint-Marin', 379: 'Vatican', 380: 'Ukraine', 381: 'Serbie',
  382: 'Monténégro', 383: 'Kosovo', 385: 'Croatie', 386: 'Slovénie', 387: 'Bosnie-Herzégovine',
  389: 'Macédoine du Nord', 420: 'Tchéquie', 421: 'Slovaquie', 423: 'Liechtenstein', 500: 'Îles Malouines',
  501: 'Belize', 502: 'Guatemala', 503: 'Salvador', 504: 'Honduras', 505: 'Nicaragua', 506: 'Costa Rica',
  507: 'Panama', 508: 'Saint-Pierre-et-Miquelon', 509: 'Haïti', 590: 'Guadeloupe', 591: 'Bolivie', 592: 'Guyana',
  593: 'Équateur', 594: 'Guyane', 595: 'Paraguay', 596: 'Martinique', 597: 'Suriname', 598: 'Uruguay',
  599: 'Curaçao', 670: 'Timor oriental', 673: 'Brunei', 675: 'Papouasie-Nouvelle-Guinée', 676: 'Tonga',
  677: 'Îles Salomon', 678: 'Vanuatu', 679: 'Fidji', 681: 'Wallis-et-Futuna', 685: 'Samoa',
  687: 'Nouvelle-Calédonie', 689: 'Polynésie française', 850: 'Corée du Nord', 852: 'Hong Kong', 853: 'Macao',
  855: 'Cambodge', 856: 'Laos', 880: 'Bangladesh', 886: 'Taïwan', 960: 'Maldives', 961: 'Liban', 962: 'Jordanie',
  963: 'Syrie', 964: 'Irak', 965: 'Koweït', 966: 'Arabie saoudite', 967: 'Yémen', 968: 'Oman', 970: 'Palestine',
  971: 'Émirats arabes unis', 972: 'Israël', 973: 'Bahreïn', 974: 'Qatar', 975: 'Bhoutan', 976: 'Mongolie',
  977: 'Népal', 992: 'Tadjikistan', 993: 'Turkménistan', 994: 'Azerbaïdjan', 995: 'Géorgie', 996: 'Kirghizistan',
  998: 'Ouzbékistan',
};

/**
 * Forme d'écriture par pays : groupes de chiffres après l'indicatif,
 * longueurs possibles (chiffres après l'indicatif) et zéro du pays à retirer
 * (+33 06... s'écrit +33 6...). Les autres pays : groupes de 2 ou 3.
 */
export const FORMATS = {
  33: { groupes: [1, 2, 2, 2, 2], longueurs: [9], zero: true },
  32: { groupes: [3, 2, 2, 2], longueurs: [8, 9], zero: true, court: [1, 3, 2, 2] },
  41: { groupes: [2, 3, 2, 2], longueurs: [9], zero: true },
  44: { groupes: [4, 6], longueurs: [10], zero: true },
  49: { groupes: [3, 4, 4], zero: true },
  31: { groupes: [1, 2, 2, 2, 2], longueurs: [9], zero: true },
  34: { groupes: [3, 3, 3], longueurs: [9] },
  351: { groupes: [3, 3, 3], longueurs: [9] },
  212: { groupes: [1, 2, 2, 2, 2], longueurs: [9], zero: true },
  213: { groupes: [1, 2, 2, 2, 2], longueurs: [8, 9], zero: true, court: [2, 2, 2, 2] },
  216: { groupes: [2, 3, 3], longueurs: [8] },
  221: { groupes: [2, 3, 2, 2], longueurs: [9] },
  223: { groupes: [2, 2, 2, 2], longueurs: [8] },
  224: { groupes: [3, 2, 2, 2], longueurs: [9] },
  225: { groupes: [2, 2, 2, 2, 2], longueurs: [10] },
  226: { groupes: [2, 2, 2, 2], longueurs: [8] },
  227: { groupes: [2, 2, 2, 2], longueurs: [8] },
  228: { groupes: [2, 2, 2, 2], longueurs: [8] },
  229: { groupes: [2, 2, 2, 2, 2], longueurs: [8, 10], court: [2, 2, 2, 2] },
  233: { groupes: [2, 3, 4], longueurs: [9] },
  234: { groupes: [3, 3, 4] },
  235: { groupes: [2, 2, 2, 2], longueurs: [8] },
  236: { groupes: [2, 2, 2, 2], longueurs: [8] },
  237: { groupes: [1, 2, 2, 2, 2], longueurs: [9] },
  241: { groupes: [2, 2, 2, 2] },
  242: { groupes: [2, 3, 4], longueurs: [9] },
  243: { groupes: [3, 3, 3], longueurs: [9], zero: true },
  250: { groupes: [3, 3, 3], longueurs: [9], zero: true },
  257: { groupes: [2, 2, 2, 2], longueurs: [8] },
  261: { groupes: [2, 2, 3, 2], longueurs: [9], zero: true },
  262: { groupes: [3, 2, 2, 2], longueurs: [9], zero: true },
  509: { groupes: [4, 4], longueurs: [8] },
  590: { groupes: [3, 2, 2, 2], longueurs: [9], zero: true },
  594: { groupes: [3, 2, 2, 2], longueurs: [9], zero: true },
  596: { groupes: [3, 2, 2, 2], longueurs: [9], zero: true },
  52: { groupes: [2, 4, 4], longueurs: [10] },
  55: { groupes: [2, 5, 4], longueurs: [10, 11] },
  91: { groupes: [5, 5], longueurs: [10] },
};

/** Indicatifs régionaux du Canada, par province ou territoire. */
const CANADA = {
  'Québec': [263, 354, 367, 418, 438, 450, 468, 514, 579, 581, 819, 873],
  'Ontario': [226, 249, 289, 343, 365, 382, 416, 437, 519, 548, 613, 647, 683, 705, 742, 753, 807, 905, 942],
  'Colombie-Britannique': [236, 250, 257, 604, 672, 778],
  'Alberta': [368, 403, 587, 780, 825],
  'Saskatchewan': [306, 474, 639],
  'Manitoba': [204, 431, 584],
  'Nouveau-Brunswick': [428, 506],
  'Nouvelle-Écosse ou Île-du-Prince-Édouard': [782, 902],
  'Terre-Neuve-et-Labrador': [709, 879],
  'Yukon, Territoires du Nord-Ouest ou Nunavut': [867],
};

/** Pays des Caraïbes et du Pacifique qui partagent le +1. */
const AUTRES_PLUS_UN = {
  242: 'Bahamas', 246: 'Barbade', 264: 'Anguilla', 268: 'Antigua-et-Barbuda', 284: 'Îles Vierges britanniques',
  340: 'Îles Vierges des États-Unis', 345: 'Îles Caïmans', 441: 'Bermudes', 473: 'Grenade',
  649: 'Îles Turques-et-Caïques', 658: 'Jamaïque', 664: 'Montserrat', 670: 'Îles Mariannes du Nord', 671: 'Guam',
  684: 'Samoa américaines', 721: 'Saint-Martin', 758: 'Sainte-Lucie', 767: 'Dominique',
  784: 'Saint-Vincent-et-les-Grenadines', 787: 'Porto Rico', 809: 'République dominicaine',
  829: 'République dominicaine', 849: 'République dominicaine', 868: 'Trinité-et-Tobago',
  869: 'Saint-Kitts-et-Nevis', 876: 'Jamaïque', 939: 'Porto Rico',
};

const SANS_FRAIS = [800, 833, 844, 855, 866, 877, 888];
const CANADA_HORS_REGION = [600, 622, 633, 644, 655, 677, 688];

const REGIONS = new Map();
for (const [province, indicatifs] of Object.entries(CANADA)) {
  for (const indicatif of indicatifs) REGIONS.set(indicatif, `${province}, Canada`);
}

/** Où se trouve un numéro d'Amérique du Nord, d'après ses 3 premiers chiffres ; '' si impossible. */
export function regionAmeriqueDuNord(indicatifRegional) {
  if (!/^[2-9]\d\d$/.test(indicatifRegional)) return '';
  const n = Number(indicatifRegional);
  if (REGIONS.has(n)) return REGIONS.get(n);
  if (SANS_FRAIS.includes(n)) return 'numéro sans frais, Canada et États-Unis';
  if (AUTRES_PLUS_UN[n]) return AUTRES_PLUS_UN[n];
  if (CANADA_HORS_REGION.includes(n)) return 'Canada';
  return 'États-Unis';
}
