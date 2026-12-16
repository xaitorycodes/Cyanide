import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ListPlus, Loader2, Play, RefreshCw } from 'lucide-react';
import { useYuma } from '../context/YumaContext';
import type { Track } from '../types/music';
import { livePayloadToTrack, type LiveTrackPayload } from '../utils/liveTrack';
import { ArtworkTile } from './ArtworkTile';
import { formatDuration } from '../utils/format';

const VIBE_DIRECTIONS = [
  { id: 'Sonic & mood twin', label: 'Closest match' },
  { id: 'Higher energy and faster pulse', label: 'More energy' },
  { id: 'Slower late-night atmospheric chill', label: 'Late night' },
  { id: 'Underrated deep cuts and hidden gems', label: 'Deep cuts' },
] as const;

interface AiSimilarTracksPanelProps {
  compact?: boolean;
}

export const AiSimilarTracksPanel: React.FC<AiSimilarTracksPanelProps> = ({ compact = false }) => {
  const {
    currentTrack,
    registerLiveTracks,
    playTrack,
    playQueue,
    addToQueueEnd,
    showToast,
  } = useYuma();

  const [vibe, setVibe] = useState<string>(VIBE_DIRECTIONS[0].id);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [vibeSummary, setVibeSummary] = useState<string | null>(null);
  const [similarTracks, setSimilarTracks] = useState<Track[]>([]);
  const lastFetchedKeyRef = useRef<string>('');

  const fetchSimilar = useCallback(
    async (seed: Track, direction: string, forceRefresh = false) => {
      const cacheKey = `${seed.id}::${direction}`;
      if (!forceRefresh && lastFetchedKeyRef.current === cacheKey && similarTracks.length > 0) {
        return;
      }

      setLoading(true);
      setError(null);

      try {
        const res = await fetch('/api/ai/similar-tracks', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: seed.title,
            artist: seed.artist,
            album: seed.album,
            genre: seed.genre,
            vibe: direction,
            excludeTitles: forceRefresh ? similarTracks.map((t) => t.title) : [],
          }),
        });
        const data = (await res.json()) as {
          vibeSummary?: string;
          items?: LiveTrackPayload[];
          error?: string;
        };
        if (!res.ok) {
          setError(data.error || 'Recommendations are unavailable right now.');
          return;
        }
        const converted = (data.items ?? []).map(livePayloadToTrack);
        setSimilarTracks(converted);
        setVibeSummary(data.vibeSummary || null);
        lastFetchedKeyRef.current = cacheKey;
        if (converted.length > 0) {
          registerLiveTracks(converted);
        }
      } catch {
        setError('Could not load recommendations.');
      } finally {
        setLoading(false);
      }
    },
    [registerLiveTracks, similarTracks],
  );

  useEffect(() => {
    if (!currentTrack) return;
    const key = `${currentTrack.id}::${vibe}`;
    if (lastFetchedKeyRef.current !== key) {
      void fetchSimilar(currentTrack, vibe, false);
    }
  }, [currentTrack?.id, vibe]);

  if (!currentTrack) {
    return (
      <div className="liquid-glass rounded-3xl p-8 text-center text-sm text-white/55">
        Play something to see similar songs.
      </div>
    );
  }

  const displayTracks = compact ? similarTracks.slice(0, 6) : similarTracks;

  return (
    <div className="space-y-5 animate-panel-enter">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h3 className="font-display text-3xl sm:text-4xl font-extrabold tracking-tight text-white">
            Similar songs
          </h3>
          <p className="text-sm text-white/55 mt-1 truncate">
            {vibeSummary || `Based on ${currentTrack.title} by ${currentTrack.artist}`}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void fetchSimilar(currentTrack, vibe, true)}
            disabled={loading}
            className="btn-ghost !h-10 disabled:opacity-45"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          {similarTracks.length > 0 && (
            <button
              type="button"
              onClick={() => {
                playQueue(similarTracks, 0);
                showToast(`Playing songs like "${currentTrack.title}"`);
              }}
              className="btn-primary !h-10"
            >
              <Play className="w-4 h-4 fill-current" />
              Play all
            </button>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1">
        {VIBE_DIRECTIONS.map((dir) => (
          <button
            key={dir.id}
            type="button"
            onClick={() => setVibe(dir.id)}
            className={`chip shrink-0 ${vibe === dir.id ? 'chip-active' : ''}`}
          >
            {dir.label}
          </button>
        ))}
      </div>

      {error && (
        <div className="liquid-glass-subtle rounded-2xl px-4 py-3 text-xs text-amber-200">{error}</div>
      )}

      {loading ? (
        <div className="liquid-glass rounded-3xl p-12 flex flex-col items-center justify-center gap-3 text-center">
          <Loader2 className="w-6 h-6 text-cyan-300 animate-spin" />
          <p className="text-sm font-semibold text-white">Finding similar songs…</p>
        </div>
      ) : displayTracks.length === 0 ? (
        <div className="liquid-glass rounded-3xl p-10 text-center text-sm text-white/55">
          Nothing here yet. Tap Refresh to try again.
        </div>
      ) : (
        <div
          className={`grid gap-4 stagger ${
            compact ? 'grid-cols-2 sm:grid-cols-3' : 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-4'
          }`}
        >
          {displayTracks.map((track, idx) => (
            <div
              key={track.id}
              style={{ ['--i' as string]: idx } as React.CSSProperties}
              className="group card-lift surface-card p-3 flex flex-col gap-3"
            >
              <div className="relative">
                <button
                  type="button"
                  onClick={() => playTrack(track, similarTracks)}
                  className="block w-full aspect-square focus:outline-none"
                  aria-label={`Play ${track.title}`}
                >
                  <ArtworkTile
                    track={track}
                    className="w-full h-full shadow-[0_14px_30px_-12px_rgba(0,0,0,0.8)]"
                    roundedClass="rounded-xl"
                  />
                </button>
                <button
                  type="button"
                  onClick={() => playTrack(track, similarTracks)}
                  className="play-fab absolute bottom-2 right-2"
                  aria-label={`Play ${track.title}`}
                >
                  <Play className="w-5 h-5 fill-current ml-0.5" />
                </button>
              </div>

              <div className="flex items-start gap-2 min-w-0">
                <button
                  type="button"
                  onClick={() => playTrack(track, similarTracks)}
                  className="min-w-0 flex-1 text-left focus:outline-none"
                >
                  <p className="text-sm font-bold text-white truncate">{track.title}</p>
                  <p className="text-xs text-white/55 truncate mt-0.5">
                    {track.artist} · {formatDuration(track.durationSec)}
                  </p>
                  {track.aiReason && (
                    <p className="text-[11px] text-white/40 line-clamp-2 mt-1">{track.aiReason}</p>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => addToQueueEnd(track)}
                  className="w-8 h-8 rounded-full hover:bg-white/12 flex items-center justify-center text-white/50 hover:text-white transition shrink-0"
                  title="Add to queue"
                  aria-label={`Add ${track.title} to queue`}
                >
                  <ListPlus className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
