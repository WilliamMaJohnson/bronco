import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App.tsx';
import { startReminderSync } from './notify';
import { startAppleMirror } from './caldav';
import { startFlightTrips } from './flightTrips';
import { startAnchors } from './anchors';
import { registerSW } from 'virtual:pwa-register';

// Load a new version as soon as one is deployed. Phones keep a home-screen app paused in the
// background instead of restarting it, so also check for updates whenever she comes back to it.
registerSW({
  immediate: true,
  onRegisteredSW(_url, reg) {
    if (!reg) return;
    const check = () => reg.update().catch(() => {});
    document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && check());
    setInterval(check, 60 * 60_000);
  },
});

// Ask the browser not to evict our local data (granted automatically for installed apps on most phones).
navigator.storage?.persist?.().catch(() => {});

// Keep scheduled push reminders up to date (does nothing until notifications are turned on).
startReminderSync();
startAppleMirror();
startFlightTrips();
startAnchors(); // events timed relative to another one follow it when it moves

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
