import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { App } from './App';
import { normalizeLocation } from './app/router';
import './ui/tokens.css';
import './ui/base.css';
import './ui/components.css';
import './ui/screens.css';
import './editor/editor.css';
import './impro/impro.css';

// Les anciennes adresses (#/lab/cases-impro/...) sont remplacées par les adresses actuelles avant tout affichage.
normalizeLocation();
window.addEventListener('hashchange', normalizeLocation);

// Mise à jour de l'application installée: le service worker se remplace seul (autoUpdate); on le redemande au retour au
// premier plan et toutes les heures pour qu'une version déployée (ou une réinitialisation) ne reste pas ignorée.
if (import.meta.env.PROD) {
  registerSW({
    immediate: true,
    onRegisteredSW(_url, registration) {
      if (!registration) return;
      const check = () => void registration.update().catch(() => undefined);
      setInterval(check, 60 * 60_000);
      document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && check());
    },
  });
}

// Clic sur une notification: le service worker nous demande d'ouvrir la partie exacte.
navigator.serviceWorker?.addEventListener('message', (event) => {
  const url = event.data?.type === 'navigate' ? String(event.data.url) : null;
  if (!url?.startsWith('/') || url.startsWith('//')) return;
  window.location.hash = url.includes('#') ? url.slice(url.indexOf('#')) : '#/';
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
