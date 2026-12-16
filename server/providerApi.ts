import { getProviderSession, saveProviderSession, type OAuthProvider } from './oauthHelpers.ts';

/**
 * Returns a non-expired access token for the provider, refreshing it with the
 * stored refresh token when possible (only with local client credentials).
 */
export async function getFreshAccessToken(sid: string | undefined, provider: OAuthProvider): Promise<string | null> {
  const session = getProviderSession(sid, provider);
  if (!session?.accessToken) return null;
  const expiresAt = session.tokenExpiresAt ?? 0;
  if (!session.refreshToken || expiresAt - Date.now() > 60_000) return session.accessToken;

  try {
    let tokenRes: Response;
    if (provider === 'google') {
      const clientId = process.env['GOOGLE_CLIENT_ID']?.trim();
      const clientSecret = process.env['GOOGLE_CLIENT_SECRET']?.trim();
      if (!clientId || !clientSecret) return session.accessToken;
      tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: session.refreshToken,
          client_id: clientId,
          client_secret: clientSecret,
        }),
        signal: AbortSignal.timeout(8000),
      });
    } else {
      const clientId = process.env['SPOTIFY_CLIENT_ID']?.trim();
      const clientSecret = process.env['SPOTIFY_CLIENT_SECRET']?.trim();
      if (!clientId || !clientSecret) return session.accessToken;
      tokenRes = await fetch('https://accounts.spotify.com/api/token', {
        method: 'POST',
        headers: {
          Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: session.refreshToken }),
        signal: AbortSignal.timeout(8000),
      });
    }
    const data = (await tokenRes.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
    if (!tokenRes.ok || !data.access_token) return session.accessToken;
    saveProviderSession(sid, provider, {
      ...session,
      accessToken: data.access_token,
      refreshToken: data.refresh_token || session.refreshToken,
      tokenExpiresAt: Date.now() + (data.expires_in ?? 3600) * 1000,
    });
    return data.access_token;
  } catch {
    return session.accessToken;
  }
}

interface GoogleApiError {
  error?: {
    code?: number;
    message?: string;
    errors?: Array<{ reason?: string; message?: string }>;
    details?: Array<{ reason?: string; metadata?: Record<string, string> }>;
  };
}

export type GoogleErrorKind = 'api-disabled' | 'scope' | 'no-channel' | 'quota' | 'auth' | 'other';

export async function describeYouTubeError(res: Response): Promise<{ kind: GoogleErrorKind; message: string }> {
  let body: GoogleApiError = {};
  try {
    body = (await res.json()) as GoogleApiError;
  } catch {
    // non-JSON body
  }
  const reasons = [
    ...(body.error?.errors ?? []).map((e) => e.reason ?? ''),
    ...(body.error?.details ?? []).map((d) => d.reason ?? ''),
  ].join(' ');
  const raw = body.error?.message ?? `HTTP ${res.status}`;
  console.warn(`[youtube] ${res.status} ${reasons} ${raw}`);

  if (/accessNotConfigured|SERVICE_DISABLED/i.test(reasons) || /has not been used in project|is disabled/i.test(raw)) {
    const project = raw.match(/project (\d+)/)?.[1];
    return {
      kind: 'api-disabled',
      message: `YouTube Data API v3 is turned off for this app's Google Cloud project${project ? ` (${project})` : ''}. Enable it at console.cloud.google.com/apis/library/youtube.googleapis.com, wait a minute, then sync again.`,
    };
  }
  if (/insufficientPermissions|ACCESS_TOKEN_SCOPE_INSUFFICIENT/i.test(reasons) || res.status === 403 && /scope/i.test(raw)) {
    return {
      kind: 'scope',
      message: 'YouTube access wasn\u2019t granted. Disconnect, sign in again and make sure the "View your YouTube account" box is ticked.',
    };
  }
  if (/youtubeSignupRequired|channelNotFound/i.test(reasons)) {
    return { kind: 'no-channel', message: 'This Google account has no YouTube channel, so it has no playlists to sync.' };
  }
  if (/quotaExceeded|dailyLimitExceeded|rateLimitExceeded/i.test(reasons)) {
    return { kind: 'quota', message: 'YouTube\u2019s daily API quota for this app is used up. Try again tomorrow.' };
  }
  if (res.status === 401) {
    return { kind: 'auth', message: 'Your Google sign-in expired. Disconnect and sign in again.' };
  }
  return { kind: 'other', message: `YouTube returned an error: ${raw}` };
}

export async function describeSpotifyError(res: Response): Promise<string> {
  let raw = '';
  try {
    const body = (await res.json()) as { error?: { message?: string } | string; error_description?: string };
    raw = typeof body.error === 'string' ? body.error_description || body.error : body.error?.message || '';
  } catch {
    // non-JSON body
  }
  console.warn(`[spotify] ${res.status} ${raw}`);
  if (res.status === 401) return 'Your Spotify sign-in expired. Disconnect and sign in again.';
  if (res.status === 403) {
    if (/not be registered|not registered|user management/i.test(raw) || !raw) {
      return 'Spotify blocked this account: the app is in Development Mode. In the Spotify developer dashboard open the app \u2192 User Management and add the email of the Spotify account you signed in with, then sign in again.';
    }
    if (/scope/i.test(raw)) return 'Spotify playlist access wasn\u2019t granted. Disconnect and sign in again.';
    return `Spotify refused the request: ${raw}`;
  }
  if (res.status === 429) return 'Spotify is rate-limiting requests. Wait a minute and try again.';
  return `Spotify returned an error (${res.status})${raw ? `: ${raw}` : ''}.`;
}
