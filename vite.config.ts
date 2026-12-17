import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

// Supports both Cloudflare Pages (base: '/') and GitHub Pages (VITE_BASE_PATH='/AutomatedColorPicker/')
const base = process.env.VITE_BASE_PATH || '/';

export default defineConfig({
  base,
  plugins: [
    react(),
    VitePWA({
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
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
      },
    }),
  ],
  worker: {
    format: 'es',
  },
});
