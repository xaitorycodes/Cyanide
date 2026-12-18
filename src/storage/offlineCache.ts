import type { Track } from '../types/music';

const CACHE_NAME = 'cyanide-offline-audio-v1';
const IDB_NAME = 'cyanide-offline-audio-db';
const IDB_STORE = 'tracks';
const CACHE_URL_PREFIX = '/__cyanide_offline__/track/';
const MIN_VALID_AUDIO_BYTES = 10_240;

function cacheKeyUrl(trackId: string): string {
  const origin = typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null'
    ? window.location.origin
    : 'https://cyanide.local';
  return `${origin}${CACHE_URL_PREFIX}${encodeURIComponent(trackId)}`;
}

function parseTrackIdFromCacheUrl(url: string): string | null {
  const idx = url.indexOf(CACHE_URL_PREFIX);
  if (idx < 0) return null;
  const encoded = url.slice(idx + CACHE_URL_PREFIX.length).split('?')[0];
  try {
    return decodeURIComponent(encoded);
  } catch {
    return encoded || null;
  }
}

function hasCacheStorage(): boolean {
  return typeof window !== 'undefined' && 'caches' in window && Boolean(window.caches);
}

function openIdb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export function isOfflineCacheSupported(): boolean {
  return hasCacheStorage() || typeof indexedDB !== 'undefined';
}

export async function cacheTrackAudio(
  track: Track,
  audioUrl: string,
): Promise<{ ok: boolean; bytes?: number; error?: string }> {
  if (!isOfflineCacheSupported()) {
    return { ok: false, error: 'Offline storage is unavailable in this environment.' };
  }
  if (!audioUrl) {
    return { ok: false, error: 'No streamable audio URL is available for this track.' };
  }

  let res: Response;
  try {
    res = await fetch(audioUrl);
  } catch {
    return { ok: false, error: 'Network error while downloading audio.' };
  }

  if (!res.ok) {
    return { ok: false, error: `Audio stream unavailable (${res.status}).` };
  }

  let blob: Blob;
  try {
    blob = await res.blob();
  } catch {
    return { ok: false, error: 'Failed to read audio stream.' };
  }

  if (blob.size < MIN_VALID_AUDIO_BYTES) {
    return { ok: false, error: 'Audio stream was incomplete or empty.' };
  }

  const contentType = res.headers.get('content-type') || blob.type || 'audio/mp4';

  if (hasCacheStorage()) {
    try {
      const cache = await window.caches.open(CACHE_NAME);
      const cachedRes = new Response(blob, {
        status: 200,
        headers: {
          'Content-Type': contentType,
          'X-Cyanide-Track-Id': track.id,
        },
      });
      await cache.put(cacheKeyUrl(track.id), cachedRes);
      return { ok: true, bytes: blob.size };
    } catch {
      // Fall through to IndexedDB
    }
  }

  const db = await openIdb();
  if (!db) {
    return { ok: false, error: 'Browser storage quota or access denied.' };
  }

  const saved = await new Promise<boolean>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put({ blob, contentType, cachedAt: Date.now() }, track.id);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
  db.close();

  return saved
    ? { ok: true, bytes: blob.size }
    : { ok: false, error: 'Failed to store audio offline.' };
}

export async function getCachedTrackBlobUrl(trackId: string): Promise<string | null> {
  if (hasCacheStorage()) {
    try {
      const cache = await window.caches.open(CACHE_NAME);
      const match = await cache.match(cacheKeyUrl(trackId));
      if (match) {
        const blob = await match.blob();
        if (blob.size >= MIN_VALID_AUDIO_BYTES) {
          return URL.createObjectURL(blob);
        }
      }
    } catch {
      // Fall through to IndexedDB
    }
  }

  const db = await openIdb();
  if (!db) return null;

  const entry = await new Promise<{ blob?: Blob } | null>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(trackId);
      req.onsuccess = () => resolve((req.result as { blob?: Blob }) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  db.close();

  if (entry?.blob && entry.blob.size >= MIN_VALID_AUDIO_BYTES) {
    return URL.createObjectURL(entry.blob);
  }
  return null;
}

export async function removeCachedTrackAudio(trackId: string): Promise<void> {
  if (hasCacheStorage()) {
    try {
      const cache = await window.caches.open(CACHE_NAME);
      await cache.delete(cacheKeyUrl(trackId));
    } catch {
      // ignore
    }
  }

  const db = await openIdb();
  if (db) {
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).delete(trackId);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
    db.close();
  }
}

export async function hasCachedTrackAudio(trackId: string): Promise<boolean> {
  if (hasCacheStorage()) {
    try {
      const cache = await window.caches.open(CACHE_NAME);
      const match = await cache.match(cacheKeyUrl(trackId));
      if (match) return true;
    } catch {
      // Fall through
    }
  }

  const db = await openIdb();
  if (!db) return false;
  const found = await new Promise<boolean>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).getKey(trackId);
      req.onsuccess = () => resolve(req.result !== undefined);
      req.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
  db.close();
  return found;
}

export async function listCachedTrackIds(): Promise<string[]> {
  const ids = new Set<string>();
  if (hasCacheStorage()) {
    try {
      const cache = await window.caches.open(CACHE_NAME);
      const keys = await cache.keys();
      for (const req of keys) {
        const id = parseTrackIdFromCacheUrl(req.url);
        if (id) ids.add(id);
      }
    } catch {
      // ignore
    }
  }

  const db = await openIdb();
  if (db) {
    const dbKeys = await new Promise<string[]>((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).getAllKeys();
        req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result.map(String) : []);
        req.onerror = () => resolve([]);
      } catch {
        resolve([]);
      }
    });
    db.close();
    for (const k of dbKeys) ids.add(k);
  }

  return Array.from(ids);
}
