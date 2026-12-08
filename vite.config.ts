import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(import.meta.dirname, 'dist');
          const srcAssets = path.resolve(import.meta.dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
      // Generates dist/precache-manifest.json listing every built JS/CSS chunk,
      // logo, icon, and asset so the installed mobile PWA works 100% offline.
      {
        name: 'generate-pwa-precache',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(import.meta.dirname, 'dist');
          if (!fs.existsSync(distDir)) {
            return;
          }

          const allowedExt = new Set([
            '.html',
            '.js',
            '.css',
            '.png',
            '.jpg',
            '.jpeg',
            '.svg',
            '.webp',
            '.ico',
            '.woff',
            '.woff2',
            '.json',
          ]);
          const skipFiles = new Set(['/sw.js', '/precache-manifest.json']);
          const keptAistudioAssets = new Set([
            '/assets/aistudio/small_logo_3a03b7a5.png',
            '/assets/aistudio/CS_BLOCK__2__df0dbb68.png',
          ]);
          const urls = new Set<string>(['/']);

          const walk = (dir: string) => {
            for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
              const fullPath = path.join(dir, entry.name);
              if (entry.isDirectory()) {
                walk(fullPath);
              } else if (entry.isFile()) {
                const ext = path.extname(entry.name).toLowerCase();
                if (!allowedExt.has(ext) || entry.name.endsWith('.map')) {
                  continue;
                }
                const rel = '/' + path.relative(distDir, fullPath).split(path.sep).join('/');
                if (skipFiles.has(rel)) {
                  continue;
                }
                if (rel.startsWith('/assets/aistudio/') && !keptAistudioAssets.has(rel)) {
                  continue;
                }
                urls.add(rel);
              }
            }
          };

          walk(distDir);

          const buildVersion = Date.now().toString(36);
          fs.writeFileSync(
            path.join(distDir, 'precache-manifest.json'),
            JSON.stringify({version: buildVersion, urls: Array.from(urls)}, null, 2),
            'utf8'
          );

          const swDistPath = path.join(distDir, 'sw.js');
          if (fs.existsSync(swDistPath)) {
            const swContent = fs.readFileSync(swDistPath, 'utf8');
            fs.writeFileSync(
              swDistPath,
              swContent.replace(/__BUILD_HASH__/g, buildVersion),
              'utf8'
            );
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
