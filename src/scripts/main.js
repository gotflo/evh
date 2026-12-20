/* ============================================================
   ÉGLISE VASES D'HONNEUR, Interactions globales
   ============================================================ */

import { mettreAJourAnnonce } from './nuit-de-gloire.js';

(() => {
  'use strict';

  /* --------- Annonce de la Nuit de Gloire --------- */
  mettreAJourAnnonce(document, Date.now());

  /* --------- Navbar : shrink au scroll --------- */
  const nav = document.querySelector('.nav');
  if (nav) {
    const onScroll = () => {
      if (window.scrollY > 24) nav.classList.add('scrolled');
      else nav.classList.remove('scrolled');
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
  }

  /* --------- Menu mobile burger --------- */
  // Fermé, le menu reste dans la page mais hors de l'écran : inert le retire
  // aussi du clavier et des lecteurs d'écran. Ouvert, il couvre tout l'écran :
  // c'est alors le contenu en dessous qui devient inerte.
  const burger = document.querySelector('.nav-burger');
  const mobileMenu = document.querySelector('.nav-mobile');
  if (burger && mobileMenu) {
    const dessous = () => [document.querySelector('body > main'), document.querySelector('body > footer')]
      .filter((el) => el && !el.inert);
    let rendusInertes = [];
    const fixer = (open) => {
      burger.classList.toggle('open', open);
      mobileMenu.classList.toggle('open', open);
      mobileMenu.inert = !open;
      mobileMenu.setAttribute('aria-hidden', String(!open));
      burger.setAttribute('aria-expanded', String(open));
      burger.setAttribute('aria-label', open ? 'Fermer le menu' : 'Ouvrir le menu');
      document.body.style.overflow = open ? 'hidden' : '';
      rendusInertes.forEach((el) => { el.inert = false; });
      rendusInertes = open ? dessous() : [];
      rendusInertes.forEach((el) => { el.inert = true; });
    };
    fixer(false);
    burger.addEventListener('click', () => fixer(!mobileMenu.classList.contains('open')));
    mobileMenu.querySelectorAll('a').forEach(a => {
      a.addEventListener('click', () => fixer(false));
    });
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !mobileMenu.classList.contains('open')) return;
      const dedans = mobileMenu.contains(document.activeElement);
      fixer(false);
      if (dedans) burger.focus();
    });
    // Écran élargi au-delà du menu burger : le menu ouvert se referme.
    const large = window.matchMedia('(min-width: 1201px)');
    large.addEventListener('change', () => {
      if (large.matches && mobileMenu.classList.contains('open')) fixer(false);
    });
  }

  /* --------- Scroll reveal --------- */
  const revealEls = document.querySelectorAll('.reveal');
  if ('IntersectionObserver' in window && revealEls.length) {
    const io = new IntersectionObserver((entries) => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          entry.target.classList.add('in-view');
          io.unobserve(entry.target);
        }
      });
    }, { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });
    revealEls.forEach(el => io.observe(el));
  } else {
    revealEls.forEach(el => el.classList.add('in-view'));
  }

  /* --------- Année dynamique footer --------- */
  document.querySelectorAll('[data-year]').forEach(el => {
    el.textContent = String(new Date().getFullYear());
  });

  /* --------- Hero carousel --------- */
  const heroBg = document.querySelector('.hero-bg');
  const heroDotsWrap = document.querySelector('.hero-dots');
  if (heroBg) {
    const slides = heroBg.querySelectorAll('img');
    if (slides.length > 1) {
      let current = 0;
      slides[0].classList.add('active');

      const dots = [];
      if (heroDotsWrap) {
        slides.forEach((_, i) => {
          const dot = document.createElement('button');
          dot.className = 'hero-dot' + (i === 0 ? ' active' : '');
          dot.setAttribute('aria-label', `Image ${i + 1}`);
          // Les points sont dans une zone aria-hidden (images décoratives) : souris seulement.
          dot.tabIndex = -1;
          dot.addEventListener('click', () => go(i));
          heroDotsWrap.appendChild(dot);
          dots.push(dot);
        });
      }

      const go = (i) => {
        slides[current].classList.remove('active');
        if (dots[current]) dots[current].classList.remove('active');
        current = i % slides.length;
        slides[current].classList.add('active');
        if (dots[current]) dots[current].classList.add('active');
      };

      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (!reduced) {
        setInterval(() => go(current + 1), 6000);
      }
    } else if (slides.length === 1) {
      slides[0].classList.add('active');
    }
  }

  /* --------- Lite YouTube (délégation : marche aussi pour les vidéos
     injectées dynamiquement par youtube-live.js) --------- */
  const activateLite = (el) => {
    const id = el.getAttribute('data-yt');
    if (!id || el.querySelector('iframe')) return;
    const iframe = document.createElement('iframe');
    iframe.src = `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0`;
    iframe.setAttribute('allow', 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share');
    iframe.setAttribute('allowfullscreen', '');
    iframe.setAttribute('title', el.getAttribute('aria-label') || 'Vidéo YouTube');
    el.innerHTML = '';
    el.appendChild(iframe);
  };
  document.addEventListener('click', (e) => {
    const el = e.target.closest('.lite-youtube[data-yt]');
    if (el) activateLite(el);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const el = e.target.closest && e.target.closest('.lite-youtube[data-yt]');
    if (el) { e.preventDefault(); activateLite(el); }
  });

  /* --------- Lightbox (galerie, affiche Eden) --------- */
  const galleryItems = document.querySelectorAll('.gallery-item[data-full], [data-lightbox][data-full]');
  if (galleryItems.length) {
    const lb = document.createElement('div');
    lb.className = 'lightbox';
    lb.setAttribute('role', 'dialog');
    lb.setAttribute('aria-modal', 'true');
    lb.innerHTML = `
      <button class="lightbox-close" aria-label="Fermer">×</button>
      <img alt="" />
    `;
    document.body.appendChild(lb);
    const lbImg = lb.querySelector('img');
    const lbClose = lb.querySelector('.lightbox-close');

    const close = () => {
      lb.classList.remove('open');
      document.body.style.overflow = '';
    };
    const open = (src, alt) => {
      lbImg.src = src;
      lbImg.alt = alt || '';
      lb.classList.add('open');
      document.body.style.overflow = 'hidden';
    };

    galleryItems.forEach(item => {
      item.addEventListener('click', () => {
        const full = item.getAttribute('data-full');
        const img = item.querySelector('img');
        open(full, img ? img.alt : '');
      });
    });
    lbClose.addEventListener('click', close);
    lb.addEventListener('click', (e) => { if (e.target === lb) close(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  }

  /* --------- Faire un don (maquette) --------- */
  const donateForm = document.getElementById('donate-form');
  if (donateForm) {
    const amountBtns = donateForm.querySelectorAll('.donate-amount');
    const customInput = donateForm.querySelector('#donate-custom-input');
    const commentToggle = donateForm.querySelector('#donate-comment-toggle');
    const commentText = donateForm.querySelector('#donate-comment-text');
    const designation = donateForm.querySelector('#donate-designation');
    const notice = donateForm.querySelector('#donate-notice');

    const setActive = (list, target) => list.forEach(b => b.classList.toggle('active', b === target));

    amountBtns.forEach(btn => btn.addEventListener('click', () => {
      setActive(amountBtns, btn);
      if (customInput) customInput.value = '';
    }));

    if (customInput) {
      customInput.addEventListener('input', () => {
        if (customInput.value) amountBtns.forEach(b => b.classList.remove('active'));
      });
    }

    if (commentToggle && commentText) {
      commentToggle.addEventListener('change', () => {
        commentText.hidden = !commentToggle.checked;
        if (commentToggle.checked) commentText.focus();
      });
    }

    donateForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const activeAmount = donateForm.querySelector('.donate-amount.active');
      const amount = (customInput && customInput.value)
        ? customInput.value
        : (activeAmount ? activeAmount.getAttribute('data-amount') : null);
      if (!amount || Number(amount) < 1) {
        if (notice) {
          notice.hidden = false;
          notice.innerHTML = 'Veuillez choisir ou saisir un montant.';
        }
        return;
      }

      const desig = designation ? designation.value : '';
      if (notice) {
        notice.hidden = false;
        notice.innerHTML =
          `Merci ! Votre don de <strong>${amount} $ CAD</strong> `
          + `pour <strong>${desig}</strong> est noté. Le paiement en ligne sera <strong>bientôt disponible</strong>. `
          + `En attendant, contactez-nous à <a href="mailto:contact@evhca.com">contact@evhca.com</a> `
          + `ou au <a href="tel:+14383503229">(438) 350-3229</a>.`;
        notice.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    });
  }
})();
