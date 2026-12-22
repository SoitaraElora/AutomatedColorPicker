import { execSync } from 'node:child_process';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

// Supports both Cloudflare Pages (base: '/') and GitHub Pages (VITE_BASE_PATH='/AutomatedColorPicker/')
const base = process.env.VITE_BASE_PATH || '/';

function resolveBuildVersion(): string {
  const envSha = process.env.CF_PAGES_COMMIT_SHA || process.env.GITHUB_SHA;
  if (envSha && envSha.trim().length >= 7) {
    return envSha.trim().slice(0, 7);
  }
  try {
    return execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  } catch {
    return 'dev';
  }
}

const appVersion = resolveBuildVersion();
const appBuildTime = new Date().toISOString();

function emitVersionManifestPlugin(): Plugin {
  const payload = JSON.stringify({ version: appVersion, builtAt: appBuildTime });
  return {
    name: 'chromamap-version-manifest',
    configureServer(server) {
      server.middlewares.use('/version.json', (_req, res) => {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.end(payload);
      });
    },
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: payload,
      });
    },
  };
}

export default defineConfig({
  base,
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
    __APP_BUILD_TIME__: JSON.stringify(appBuildTime),
  },
  plugins: [
    react(),
    emitVersionManifestPlugin(),
    VitePWA({
      injectRegister: null,
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg'],
      manifest: {
        name: 'ChromaMap 客制化色卡渐变工坊',
        short_name: 'ChromaMap',
        description:
          'iPad 与桌面端客制化插画填色助手：自动识别 PNG 色卡部位与备注、屏蔽废色、WebGL2 实时 PSD 渐变映射与原分辨率 PSD/PNG 导出。',
        theme_color: '#141416',
        background_color: '#111113',
        display: 'standalone',
        orientation: 'any',
        start_url: base,
        scope: base,
        icons: [
          {
            src: 'icon.svg',
            sizes: 'any',
            type: 'image/svg+xml',
            purpose: 'any maskable',
          },
        ],
      },
      workbox: {
        // Keep index.html & version.json OUT of Cache-First precache so 1 single refresh
        // always pulls the newest Cloudflare deploy immediately, while offline still works via NetworkFirst.
        globPatterns: ['**/*.{js,css,svg,png,woff2}'],
        navigateFallback: null,
        cleanupOutdatedCaches: true,
        skipWaiting: true,
        clientsClaim: true,
        runtimeCaching: [
          {
            urlPattern: ({ request }) => request.mode === 'navigate',
            handler: 'NetworkFirst',
            options: {
              cacheName: 'html-shell',
              networkTimeoutSeconds: 3,
              cacheableResponse: {
                statuses: [200],
              },
            },
          },
        ],
      },
    }),
  ],
  worker: {
    format: 'es',
  },
});
