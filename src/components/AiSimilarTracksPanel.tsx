import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ListPlus, Loader2, Play, RefreshCw, Sparkles } from 'lucide-react';
import { useYuma } from '../context/YumaContext';
import type { Track } from '../types/music';
import { livePayloadToTrack, type LiveTrackPayload } from '../utils/liveTrack';
import { ArtworkTile } from './ArtworkTile';
import { formatDuration } from '../utils/format';

const VIBE_DIRECTIONS = [
  { id: 'Sonic & mood twin', label: 'Closest Match' },
  { id: 'Higher energy and faster pulse', label: 'More Energy' },
  { id: 'Slower late-night atmospheric chill', label: 'Late-Night Chill' },
  { id: 'Underrated deep cuts and hidden gems', label: 'Hidden Gems' },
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
          setError(data.error || 'AI discovery is unavailable right now.');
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
        setError('Could not reach Cyanide AI discovery service.');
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
      <div className="liquid-glass rounded-2xl p-8 text-center text-sm text-white/55">
        Play any song to let Cyanide AI discover matching tracks.
      </div>
    );
  }

  const displayTracks = compact ? similarTracks.slice(0, 6) : similarTracks;

  return (
    <div className="space-y-4 animate-panel-enter">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-cyan-300 shrink-0" />
            <h3 className="font-display text-lg font-semibold text-white truncate">
              AI Similar to &ldquo;{currentTrack.title}&rdquo;
            </h3>
          </div>
          <p className="text-xs text-white/55 mt-0.5 truncate">
            {vibeSummary || `Analyzing ${currentTrack.artist}'s sonic palette with Gemini AI`}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void fetchSimilar(currentTrack, vibe, true)}
            disabled={loading}
            className="h-8 px-3 rounded-xl liquid-glass-subtle text-xs font-medium text-white/80 hover:text-white flex items-center gap-1.5 transition disabled:opacity-45 whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          {similarTracks.length > 0 && (
            <button
              type="button"
              onClick={() => {
                playQueue(similarTracks, 0);
                showToast(`Started AI Radio for "${currentTrack.title}"`);
              }}
              className="h-8 px-3.5 rounded-xl bg-white text-black font-semibold text-xs flex items-center gap-1.5 hover:bg-white/90 transition whitespace-nowrap"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              Play All
            </button>
          )}
        </div>
      </div>

      {/* Vibe Steer Controls */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
        {VIBE_DIRECTIONS.map((dir) => {
          const active = vibe === dir.id;
          return (
            <button
              key={dir.id}
              type="button"
              onClick={() => setVibe(dir.id)}
              className={`h-8 px-3.5 rounded-xl text-xs font-medium transition whitespace-nowrap shrink-0 ${
                active
                  ? 'bg-cyan-400/20 text-cyan-200 border border-cyan-300/35'
                  : 'bg-white/[0.05] text-white/65 hover:text-white hover:bg-white/[0.1] border border-white/[0.08]'
              }`}
            >
              {dir.label}
            </button>
          );
        })}
      </div>

      {error && (
        <div className="liquid-glass-subtle rounded-xl px-4 py-3 border-amber-400/30 text-xs text-amber-200">
          {error}
        </div>
      )}

      {loading ? (
        <div className="liquid-glass rounded-2xl p-10 flex flex-col items-center justify-center gap-3 text-center">
          <Loader2 className="w-6 h-6 text-cyan-300 animate-spin" />
          <div>
            <p className="text-sm font-medium text-white">Finding tracks with matching DNA...</p>
            <p className="text-xs text-white/45 mt-1">
              Curating recommendations and resolving high-res covers &amp; playable streams
            </p>
          </div>
        </div>
      ) : displayTracks.length === 0 ? (
        <div className="liquid-glass rounded-2xl p-8 text-center text-sm text-white/55">
          No similar tracks loaded yet. Tap Refresh to generate AI picks.
        </div>
      ) : (
        <div className={compact ? 'grid grid-cols-1 md:grid-cols-2 gap-3' : 'space-y-2'}>
          {displayTracks.map((track, idx) => (
            <div
              key={track.id}
              style={{ animationDelay: `${idx * 45}ms` }}
              className="animate-card-enter cyanide-interactive liquid-glass-subtle hover:bg-white/[0.09] rounded-2xl p-3 flex items-center gap-3.5 group"
            >
              <button
                type="button"
                onClick={() => playTrack(track, similarTracks)}
                className="relative shrink-0 focus:outline-none"
                aria-label={`Play ${track.title}`}
              >
                <ArtworkTile track={track} size="md" />
                <div className="absolute inset-0 rounded-xl bg-black/45 opacity-0 group-hover:opacity-100 flex items-center justify-center transition">
                  <Play className="w-5 h-5 text-white fill-current ml-0.5" />
                </div>
              </button>

              <button
                type="button"
                onClick={() => playTrack(track, similarTracks)}
                className="min-w-0 flex-1 text-left focus:outline-none"
              >
                <p className="text-sm font-semibold text-white truncate group-hover:text-cyan-200 transition">
                  {track.title}
                </p>
                <p className="text-xs text-white/60 truncate mt-0.5">
                  {track.artist} · {formatDuration(track.durationSec)}
                </p>
                {track.aiReason && (
                  <p className="text-[11px] text-cyan-200/80 truncate mt-1">
                    {track.aiReason}
                  </p>
                )}
              </button>

              <button
                type="button"
                onClick={() => addToQueueEnd(track)}
                className="w-8 h-8 rounded-xl hover:bg-white/12 flex items-center justify-center text-white/50 hover:text-white transition shrink-0"
                title="Add to queue"
                aria-label={`Add ${track.title} to queue`}
              >
                <ListPlus className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
