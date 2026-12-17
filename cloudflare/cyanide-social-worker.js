/**
 * cyanide-social — profiles, follows, artist follows, now-playing / listen-along.
 *
 * Route:     f00lish.xyz/api/social/*
 * Bindings:  DB (D1), AVATARS (R2), DISCORD_CLIENT_ID (text), DISCORD_CLIENT_SECRET (secret), STATE_SECRET (secret)
 *
 * Auth: Discord OAuth2 → opaque bearer session token (stored hashed).
 */

const API = '/api/social';
const PUBLIC_BASE = 'https://f00lish.xyz';
const SESSION_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const NOW_PLAYING_FRESH_MS = 3 * 60 * 1000;
const USERNAME_RE = /^[a-z0-9_.]{3,20}$/;
const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
const AVATAR_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };

// ---------- helpers ----------

function log(level, msg, extra = {}) {
  console[level === 'error' ? 'error' : 'log'](JSON.stringify({ level, msg, ...extra }));
}

function isAllowedOrigin(origin) {
  if (!origin) return false;
  try {
    const u = new URL(origin);
    if (u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')) return true;
    if (u.protocol === 'https:' && (u.hostname === 'f00lish.xyz' || u.hostname.endsWith('.f00lish.xyz'))) return true;
  } catch {
    // ignore
  }
  return false;
}

function corsHeaders(request) {
  const origin = request.headers.get('Origin');
  const h = {
    'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
  if (isAllowedOrigin(origin)) h['Access-Control-Allow-Origin'] = origin;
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
    if (u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost') && u.pathname === '/social/callback') {
      return true;
    }
    if (u.protocol === 'https:' && u.hostname === 'f00lish.xyz' && (u.pathname === '/cyanide/' || u.pathname === '/cyanide')) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

// Per-isolate sliding window limiter (best effort)
const buckets = new Map();
function rateLimited(key, limit, windowMs) {
  const now = Date.now();
  const arr = (buckets.get(key) || []).filter((t) => now - t < windowMs);
  arr.push(now);
  buckets.set(key, arr);
  if (buckets.size > 5000) buckets.clear();
  return arr.length > limit;
}

// ---------- schema ----------

let schemaReady = false;
async function ensureSchema(env) {
  if (schemaReady) return;
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS cyanide_users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      display_name TEXT NOT NULL,
      avatar_url TEXT,
      bio TEXT NOT NULL DEFAULT '',
      show_listening INTEGER NOT NULL DEFAULT 1,
      allow_listen_along INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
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
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS cyanide_user_state (
      user_id TEXT PRIMARY KEY,
      state_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    )`),
  ]);
  schemaReady = true;
}

// ---------- auth ----------

async function currentUser(request, env) {
  const auth = request.headers.get('Authorization') || '';
  const m = auth.match(/^Bearer\s+([A-Za-z0-9_-]{20,100})$/);
  if (!m) return null;
  const hash = await sha256(m[1]);
  const row = await env.DB.prepare(
    `SELECT u.* FROM cyanide_sessions s JOIN cyanide_users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?`,
  )
    .bind(hash, Date.now())
    .first();
  return row || null;
}

async function uniqueUsername(env, base) {
  let clean = (base || 'listener').toLowerCase().replace(/[^a-z0-9_.]/g, '').slice(0, 16);
  if (clean.length < 3) clean = `user${clean}`;
  for (let i = 0; i < 20; i++) {
    const candidate = i === 0 ? clean : `${clean.slice(0, 15)}${Math.floor(Math.random() * 9000 + 1000)}`;
    const taken = await env.DB.prepare('SELECT 1 FROM cyanide_users WHERE username = ?').bind(candidate).first();
    if (!taken) return candidate;
  }
  return `user${Date.now().toString(36)}`;
}

async function handleDiscordStart(request, env, url) {
  if (!env.DISCORD_CLIENT_ID || !env.STATE_SECRET) return err(request, 503, 'Profiles are not configured yet.');
  const ret = url.searchParams.get('return') || '';
  if (!isLoopbackCallback(ret)) return err(request, 400, 'Invalid return address');
  const payload = b64url(new TextEncoder().encode(JSON.stringify({ r: ret, t: Date.now(), n: randomToken(8) })));
  const state = `${payload}.${await hmac(env.STATE_SECRET, payload)}`;
  const params = new URLSearchParams({
    client_id: env.DISCORD_CLIENT_ID,
    response_type: 'code',
    redirect_uri: `${PUBLIC_BASE}${API}/auth/discord/callback`,
    scope: 'identify',
    state,
    prompt: 'none',
  });
  return Response.redirect(`https://discord.com/oauth2/authorize?${params}`, 302);
}

async function handleDiscordCallback(request, env, url) {
  const state = url.searchParams.get('state') || '';
  const [payload, sig] = state.split('.');
  if (!payload || !sig || !env.STATE_SECRET || !timingSafeEqual(sig, await hmac(env.STATE_SECRET, payload))) {
    return new Response('Invalid sign-in state. Close this window and try again.', { status: 400 });
  }
  let parsed;
  try {
    parsed = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')));
  } catch {
    return new Response('Invalid sign-in state.', { status: 400 });
  }
  if (!isLoopbackCallback(parsed.r) || Date.now() - parsed.t > 10 * 60 * 1000) {
    return new Response('Sign-in expired. Close this window and try again.', { status: 400 });
  }
  const back = new URL(parsed.r);
  const fail = (message) => {
    back.searchParams.set('error', message);
    return Response.redirect(back.toString(), 302);
  };
  const code = url.searchParams.get('code');
  if (!code) return fail(url.searchParams.get('error') || 'cancelled');
  if (!env.DISCORD_CLIENT_SECRET) return fail('Profiles are not configured yet (missing Discord secret).');

  const tokenRes = await fetch('https://discord.com/api/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.DISCORD_CLIENT_ID,
      client_secret: env.DISCORD_CLIENT_SECRET,
      grant_type: 'authorization_code',
      code,
      redirect_uri: `${PUBLIC_BASE}${API}/auth/discord/callback`,
    }),
  });
  const tokenData = await tokenRes.json().catch(() => ({}));
  if (!tokenRes.ok || !tokenData.access_token) {
    log('warn', 'discord token exchange failed', { status: tokenRes.status, error: tokenData.error });
    return fail('Discord sign-in failed');
  }
  const meRes = await fetch('https://discord.com/api/users/@me', { headers: { Authorization: `Bearer ${tokenData.access_token}` } });
  const me = await meRes.json().catch(() => null);
  if (!meRes.ok || !me?.id) return fail('Could not read your Discord profile');

  const now = Date.now();
  const discordAvatar = me.avatar
    ? `https://cdn.discordapp.com/avatars/${me.id}/${me.avatar}.${me.avatar.startsWith('a_') ? 'gif' : 'png'}?size=256`
    : null;
  const existing = await env.DB.prepare('SELECT id FROM cyanide_users WHERE id = ?').bind(me.id).first();
  if (!existing) {
    const username = await uniqueUsername(env, me.username);
    await env.DB.prepare(
      `INSERT INTO cyanide_users (id, username, display_name, avatar_url, bio, created_at, updated_at) VALUES (?, ?, ?, ?, '', ?, ?)`,
    )
      .bind(me.id, username, clampText(me.global_name || me.username, 40) || username, discordAvatar, now, now)
      .run();
  }

  const token = randomToken(32);
  await env.DB.batch([
    env.DB.prepare('INSERT INTO cyanide_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').bind(
      await sha256(token),
      me.id,
      now,
      now + SESSION_TTL_MS,
    ),
    env.DB.prepare('DELETE FROM cyanide_sessions WHERE expires_at < ?').bind(now),
  ]);
  back.searchParams.set('token', token);
  return Response.redirect(back.toString(), 302);
}

// ---------- serializers ----------

function publicUser(u) {
  return {
    id: u.id,
    username: u.username,
    displayName: u.display_name,
    avatarUrl: u.avatar_url,
    bio: u.bio,
    createdAt: u.created_at,
  };
}

function nowPlayingOut(row) {
  if (!row || !row.video_id) return null;
  const age = Date.now() - row.updated_at;
  if (age > NOW_PLAYING_FRESH_MS) return null;
  // Extrapolate the position so listeners land at the right spot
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

// ---------- router ----------

async function route(request, env, url) {
  const path = url.pathname.slice(API.length) || '/';
  const method = request.method;
  const ip = request.headers.get('CF-Connecting-IP') || 'anon';

  if (method === 'GET' && path === '/health') return json(request, { ok: true });
  if (method === 'GET' && path === '/auth/discord/start') return handleDiscordStart(request, env, url);
  if (method === 'GET' && path === '/auth/discord/callback') return handleDiscordCallback(request, env, url);

  // Avatars (public, cacheable)
  const avatarMatch = path.match(/^\/avatars\/([A-Za-z0-9_-]+\.(png|jpg|webp|gif))$/);
  if (method === 'GET' && avatarMatch) {
    const obj = await env.AVATARS.get(`avatars/${avatarMatch[1]}`);
    if (!obj) return new Response('Not found', { status: 404 });
    return new Response(obj.body, {
      headers: {
        'Content-Type': obj.httpMetadata?.contentType || 'image/png',
        'Cache-Control': 'public, max-age=31536000, immutable',
        ...corsHeaders(request),
      },
    });
  }

  if (rateLimited(`${ip}:${method === 'GET' ? 'r' : 'w'}`, method === 'GET' ? 240 : 60, 60_000)) {
    return err(request, 429, 'Slow down a little and try again.');
  }

  const me = await currentUser(request, env);

  // --- me ---
  if (path === '/me') {
    if (!me) return err(request, 401, 'Not signed in');
    if (method === 'GET') {
      const counts = await env.DB.batch([
        env.DB.prepare('SELECT COUNT(*) AS n FROM cyanide_follows WHERE followee_id = ?').bind(me.id),
        env.DB.prepare('SELECT COUNT(*) AS n FROM cyanide_follows WHERE follower_id = ?').bind(me.id),
      ]);
      return json(request, {
        ...publicUser(me),
        showListening: Boolean(me.show_listening),
        allowListenAlong: Boolean(me.allow_listen_along),
        followers: counts[0].results[0].n,
        following: counts[1].results[0].n,
      });
    }
    if (method === 'PATCH') {
      const body = (await readJson(request)) || {};
      const updates = [];
      const binds = [];
      if (body.displayName !== undefined) {
        const v = clampText(body.displayName, 40);
        if (!v) return err(request, 400, 'Display name can’t be empty');
        updates.push('display_name = ?');
        binds.push(v);
      }
      if (body.bio !== undefined) {
        updates.push('bio = ?');
        binds.push(clampText(body.bio, 300) ?? '');
      }
      if (body.username !== undefined) {
        const v = String(body.username).toLowerCase();
        if (!USERNAME_RE.test(v)) return err(request, 400, 'Usernames are 3–20 characters: letters, numbers, _ or .');
        const taken = await env.DB.prepare('SELECT id FROM cyanide_users WHERE username = ? AND id != ?').bind(v, me.id).first();
        if (taken) return err(request, 409, 'That username is taken');
        updates.push('username = ?');
        binds.push(v);
      }
      if (typeof body.showListening === 'boolean') {
        updates.push('show_listening = ?');
        binds.push(body.showListening ? 1 : 0);
      }
      if (typeof body.allowListenAlong === 'boolean') {
        updates.push('allow_listen_along = ?');
        binds.push(body.allowListenAlong ? 1 : 0);
      }
      if (updates.length === 0) return err(request, 400, 'Nothing to update');
      updates.push('updated_at = ?');
      binds.push(Date.now(), me.id);
      await env.DB.prepare(`UPDATE cyanide_users SET ${updates.join(', ')} WHERE id = ?`).bind(...binds).run();
      const fresh = await env.DB.prepare('SELECT * FROM cyanide_users WHERE id = ?').bind(me.id).first();
      return json(request, { ...publicUser(fresh), showListening: Boolean(fresh.show_listening), allowListenAlong: Boolean(fresh.allow_listen_along) });
    }
  }

  if (path === '/me/avatar' && method === 'PUT') {
    if (!me) return err(request, 401, 'Not signed in');
    const type = (request.headers.get('Content-Type') || '').split(';')[0].trim();
    const ext = AVATAR_TYPES[type];
    if (!ext) return err(request, 415, 'Use a PNG, JPG, WEBP or GIF image');
    const buf = await request.arrayBuffer();
    if (buf.byteLength === 0 || buf.byteLength > MAX_AVATAR_BYTES) return err(request, 413, 'Images must be under 2 MB');
    const key = `${me.id}-${Date.now().toString(36)}.${ext}`;
    await env.AVATARS.put(`avatars/${key}`, buf, { httpMetadata: { contentType: type } });
    const avatarUrl = `${PUBLIC_BASE}${API}/avatars/${key}`;
    const old = me.avatar_url || '';
    await env.DB.prepare('UPDATE cyanide_users SET avatar_url = ?, updated_at = ? WHERE id = ?').bind(avatarUrl, Date.now(), me.id).run();
    const oldKey = old.match(/\/avatars\/([A-Za-z0-9_-]+\.(png|jpg|webp|gif))$/)?.[1];
    if (oldKey && oldKey.startsWith(`${me.id}-`)) await env.AVATARS.delete(`avatars/${oldKey}`).catch(() => {});
    return json(request, { avatarUrl });
  }

  if (path === '/auth/logout' && method === 'POST') {
    const auth = request.headers.get('Authorization') || '';
    const token = auth.replace(/^Bearer\s+/, '');
    if (token) await env.DB.prepare('DELETE FROM cyanide_sessions WHERE token_hash = ?').bind(await sha256(token)).run();
    return json(request, { ok: true });
  }

  // --- now playing ---
  if (path === '/me/now-playing') {
    if (!me) return err(request, 401, 'Not signed in');
    if (method === 'DELETE') {
      await env.DB.prepare('DELETE FROM cyanide_now_playing WHERE user_id = ?').bind(me.id).run();
      return json(request, { ok: true });
    }
    if (method === 'PUT') {
      const b = (await readJson(request)) || {};
      const videoId = typeof b.videoId === 'string' && /^[A-Za-z0-9_-]{11}$/.test(b.videoId) ? b.videoId : null;
      if (!videoId) return err(request, 400, 'Missing videoId');
      await env.DB.prepare(
        `INSERT INTO cyanide_now_playing (user_id, video_id, title, artist, album, artwork_url, duration_sec, position_sec, is_playing, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET video_id = excluded.video_id, title = excluded.title, artist = excluded.artist,
           album = excluded.album, artwork_url = excluded.artwork_url, duration_sec = excluded.duration_sec,
           position_sec = excluded.position_sec, is_playing = excluded.is_playing, updated_at = excluded.updated_at`,
      )
        .bind(
          me.id,
          videoId,
          clampText(b.title, 200) || 'Unknown',
          clampText(b.artist, 200) || '',
          clampText(b.album, 200) || '',
          typeof b.artworkUrl === 'string' && b.artworkUrl.startsWith('https://') ? b.artworkUrl.slice(0, 500) : null,
          Number(b.durationSec) || 0,
          Math.max(0, Number(b.positionSec) || 0),
          b.isPlaying ? 1 : 0,
          Date.now(),
        )
        .run();
      return json(request, { ok: true });
    }
  }

  // --- friend activity ---
  if (path === '/feed' && method === 'GET') {
    if (!me) return err(request, 401, 'Not signed in');
    const { results } = await env.DB.prepare(
      `SELECT u.*, np.video_id, np.title, np.artist, np.album, np.artwork_url, np.duration_sec, np.position_sec, np.is_playing, np.updated_at AS np_updated
       FROM cyanide_follows f JOIN cyanide_users u ON u.id = f.followee_id
       LEFT JOIN cyanide_now_playing np ON np.user_id = u.id
       WHERE f.follower_id = ? ORDER BY np.updated_at DESC LIMIT 100`,
    )
      .bind(me.id)
      .all();
    return json(request, {
      friends: results.map((r) => ({
        ...publicUser(r),
        allowListenAlong: Boolean(r.allow_listen_along),
        nowPlaying: r.show_listening
          ? nowPlayingOut(r.video_id ? { ...r, updated_at: r.np_updated } : null)
          : null,
        lastSeen: r.show_listening ? r.np_updated || null : null,
      })),
    });
  }

  // --- artist follows ---
  if (path === '/me/artists' && method === 'GET') {
    if (!me) return err(request, 401, 'Not signed in');
    const { results } = await env.DB.prepare('SELECT * FROM cyanide_artist_follows WHERE user_id = ? ORDER BY created_at DESC').bind(me.id).all();
    return json(request, { artists: results.map((a) => ({ id: a.artist_id, name: a.artist_name, artworkUrl: a.artwork_url })) });
  }
  const artistMatch = path.match(/^\/me\/artists\/([A-Za-z0-9_-]{2,80})$/);
  if (artistMatch) {
    if (!me) return err(request, 401, 'Not signed in');
    if (method === 'PUT') {
      const b = (await readJson(request)) || {};
      await env.DB.prepare(
        `INSERT INTO cyanide_artist_follows (user_id, artist_id, artist_name, artwork_url, created_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_id, artist_id) DO UPDATE SET artist_name = excluded.artist_name, artwork_url = excluded.artwork_url`,
      )
        .bind(
          me.id,
          artistMatch[1],
          clampText(b.name, 120) || 'Artist',
          typeof b.artworkUrl === 'string' && b.artworkUrl.startsWith('https://') ? b.artworkUrl.slice(0, 500) : null,
          Date.now(),
        )
        .run();
      return json(request, { ok: true });
    }
    if (method === 'DELETE') {
      await env.DB.prepare('DELETE FROM cyanide_artist_follows WHERE user_id = ? AND artist_id = ?').bind(me.id, artistMatch[1]).run();
      return json(request, { ok: true });
    }
  }

  // --- user search ---
  if (path === '/search' && method === 'GET') {
    const q = (url.searchParams.get('q') || '').trim().toLowerCase().slice(0, 40);
    if (q.length < 2) return json(request, { users: [] });
    const like = `%${q.replace(/[%_]/g, '')}%`;
    const { results } = await env.DB.prepare(
      'SELECT * FROM cyanide_users WHERE username LIKE ? OR LOWER(display_name) LIKE ? ORDER BY (username = ?) DESC, username LIMIT 20',
    )
      .bind(like, like, q)
      .all();
    return json(request, { users: results.map(publicUser) });
  }

  // --- public profiles ---
  const userMatch = path.match(/^\/users\/([a-z0-9_.]{3,20})(\/(follow|followers|following|now-playing))?$/);
  if (userMatch) {
    const target = await userByUsername(env, userMatch[1]);
    if (!target) return err(request, 404, 'User not found');
    const sub = userMatch[3];

    if (!sub && method === 'GET') {
      const batch = await env.DB.batch([
        env.DB.prepare('SELECT COUNT(*) AS n FROM cyanide_follows WHERE followee_id = ?').bind(target.id),
        env.DB.prepare('SELECT COUNT(*) AS n FROM cyanide_follows WHERE follower_id = ?').bind(target.id),
        env.DB.prepare('SELECT * FROM cyanide_now_playing WHERE user_id = ?').bind(target.id),
        env.DB.prepare('SELECT * FROM cyanide_artist_follows WHERE user_id = ? ORDER BY created_at DESC LIMIT 30').bind(target.id),
        env.DB.prepare('SELECT 1 AS f FROM cyanide_follows WHERE follower_id = ? AND followee_id = ?').bind(me?.id || '', target.id),
        env.DB.prepare('SELECT 1 AS f FROM cyanide_follows WHERE follower_id = ? AND followee_id = ?').bind(target.id, me?.id || ''),
      ]);
      return json(request, {
        ...publicUser(target),
        followers: batch[0].results[0].n,
        following: batch[1].results[0].n,
        nowPlaying: target.show_listening ? nowPlayingOut(batch[2].results[0]) : null,
        allowListenAlong: Boolean(target.allow_listen_along),
        artists: batch[3].results.map((a) => ({ id: a.artist_id, name: a.artist_name, artworkUrl: a.artwork_url })),
        isFollowing: Boolean(batch[4].results[0]),
        followsYou: Boolean(batch[5].results[0]),
        isMe: me?.id === target.id,
      });
    }

    if (sub === 'now-playing' && method === 'GET') {
      if (!target.show_listening) return json(request, { nowPlaying: null, allowListenAlong: false });
      const row = await env.DB.prepare('SELECT * FROM cyanide_now_playing WHERE user_id = ?').bind(target.id).first();
      return json(request, { nowPlaying: nowPlayingOut(row), allowListenAlong: Boolean(target.allow_listen_along) });
    }

    if (sub === 'follow') {
      if (!me) return err(request, 401, 'Sign in to follow people');
      if (me.id === target.id) return err(request, 400, 'You can’t follow yourself');
      if (method === 'POST') {
        await env.DB.prepare('INSERT OR IGNORE INTO cyanide_follows (follower_id, followee_id, created_at) VALUES (?, ?, ?)')
          .bind(me.id, target.id, Date.now())
          .run();
        return json(request, { ok: true, isFollowing: true });
      }
      if (method === 'DELETE') {
        await env.DB.prepare('DELETE FROM cyanide_follows WHERE follower_id = ? AND followee_id = ?').bind(me.id, target.id).run();
        return json(request, { ok: true, isFollowing: false });
      }
    }

    if ((sub === 'followers' || sub === 'following') && method === 'GET') {
      const sql =
        sub === 'followers'
          ? 'SELECT u.* FROM cyanide_follows f JOIN cyanide_users u ON u.id = f.follower_id WHERE f.followee_id = ? ORDER BY f.created_at DESC LIMIT 200'
          : 'SELECT u.* FROM cyanide_follows f JOIN cyanide_users u ON u.id = f.followee_id WHERE f.follower_id = ? ORDER BY f.created_at DESC LIMIT 200';
      const { results } = await env.DB.prepare(sql).bind(target.id).all();
      return json(request, { users: results.map(publicUser) });
    }
  }

  if (path === '/sync') {
    if (!me) return err(request, 401, 'Sign in with Discord to sync your library');
    if (method === 'GET') {
      const row = await env.DB.prepare('SELECT state_json, updated_at FROM cyanide_user_state WHERE user_id = ?')
        .bind(me.id)
        .first();
      if (!row) return json(request, { state: null, updatedAt: 0 });
      try {
        return json(request, { state: JSON.parse(row.state_json), updatedAt: row.updated_at });
      } catch {
        return json(request, { state: null, updatedAt: 0 });
      }
    }
    if (method === 'PUT') {
      const rawText = await request.text().catch(() => '');
      if (!rawText || rawText.length > 1_500_000) {
        return err(request, 413, 'Sync payload too large');
      }
      let parsed;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        return err(request, 400, 'Invalid JSON');
      }
      if (!parsed || typeof parsed !== 'object') return err(request, 400, 'Invalid sync state');
      const now = Date.now();
      await env.DB.prepare(
        `INSERT INTO cyanide_user_state (user_id, state_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at`,
      )
        .bind(me.id, JSON.stringify(parsed), now)
        .run();
      return json(request, { ok: true, updatedAt: now });
    }
  }

  return err(request, 404, 'Not found');
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(request) });
    if (!url.pathname.startsWith(API)) return new Response('Not found', { status: 404 });
    try {
      await ensureSchema(env);
      return await route(request, env, url);
    } catch (e) {
      log('error', 'unhandled', { path: url.pathname, message: e instanceof Error ? e.message : String(e) });
      return err(request, 500, 'Something went wrong');
    }
  },
};
