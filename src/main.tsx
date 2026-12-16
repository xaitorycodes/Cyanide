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
} else if (window.yumaDesktop) {
  // The desktop app always loads the bundled build; a service worker would keep serving stale versions
  void navigator.serviceWorker?.getRegistrations().then((regs) => regs.forEach((r) => void r.unregister()));
} else {
  registerSW({ immediate: true });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
