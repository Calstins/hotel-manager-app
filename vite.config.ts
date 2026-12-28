import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';

const shim = (f: string) => path.resolve(__dirname, 'src/web/worker/shims', f);

/** The engine was written for the desktop and uses a few Node modules; these are swapped for small browser versions. */
function nodeShims(): Plugin {
  const node: Record<string, string> = { 'node:fs': shim('fs.ts'), 'node:path': shim('path.ts'), 'node:crypto': shim('crypto.ts'), 'node:zlib': shim('zlib.ts') };
  return {
    name: 'hotel-node-shims', enforce: 'pre',
    resolveId(source) {
      if (node[source]) return node[source];
      return null;
    },
  };
}

/** Writes sw.js (offline app shell), the host headers and the redirects file after the build. */
function pwa(apiOrigin: string): Plugin {
  return {
    name: 'hotel-pwa', apply: 'build',
    generateBundle(_o, bundle) {
      const files = Object.keys(bundle).filter((f) => !f.endsWith('.map')).sort();
      const pre = ['./', ...files.map((f) => `./${f}`), './manifest.webmanifest', './icon-192.png', './icon-512.png', './favicon.png'];
      const version = crypto.createHash('sha1').update(files.join('|') + files.map((f) => ('code' in bundle[f] ? (bundle[f] as any).code.length : String((bundle[f] as any).source?.length ?? 0))).join(',')).digest('hex').slice(0, 10);
      const sw = fs.readFileSync(path.resolve(__dirname, 'src/web/sw.template.js'), 'utf8').replace('__VERSION__', version).replace('__PRECACHE__', JSON.stringify([...new Set(pre)]));
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: sw });
      const csp = `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'${apiOrigin ? ' ' + apiOrigin : ''}; frame-src 'self' about: blob: data:; object-src 'none'; base-uri 'none'; form-action 'none'; manifest-src 'self'`;
      this.emitFile({ type: 'asset', fileName: '_headers', source: `/*\n  Content-Security-Policy: ${csp}\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: no-referrer\n  Permissions-Policy: camera=(), microphone=(), geolocation=()\n\n/sw.js\n  Cache-Control: no-cache\n\n/index.html\n  Cache-Control: no-cache\n\n/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n` });
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, __dirname, 'VITE_');
  const api = env.VITE_API_URL ?? '';
  let apiOrigin = ''; try { apiOrigin = api ? new URL(api).origin : ''; } catch { /* ignore */ }
  return {
    root: __dirname,
    base: './',
    publicDir: path.resolve(__dirname, 'public'),
    plugins: [nodeShims(), react(), tailwindcss(), pwa(apiOrigin)],
    resolve: { alias: { '@': path.resolve(__dirname, 'src/renderer'), '@shared': path.resolve(__dirname, 'src/shared'), '@main': path.resolve(__dirname, 'src/main') } },
    define: { 'process.env.HOTEL_DEBUG': 'undefined', __LEGACY__: 'false' },
    optimizeDeps: { exclude: ['@sqlite.org/sqlite-wasm'] },
    worker: { format: 'es' as const, plugins: () => [nodeShims()] },
    build: { outDir: path.resolve(__dirname, 'dist'), emptyOutDir: true, target: 'es2022', sourcemap: false },
    server: { port: 5174, strictPort: true, headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' } },
  };
});
