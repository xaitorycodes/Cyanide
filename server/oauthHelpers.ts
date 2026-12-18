import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING_STATES = 1000;
const SESSION_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const MAX_SESSIONS = 5000;

export type OAuthProvider = 'google' | 'spotify' | 'lastfm';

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

/** Android build: one person per device, so every request shares a single session. */
const SINGLE_USER = process.env['CYANIDE_SINGLE_USER'] === '1';
const DEVICE_SESSION_ID = 'local-device';
const effectiveSid = (sid: string | undefined) => (SINGLE_USER ? DEVICE_SESSION_ID : sid);

function getSessionStoreFile(): string {
  const dir = process.env['YUMA_DATA_DIR']?.trim() || path.join(os.homedir(), '.cyanide');
  return path.join(dir, 'oauth-sessions.json');
}

let hydratedFromDisk = false;
function hydrateSessionsFromDisk(): void {
  if (hydratedFromDisk) return;
  hydratedFromDisk = true;
  try {
    const file = getSessionStoreFile();
    if (!fs.existsSync(file)) return;
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, SessionEntry>;
    const now = Date.now();
    for (const [id, entry] of Object.entries(raw)) {
      if (entry && typeof entry.expiresAt === 'number' && entry.expiresAt > now && entry.providers) {
        sessions.set(id, entry);
      }
    }
  } catch {
    // ignore corrupt/unreadable session file
  }
}

function flushSessionsToDisk(): void {
  try {
    const file = getSessionStoreFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const obj: Record<string, SessionEntry> = {};
    const now = Date.now();
    for (const [id, entry] of sessions.entries()) {
      if (entry.expiresAt > now) obj[id] = entry;
    }
    fs.writeFileSync(file, JSON.stringify(obj), { mode: 0o600 });
  } catch {
    // non-fatal
  }
}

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
  // Android: the app's native HTTP layer sends no Origin; browsers always do on POST
  if (!originHeader) return process.env['CYANIDE_SINGLE_USER'] === '1';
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
      if (originHeader === new URL(getSpotifyRedirectUri()).origin) return true;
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

/** Accepts full URLs, bare hosts ("example.com") or host+path and returns a usable callback URL. */
function normalizeRedirectUri(raw: string, callbackPath: string): string {
  let value = raw.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(value)) {
    const isLoopback = /^(127\.0\.0\.1|localhost)(:|\/|$)/i.test(value);
    value = `${isLoopback ? 'http' : 'https'}://${value}`;
  }
  try {
    const parsed = new URL(value);
    if (parsed.pathname === '/' || parsed.pathname === '') {
      parsed.pathname = callbackPath;
    }
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return value;
  }
}

export function getSpotifyRedirectUri(): string {
  const configured = process.env['SPOTIFY_REDIRECT_URI']?.trim();
  if (configured) return normalizeRedirectUri(configured, '/auth/spotify/callback');
  return `${getCloudApiUrl()}/auth/spotify/callback`;
}

export function getGoogleRedirectUri(useCloudProxy = false): string {
  const configured = process.env['GOOGLE_REDIRECT_URI']?.trim();
  if (configured) return normalizeRedirectUri(configured, '/auth/google/callback');
  if (useCloudProxy) return `${getCloudApiUrl()}/auth/google/callback`;
  return getRedirectUri('/auth/google/callback');
}

export function getLastFmRedirectUri(useCloudProxy = false): string {
  const configured = process.env['LASTFM_REDIRECT_URI']?.trim();
  if (configured) return normalizeRedirectUri(configured, '/auth/lastfm/callback');
  if (useCloudProxy) return `${getCloudApiUrl()}/auth/lastfm/callback`;
  return getRedirectUri('/auth/lastfm/callback');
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
  // Android: the sign-in callback opens in the system browser, which doesn't share the
  // app's cookies. The server only listens on the device's loopback, so the single-use
  // random state value is enough there.
  if (SINGLE_USER && incomingState) {
    const entry = pendingStates.get(incomingState);
    if (!entry) return false;
    pendingStates.delete(incomingState);
    return entry.expiresAt > Date.now() && entry.provider === expectedProvider;
  }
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
  existingSessionIdRaw: string | undefined,
  provider: OAuthProvider,
  record: ProviderTokenRecord,
): string {
  hydrateSessionsFromDisk();
  const existingSessionId = effectiveSid(existingSessionIdRaw);
  const now = Date.now();
  for (const [key, entry] of sessions.entries()) {
    if (entry.expiresAt <= now) sessions.delete(key);
  }
  while (sessions.size >= MAX_SESSIONS) {
    const oldestKey = sessions.keys().next().value;
    if (!oldestKey) break;
    sessions.delete(oldestKey);
  }

  const sessionId = SINGLE_USER
    ? DEVICE_SESSION_ID
    : existingSessionId && sessions.has(existingSessionId)
      ? existingSessionId
      : crypto.randomBytes(32).toString('hex');

  const existing = sessions.get(sessionId);
  const providers = { ...(existing?.providers ?? {}), [provider]: record };
  sessions.set(sessionId, {
    providers,
    expiresAt: now + SESSION_TTL_MS,
  });
  flushSessionsToDisk();
  return sessionId;
}

export function getProviderSession(
  sessionIdRaw: string | undefined,
  provider: OAuthProvider,
): ProviderTokenRecord | null {
  hydrateSessionsFromDisk();
  const sessionId = effectiveSid(sessionIdRaw);
  if (!sessionId) return null;
  const entry = sessions.get(sessionId);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    sessions.delete(sessionId);
    flushSessionsToDisk();
    return null;
  }
  return entry.providers[provider] ?? null;
}

export function exportProviderSessions(
  sessionIdRaw: string | undefined,
): { google?: ProviderTokenRecord; spotify?: ProviderTokenRecord; lastfm?: ProviderTokenRecord } {
  hydrateSessionsFromDisk();
  const sessionId = effectiveSid(sessionIdRaw);
  if (!sessionId) return {};
  const entry = sessions.get(sessionId);
  if (!entry || entry.expiresAt <= Date.now()) return {};
  const out: { google?: ProviderTokenRecord; spotify?: ProviderTokenRecord; lastfm?: ProviderTokenRecord } = {};
  if (entry.providers.google?.accessToken) {
    out.google = { ...entry.providers.google };
  }
  if (entry.providers.spotify?.accessToken) {
    out.spotify = { ...entry.providers.spotify };
  }
  if (entry.providers.lastfm?.accessToken) {
    out.lastfm = { ...entry.providers.lastfm };
  }
  return out;
}

export function restoreProviderSession(
  sessionIdRaw: string | undefined,
  provider: OAuthProvider,
  incoming: ProviderTokenRecord,
): { sid: string; restored: boolean } {
  hydrateSessionsFromDisk();
  const sessionId = effectiveSid(sessionIdRaw);
  const existing = sessionId ? sessions.get(sessionId)?.providers?.[provider] : undefined;
  const existingHasRefresh = Boolean(existing?.refreshToken);
  const incomingHasRefresh = Boolean(incoming.refreshToken);
  if (
    sessionId &&
    existing?.accessToken &&
    (existing.tokenExpiresAt || 0) >= (incoming.tokenExpiresAt || 0) &&
    Number(existingHasRefresh) >= Number(incomingHasRefresh)
  ) {
    return { sid: sessionId, restored: false };
  }
  const sid = saveProviderSession(sessionIdRaw, provider, incoming);
  return { sid, restored: true };
}

export function deleteProviderSession(
  sessionIdRaw: string | undefined,
  provider: OAuthProvider,
): boolean {
  hydrateSessionsFromDisk();
  const sessionId = effectiveSid(sessionIdRaw);
  if (!sessionId) return true;
  const entry = sessions.get(sessionId);
  if (!entry) return true;
  delete entry.providers[provider];
  const remaining = Object.keys(entry.providers).length;
  if (remaining === 0) {
    sessions.delete(sessionId);
    flushSessionsToDisk();
    return true;
  }
  flushSessionsToDisk();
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
  const label = provider === 'google' ? 'Google / YouTube' : provider === 'spotify' ? 'Spotify' : 'Last.fm';
  const statusText = success
    ? `Connected ${label} to Cyanide. This window will close automatically.`
    : `Could not connect ${label}. You can close this window and try again.`;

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
        // Report back through every channel: the opener reference is often
        // severed by the provider's cross-origin opener policy.
        try { if (window.opener) window.opener.postMessage(msg, window.location.origin); } catch (e) {}
        try { var bc = new BroadcastChannel('cyanide-oauth'); bc.postMessage(msg); bc.close(); } catch (e) {}
        try { localStorage.setItem('cyanide-oauth', JSON.stringify(Object.assign({ at: Date.now() }, msg))); } catch (e) {}
        setTimeout(function () { window.close(); }, 350);
      })();
    </script>
    <p>${statusText}</p>
  </body>
</html>`;
}
