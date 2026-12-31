import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  base: './',
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      // la registra src/lib/autoUpdate.ts, que además la aplica sola cuando nadie está usando la app
      injectRegister: null,
      manifest: {
        name: 'Comedor Fortuna',
        short_name: 'Fortuna',
        description: 'Gestión contable del comedor',
        lang: 'es-PE',
        theme_color: '#0F2A4A',
        background_color: '#F5F7FA',
        display: 'standalone',
        start_url: './',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          { src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
        ],
      },
      // jsPDF trae piezas para convertir HTML que la app no usa: no se guardan en el equipo
      workbox: { skipWaiting: true, clientsClaim: true, globPatterns: ['**/*.{js,css,html,svg,png,woff2}'], globIgnores: ['**/{html2canvas,purify,index.es}*'] },
    }),
  ],
  test: { environment: 'node', setupFiles: ['./src/test/setup.ts'] },
})
