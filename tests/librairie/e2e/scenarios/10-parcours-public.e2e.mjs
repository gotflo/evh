// Parcours complet d'une personne dans la vitrine : recherche, filtres et tri
// gardés dans l'adresse, fiche, ajout au panier (carte et fiche), tiroir,
// onglets synchronisés, réservation en étapes avec double clic, confirmation,
// courriel, suivi mis à jour en direct, message et annulation.

import { ouvrirVitrine, ouvrirFiche, nombrePanier, reserver, capture } from '../outils/parcours.mjs';
import { interditsDans } from '../outils/controles.mjs';
import { pause } from '../outils/cdp.mjs';

export const titre = 'Parcours public complet dans le navigateur';

export default async function ({ navigateur, rapport: v, env }) {
  const { BASE, valeurSql, sql } = env;
  const { parSlug } = await env.catalogue();
  const ctx = await navigateur.contexte();
  const page = await ctx.page({ largeur: 1280, hauteur: 800 });

  /* ---------- Vitrine ---------- */
  const t0 = Date.now();
  await ouvrirVitrine(page);
  await pause(1500);
  const requetesCatalogue = page.requetesDepuis(t0).filter((r) => r.url.includes('r=catalogue'));
  v.egal(requetesCatalogue.length, 1, 'vitrine : le catalogue est demandé une seule fois au chargement');
  const nbCartes = await page.eval("document.querySelectorAll('[data-lib=grille] .lib-carte').length");
  v.egal(nbCartes, Object.keys(parSlug).length, 'vitrine : une carte par livre publié');
  v.ok(await page.eval("document.querySelector('[data-lib=vedette] .lib-vedette-nom')?.textContent.includes('porteur de Gloire')"), 'livre du moment affiché');
  v.ok(await page.eval("!document.querySelector('[data-lib=rang-a-paraitre]').hidden && document.querySelector('[data-lib=liste-a-paraitre]').textContent.includes('7 Alertes')"), 'rang « À paraître » avec le livre à paraître');
  v.ok(await page.eval("document.querySelector('[data-lib=total]').textContent.trim().length > 0"), 'nombre de livres annoncé');
  await capture(page, 'p1-vitrine-1280', { pleinePage: true });

  // Recherche sans accents ni casse, état dans l'adresse.
  await page.saisir('#lib-q', 'FIDELITE');
  await page.attendre("location.search.includes('q=FIDELITE') || location.search.includes('q=fidelite')", { message: 'q dans l\'adresse' });
  await pause(300);
  const titresTrouves = await page.eval("[...document.querySelectorAll('[data-lib=grille] .lib-carte-nom')].map((e) => e.textContent)");
  v.ok(titresTrouves.length === 1 && /fidélité/i.test(titresTrouves[0]), 'recherche sans accents ni casse : « FIDELITE » trouve « La fidélité... »', titresTrouves);
  v.ok(await page.eval("document.querySelector('[data-lib=rang-nouveautes]').hidden && document.querySelector('[data-lib=rang-a-paraitre]').hidden"), 'recherche active : rangs Nouveautés et À paraître masqués');
  await page.saisir('#lib-q', 'boost');
  await pause(400);
  const nbBoost = await page.eval("document.querySelectorAll('[data-lib=grille] .lib-carte').length");
  v.ok(nbBoost >= 5, `recherche « boost » : la collection (${nbBoost} livres)`);
  await page.recharger();
  await page.attendre("document.querySelectorAll('[data-lib=grille] .lib-carte').length > 0");
  v.egal(await page.eval("document.getElementById('lib-q').value"), 'boost', 'recherche gardée après rechargement');
  v.egal(await page.eval("document.querySelectorAll('[data-lib=grille] .lib-carte').length"), nbBoost, 'mêmes résultats après rechargement');
  await page.saisir('#lib-q', 'zzzzqqq');
  await pause(400);
  v.ok(await page.eval("!document.querySelector('[data-lib=etat]').hidden && /Aucun livre/.test(document.querySelector('[data-lib=etat]').textContent)"), 'recherche sans résultat : message clair');
  await page.cliquer('[data-lib=etat] button');
  await pause(300);
  v.egal(await page.eval("document.getElementById('lib-q').value"), '', 'bouton « Effacer la recherche »');

  // Filtres et tri par l'adresse.
  await ouvrirVitrine(page, '?dispo=maintenant&tri=prix_croissant');
  const filtre = await page.eval(`(() => {
    const cartes = [...document.querySelectorAll('[data-lib=grille] .lib-carte')];
    const prix = cartes.map((c) => Number((c.querySelector('.lib-prix')?.textContent || '0').replace(/[^0-9,]/g, '').replace(',', '.')));
    return { n: cartes.length, classes: cartes.map((c) => c.className), prix, dispo: document.getElementById('lib-dispo').value, tri: document.getElementById('lib-tri').value, actifs: document.querySelector('[data-lib=filtres-actifs]').textContent };
  })()`);
  v.egal(filtre.dispo, 'maintenant', 'filtre de disponibilité lu dans l\'adresse');
  v.ok(filtre.n > 0 && filtre.classes.every((c) => /en_stock|stock_limite/.test(c)), `filtre « en stock » appliqué (${filtre.n} livres)`, filtre.classes);
  v.ok(filtre.prix.every((p, i) => i === 0 || p >= filtre.prix[i - 1]), 'tri par prix croissant', filtre.prix);
  const trisDispo = await page.eval("[...document.getElementById('lib-tri').options].map((o) => o.value)");
  v.note(`tris proposés : ${trisDispo.join(', ')}`);
  await page.aller(BASE + '/librairie.html?categorie=inexistante&auteur=%3Cscript%3E&tri=nimporte');
  await page.attendre("!document.querySelector('[data-lib=grille]').hasAttribute('aria-busy')");
  v.ok(await page.eval("document.querySelectorAll('[data-lib=grille] .lib-carte').length >= 0 && !document.querySelector('script:not([src])')"), 'paramètres d\'adresse inconnus : page stable');
  v.note(`paramètres inconnus : ${await page.eval("document.querySelectorAll('[data-lib=grille] .lib-carte').length")} carte(s), filtres actifs « ${await page.eval("document.querySelector('[data-lib=filtres-actifs]').textContent.trim()")} »`);

  /* ---------- Ajout depuis une carte, tiroir ---------- */
  await ouvrirVitrine(page);
  const carte = `[data-lib=grille] .lib-carte[data-id="${parSlug['boost-5-oint-et-consacre'].id}"] .lib-ajout`;
  await page.cliquer(carte);
  await page.attendre("document.querySelector('[data-lib=toasts]').textContent.includes('panier')", { message: 'toast d\'ajout' });
  v.egal(await nombrePanier(page), 1, 'ajout depuis une carte : compteur à 1');
  v.ok(await page.eval("/Ajouté/.test(document.querySelector('" + carte + " .lib-ajout-texte').textContent)"), 'bouton de la carte confirme « Ajouté »');
  await page.cliquer('.lib-nav [data-lib-ouvrir-panier]');
  await page.attendre("document.querySelector('[data-lib=tiroir]').open && document.querySelectorAll('[data-lib=tiroir] .lib-ligne').length === 1", { message: 'tiroir ouvert avec 1 ligne' });
  await page.attendre("!!document.querySelector('[data-lib=tiroir-pied] .lib-totaux:not(.lib-totaux--estime)')", { message: 'totaux vérifiés par le serveur', delai: 8000 });
  v.ok(true, 'tiroir : panier vérifié par le serveur');
  await capture(page, 'p1-tiroir-1280');
  await page.touche('Escape');
  await page.attendre("!document.querySelector('[data-lib=tiroir]').open", { message: 'tiroir fermé par Échap' });
  v.ok(true, 'tiroir fermé par Échap');

  /* ---------- Fiche, quantité, limite ---------- */
  const t1 = Date.now();
  await ouvrirFiche(page, 'devenir-un-porteur-de-gloire');
  v.ok(await page.eval("document.querySelector('h1.lib-fiche-titre')?.textContent === 'Devenir un porteur de Gloire'"), 'fiche : titre');
  v.ok(await page.eval("!!document.querySelector('.lib-ariane a[href=\"/librairie.html\"]')"), 'fiche : fil d\'Ariane');
  v.ok(await page.eval("document.title.includes('Devenir un porteur de Gloire')"), 'fiche : titre de l\'onglet');
  v.ok(await page.eval("!!document.querySelector('meta[property=\"og:image\"]')?.content.endsWith('-partage.jpg')"), 'fiche : image de partage');
  await page.saisir('[data-lib=achat] .lib-qte-champ', '3');
  await page.cliquer('[data-lib=achat] .lib-btn-ajout');
  await page.attendre("Number(document.querySelector('.lib-nav [data-lib-compte]').textContent) === 4", { message: 'compteur à 4' });
  v.ok(true, 'fiche : ajout de 3 exemplaires');
  v.ok(await page.eval("/déjà 3/.test(document.querySelector('[data-lib=deja]')?.textContent || '')"), 'fiche : « Vous en avez déjà 3 dans votre panier »');
  await page.saisir('[data-lib=achat] .lib-qte-champ', '50');
  await page.touche('Enter');
  v.egal(await page.eval("document.querySelector('[data-lib=achat] .lib-qte-champ').value"), '10', 'fiche : quantité bornée à 10');
  await page.cliquer('[data-lib=achat] .lib-btn-ajout');
  await pause(300);
  v.egal(await nombrePanier(page), 11, 'fiche : 10 au plus par livre (3 + 7)');
  const toastLimite = await page.eval("document.querySelector('[data-lib=toasts]').textContent");
  v.note(`toast après un ajout borné : « ${toastLimite.trim().slice(0, 120)} »`);
  const pageFiche = page.requetesDepuis(t1).filter((r) => r.url.includes('/api/'));
  const doublons = pageFiche.map((r) => `${r.methode} ${r.url.replace(BASE, '')}`).filter((u, i, l) => l.indexOf(u) !== i && !/pouls|r=panier/.test(u));
  v.ok(doublons.length === 0, 'fiche : aucune requête en double au chargement', doublons);

  // Fiche d'un livre épuisé : Prévenez-moi, pas d'ajout.
  await ouvrirFiche(page, 'manifeste-la-bonte-comme-dieu');
  v.ok(await page.eval("!document.querySelector('[data-lib=achat] .lib-btn-ajout') && !!document.querySelector('#alerte form')"), 'fiche épuisée : pas d\'ajout, formulaire « Prévenez-moi »');
  await ouvrirFiche(page, '7-alertes-avant-que-ton-couple-ne-se-brise');
  v.ok(await page.eval("!!document.querySelector('[data-lib=achat] .lib-btn-ajout')"), 'fiche à paraître : réservable (précommande)');
  v.ok(await page.eval("/paraître|sortie/i.test(document.querySelector('[data-lib=achat]').textContent)"), 'fiche à paraître : date ou mention de sortie');
  await page.aller(BASE + '/librairie/livre-qui-n-existe-pas');
  // Page librairie-introuvable : titre « Livre introuvable », texte « Ce livre n'est plus au catalogue ».
  v.ok(await page.eval("/introuvable|404/i.test(document.title) && /introuvable|n'existe|plus au catalogue/i.test(document.querySelector('main')?.innerText || '')"), 'fiche inconnue : page « introuvable » (titre et texte)');
  // Revue du 6 décembre : librairie-introuvable.html, servie en 404, avec un lien vers le catalogue.
  v.ok(await page.eval("[...document.querySelectorAll('main a[href]')].some((a) => ['/librairie', '/librairie/', '/librairie.html'].includes(new URL(a.href).pathname))"), 'fiche inconnue : lien vers le catalogue');

  /* ---------- Onglets synchronisés ---------- */
  const autre = await ctx.page({ largeur: 1280, hauteur: 800 });
  await ouvrirVitrine(autre);
  v.egal(await nombrePanier(autre), 11, 'deuxième onglet : même panier');
  await ouvrirVitrine(page);
  await page.cliquer(`[data-lib=grille] .lib-carte[data-id="${parSlug['le-fruit-d-une-vie-ordonnee'].id}"] .lib-ajout`);
  const synchro = await autre.attendreSans('Number(document.querySelector(\'.lib-nav [data-lib-compte]\').textContent) === 12', { delai: 3000 });
  v.ok(synchro, 'ajout dans un onglet : compteur de l\'autre onglet mis à jour sans recharger', { ici: await nombrePanier(page), autre: await nombrePanier(autre), stockage: await autre.eval("JSON.parse(localStorage.getItem('evh-lib-panier') || '[]').reduce((s, l) => s + l.quantite, 0)") }, 'C-008');
  await autre.fermer();

  /* ---------- Page panier ---------- */
  await page.aller(`${BASE}/librairie-panier.html`);
  await page.attendre("document.querySelectorAll('[data-lib=lignes] .lib-ligne').length === 3", { message: '3 lignes au panier' });
  await page.attendre("!!document.querySelector('[data-lib=resume-contenu] .lib-totaux:not(.lib-totaux--estime)')", { delai: 8000, message: 'résumé vérifié' });
  const id5 = parSlug['boost-5-oint-et-consacre'].id;
  await page.cliquer(`[data-lib=lignes] .lib-ligne[data-id="${id5}"] .lib-qte-bouton[data-role=plus]`);
  await pause(200);
  v.egal(await page.eval(`document.querySelector('[data-lib=lignes] .lib-ligne[data-id="${id5}"] .lib-qte-champ').value`), '2', 'panier : bouton « Un de plus »');
  await page.cliquer(`[data-lib=lignes] .lib-ligne[data-id="${parSlug['le-fruit-d-une-vie-ordonnee'].id}"] .lib-ligne-retirer`);
  await page.attendre("document.querySelectorAll('[data-lib=lignes] .lib-ligne').length === 2", { message: 'ligne retirée' });
  v.ok(true, 'panier : ligne retirée');
  v.ok(await page.eval("!/tax/i.test(document.querySelector('[data-lib=resume]').innerText)"), 'résumé : aucune mention de taxe');
  await capture(page, 'p1-panier-1280', { pleinePage: true });

  /* ---------- Réservation : erreurs, retour, double clic ---------- */
  await page.cliquer('[data-lib=resume-contenu] .btn-primary');
  await page.attendre("!document.querySelector('[data-lib=form-coordonnees]').hidden");
  await page.cliquer('[data-lib=form-coordonnees] button[type=submit]');
  const erreurs = await page.eval("[...document.querySelectorAll('[data-lib=form-coordonnees] .lib-champ-erreur')].map((e) => e.textContent).filter(Boolean)");
  v.egal(erreurs.length, 4, 'coordonnées vides : quatre messages d\'erreur', erreurs);
  v.egal(await page.eval('document.activeElement.id'), 'lib-prenom', 'focus sur le premier champ en erreur');
  await page.saisir('#lib-courriel', 'marie@exemple');
  await page.cliquer('[data-lib=form-coordonnees] button[type=submit]');
  v.ok(await page.eval("document.getElementById('lib-courriel').getAttribute('aria-invalid') === 'true'"), 'courriel incomplet refusé');
  await page.precedent();
  v.ok(await page.eval("!document.querySelector('[data-etape=panier]').hidden"), 'bouton Précédent du navigateur : retour à l\'étape panier');
  await page.envoyer('Page.navigateToHistoryEntry', { entryId: (await page.envoyer('Page.getNavigationHistory')).entries.at(-1).id }).catch(() => {});
  await pause(400);

  const courriel = `parcours.${Date.now()}@exemple.test`;
  const avant = Number(valeurSql('SELECT COUNT(*) FROM lib_commandes'));
  const reference = await reserver(page, { courriel, note: 'Je passe dimanche, merci.', doubleClic: true });
  v.ok(/^LIB-\d{4}-\d{4}$/.test(reference), `réservation confirmée (${reference})`);
  v.egal(Number(valeurSql('SELECT COUNT(*) FROM lib_commandes')), avant + 1, 'double clic sur « Confirmer » : une seule commande');
  v.egal(await nombrePanier(page), 0, 'panier vidé après la réservation');
  await capture(page, 'p1-confirmation-1280', { pleinePage: true });
  const texteConfirmation = await page.eval("document.querySelector('[data-lib=confirmation]').innerText");
  v.ok(texteConfirmation.includes(courriel), 'confirmation : adresse du courriel rappelée');
  v.ok(!/tax/i.test(texteConfirmation), 'confirmation : aucune mention de taxe');
  await page.recharger();
  v.ok(await page.eval(`!document.querySelector('[data-lib=confirmation]').hidden && document.body.innerText.includes('${reference}')`), 'confirmation gardée après rechargement');
  await page.precedent();
  await pause(500);
  v.note(`Précédent après la confirmation : ${await page.eval('location.pathname + location.hash')}`);

  // Courriel de confirmation.
  const mail = await env.attendreCourriel(courriel, { delai: 15000 }).catch(() => null);
  v.ok(Boolean(mail), 'courriel de confirmation reçu');
  if (mail) {
    v.ok(mail.Subject.includes(reference), 'courriel : référence dans le sujet');
    v.ok(new RegExp(`${BASE.replace(/[.:/]/g, '\\$&')}/librairie-suivi\\.html#ref=${reference}&(amp;)?t=`).test(mail.HTML + mail.Text), 'courriel : lien de suivi absolu avec jeton dans le fragment');
    v.ok(!/tax/i.test(mail.Text), 'courriel : aucune mention de taxe');
    v.ok(!mail.HTML.includes('&apos;'), 'courriel HTML : apostrophes en &#039;, jamais &apos;');
    v.ok(interditsDans(mail.Subject + mail.Text + mail.HTML.replace(/<[^>]+>/g, ' ')).length === 0, 'courriel : aucun caractère interdit', interditsDans(mail.Subject + mail.Text));
    v.note(`courriel de confirmation : note du client ${/Je passe dimanche, merci\./.test(mail.Text) ? 'reprise' : 'non reprise (le contrat ne l\'exige pas)'}`);
  }

  /* ---------- Suivi : mise à jour en direct ---------- */
  await page.cliquer('[data-lib=confirmation] a.btn-primary');
  await page.attendre("document.querySelector('.lib-cmd-reference')?.textContent.startsWith('LIB-')", { message: 'page de suivi' });
  v.egal(await page.eval("document.querySelector('.lib-cmd-reference').textContent"), reference, 'suivi : bonne commande');
  v.ok(await page.eval("document.querySelector('.lib-statut').textContent.includes('Reçue')"), 'suivi : statut « Reçue »');
  await capture(page, 'p1-suivi-1280', { pleinePage: true });
  sql(`UPDATE lib_commandes SET statut = 'prete', marquee_prete = 1, prete_le = NOW(), version = version + 1 WHERE reference = '${reference}'`);
  const debutAttente = Date.now();
  const enDirect = await page.attendreSans("document.querySelector('.lib-statut').textContent.includes('Prête')", { delai: 40000, intervalle: 500 });
  v.ok(enDirect, `suivi : passage à « Prête » affiché sans recharger (${Math.round((Date.now() - debutAttente) / 1000)} s, 30 s prévues)`);
  v.ok(await page.eval("!document.querySelector('.lib-cmd-actions').textContent.includes('Annuler')"), 'suivi : commande prête, plus de bouton Annuler');

  // Message du client.
  await page.saisir('.lib-fil-form textarea', 'Bonjour, est-ce possible samedi ?');
  await page.cliquer('.lib-fil-form button[type=submit]');
  await page.attendre("[...document.querySelectorAll('.lib-message-texte')].some((e) => e.textContent.includes('samedi'))", { message: 'message affiché' });
  v.ok(true, 'suivi : message envoyé et affiché');
  v.egal(Number(valeurSql(`SELECT COUNT(*) FROM lib_messages m JOIN lib_commandes c ON c.id = m.commande_id WHERE c.reference = '${reference}' AND m.auteur = 'client'`)), 1, 'message enregistré une fois');

  // Annulation d'une autre commande, avec la boîte de confirmation.
  const autreCmd = await env.creerCommande({ lignes: [{ livre_id: parSlug['boost-5-oint-et-consacre'].id, quantite: 1 }] });
  await page.aller(`${BASE}${autreCmd.suivi}`);
  await page.attendre("!!document.querySelector('.lib-cmd-reference')");
  await page.cliquer('.lib-lien-bouton--danger');
  await page.attendre("!!document.querySelector('dialog.lib-dialogue[open]')", { message: 'boîte de confirmation' });
  v.egal(await page.eval("document.activeElement.textContent"), 'Garder ma commande', 'boîte d\'annulation : focus sur le choix prudent');
  await page.touche('Escape');
  await pause(300);
  v.ok(await page.eval("!document.querySelector('dialog.lib-dialogue')"), 'Échap ferme la boîte sans annuler');
  v.egal(valeurSql(`SELECT statut FROM lib_commandes WHERE reference = '${autreCmd.reference}'`), 'recue', 'commande toujours active après Échap');
  await page.cliquer('.lib-lien-bouton--danger');
  await page.attendre("!!document.querySelector('dialog.lib-dialogue[open]')");
  await page.cliquer('dialog.lib-dialogue .lib-btn-danger');
  await page.attendre("document.querySelector('.lib-statut').textContent.includes('Annulée')", { message: 'statut annulée' });
  v.egal(valeurSql(`SELECT statut FROM lib_commandes WHERE reference = '${autreCmd.reference}'`), 'annulee', 'annulation par le suivi enregistrée');

  // Lien de suivi coupé.
  await page.aller(`${BASE}/librairie-suivi.html#ref=${autreCmd.reference}&t=${autreCmd.jeton.slice(0, 20)}`);
  await page.attendre("!document.querySelector('[data-lib=etat]').hidden");
  v.ok(await page.eval("/introuvable|pas valide/i.test(document.querySelector('[data-lib=etat]').innerText)"), 'lien de suivi coupé : message clair et lien vers Mes commandes');

  const erreursConsole = page.erreurs({ ignorer: [/status of 404/, /status of 409/, /status of 422/, /favicon/] });
  v.ok(!erreursConsole.some((e) => /client\.php\?r=moi/.test(e)), 'page panier d\'un visiteur non connecté : pas d\'erreur 401 dans la console', erreursConsole, 'C-003');
  v.ok(!erreursConsole.some((e) => /ViewTransition/.test(e)), 'navigation entre la vitrine et une fiche : aucune exception de transition', erreursConsole, 'C-004');
  const autresErreurs = erreursConsole.filter((e) => !/client\.php\?r=moi|ViewTransition/.test(e));
  v.ok(autresErreurs.length === 0, 'console sans autre erreur pendant tout le parcours', autresErreurs.slice(0, 6));
  const echecs = page.ordre.filter((r) => r.echec && !/annulée|ERR_ABORTED/.test(r.echec));
  v.ok(echecs.length === 0, 'aucune requête en échec réseau', echecs.slice(0, 5).map((r) => `${r.url} ${r.echec}`));
  await ctx.fermer();
}
