const API = '/api/social';
const PUBLIC_BASE = 'https://f00lish.xyz';
const SESSION_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const NOW_PLAYING_FRESH_MS = 3 * 60 * 1000;
const USERNAME_RE = /^[a-z0-9_.]{3,20}$/;
const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
const MAX_BANNER_BYTES = 8 * 1024 * 1024;
const IMAGE_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };

function log(level, msg, extra = {}) {
  console[level === 'error' ? 'error' : 'log'](JSON.stringify({ level, msg, ...extra }));
}

function isAllowedOrigin(origin) {
  if (!origin) return false;
  try {
    const u = new URL(origin);
    if (u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')) return true;
    if (u.protocol === 'https:' && (u.hostname === 'f00lish.xyz' || u.hostname.endsWith('.f00lish.xyz'))) return true;
  } catch {}
  return false;
}

const ACCESS_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const REFRESH_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const SESSION_COOKIE = 'cyanide_session';
const REFRESH_COOKIE = 'cyanide_refresh';

function corsHeaders(request) {
  const origin = request.headers.get('Origin');
  const h = {
    'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
  if (isAllowedOrigin(origin)) {
    h['Access-Control-Allow-Origin'] = origin;
    h['Access-Control-Allow-Credentials'] = 'true';
  }
  return h;
}

function json(request, data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...corsHeaders(request), ...extra },
  });
}

const err = (request, status, message) => json(request, { error: message }, status);

function b64url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomToken(len = 32) {
  const a = new Uint8Array(len);
  crypto.getRandomValues(a);
  return b64url(a);
}

async function sha256(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return b64url(new Uint8Array(d));
}

async function hmac(secret, text) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(text));
  return b64url(new Uint8Array(sig));
}

function fromB64url(str) {
  const pad = '='.repeat((4 - (str.length % 4)) % 4);
  const b64 = (str + pad).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function getTokenAesKey(secret) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret + '|cyanide-token-key'));
  return crypto.subtle.importKey('raw', digest, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

async function encryptSecret(secret, plaintext) {
  if (!secret || !plaintext) return null;
  const key = await getTokenAesKey(secret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plaintext));
  return b64url(iv) + '.' + b64url(new Uint8Array(ct));
}

async function decryptSecret(secret, encoded) {
  if (!secret || !encoded || !encoded.includes('.')) return null;
  try {
    const [ivPart, ctPart] = encoded.split('.');
    const key = await getTokenAesKey(secret);
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64url(ivPart) }, key, fromB64url(ctPart));
    return new TextDecoder().decode(pt);
  } catch {
    return null;
  }
}

function readCookie(request, name) {
  const raw = request.headers.get('Cookie') || '';
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const k = part.slice(0, eq).trim();
    if (k === name) return decodeURIComponent(part.slice(eq + 1).trim());
  }
  return null;
}

function sessionCookieHeaders(token, refreshToken, clear = false) {
  const common = 'HttpOnly; Secure; SameSite=Lax; Path=/api/social';
  if (clear) {
    return [
      `${SESSION_COOKIE}=; ${common}; Max-Age=0`,
      `${REFRESH_COOKIE}=; ${common}; Max-Age=0`,
    ];
  }
  const out = [];
  if (token) out.push(`${SESSION_COOKIE}=${encodeURIComponent(token)}; ${common}; Max-Age=${Math.floor(ACCESS_TTL_MS / 1000)}`);
  if (refreshToken) out.push(`${REFRESH_COOKIE}=${encodeURIComponent(refreshToken)}; ${common}; Max-Age=${Math.floor(REFRESH_TTL_MS / 1000)}`);
  return out;
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

function clampText(v, max) {
  if (typeof v !== 'string') return null;
  return v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, max);
}

function isLoopbackCallback(raw) {
  try {
    const u = new URL(raw);
    return (u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost') && u.pathname === '/social/callback') || (u.protocol === 'https:' && u.hostname === 'f00lish.xyz' && (u.pathname === '/cyanide/' || u.pathname === '/cyanide')) || (u.protocol === 'cyanide:' && u.hostname === 'auth' && u.pathname === '/callback');
  } catch {
    return false;
  }
}

async function readJson(request) {
  try { return await request.json(); } catch { return null; }
}

const buckets = new Map();
function rateLimited(key, limit, windowMs) {
  const now = Date.now();
  const arr = (buckets.get(key) || []).filter((t) => now - t < windowMs);
  arr.push(now);
  buckets.set(key, arr);
  if (buckets.size > 5000) buckets.clear();
  return arr.length > limit;
}

let schemaReady = false;
let schemaPromise = null;
async function ensureSchema(env) {
  if (schemaReady) return;
  if (!schemaPromise) {
    schemaPromise = runEnsureSchema(env).catch((e) => {
      schemaPromise = null;
      throw e;
    });
  }
  return schemaPromise;
}
async function runEnsureSchema(env) {
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS cyanide_users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      discord_username TEXT,
      display_name TEXT NOT NULL,
      avatar_url TEXT,
      banner_url TEXT,
      bio TEXT NOT NULL DEFAULT '',
      show_listening INTEGER NOT NULL DEFAULT 1,
      allow_listen_along INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS cyanide_roles (
      username TEXT PRIMARY KEY,
      role TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS cyanide_sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    )`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_cyanide_sessions_user ON cyanide_sessions(user_id)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS cyanide_follows (
      follower_id TEXT NOT NULL,
      followee_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (follower_id, followee_id)
    )`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_cyanide_follows_followee ON cyanide_follows(followee_id)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS cyanide_artist_follows (
      user_id TEXT NOT NULL,
      artist_id TEXT NOT NULL,
      artist_name TEXT NOT NULL,
      artwork_url TEXT,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, artist_id)
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS cyanide_now_playing (
      user_id TEXT PRIMARY KEY,
      video_id TEXT,
      title TEXT,
      artist TEXT,
      album TEXT,
      artwork_url TEXT,
      duration_sec REAL,
      position_sec REAL,
      is_playing INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL
    )`),
  ]);
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS cyanide_user_state (
    user_id TEXT PRIMARY KEY,
    state_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`).run();
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS cyanide_linked_accounts (
    user_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    token_enc TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, provider)
  )`).run();
  const cols = await env.DB.prepare('PRAGMA table_info(cyanide_sessions)').all();
  const colNames = new Set((cols.results || []).map((c) => c.name));
  if (!colNames.has('refresh_hash')) {
    try { await env.DB.prepare('ALTER TABLE cyanide_sessions ADD COLUMN refresh_hash TEXT').run(); } catch {}
  }
  if (!colNames.has('refresh_expires_at')) {
    try { await env.DB.prepare('ALTER TABLE cyanide_sessions ADD COLUMN refresh_expires_at INTEGER').run(); } catch {}
  }
  if (!colNames.has('discord_refresh_enc')) {
    try { await env.DB.prepare('ALTER TABLE cyanide_sessions ADD COLUMN discord_refresh_enc TEXT').run(); } catch {}
  }
  if (!colNames.has('discord_access_enc')) {
    try { await env.DB.prepare('ALTER TABLE cyanide_sessions ADD COLUMN discord_access_enc TEXT').run(); } catch {}
  }
  if (!colNames.has('discord_access_expires_at')) {
    try { await env.DB.prepare('ALTER TABLE cyanide_sessions ADD COLUMN discord_access_expires_at INTEGER').run(); } catch {}
  }
  if (!colNames.has('discord_scopes')) {
    try { await env.DB.prepare('ALTER TABLE cyanide_sessions ADD COLUMN discord_scopes TEXT').run(); } catch {}
  }
  await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_cyanide_sessions_refresh ON cyanide_sessions(refresh_hash)').run();
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS cyanide_devices (
      user_id TEXT NOT NULL,
      device_id TEXT NOT NULL,
      name TEXT NOT NULL,
      device_type TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 0,
      is_playing INTEGER NOT NULL DEFAULT 0,
      volume REAL NOT NULL DEFAULT 0.8,
      video_id TEXT,
      track_id TEXT,
      title TEXT,
      artist TEXT,
      album TEXT,
      artwork_url TEXT,
      duration_sec REAL NOT NULL DEFAULT 0,
      position_sec REAL NOT NULL DEFAULT 0,
      shuffle INTEGER NOT NULL DEFAULT 0,
      repeat_mode TEXT NOT NULL DEFAULT 'off',
      audio_output_name TEXT,
      audio_output_type TEXT,
      last_seen INTEGER NOT NULL,
      PRIMARY KEY (user_id, device_id)
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS cyanide_device_commands (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      target_device_id TEXT NOT NULL,
      sender_device_id TEXT NOT NULL,
      command TEXT NOT NULL,
      payload_json TEXT,
      created_at INTEGER NOT NULL
    )`),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_cyanide_device_cmds_target ON cyanide_device_commands(user_id, target_device_id, created_at)'),
  ]);
  const devCols = await env.DB.prepare('PRAGMA table_info(cyanide_devices)').all();
  const devColNames = new Set((devCols.results || []).map((c) => c.name));
  if (!devColNames.has('audio_output_name')) {
    try { await env.DB.prepare('ALTER TABLE cyanide_devices ADD COLUMN audio_output_name TEXT').run(); } catch {}
  }
  if (!devColNames.has('audio_output_type')) {
    try { await env.DB.prepare('ALTER TABLE cyanide_devices ADD COLUMN audio_output_type TEXT').run(); } catch {}
  }
  schemaReady = true;
}

async function getRoleMap(env) {
  const { results } = await env.DB.prepare('SELECT username, role FROM cyanide_roles').all();
  const map = new Map();
  for (const r of results || []) {
    if (r.username && (r.role === 'owner' || r.role === 'staff')) {
      map.set(String(r.username).toLowerCase(), r.role);
    }
  }
  return map;
}

function resolveUserRole(u, roleMap) {
  if (!u || !roleMap) return null;
  const r1 = u.username ? roleMap.get(String(u.username).toLowerCase()) : null;
  const r2 = u.discord_username ? roleMap.get(String(u.discord_username).toLowerCase()) : null;
  if (r1 === 'owner' || r2 === 'owner') return 'owner';
  if (r1 === 'staff' || r2 === 'staff') return 'staff';
  return null;
}

function extractAccessToken(request) {
  const auth = request.headers.get('Authorization') || '';
  const m = auth.match(/^Bearer\s+([A-Za-z0-9_-]{20,100})$/);
  if (m) return m[1];
  const cookieTok = readCookie(request, SESSION_COOKIE);
  if (cookieTok && /^[A-Za-z0-9_-]{20,100}$/.test(cookieTok)) return cookieTok;
  return null;
}

async function resolveSessionUser(request, env) {
  const token = extractAccessToken(request);
  if (!token) return { user: null, authCode: null };
  const hash = await sha256(token);
  const row = await env.DB.prepare(
    'SELECT u.*, s.expires_at AS session_expires_at FROM cyanide_sessions s JOIN cyanide_users u ON u.id = s.user_id WHERE s.token_hash = ?',
  ).bind(hash).first();
  if (!row) return { user: null, authCode: 'EXPIRED' };
  if (Number(row.session_expires_at) <= Date.now()) return { user: null, authCode: 'EXPIRED' };
  return { user: row, authCode: null };
}

async function uniqueUsername(env, base) {
  let clean = (base || 'listener').toLowerCase().replace(/[^a-z0-9_.]/g, '').slice(0, 16);
  if (clean.length < 3) clean = 'user' + clean;
  for (let i = 0; i < 20; i++) {
    const candidate = i === 0 ? clean : clean.slice(0, 15) + Math.floor(Math.random() * 9000 + 1000);
    const taken = await env.DB.prepare('SELECT 1 FROM cyanide_users WHERE username = ?').bind(candidate).first();
    if (!taken) return candidate;
  }
  return 'user' + Date.now().toString(36);
}

async function handleDiscordStart(request, env, url) {
  if (!env.DISCORD_CLIENT_ID || !env.STATE_SECRET) return err(request, 503, 'Profiles are not configured yet.');
  const ret = url.searchParams.get('return') || '';
  if (!isLoopbackCallback(ret)) return err(request, 400, 'Invalid return address');
  const payload = b64url(new TextEncoder().encode(JSON.stringify({ r: ret, t: Date.now(), n: randomToken(8) })));
  const state = payload + '.' + (await hmac(env.STATE_SECRET, payload));
  const params = new URLSearchParams({
    client_id: env.DISCORD_CLIENT_ID,
    response_type: 'code',
    redirect_uri: PUBLIC_BASE + API + '/auth/discord/callback',
    scope: 'identify openid sdk.social_layer_presence',
    state,
    prompt: url.searchParams.get('prompt') === 'consent' ? 'consent' : 'none',
  });
  return Response.redirect('https://discord.com/oauth2/authorize?' + params, 302);
}

async function handleDiscordCallback(request, env, url) {
  const state = url.searchParams.get('state') || '';
  const [payload, sig] = state.split('.');
  if (!payload || !sig || !env.STATE_SECRET || !timingSafeEqual(sig, await hmac(env.STATE_SECRET, payload))) {
    return new Response('Invalid sign-in state. Close this window and try again.', { status: 400 });
  }
  let parsed;
  try { parsed = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))); } catch {
    return new Response('Invalid sign-in state.', { status: 400 });
  }
  if (!isLoopbackCallback(parsed.r) || Date.now() - parsed.t > 10 * 60 * 1000) {
    return new Response('Sign-in expired. Close this window and try again.', { status: 400 });
  }
  const back = new URL(parsed.r);
  const fail = (message) => { back.searchParams.set('error', message); return Response.redirect(back.toString(), 302); };
  const code = url.searchParams.get('code');
  if (!code) {
    const errName = url.searchParams.get('error') || 'cancelled';
    if ((errName === 'consent_required' || errName === 'interaction_required') && !parsed.rc && env.DISCORD_CLIENT_ID && env.STATE_SECRET) {
      const retryPayload = b64url(new TextEncoder().encode(JSON.stringify({ r: parsed.r, t: Date.now(), n: randomToken(8), rc: 1 })));
      const retryState = retryPayload + '.' + (await hmac(env.STATE_SECRET, retryPayload));
      const retryParams = new URLSearchParams({
        client_id: env.DISCORD_CLIENT_ID,
        response_type: 'code',
        redirect_uri: PUBLIC_BASE + API + '/auth/discord/callback',
        scope: 'identify openid sdk.social_layer_presence',
        state: retryState,
        prompt: 'consent',
      });
      return Response.redirect('https://discord.com/oauth2/authorize?' + retryParams, 302);
    }
    return fail(errName);
  }
  if (!env.DISCORD_CLIENT_SECRET) return fail('Missing DISCORD_CLIENT_SECRET on cyanide-social worker.');

  const tokenRes = await fetch('https://discord.com/api/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.DISCORD_CLIENT_ID,
      client_secret: env.DISCORD_CLIENT_SECRET,
      grant_type: 'authorization_code',
      code,
      redirect_uri: PUBLIC_BASE + API + '/auth/discord/callback',
    }),
  });
  const tokenData = await tokenRes.json().catch(() => ({}));
  if (!tokenRes.ok || !tokenData.access_token) {
    log('warn', 'discord token exchange failed', { status: tokenRes.status, error: tokenData.error });
    return fail('Discord sign-in failed');
  }
  const meRes = await fetch('https://discord.com/api/users/@me', { headers: { Authorization: 'Bearer ' + tokenData.access_token } });
  const me = await meRes.json().catch(() => null);
  if (!meRes.ok || !me?.id) return fail('Could not read your Discord profile');

  const now = Date.now();
  const discordUsername = String(me.username || '').toLowerCase().trim() || null;
  const discordAvatar = me.avatar
    ? 'https://cdn.discordapp.com/avatars/' + me.id + '/' + me.avatar + '.' + (me.avatar.startsWith('a_') ? 'gif' : 'png') + '?size=256'
    : null;
  const existing = await env.DB.prepare('SELECT id FROM cyanide_users WHERE id = ?').bind(me.id).first();
  if (!existing) {
    const username = await uniqueUsername(env, me.username);
    await env.DB.prepare(
      'INSERT INTO cyanide_users (id, username, discord_username, display_name, avatar_url, bio, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(me.id, username, discordUsername, clampText(me.global_name || me.username, 40) || username, discordAvatar, '', now, now).run();
  } else if (discordUsername) {
    await env.DB.prepare('UPDATE cyanide_users SET discord_username = ? WHERE id = ?').bind(discordUsername, me.id).run();
  }

  const token = randomToken(32);
  const refreshToken = randomToken(32);
  const discordRefreshEnc = tokenData.refresh_token
    ? await encryptSecret(env.STATE_SECRET, tokenData.refresh_token)
    : null;
  const discordAccessEnc = await encryptSecret(env.STATE_SECRET, tokenData.access_token);
  const discordAccessExpiresAt = now + Math.max(60, Number(tokenData.expires_in) || 604800) * 1000;
  const discordScopes = String(tokenData.scope || '').trim();
  await env.DB.batch([
    env.DB.prepare(
      'INSERT INTO cyanide_sessions (token_hash, refresh_hash, user_id, created_at, expires_at, refresh_expires_at, discord_refresh_enc, discord_access_enc, discord_access_expires_at, discord_scopes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(
      await sha256(token),
      await sha256(refreshToken),
      me.id,
      now,
      now + ACCESS_TTL_MS,
      now + REFRESH_TTL_MS,
      discordRefreshEnc,
      discordAccessEnc,
      discordAccessExpiresAt,
      discordScopes,
    ),
    env.DB.prepare('DELETE FROM cyanide_sessions WHERE COALESCE(refresh_expires_at, expires_at) < ?').bind(now),
  ]);
  if (back.hostname === 'f00lish.xyz') {
    back.searchParams.set('auth', 'ok');
    const headers = new Headers({ Location: back.toString() });
    for (const c of sessionCookieHeaders(token, refreshToken, false)) headers.append('Set-Cookie', c);
    return new Response(null, { status: 302, headers });
  }
  back.searchParams.set('token', token);
  back.searchParams.set('refresh', refreshToken);
  return Response.redirect(back.toString(), 302);
}

function publicUser(u, roleMap) {
  const role = resolveUserRole(u, roleMap);
  return {
    id: u.id,
    username: u.username,
    displayName: u.display_name,
    avatarUrl: u.avatar_url,
    bannerUrl: u.banner_url || null,
    bio: u.bio,
    role,
    hasBannerAccess: role === 'owner' || role === 'staff',
    createdAt: u.created_at,
  };
}

function nowPlayingOut(row) {
  if (!row || !row.video_id) return null;
  const age = Date.now() - row.updated_at;
  if (age > NOW_PLAYING_FRESH_MS) return null;
  const position = row.is_playing ? Math.min(row.duration_sec || Infinity, row.position_sec + age / 1000) : row.position_sec;
  return {
    videoId: row.video_id,
    title: row.title,
    artist: row.artist,
    album: row.album,
    artworkUrl: row.artwork_url,
    durationSec: row.duration_sec,
    positionSec: position,
    isPlaying: Boolean(row.is_playing),
    updatedAt: row.updated_at,
  };
}

async function userByUsername(env, username) {
  if (!USERNAME_RE.test(username)) return null;
  return env.DB.prepare('SELECT * FROM cyanide_users WHERE username = ?').bind(username).first();
}

async function route(request, env, url) {
  const path = url.pathname.slice(API.length) || '/';
  const method = request.method;
  const ip = request.headers.get('CF-Connecting-IP') || 'anon';

  if (method === 'GET' && path === '/health') return json(request, { ok: true, discordConfigured: Boolean(env.DISCORD_CLIENT_ID && env.DISCORD_CLIENT_SECRET) });
  if (method === 'GET' && path === '/auth/discord/start') return handleDiscordStart(request, env, url);
  if (method === 'GET' && path === '/auth/discord/callback') return handleDiscordCallback(request, env, url);

  // Public avatars & banners
  const mediaMatch = path.match(/^\/(avatars|banners)\/([A-Za-z0-9_-]+\.(png|jpg|webp|gif))$/);
  if (method === 'GET' && mediaMatch) {
    const obj = await env.AVATARS.get(mediaMatch[1] + '/' + mediaMatch[2]);
    if (!obj) return new Response('Not found', { status: 404 });
    return new Response(obj.body, {
      headers: { 'Content-Type': obj.httpMetadata?.contentType || 'image/png', 'Cache-Control': 'public, max-age=31536000, immutable', ...corsHeaders(request) },
    });
  }

  if (rateLimited(ip + ':' + (method === 'GET' ? 'r' : 'w'), method === 'GET' ? 360 : 240, 60_000)) {
    return err(request, 429, 'Slow down a little and try again.');
  }

  if (path === '/auth/refresh' && method === 'POST') {
    const body = (await readJson(request)) || {};
    const cookieRefresh = readCookie(request, REFRESH_COOKIE);
    const rawRefresh = typeof body.refreshToken === 'string' && body.refreshToken.length >= 20 ? body.refreshToken : cookieRefresh;
    if (!rawRefresh) return json(request, { error: 'Session expired. Please sign in with Discord again.', code: 'EXPIRED' }, 401);
    const refreshHash = await sha256(rawRefresh);
    const sess = await env.DB.prepare('SELECT * FROM cyanide_sessions WHERE refresh_hash = ?').bind(refreshHash).first();
    const now = Date.now();
    const refreshDeadline = Number(sess?.refresh_expires_at || (sess ? Number(sess.created_at) + REFRESH_TTL_MS : 0));
    if (!sess || refreshDeadline <= now) {
      if (sess) await env.DB.prepare('DELETE FROM cyanide_sessions WHERE token_hash = ?').bind(s --- TRUNCATED --- 65,645 chars