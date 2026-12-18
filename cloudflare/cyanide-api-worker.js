/**
 * Cyanide Public Cloud Backend — Cloudflare Worker for f00lish.xyz
 *
 * Keeps ALL private secrets safely inside Cloudflare Worker Secrets so your
 * public GitHub repo and Windows .exe never contain any private API keys.
 *
 * Cloudflare Worker Routes to add on f00lish.xyz:
 *   1. f00lish.xyz/auth/*
 *   2. f00lish.xyz/api/cyanide/*
 *
 * Cloudflare Worker Secrets / Variables to set (Settings -> Variables and Secrets):
 *   - GEMINI_API_KEY         (Secret)  -> Gemini AI similar-track matching & lyrics translation
 *   - SPOTIFY_CLIENT_ID      (Text)    -> Spotify app Client ID (for Liked Songs & Playlists sync)
 *   - SPOTIFY_CLIENT_SECRET  (Secret)  -> Spotify app Client Secret
 *   - GOOGLE_CLIENT_ID       (Text)    -> Google OAuth Client ID (for YouTube playlists sync)
 *   - GOOGLE_CLIENT_SECRET   (Secret)  -> Google OAuth Client Secret
 *   - DISCORD_CLIENT_ID      (Text)    -> Public Discord Application ID (for automatic Discord status)
 */

const ALLOWED_CALLBACK_PATHS = new Set(['/auth/spotify/callback', '/auth/google/callback', '/auth/lastfm/callback']);

function md5Hex(input) {
  const bytes = new TextEncoder().encode(String(input || ''));
  const lenBits = bytes.length * 8;
  const padLen = ((bytes.length + 8) >>> 6) * 64 + 64;
  const buf = new Uint8Array(padLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(padLen - 8, lenBits >>> 0, true);
  view.setUint32(padLen - 4, Math.floor(lenBits / 0x100000000) >>> 0, true);

  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  const K = new Uint32Array([
    0xd76aa478,0xe8c7b756,0x242070db,0xc1bdceee,0xf57c0faf,0x4787c62a,0xa8304613,0xfd469501,
    0x698098d8,0x8b44f7af,0xffff5bb1,0x895cd7be,0x6b901122,0xfd987193,0xa679438e,0x49b40821,
    0xf61e2562,0xc040b340,0x265e5a51,0xe9b6c7aa,0xd62f105d,0x02441453,0xd8a1e681,0xe7d3fbc8,
    0x21e1cde6,0xc33707d6,0xf4d50d87,0x455a14ed,0xa9e3e905,0xfcefa3f8,0x676f02d9,0x8d2a4c8a,
    0xfffa3942,0x8771f681,0x6d9d6122,0xfde5380c,0xa4beea44,0x4bdecfa9,0xf6bb4b60,0xbebfbc70,
    0x289b7ec6,0xeaa127fa,0xd4ef3085,0x04881d05,0xd9d4d039,0xe6db99e5,0x1fa27cf8,0xc4ac5665,
    0xf4292244,0x432aff97,0xab9423a7,0xfc93a039,0x655b59c3,0x8f0ccc92,0xffeff47d,0x85845dd1,
    0x6fa87e4f,0xfe2ce6e0,0xa3014314,0x4e0811a1,0xf7537e82,0xbd3af235,0x2ad7d2bb,0xeb86d391,
  ]);
  const S = [
    7,12,17,22,7,12,17,22,7,12,17,22,7,12,17,22,
    5,9,14,20,5,9,14,20,5,9,14,20,5,9,14,20,
    4,11,16,23,4,11,16,23,4,11,16,23,4,11,16,23,
    6,10,15,21,6,10,15,21,6,10,15,21,6,10,15,21,
  ];
  const rotl = (x, c) => ((x << c) | (x >>> (32 - c))) >>> 0;
  for (let off = 0; off < padLen; off += 64) {
    const M = new Uint32Array(16);
    for (let j = 0; j < 16; j++) M[j] = view.getUint32(off + j * 4, true);
    let A = a0, B = b0, C = c0, D = d0;
    for (let i = 0; i < 64; i++) {
      let F, g;
      if (i < 16) { F = (B & C) | (~B & D); g = i; }
      else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
      else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
      else { F = C ^ (B | ~D); g = (7 * i) % 16; }
      const dTemp = D;
      D = C;
      C = B;
      B = (B + rotl((A + F + K[i] + M[g]) >>> 0, S[i])) >>> 0;
      A = dTemp;
    }
    a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
  }
  const toHexLE = (n) => {
    let s = '';
    for (let i = 0; i < 4; i++) s += ((n >>> (i * 8)) & 0xff).toString(16).padStart(2, '0');
    return s;
  };
  return toHexLE(a0) + toHexLE(b0) + toHexLE(c0) + toHexLE(d0);
}

function signLastFmParams(params, sharedSecret) {
  const keys = Object.keys(params).sort();
  let sigBase = '';
  for (const k of keys) sigBase += k + params[k];
  return md5Hex(sigBase + sharedSecret);
}

// Per-isolate sliding window rate limiter for AI endpoints (20 requests / 60s per IP)
const aiRateBuckets = new Map();
const AI_RATE_LIMIT = 20;
const AI_RATE_WINDOW_MS = 60_000;

function checkAiRateLimit(ip) {
  const now = Date.now();
  const key = ip || 'unknown';
  const prev = (aiRateBuckets.get(key) || []).filter((ts) => now - ts < AI_RATE_WINDOW_MS);
  if (prev.length >= AI_RATE_LIMIT) {
    aiRateBuckets.set(key, prev);
    return false;
  }
  prev.push(now);
  aiRateBuckets.set(key, prev);
  if (aiRateBuckets.size > 2000) {
    const oldest = aiRateBuckets.keys().next().value;
    if (oldest) aiRateBuckets.delete(oldest);
  }
  return true;
}

function decodeBase64Url(input) {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((input.length + 3) % 4);
  return atob(padded);
}

function isAllowedCyanideCallback(rawUrl, expectedPath) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'cyanide:') {
      const host = parsed.hostname.toLowerCase();
      if (host === 'oauth' && expectedPath === '/auth/google/callback' && parsed.pathname === '/google') return true;
      if (host === 'oauth' && expectedPath === '/auth/spotify/callback' && parsed.pathname === '/spotify') return true;
      if (host === 'oauth' && expectedPath === '/auth/lastfm/callback' && parsed.pathname === '/lastfm') return true;
      return false;
    }
    if (parsed.pathname !== expectedPath) return false;
    const host = parsed.hostname.toLowerCase();
    if (parsed.protocol === 'http:') {
      return host === '127.0.0.1' || host === 'localhost';
    }
    if (parsed.protocol === 'https:') {
      return host.endsWith('.run.app') || host === 'f00lish.xyz' || host.endsWith('.f00lish.xyz');
    }
    return false;
  } catch {
    return false;
  }
}

function isAllowedCorsOrigin(origin) {
  if (!origin) return false;
  try {
    const u = new URL(origin);
    const host = u.hostname.toLowerCase();
    if (u.protocol === 'http:') return host === '127.0.0.1' || host === 'localhost';
    if (u.protocol === 'https:') {
      return host.endsWith('.run.app') || host === 'f00lish.xyz' || host.endsWith('.f00lish.xyz');
    }
    return false;
  } catch {
    return false;
  }
}

function jsonResponse(data, status = 200, requestOrigin = null) {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  };
  if (requestOrigin && isAllowedCorsOrigin(requestOrigin)) {
    headers['Access-Control-Allow-Origin'] = requestOrigin;
    headers['Vary'] = 'Origin';
  }
  return new Response(JSON.stringify(data), { status, headers });
}

function sanitizeShort(val, maxLen) {
  return typeof val === 'string' ? val.trim().slice(0, maxLen) : '';
}

async function callGeminiJson(apiKey, systemInstruction, prompt, schema) {
  // 1. Try modern Gemini Interactions API with gemini-4-hydrogen
  try {
    const interRes = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        model: 'gemini-4-hydrogen',
        input: prompt,
        system_instruction: systemInstruction,
        store: false,
        generation_config: { thinking_level: 'low' },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema,
        },
      }),
    });
    if (interRes.ok) {
      const data = await interRes.json();
      const text =
        data?.output_text ||
        data?.outputs?.find?.((o) => typeof o?.text === 'string')?.text ||
        '';
      if (text.trim()) return JSON.parse(text.trim());
    }
  } catch {
    // Fall through to standard public Gemini REST API
  }

  // 2. Fallback: standard v1beta generateContent (gemini-2.5-flash)
  const gcRes = await fetch(
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemInstruction }] },
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          responseSchema: schema,
        },
      }),
    },
  );
  if (!gcRes.ok) {
    const errText = await gcRes.text().catch(() => '');
    throw new Error(`Gemini upstream ${gcRes.status}: ${errText.slice(0, 160)}`);
  }
  const gcData = await gcRes.json();
  const outText = gcData?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  if (!outText.trim()) throw new Error('Gemini returned an empty response');
  return JSON.parse(outText.trim());
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin');

    // CORS preflight for allowlisted Cyanide origins
    if (request.method === 'OPTIONS') {
      const headers = {
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '86400',
      };
      if (origin && isAllowedCorsOrigin(origin)) {
        headers['Access-Control-Allow-Origin'] = origin;
        headers['Vary'] = 'Origin';
      }
      return new Response(null, { status: 204, headers });
    }

    // 1. OAuth Redirect Relay (/auth/spotify/callback & /auth/google/callback)
    if (request.method === 'GET' && ALLOWED_CALLBACK_PATHS.has(url.pathname)) {
      const code = url.searchParams.get('code');
      const token = url.searchParams.get('token');
      const state = url.searchParams.get('state') || '';
      const error = url.searchParams.get('error');

      const dotIndex = state.indexOf('.');
      let targetCallback = `http://127.0.0.1:38420${url.pathname}`;

      if (dotIndex > 0) {
        try {
          const candidate = decodeBase64Url(state.slice(dotIndex + 1));
          if (isAllowedCyanideCallback(candidate, url.pathname)) {
            targetCallback = candidate;
          }
        } catch {
          // Use default desktop loopback callback
        }
      }

      const forwardUrl = new URL(targetCallback);
      if (code) forwardUrl.searchParams.set('code', code);
      if (token) forwardUrl.searchParams.set('token', token);
      if (state) forwardUrl.searchParams.set('state', state);
      if (error) forwardUrl.searchParams.set('error', error);
      return Response.redirect(forwardUrl.toString(), 302);
    }

    // 2. Public non-secret runtime config (lets public .exe know public client IDs & Discord App ID)
    if (request.method === 'GET' && url.pathname === '/api/cyanide/config') {
      const spotifyClientId = (env.SPOTIFY_CLIENT_ID || '').trim();
      const googleClientId = (env.GOOGLE_CLIENT_ID || '').trim();
      const discordClientId = (env.DISCORD_CLIENT_ID || '').trim();
      return jsonResponse(
        {
          geminiConfigured: Boolean((env.GEMINI_API_KEY || '').trim()),
          spotifyConfigured: Boolean(spotifyClientId && (env.SPOTIFY_CLIENT_SECRET || '').trim()),
          googleConfigured: Boolean(googleClientId && (env.GOOGLE_CLIENT_SECRET || '').trim()),
          spotifyClientId: spotifyClientId || undefined,
          googleClientId: googleClientId || undefined,
          discordClientId: /^\d{15,22}$/.test(discordClientId) ? discordClientId : undefined,
          auddConfigured: Boolean((env.AUDD_API_KEY || '').trim()),
          lastfmConfigured: Boolean((env.LASTFM_API_KEY || '').trim() && (env.LASTFM_SHARED_SECRET || '').trim()),
          lastfmApiKey: (env.LASTFM_API_KEY || '').trim() || undefined,
        },
        200,
        origin,
      );
    }

    // 3. Spotify OAuth Code Exchange (keeps SPOTIFY_CLIENT_SECRET inside Cloudflare)
    if (request.method === 'POST' && url.pathname === '/api/cyanide/oauth/spotify/exchange') {
      const clientId = (env.SPOTIFY_CLIENT_ID || '').trim();
      const clientSecret = (env.SPOTIFY_CLIENT_SECRET || '').trim();
      if (!clientId || !clientSecret) {
        return jsonResponse({ error: 'Spotify credentials not configured on Worker' }, 503, origin);
      }
      let body = {};
      try {
        body = await request.json();
      } catch {
        return jsonResponse({ error: 'Invalid JSON body' }, 400, origin);
      }
      const code = sanitizeShort(body.code, 1024);
      const redirectUri = sanitizeShort(body.redirectUri, 256) || 'https://f00lish.xyz/auth/spotify/callback';
      if (!code || redirectUri !== 'https://f00lish.xyz/auth/spotify/callback') {
        return jsonResponse({ error: 'Invalid authorization code or redirectUri' }, 400, origin);
      }

      const basic = btoa(`${clientId}:${clientSecret}`);
      const tokenResp = await fetch('https://accounts.spotify.com/api/token', {
        method: 'POST',
        headers: {
          Authorization: `Basic ${basic}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
        }),
      });
      const tokenData = await tokenResp.json().catch(() => ({}));
      if (!tokenResp.ok || !tokenData.access_token) {
        return jsonResponse(
          { error: tokenData.error_description || tokenData.error || 'Spotify token exchange failed' },
          400,
          origin,
        );
      }
      return jsonResponse(
        {
          access_token: tokenData.access_token,
          refresh_token: tokenData.refresh_token,
          expires_in: tokenData.expires_in,
        },
        200,
        origin,
      );
    }

    // 4. Google OAuth Code Exchange (keeps GOOGLE_CLIENT_SECRET inside Cloudflare)
    if (request.method === 'POST' && url.pathname === '/api/cyanide/oauth/google/exchange') {
      const clientId = (env.GOOGLE_CLIENT_ID || '').trim();
      const clientSecret = (env.GOOGLE_CLIENT_SECRET || '').trim();
      if (!clientId || !clientSecret) {
        return jsonResponse({ error: 'Google credentials not configured on Worker' }, 503, origin);
      }
      let body = {};
      try {
        body = await request.json();
      } catch {
        return jsonResponse({ error: 'Invalid JSON body' }, 400, origin);
      }
      const code = sanitizeShort(body.code, 1024);
      const redirectUri = sanitizeShort(body.redirectUri, 256) || 'https://f00lish.xyz/auth/google/callback';
      if (!code || redirectUri !== 'https://f00lish.xyz/auth/google/callback') {
        return jsonResponse({ error: 'Invalid authorization code or redirectUri' }, 400, origin);
      }

      const tokenResp = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: clientId,
          client_secret: clientSecret,
          code,
          redirect_uri: redirectUri,
        }),
      });
      const tokenData = await tokenResp.json().catch(() => ({}));
      if (!tokenResp.ok || !tokenData.access_token) {
        return jsonResponse(
          { error: tokenData.error_description || tokenData.error || 'Google token exchange failed' },
          400,
          origin,
        );
      }
      return jsonResponse(
        {
          access_token: tokenData.access_token,
          refresh_token: tokenData.refresh_token,
          expires_in: tokenData.expires_in,
        },
        200,
        origin,
      );
    }

    // 5. Gemini AI Similar Tracks (rate-limited, keeps GEMINI_API_KEY inside Cloudflare)
    if (request.method === 'POST' && url.pathname === '/api/cyanide/ai/similar-tracks') {
      const apiKey = (env.GEMINI_API_KEY || '').trim();
      if (!apiKey) {
        return jsonResponse({ error: 'GEMINI_API_KEY not configured on Worker' }, 503, origin);
      }
      const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
      if (!checkAiRateLimit(ip)) {
        return jsonResponse({ error: 'Rate limit exceeded. Try again in a minute.' }, 429, origin);
      }
      let body = {};
      try {
        body = await request.json();
      } catch {
        return jsonResponse({ error: 'Invalid JSON body' }, 400, origin);
      }
      const title = sanitizeShort(body.title, 120);
      const artist = sanitizeShort(body.artist, 120);
      const album = sanitizeShort(body.album, 120);
      const genre = sanitizeShort(body.genre, 60);
      const vibe = sanitizeShort(body.vibe, 60) || 'Sonic & mood twin';
      const exclude = Array.isArray(body.excludeTitles)
        ? body.excludeTitles
            .filter((x) => typeof x === 'string')
            .map((s) => s.trim().slice(0, 80))
            .slice(0, 12)
        : [];
      if (!title) return jsonResponse({ error: 'Missing track title' }, 400, origin);

      const prompt = [
        `Currently playing track: "${title}" by ${artist || 'Unknown Artist'}${album ? ` (Album: ${album})` : ''}${genre ? ` [Genre: ${genre}]` : ''}.`,
        `Discovery direction: ${vibe}.`,
        exclude.length > 0 ? `Do NOT suggest any of these already-seen titles: ${exclude.join(', ')}.` : '',
        `Recommend 8 real, widely available songs from diverse artists (at most 1 from the same artist) that match the tempo, production texture, harmonic mood, and emotional energy of this track.`,
        `For each recommendation, provide a concise, specific 1-sentence reason (max 14 words) explaining the sonic connection.`,
      ]
        .filter(Boolean)
        .join('\n');

      const schema = {
        type: 'object',
        properties: {
          vibeSummary: { type: 'string' },
          recommendations: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string' },
                artist: { type: 'string' },
                reason: { type: 'string' },
              },
              required: ['title', 'artist', 'reason'],
            },
          },
        },
        required: ['vibeSummary', 'recommendations'],
      };

      try {
        const parsed = await callGeminiJson(
          apiKey,
          'You are Cyanide AI Music Curator, an expert musicologist and DJ. Always recommend real, accurate existing songs that stream on YouTube Music. Output strict JSON matching the schema.',
          prompt,
          schema,
        );
        return jsonResponse(parsed, 200, origin);
      } catch (err) {
        return jsonResponse({ error: err instanceof Error ? err.message : 'Gemini call failed' }, 502, origin);
      }
    }

    // 6. Gemini AI Lyrics Translation (rate-limited, keeps GEMINI_API_KEY inside Cloudflare)
    if (request.method === 'POST' && url.pathname === '/api/cyanide/ai/translate-lyrics') {
      const apiKey = (env.GEMINI_API_KEY || '').trim();
      if (!apiKey) {
        return jsonResponse({ error: 'GEMINI_API_KEY not configured on Worker' }, 503, origin);
      }
      const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
      if (!checkAiRateLimit(ip)) {
        return jsonResponse({ error: 'Rate limit exceeded. Try again in a minute.' }, 429, origin);
      }
      let body = {};
      try {
        body = await request.json();
      } catch {
        return jsonResponse({ error: 'Invalid JSON body' }, 400, origin);
      }
      const cleanLines = Array.isArray(body.lines)
        ? body.lines
            .map((l) => (typeof l === 'string' ? l.trim().slice(0, 220) : ''))
            .filter(Boolean)
            .slice(0, 80)
        : [];
      if (cleanLines.length === 0) return jsonResponse({ error: 'Provide lyric lines to translate' }, 400, origin);
      const targetLanguage = sanitizeShort(body.targetLanguage, 40) || 'English';
      const trackTitle = sanitizeShort(body.trackTitle, 120) || 'Unknown Track';
      const artist = sanitizeShort(body.artist, 120) || 'Unknown Artist';

      const prompt = [
        `Song: "${trackTitle}" by ${artist}`,
        `Target translation language: ${targetLanguage}`,
        `Translate each lyric line naturally while preserving poetic rhythm and provide a phonetic romanization if the source line uses non-Latin script (otherwise repeat a clean pronunciation or empty string).`,
        `Return exactly ${cleanLines.length} items in the exact same order:`,
        ...cleanLines.map((line, i) => `${i}: ${line}`),
      ].join('\n');

      const schema = {
        type: 'object',
        properties: {
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                index: { type: 'integer' },
                romanized: { type: 'string' },
                translation: { type: 'string' },
              },
              required: ['index', 'romanized', 'translation'],
            },
          },
        },
        required: ['items'],
      };

      try {
        const parsed = await callGeminiJson(
          apiKey,
          'You are Cyanide AI Lyrics Translator. Return concise, faithful poetic translations and romanizations in strict JSON matching the schema.',
          prompt,
          schema,
        );
        return jsonResponse({ targetLanguage, items: Array.isArray(parsed.items) ? parsed.items : [] }, 200, origin);
      } catch (err) {
        return jsonResponse({ error: err instanceof Error ? err.message : 'Translation failed' }, 502, origin);
      }
    }

    // 6. Acoustic song recognition via AudD (keeps AUDD_API_KEY inside Cloudflare)
    if (request.method === 'POST' && url.pathname === '/api/cyanide/recognize') {
      const ip = request.headers.get('CF-Connecting-IP') || '';
      if (!checkAiRateLimit(ip)) {
        return jsonResponse({ error: 'Rate limit exceeded. Try again in a minute.' }, 429, origin);
      }
      const apiKey = (env.AUDD_API_KEY || '').trim();
      if (!apiKey) {
        return jsonResponse({ configured: false, error: 'Song recognition is not configured yet.' }, 501, origin);
      }
      let body = {};
      try {
        body = await request.json();
      } catch {
        return jsonResponse({ error: 'Invalid JSON body' }, 400, origin);
      }
      const rawClip = typeof body.audioBase64 === 'string' ? body.audioBase64.trim() : '';
      const base64 = rawClip.includes(',') ? rawClip.split(',')[1] || '' : rawClip;
      if (!base64 || base64.length < 1000) {
        return jsonResponse({ error: 'Audio clip is too short to analyze.' }, 400, origin);
      }
      if (base64.length > 3_500_000) {
        return jsonResponse({ error: 'Audio clip exceeds 2.5 MB limit.' }, 413, origin);
      }
      try {
        const form = new URLSearchParams();
        form.set('api_token', apiKey);
        form.set('audio', base64);
        form.set('return', 'spotify,apple_music');
        const auddRes = await fetch('https://api.audd.io/', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: form.toString(),
          signal: AbortSignal.timeout(12_000),
        });
        if (!auddRes.ok) {
          return jsonResponse({ error: `Recognition provider error (${auddRes.status}).` }, 502, origin);
        }
        const data = await auddRes.json();
        if (data.status === 'error') {
          return jsonResponse({ error: data.error?.error_message || 'Recognition request rejected.' }, 502, origin);
        }
        const r = data.result;
        if (!r || !r.title) {
          return jsonResponse({ configured: true, found: false }, 200, origin);
        }
        const appleArt = r.apple_music?.artwork?.url?.replace('{w}', '544').replace('{h}', '544');
        const spotifyArt = r.spotify?.album?.images?.[0]?.url;
        return jsonResponse(
          {
            configured: true,
            found: true,
            title: r.title,
            artist: r.artist || 'Unknown Artist',
            album: r.album || undefined,
            releaseDate: r.release_date || undefined,
            artworkUrl: spotifyArt || appleArt || undefined,
            songLink: r.song_link || undefined,
          },
          200,
          origin,
        );
      } catch {
        return jsonResponse({ error: 'Recognition lookup failed.' }, 502, origin);
      }
    }

    // 7. Last.fm / .fmbot OAuth & Scrobble Proxy (keeps LASTFM_API_KEY + LASTFM_SHARED_SECRET in Cloudflare)
    if (request.method === 'POST' && url.pathname.startsWith('/api/cyanide/lastfm/')) {
      const lfmKey = (env.LASTFM_API_KEY || '').trim();
      const lfmSecret = (env.LASTFM_SHARED_SECRET || '').trim();
      if (!lfmKey || !lfmSecret) {
        return jsonResponse({ error: 'Last.fm API keys are not configured yet on the server.' }, 501, origin);
      }
      let body = {};
      try { body = await request.json(); } catch { return jsonResponse({ error: 'Invalid JSON body' }, 400, origin); }

      async function callLastFm(methodName, extraParams) {
        const params = { method: methodName, api_key: lfmKey, ...extraParams };
        params.api_sig = signLastFmParams(params, lfmSecret);
        params.format = 'json';
        const res = await fetch('https://ws.audioscrobbler.com/2.0/', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams(params).toString(),
          signal: AbortSignal.timeout(10_000),
        });
        return res.json().catch(() => ({}));
      }

      if (url.pathname === '/api/cyanide/lastfm/session') {
        const token = sanitizeShort(body.token, 256);
        if (!token) return jsonResponse({ error: 'Missing Last.fm token' }, 400, origin);
        const data = await callLastFm('auth.getSession', { token });
        if (!data?.session?.key) {
          return jsonResponse({ error: data?.message || 'Last.fm authorization failed' }, 400, origin);
        }
        return jsonResponse({ sessionKey: data.session.key, username: data.session.name || 'Last.fm User' }, 200, origin);
      }

      if (url.pathname === '/api/cyanide/lastfm/now-playing') {
        const sk = sanitizeShort(body.sessionKey, 256);
        const artist = sanitizeShort(body.artist, 180);
        const track = sanitizeShort(body.track, 180);
        const album = sanitizeShort(body.album, 180);
        const durationSec = Number(body.durationSec) > 0 ? String(Math.round(Number(body.durationSec))) : '';
        if (!sk || !artist || !track) return jsonResponse({ error: 'Missing Last.fm parameters' }, 400, origin);
        const extra = { sk, artist, track };
        if (album) extra.album = album;
        if (durationSec) extra.duration = durationSec;
        const data = await callLastFm('track.updateNowPlaying', extra);
        if (data?.error) return jsonResponse({ error: data.message || 'Last.fm updateNowPlaying failed' }, 400, origin);
        return jsonResponse({ ok: true }, 200, origin);
      }

      if (url.pathname === '/api/cyanide/lastfm/scrobble') {
        const sk = sanitizeShort(body.sessionKey, 256);
        const artist = sanitizeShort(body.artist, 180);
        const track = sanitizeShort(body.track, 180);
        const album = sanitizeShort(body.album, 180);
        const durationSec = Number(body.durationSec) > 0 ? String(Math.round(Number(body.durationSec))) : '';
        const ts = String(Math.floor((Number(body.timestamp) || Date.now()) / (Number(body.timestamp) > 1e12 ? 1000 : 1)));
        if (!sk || !artist || !track) return jsonResponse({ error: 'Missing Last.fm parameters' }, 400, origin);
        const extra = { sk, artist, track, timestamp: ts };
        if (album) extra.album = album;
        if (durationSec) extra.duration = durationSec;
        const data = await callLastFm('track.scrobble', extra);
        if (data?.error) return jsonResponse({ error: data.message || 'Last.fm scrobble failed' }, 400, origin);
        return jsonResponse({ ok: true }, 200, origin);
      }
    }

    return jsonResponse({ error: 'Not found' }, 404, origin);
  },
};
