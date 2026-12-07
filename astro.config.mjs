import { defineConfig } from 'astro/config';

// https://astro.build/config
export default defineConfig({
  site: 'https://vasesdhonneurchicoutimi.org',
  output: 'static',
  build: {
    format: 'file', // génère /nos-eglises.html (compatible Hostinger sans .htaccess)
    assets: '_assets'
  },
  compressHTML: true,
  vite: {
    build: {
      // Aucun script ni fichier mis en ligne dans le HTML : les pages de la
      // librairie ont une CSP stricte (script-src 'self', sans 'unsafe-inline').
      assetsInlineLimit: 0
    },
    server: {
      // En développement, l'API PHP tourne à part (voir server/librairie/PLAN.md, section 9).
      proxy: {
        '/api': 'http://127.0.0.1:8099'
      }
    }
  }
});
