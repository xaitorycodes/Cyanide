import { useCallback, useSyncExternalStore } from 'react';

export interface FollowedArtist {
  id: string;
  name: string;
  artworkUrl?: string;
}

const STORAGE_KEY = 'cyanide_followed_artists_v1';

function read(): FollowedArtist[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed)
      ? parsed.filter((a): a is FollowedArtist => Boolean(a && typeof a.id === 'string' && typeof a.name === 'string'))
      : [];
  } catch {
    return [];
  }
}

let snapshot: FollowedArtist[] = typeof window !== 'undefined' ? read() : [];
const listeners = new Set<() => void>();

function commit(next: FollowedArtist[]) {
  snapshot = next;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore quota errors
  }
  listeners.forEach((l) => l());
}

export function getFollowedArtistsSnapshot(): FollowedArtist[] {
  return [...snapshot];
}

export function mergeFollowedArtists(incoming: unknown): void {
  if (!Array.isArray(incoming)) return;
  const seen = new Set(snapshot.map((a) => a.id));
  const merged = [...snapshot];
  let grew = false;
  for (const item of incoming) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as Partial<FollowedArtist>;
    if (typeof raw.id !== 'string' || !raw.id || typeof raw.name !== 'string' || !raw.name) continue;
    if (!seen.has(raw.id)) {
      seen.add(raw.id);
      merged.push({
        id: raw.id,
        name: raw.name,
        ...(typeof raw.artworkUrl === 'string' && raw.artworkUrl ? { artworkUrl: raw.artworkUrl } : {}),
      });
      grew = true;
    }
  }
  if (grew) {
    commit(merged);
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY) {
      snapshot = read();
      listener();
    }
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

/** Locally followed artists, shared live across every component that uses the hook. */
export function useFollowedArtists() {
  const followedArtists = useSyncExternalStore(subscribe, () => snapshot, () => snapshot);

  const follow = useCallback((artist: FollowedArtist) => {
    if (!artist.id) return;
    const rest = snapshot.filter((a) => a.id !== artist.id);
    commit([{ id: artist.id, name: artist.name, artworkUrl: artist.artworkUrl }, ...rest]);
  }, []);

  const unfollow = useCallback((id: string) => {
    commit(snapshot.filter((a) => a.id !== id));
  }, []);

  const isFollowing = useCallback((id: string | undefined | null) => Boolean(id && followedArtists.some((a) => a.id === id)), [
    followedArtists,
  ]);

  const toggleFollow = useCallback(
    (artist: FollowedArtist) => {
      if (snapshot.some((a) => a.id === artist.id)) unfollow(artist.id);
      else follow(artist);
    },
    [follow, unfollow],
  );

  return { followedArtists, follow, unfollow, isFollowing, toggleFollow };
}
