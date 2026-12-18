import type { HistoryEntry, Playlist, Track } from '../types/music';

export interface SyncedLinkedAccountRecord {
  accessToken: string;
  refreshToken?: string;
  tokenExpiresAt?: number;
  displayName?: string;
  avatarUrl?: string;
  email?: string;
  updatedAt?: number;
}

/**
 * Strips heavy lyrics/local-only fields from a Track before uploading to cloud sync
 * so large multi-playlist libraries stay fast and compact.
 */
export function compactTrackForCloud(t: Track): Track {
  return {
    id: t.id,
    title: t.title,
    artist: t.artist,
    album: t.album,
    year: t.year,
    durationSec: t.durationSec,
    bpm: t.bpm,
    musicalKey: t.musicalKey,
    genre: t.genre,
    moods: Array.isArray(t.moods) ? t.moods : [],
    source: t.source,
    codecLabel: t.codecLabel,
    sampleRateHz: t.sampleRateHz,
    bitDepth: t.bitDepth,
    bitrateKbps: t.bitrateKbps,
    accentColor: t.accentColor,
    secondaryColor: t.secondaryColor,
    artworkStyle: t.artworkStyle,
    ...(t.artworkUrl ? { artworkUrl: t.artworkUrl } : {}),
    ...(t.youtubeVideoId ? { youtubeVideoId: t.youtubeVideoId } : {}),
    ...(typeof t.isLossless === 'boolean' ? { isLossless: t.isLossless } : {}),
    ...(typeof t.isrc === 'string' ? { isrc: t.isrc } : {}),
  };
}

/**
 * Merges incoming cloud playlists with existing local playlists without discarding
 * updates to existing playlists or duplicating externalId-matched playlists.
 */
export function mergeCloudPlaylists(existing: Playlist[], incoming: Playlist[]): Playlist[] {
  const result: Playlist[] = existing.map((p) => ({ ...p, trackIds: [...p.trackIds], tags: [...(p.tags || [])] }));
  const idToIdx = new Map<string, number>();
  const extToIdx = new Map<string, number>();

  result.forEach((p, i) => {
    idToIdx.set(p.id, i);
    if (p.externalId) extToIdx.set(p.externalId, i);
  });

  for (const pl of incoming) {
    if (!pl?.id) continue;
    const matchIdx = idToIdx.get(pl.id) ?? (pl.externalId ? extToIdx.get(pl.externalId) : undefined);
    if (matchIdx === undefined) {
      const copy: Playlist = {
        ...pl,
        trackIds: Array.isArray(pl.trackIds) ? Array.from(new Set(pl.trackIds)) : [],
        tags: Array.isArray(pl.tags) ? [...pl.tags] : [],
      };
      const idx = result.length;
      result.push(copy);
      idToIdx.set(copy.id, idx);
      if (copy.externalId) extToIdx.set(copy.externalId, idx);
      continue;
    }

    const cur = result[matchIdx];
    const incomingIds = Array.isArray(pl.trackIds) ? pl.trackIds : [];
    const mergedTrackIds =
      incomingIds.length > 0
        ? Array.from(new Set([...incomingIds, ...cur.trackIds]))
        : Array.from(new Set(cur.trackIds));

    result[matchIdx] = {
      ...cur,
      name: pl.name || cur.name,
      description: pl.description ?? cur.description,
      artworkUrl: pl.artworkUrl || cur.artworkUrl,
      source: pl.source || cur.source,
      externalId: pl.externalId || cur.externalId,
      tags: pl.tags && pl.tags.length > 0 ? Array.from(new Set([...cur.tags, ...pl.tags])) : cur.tags,
      trackIds: mergedTrackIds,
    };
  }

  return result;
}

/**
 * Checks whether local state has playlists, liked songs, or listening history not
 * yet reflected in the remote cloud snapshot, so a freshly updated PC pushes immediately.
 */
export function shouldPushReconciledCloudState(
  cloudState: Record<string, unknown> | null,
  localState: { playlists: Playlist[]; likedTrackIds: string[]; history: HistoryEntry[] },
): boolean {
  const localPlaylistCount = localState.playlists.length;
  const localPlaylistTracks = localState.playlists.reduce((sum, p) => sum + p.trackIds.length, 0);
  const localLikedCount = localState.likedTrackIds.length;
  const localHistoryCount = localState.history.length;

  if (!cloudState || typeof cloudState !== 'object') {
    return localPlaylistCount > 0 || localLikedCount > 0 || localHistoryCount > 0;
  }

  const cloudPls = Array.isArray(cloudState.playlists) ? (cloudState.playlists as Playlist[]) : [];
  const cloudIds = new Set(cloudPls.map((p) => p?.id).filter(Boolean));
  const cloudLiked = new Set(
    Array.isArray(cloudState.likedTrackIds)
      ? cloudState.likedTrackIds.filter((id): id is string => typeof id === 'string')
      : [],
  );
  const cloudTrackTotal = cloudPls.reduce(
    (sum, p) => sum + (Array.isArray(p?.trackIds) ? p.trackIds.length : 0),
    0,
  );

  if (localState.playlists.some((p) => p.id && !cloudIds.has(p.id))) return true;
  if (localPlaylistCount > cloudPls.length) return true;
  if (localPlaylistTracks > cloudTrackTotal) return true;
  if (localState.likedTrackIds.some((id) => !cloudLiked.has(id))) return true;
  if (localLikedCount > cloudLiked.size) return true;
  return false;
}

export function shouldUploadLinkedAccount(
  localRec: SyncedLinkedAccountRecord | null | undefined,
  cloudRec: SyncedLinkedAccountRecord | null | undefined,
): boolean {
  if (!localRec?.accessToken) return false;
  if (!cloudRec?.accessToken) return true;
  const localExp = Number(localRec.tokenExpiresAt) || 0;
  const cloudExp = Number(cloudRec.tokenExpiresAt) || 0;
  if (localExp > cloudExp) return true;
  if (localExp === cloudExp && Boolean(localRec.refreshToken) && !cloudRec.refreshToken) return true;
  return false;
}

export function shouldRestoreLinkedAccount(
  localRec: SyncedLinkedAccountRecord | null | undefined,
  cloudRec: SyncedLinkedAccountRecord | null | undefined,
): boolean {
  if (!cloudRec?.accessToken) return false;
  if (!localRec?.accessToken) return true;
  const localExp = Number(localRec.tokenExpiresAt) || 0;
  const cloudExp = Number(cloudRec.tokenExpiresAt) || 0;
  if (cloudExp > localExp) return true;
  if (cloudExp === localExp && Boolean(cloudRec.refreshToken) && !localRec.refreshToken) return true;
  return false;
}
