import crypto from 'node:crypto';

const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING_STATES = 1000;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_SESSIONS = 5000;

export type OAuthProvider = 'google' | 'spotify';

interface PendingStateEntry {
  provider: OAuthProvider;
  nonceHash: string;
  expiresAt: number;
}

export interface ProviderTokenRecord {
  accessToken: string;
  refreshToken?: string;
  tokenExpiresAt?: number;
  displayName?: string;
  avatarUrl?: string;
  email?: string;
}

interface SessionEntry {
  providers: Partial<Record<OAuthProvider, ProviderTokenRecord>>;
  expiresAt: number;
}

const globalStore = globalThis as typeof globalThis & {
  __cyanideOauthStates?: Map<string, PendingStateEntry>;
  __cyanideOauthSessions?: Map<string, SessionEntry>;
};

const pendingStates = (globalStore.__cyanideOauthStates ??= new Map());
const sessions = (globalStore.__cyanideOauthSessions ??= new Map());

export const STATE_COOKIE_NAME = 'cyanide_oauth_state_nonce';
export const SESSION_COOKIE_NAME = 'cyanide_oauth_session';

export function getAppUrl(): string {
  const port = Number(process.env['PORT'] || 3000);
  const raw = process.env['APP_URL']?.trim() || `http://127.0.0.1:${port}`;
  return raw.replace(/\/+$/, '');
}

export function isHttpsAppUrl(): boolean {
  return getAppUrl().startsWith('https://');
}

export function getExpectedOrigin(): string {
  return new URL(getAppUrl()).origin;
}

export function isAllowedRequestOrigin(originHeader: string | undefined): boolean {
  if (!originHeader) return false;
  if (originHeader === getExpectedOrigin()) return true;
  // Allow loopback Electron origin when running packaged Windows desktop app
  const port = Number(process.env['PORT'] || 3000);
  if (
    originHeader === `http://127.0.0.1:${port}` ||
    originHeader === `http://localhost:${port}` ||
    originHeader === 'https://f00lish.xyz' ||
    originHeader === 'https://www.f00lish.xyz' ||
    originHeader === 'https://cyanide.f00lish.xyz'
  ) {
    return true;
  }
  const customSpotifyRedirect = process.env['SPOTIFY_REDIRECT_URI']?.trim();
  if (customSpotifyRedirect) {
    try {
      if (originHeader === new URL(customSpotifyRedirect).origin) return true;
    } catch {
      // Ignore malformed env value
    }
  }
  return false;
}

export function getCloudApiUrl(): string {
  const configured = process.env['CYANIDE_CLOUD_API_URL']?.trim();
  if (configured) return configured.replace(/\/+$/, '');
  return 'https://f00lish.xyz';
}

export function getRedirectUri(callbackPath: string): string {
  return `${getAppUrl()}${callbackPath}`;
}

export function getSpotifyRedirectUri(): string {
  const configured = process.env['SPOTIFY_REDIRECT_URI']?.trim();
  if (configured) return configured.replace(/\/+$/, '');
  return `${getCloudApiUrl()}/auth/spotify/callback`;
}

export function getGoogleRedirectUri(useCloudProxy = false): string {
  const configured = process.env['GOOGLE_REDIRECT_URI']?.trim();
  if (configured) return configured.replace(/\/+$/, '');
  if (useCloudProxy) return `${getCloudApiUrl()}/auth/google/callback`;
  return getRedirectUri('/auth/google/callback');
}

export function getCookieOptions(path: string, maxAgeMs?: number) {
  const https = isHttpsAppUrl();
  return {
    httpOnly: true,
    secure: https,
    sameSite: https ? ('none' as const) : ('lax' as const),
    path,
    ...(typeof maxAgeMs === 'number' ? { maxAge: maxAgeMs } : {}),
  };
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function createOAuthState(
  provider: OAuthProvider,
  relayTargetUrl?: string,
): { state: string; nonce: string } {
  const now = Date.now();
  for (const [key, entry] of pendingStates.entries()) {
    if (entry.expiresAt <= now) pendingStates.delete(key);
  }
  while (pendingStates.size >= MAX_PENDING_STATES) {
    const oldestKey = pendingStates.keys().next().value;
    if (!oldestKey) break;
    pendingStates.delete(oldestKey);
  }
  const baseToken = crypto.randomBytes(24).toString('hex');
  const state = relayTargetUrl
    ? `${baseToken}.${Buffer.from(relayTargetUrl, 'utf8').toString('base64url')}`
    : baseToken;
  const nonce = crypto.randomBytes(32).toString('hex');
  pendingStates.set(state, {
    provider,
    nonceHash: sha256Hex(nonce),
    expiresAt: now + STATE_TTL_MS,
  });
  return { state, nonce };
}

export function consumeOAuthState(
  expectedProvider: OAuthProvider,
  incomingState: string | undefined,
  cookieNonce: string | undefined,
): boolean {
  if (!incomingState || !cookieNonce) return false;
  const entry = pendingStates.get(incomingState);
  if (!entry) return false;
  pendingStates.delete(incomingState);
  if (entry.expiresAt <= Date.now()) return false;
  if (entry.provider !== expectedProvider) return false;

  const expectedBuf = Buffer.from(entry.nonceHash, 'utf8');
  const actualBuf = Buffer.from(sha256Hex(cookieNonce), 'utf8');
  return (
    expectedBuf.length === actualBuf.length &&
    crypto.timingSafeEqual(expectedBuf, actualBuf)
  );
}

export function saveProviderSession(
  existingSessionId: string | undefined,
  provider: OAuthProvider,
  record: ProviderTokenRecord,
): string {
  const now = Date.now();
  for (const [key, entry] of sessions.entries()) {
    if (entry.expiresAt <= now) sessions.delete(key);
  }
  while (sessions.size >= MAX_SESSIONS) {
    const oldestKey = sessions.keys().next().value;
    if (!oldestKey) break;
    sessions.delete(oldestKey);
  }

  const sessionId =
    existingSessionId && sessions.has(existingSessionId)
      ? existingSessionId
      : crypto.randomBytes(32).toString('hex');

  const existing = sessions.get(sessionId);
  const providers = { ...(existing?.providers ?? {}), [provider]: record };
  sessions.set(sessionId, {
    providers,
    expiresAt: now + SESSION_TTL_MS,
  });
  return sessionId;
}

export function getProviderSession(
  sessionId: string | undefined,
  provider: OAuthProvider,
): ProviderTokenRecord | null {
  if (!sessionId) return null;
  const entry = sessions.get(sessionId);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    sessions.delete(sessionId);
    return null;
  }
  return entry.providers[provider] ?? null;
}

export function deleteProviderSession(
  sessionId: string | undefined,
  provider: OAuthProvider,
): boolean {
  if (!sessionId) return true;
  const entry = sessions.get(sessionId);
  if (!entry) return true;
  delete entry.providers[provider];
  const remaining = Object.keys(entry.providers).length;
  if (remaining === 0) {
    sessions.delete(sessionId);
    return true;
  }
  return false;
}

export function renderOAuthCallbackHtml(
  provider: OAuthProvider,
  success: boolean,
  errorMessage?: string,
): string {
  const payload = success
    ? { type: 'OAUTH_AUTH_SUCCESS', provider }
    : { type: 'OAUTH_AUTH_ERROR', provider, error: errorMessage || 'Authentication failed' };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const statusText = success
    ? `Connected ${provider === 'google' ? 'Google / YouTube' : 'Spotify'} to Cyanide. This window will close automatically.`
    : `Could not connect ${provider === 'google' ? 'Google / YouTube' : 'Spotify'}. You can close this window and try again.`;

  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Cyanide Sign-In</title>
    <style>
      body { font-family: system-ui, sans-serif; background: #050a12; color: #f8fafc; display: grid; place-items: center; min-height: 100vh; margin: 0; padding: 24px; text-align: center; }
      p { max-width: 360px; line-height: 1.5; color: #cbd5e1; font-size: 14px; }
    </style>
  </head>
  <body>
    <script>
      (function () {
        var msg = ${safeJson};
        if (window.opener) {
          window.opener.postMessage(msg, window.location.origin);
          window.close();
        } else {
          window.location.href = '/';
        }
      })();
    </script>
    <p>${statusText}</p>
  </body>
</html>`;
}
