/**
 * Cloudflare Worker for f00lish.xyz/auth/spotify/callback
 *
 * Receives the Spotify OAuth callback on https://f00lish.xyz/auth/spotify/callback,
 * extracts the allowlisted Cyanide callback target encoded inside `state`,
 * and immediately forwards `?code=...&state=...` back to Cyanide (web preview or desktop .exe).
 *
 * Route in Cloudflare Dashboard:
 *   f00lish.xyz/auth/spotify/callback*
 */

function decodeBase64Url(input) {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((input.length + 3) % 4);
  return atob(padded);
}

function isAllowedCyanideCallback(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.pathname !== '/auth/spotify/callback') return false;

    const host = parsed.hostname.toLowerCase();
    if (parsed.protocol === 'http:') {
      return host === '127.0.0.1' || host === 'localhost';
    }
    if (parsed.protocol === 'https:') {
      return (
        host.endsWith('.run.app') ||
        host === 'f00lish.xyz' ||
        host.endsWith('.f00lish.xyz')
      );
    }
    return false;
  } catch {
    return false;
  }
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state') || '';
    const error = url.searchParams.get('error');

    const dotIndex = state.indexOf('.');
    let targetCallback = 'http://127.0.0.1:38420/auth/spotify/callback';

    if (dotIndex > 0) {
      try {
        const candidate = decodeBase64Url(state.slice(dotIndex + 1));
        if (isAllowedCyanideCallback(candidate)) {
          targetCallback = candidate;
        }
      } catch {
        // Fall back to default desktop loopback callback
      }
    }

    const forwardUrl = new URL(targetCallback);
    if (code) forwardUrl.searchParams.set('code', code);
    if (state) forwardUrl.searchParams.set('state', state);
    if (error) forwardUrl.searchParams.set('error', error);

    return Response.redirect(forwardUrl.toString(), 302);
  },
};
