import type { OAuthWindowResult } from '../types/music';
import { isNativeApp, openNativeAuth } from '../platform/native';

type Provider = 'google' | 'spotify';

const CHANNEL_NAME = 'cyanide-oauth';

/**
 * Opens the provider sign-in page and resolves once the callback page reports back.
 *
 * Desktop: the main process owns the sign-in window and tells us when the
 * callback has loaded (window.opener is unreliable after Google/Spotify pages
 * because of their cross-origin opener policies).
 *
 * Browser: listens on postMessage, BroadcastChannel and a localStorage ping so
 * the result arrives even when the opener reference was severed.
 */
export async function runOAuthPopup(provider: Provider, url: string): Promise<OAuthWindowResult> {
  if (window.yumaDesktop?.startOAuth) {
    return window.yumaDesktop.startOAuth(provider, url);
  }

  if (isNativeApp()) {
    // Android: sign in through the system browser, then poll the on-device server
    const outcome = await openNativeAuth(url, async () => {
      const res = await fetch('/api/auth/status');
      if (!res.ok) return false;
      const data = (await res.json()) as Record<string, { connected?: boolean } | undefined>;
      return Boolean(data[provider]?.connected);
    });
    return outcome === 'success' ? { type: 'success', provider } : { type: 'closed', provider };
  }

  return runBrowserPopup(provider, url);
}

function runBrowserPopup(provider: Provider, url: string): Promise<OAuthWindowResult> {
  return new Promise((resolve) => {
    const popup = window.open(url, `cyanide_oauth_${provider}`, 'width=520,height=700,resizable=yes,scrollbars=yes');
    if (!popup) {
      resolve({ type: 'error', provider, error: 'Your browser blocked the sign-in window. Allow pop-ups and try again.' });
      return;
    }

    let done = false;
    let channel: BroadcastChannel | null = null;

    const finish = (result: OAuthWindowResult) => {
      if (done) return;
      done = true;
      window.removeEventListener('message', onMessage);
      window.removeEventListener('storage', onStorage);
      window.clearInterval(pollTimer);
      channel?.close();
      resolve(result);
    };

    const handlePayload = (raw: unknown) => {
      const msg = raw as { type?: string; provider?: string; error?: string } | null;
      if (!msg || msg.provider !== provider) return;
      if (msg.type === 'OAUTH_AUTH_SUCCESS') finish({ type: 'success', provider });
      else if (msg.type === 'OAUTH_AUTH_ERROR') finish({ type: 'error', provider, error: msg.error });
    };

    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      handlePayload(event.data);
    };

    const onStorage = (event: StorageEvent) => {
      if (event.key !== CHANNEL_NAME || !event.newValue) return;
      try {
        handlePayload(JSON.parse(event.newValue));
      } catch {
        // ignore malformed payload
      }
    };

    window.addEventListener('message', onMessage);
    window.addEventListener('storage', onStorage);
    if ('BroadcastChannel' in window) {
      channel = new BroadcastChannel(CHANNEL_NAME);
      channel.onmessage = (e) => handlePayload(e.data);
    }

    // popup.closed can read true early when the provider severs the opener,
    // so give the other channels a grace period before treating it as closed.
    let closedSince = 0;
    const pollTimer = window.setInterval(() => {
      let closed = false;
      try {
        closed = popup.closed;
      } catch {
        closed = false;
      }
      if (!closed) {
        closedSince = 0;
        return;
      }
      if (!closedSince) closedSince = Date.now();
      if (Date.now() - closedSince > 1500) finish({ type: 'closed', provider });
    }, 400);

    // Hard stop after 10 minutes (matches server state TTL)
    window.setTimeout(() => finish({ type: 'closed', provider }), 10 * 60 * 1000);
  });
}
