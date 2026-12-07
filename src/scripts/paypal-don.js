/*
 * Dons en ligne via PayPal (SDK côté navigateur, sans serveur).
 *
 * Branche les boutons PayPal sur le formulaire existant de la page « Faire un don ».
 * Le montant et la désignation choisis dans notre interface sont transmis à PayPal
 * au moment du clic. L'argent arrive dans le compte PayPal Business de l'église et
 * PayPal envoie le reçu par courriel au donateur.
 *
 * Nécessite PUBLIC_PAYPAL_CLIENT_ID dans .env (le Client ID PayPal est une valeur
 * PUBLIQUE, prévue pour être présente dans le code du site : aucun secret n'est exposé).
 * Si la variable est absente, on ne fait rien et la maquette (bouton « Suivant ») reste
 * active en repli.
 */
export function mountPaypalDon({ clientId, currency = 'CAD', locale = 'fr_CA' } = {}) {
  const form = document.getElementById('donate-form');
  const container = document.getElementById('paypal-button-container');
  if (!form || !container) return;

  // Pas de Client ID -> on laisse la maquette telle quelle.
  if (!clientId) return;

  const submitBtn = form.querySelector('.donate-submit');
  const notice = document.getElementById('donate-notice');

  const currentAmount = () => {
    const custom = form.querySelector('#donate-custom-input');
    if (custom && custom.value && Number(custom.value) >= 1) return Number(custom.value);
    const active = form.querySelector('.donate-amount.active');
    return active ? Number(active.getAttribute('data-amount')) : 0;
  };
  const currentDesignation = () => {
    const sel = form.querySelector('#donate-designation');
    return sel && sel.value ? sel.value : 'Don';
  };
  const currentComment = () => {
    const t = form.querySelector('#donate-comment-text');
    return t && !t.hidden && t.value ? t.value.trim() : '';
  };

  const showNotice = (html, ok) => {
    if (!notice) return;
    notice.hidden = false;
    notice.classList.toggle('is-ok', !!ok);
    notice.classList.toggle('is-error', ok === false);
    notice.innerHTML = html;
    notice.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };

  const renderButtons = () => {
    if (!window.paypal || !window.paypal.Buttons) return;
    // On remplace la maquette. style.display plutôt que l'attribut hidden, car
    // la règle .btn { display: inline-flex } l'emporterait sur [hidden].
    if (submitBtn) submitBtn.style.display = 'none';
    container.hidden = false;

    window.paypal
      .Buttons({
        style: { layout: 'vertical', shape: 'pill', color: 'gold', label: 'donate', tagline: false },

        onClick: (data, actions) => {
          const amt = currentAmount();
          if (!amt || amt < 1) {
            showNotice('Veuillez choisir ou saisir un montant avant de continuer.', false);
            return actions.reject();
          }
          return actions.resolve();
        },

        createOrder: (data, actions) => {
          const amt = currentAmount();
          const desig = currentDesignation();
          const comment = currentComment();
          const description = (`Don – ${desig}` + (comment ? ` – ${comment}` : '')).slice(0, 127);
          return actions.order.create({
            intent: 'CAPTURE',
            purchase_units: [
              {
                amount: { value: amt.toFixed(2), currency_code: currency },
                description,
                custom_id: desig.slice(0, 127),
              },
            ],
            application_context: {
              brand_name: "Église Vases d'Honneur Chicoutimi",
              shipping_preference: 'NO_SHIPPING',
              user_action: 'PAY_NOW',
            },
          });
        },

        onApprove: (data, actions) =>
          actions.order.capture().then((details) => {
            const given = details && details.payer && details.payer.name && details.payer.name.given_name;
            const hello = given ? ` ${given}` : '';
            showNotice(
              `Merci${hello} ! Votre don a bien été reçu. `
                + `PayPal vous a envoyé un reçu par courriel. Soyez bénis.`,
              true,
            );
          }),

        onError: () => {
          showNotice(
            'Une erreur est survenue pendant le paiement. Vous pouvez réessayer, '
              + 'ou nous écrire à <a href="mailto:contact@evhca.com">contact@evhca.com</a>.',
            false,
          );
        },
      })
      .render('#paypal-button-container');
  };

  // Chargement du SDK PayPal.
  const sdk = document.createElement('script');
  sdk.src =
    'https://www.paypal.com/sdk/js'
    + `?client-id=${encodeURIComponent(clientId)}`
    + `&currency=${encodeURIComponent(currency)}`
    + '&intent=capture'
    // Force le français canadien : sans ça, le SDK peut se mettre en locale FR
    // (France) et rejeter les adresses canadiennes dans le formulaire carte.
    + `&locale=${encodeURIComponent(locale)}`
    + '&disable-funding=paylater,credit';
  sdk.onload = renderButtons;
  sdk.onerror = () => {
    // Le SDK n'a pas pu charger : on réaffiche la maquette pour ne pas bloquer le donateur.
    if (submitBtn) submitBtn.style.display = '';
  };
  document.head.appendChild(sdk);
}
