import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App';
import './index.css';
import { installNativeFetchBridge, isNativeApp } from './platform/native';

if (isNativeApp()) {
  // Android: route API calls to the on-device server; no service worker
  installNativeFetchBridge();
  document.documentElement.classList.add('is-native-app');
  document.documentElement.dataset.platform = 'android';
} else {
  // When hosted under a subpath (e.g. https://f00lish.xyz/cyanide/), prefix app-local
  // /api/* requests with the subpath while keeping root /api/social/* and /api/cyanide/* intact.
  const base = import.meta.env.BASE_URL;
  if (base && base !== '/') {
    const trimmedBase = base.replace(/\/+$/, '');
    const origFetch = window.fetch.bind(window);
    window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      if (
        typeof input === 'string' &&
        input.startsWith('/api/') &&
        !input.startsWith('/api/social/') &&
        !input.startsWith('/api/cyanide/')
      ) {
        return origFetch(`${trimmedBase}${input}`, init);
      }
      return origFetch(input, init);
    };
  }
  if (window.yumaDesktop) {
    // The desktop app always loads the bundled build; a service worker would keep serving stale versions
    void navigator.serviceWorker?.getRegistrations().then((regs) => regs.forEach((r) => void r.unregister()));
  } else {
    registerSW({ immediate: true });
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
