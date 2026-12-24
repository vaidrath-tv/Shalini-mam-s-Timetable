import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

// In development/preview, clear any previously registered dev service worker so stale HTML never masks fresh styles.
if (import.meta.env.DEV && typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  navigator.serviceWorker.getRegistrations().then((regs) => {
    for (const reg of regs) {
      reg.unregister().catch(() => {});
    }
  }).catch(() => {});
  if (typeof caches !== 'undefined') {
    caches.keys().then((keys) => {
      for (const key of keys) {
        if (key.includes('workbox') || key.includes('precache')) {
          caches.delete(key).catch(() => {});
        }
      }
    }).catch(() => {});
  }
}

// In production, if a stale cached index.html references an old hashed CSS file that 404s,
// refresh once after unregistering the old service worker so the newest styles load cleanly.
if (import.meta.env.PROD && typeof window !== 'undefined') {
  const RELOAD_FLAG = 'vvce_asset_reload_once';
  window.addEventListener(
    'error',
    (event) => {
      const target = event.target as HTMLLinkElement | null;
      if (!target || target.tagName !== 'LINK' || target.rel !== 'stylesheet') return;
      try {
        if (sessionStorage.getItem(RELOAD_FLAG)) return;
        sessionStorage.setItem(RELOAD_FLAG, '1');
      } catch {
        return;
      }
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker
          .getRegistrations()
          .then((regs) => Promise.all(regs.map((r) => r.unregister())))
          .catch(() => {})
          .finally(() => window.location.reload());
      } else {
        window.location.reload();
      }
    },
    true
  );
  window.addEventListener('load', () => {
    try {
      sessionStorage.removeItem(RELOAD_FLAG);
    } catch {
      // ignore storage errors
    }
  });
}

createRoot(document.getElementById('root')!).render(<App />);
