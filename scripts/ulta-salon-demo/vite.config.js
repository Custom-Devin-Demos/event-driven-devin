// Vite config for the hosted /ulta-salon copy of COG-GTM/cogbeauty-app web/.
// build.sh copies this folder to <cogbeauty-app>/web/.demo and builds from there.
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const here = fileURLToPath(new URL('.', import.meta.url));

function swap(code, from, to, id) {
  if (!code.includes(from)) throw new Error(`ulta-salon demo: "${from}" not found in ${id}; update scripts/ulta-salon-demo/vite.config.js`);
  return code.replace(from, to);
}

const book = (slot) => `onClick={() => window.dispatchEvent(new CustomEvent('demo:book', { detail: ${slot} }))}`;

// Static demo mode: slot-alerts calls go to an in-browser fake, Book buttons open a confirmation.
function demoMode() {
  return {
    name: 'ulta-salon-demo',
    enforce: 'pre',
    resolveId(source, importer) {
      if (source === './slotAlerts' && importer?.endsWith('/src/NotifyMe.jsx')) return `${here}slotAlerts.js`;
      return null;
    },
    transformIndexHtml: () => [{ tag: 'link', attrs: { rel: 'icon', href: 'data:,' }, injectTo: 'head' }],
    transform(code, id) {
      if (id.endsWith('/src/main.jsx')) return `${code}\nimport '../.demo/demo.jsx';\n`;
      if (id.endsWith('/src/App.jsx')) return swap(code, '<button className="btn">Book</button>', `<button className="btn" ${book('s')}>Book</button>`, id);
      if (id.endsWith('/src/NotifyMe.jsx')) {
        const polled = swap(code, 'const POLL_MS = 3000;', 'const POLL_MS = 1000;', id);
        return swap(polled, "w.status === 'NOTIFIED' && <button className=\"btn\">Book</button>", `w.status === 'NOTIFIED' && <button className="btn" ${book('w.notification.slot')}>Book</button>`, id);
      }
      return null;
    },
  };
}

export default defineConfig({
  root: fileURLToPath(new URL('..', import.meta.url)),
  base: '/ulta-salon/',
  plugins: [demoMode(), react()],
  server: { fs: { allow: ['../..'] } },
  build: { outDir: process.env.OUT_DIR || 'dist-demo', emptyOutDir: true },
});
