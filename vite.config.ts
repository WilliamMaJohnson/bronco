import { defineConfig, loadEnv, type Connect, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import caldav from './api/caldav';
import assistant from './api/assistant';
import groceryLink from './api/grocery-link';
import push from './api/push';
import flight from './api/flight';

// The /api/*.ts functions use plain Node (req, res) handlers, so they mount directly.
const handleCaldav: Connect.NextHandleFunction = (req, res) => void caldav(req, res);
const handleAssistant: Connect.NextHandleFunction = (req, res) => void assistant(req, res);
const handleGroceryLink: Connect.NextHandleFunction = (req, res) => void groceryLink(req, res);
const handlePush: Connect.NextHandleFunction = (req, res) => void push(req, res);
const handleFlight: Connect.NextHandleFunction = (req, res) => void flight(req, res);

function devApi(): Plugin {
  const mount = (server: { middlewares: Connect.Server }) => {
    server.middlewares.use('/api/caldav', handleCaldav);
    server.middlewares.use('/api/assistant', handleAssistant);
    server.middlewares.use('/api/grocery-link', handleGroceryLink);
    server.middlewares.use('/api/push', handlePush);
    server.middlewares.use('/api/flight', handleFlight);
  };
  return { name: 'dev-api', configureServer: mount, configurePreviewServer: mount };
}

export default defineConfig(({ mode }) => {
  // Server-side keys from .env.local (push notifications etc.) for the dev API routes.
  // Only VITE_-prefixed values ever reach the browser bundle.
  for (const [k, v] of Object.entries(loadEnv(mode, process.cwd(), ''))) if (v && process.env[k] === undefined) process.env[k] = v;
  return {
  // host: lets a phone on the same Wi-Fi open the dev server.
  // allowedHosts: also allows a temporary Cloudflare tunnel link (cloudflared tunnel --url http://localhost:5173).
  server: { host: true, allowedHosts: ['.trycloudflare.com'] },
  plugins: [
    react(),
    devApi(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg', 'apple-touch-icon.png'],
      workbox: { navigateFallbackDenylist: [/^\/api\//], importScripts: ['push-sw.js'] },
      manifest: {
        name: 'Bronco',
        short_name: 'Bronco',
        description: 'Calendar, groceries, household, travel and wardrobe, all in one place.',
        theme_color: '#f5f8fc',
        background_color: '#f5f8fc',
        display: 'standalone',
        start_url: '/',
        icons: [
          { src: 'pwa-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'pwa-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
    }),
  ],
};
});
