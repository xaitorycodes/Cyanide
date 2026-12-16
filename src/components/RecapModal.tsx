import React, { useMemo } from 'react';
import { Disc3, X } from 'lucide-react';
import { useYuma } from '../context/YumaContext';
import { ArtworkTile } from './ArtworkTile';

export const RecapModal: React.FC = () => {
  const { recapOpen, setRecapOpen, history, tracks, likedTrackIds, activeAccentColor } = useYuma();

  const stats = useMemo(() => {
    const totalSeconds = history.reduce((acc, h) => acc + h.durationListenedSec, 0);
    const counts = new Map<string, number>();
    const genreCounts = new Map<string, number>();

    for (const h of history) {
      counts.set(h.trackId, (counts.get(h.trackId) ?? 0) + 1);
      const tr = tracks.find((t) => t.id === h.trackId);
      if (tr) {
        genreCounts.set(tr.genre, (genreCounts.get(tr.genre) ?? 0) + 1);
      }
    }

    const topTrackId = Array.from(counts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0];
    const topTrack = tracks.find((t) => t.id === topTrackId) ?? tracks[0];
    const topGenre = Array.from(genreCounts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'Electronic';
    const losslessShare =
      tracks.length > 0
        ? Math.round((tracks.filter((t) => t.source === 'flac' || t.source === 'local').length / tracks.length) * 100)
        : 100;

    return {
      minutes: Math.max(1, Math.round(totalSeconds / 60)),
      sessions: history.length,
      topTrack,
      topGenre,
      losslessShare,
    };
  }, [history, tracks]);

  if (!recapOpen) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4 animate-backdrop-enter">
      <div
        className="relative w-full max-w-md rounded-[2rem] border border-white/10 p-7 shadow-2xl overflow-hidden animate-modal-enter"
        style={{
          background: `linear-gradient(160deg, ${activeAccentColor}66 0%, #101016 55%, #07070b 100%)`,
        }}
      >
        <button
          type="button"
          onClick={() => setRecapOpen(false)}
          className="absolute top-4 right-4 w-9 h-9 flex items-center justify-center rounded-full bg-white/10 hover:bg-white/20 text-white transition-transform hover:scale-105 active:scale-95"
          aria-label="Close recap"
        >
          <X className="w-4 h-4" />
        </button>

        <div className="space-y-6 stagger">
          <p className="text-sm font-bold text-gradient" style={{ ['--i' as string]: 0 } as React.CSSProperties}>
            Your {new Date().getFullYear()} so far
          </p>

          <div style={{ ['--i' as string]: 1 } as React.CSSProperties}>
            <h2 className="font-display text-5xl font-extrabold tracking-tight text-white">
              {stats.minutes.toLocaleString()}
              <span className="text-2xl text-white/60 font-bold ml-2">minutes</span>
            </h2>
            <p className="text-sm text-white/60 mt-2">
              {stats.sessions} plays · {likedTrackIds.length} liked songs
            </p>
          </div>

          {stats.topTrack && (
            <div
              className="surface-card !rounded-2xl p-4 flex items-center gap-4"
              style={{ ['--i' as string]: 2 } as React.CSSProperties}
            >
              <ArtworkTile track={stats.topTrack} className="w-16 h-16 shadow-lg" />
              <div className="min-w-0">
                <p className="text-xs font-bold text-white/50">Top song</p>
                <p className="text-lg font-extrabold text-white truncate">{stats.topTrack.title}</p>
                <p className="text-sm text-white/55 truncate">{stats.topTrack.artist}</p>
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3" style={{ ['--i' as string]: 3 } as React.CSSProperties}>
            <div className="surface-card !rounded-2xl p-4">
              <p className="text-xs font-bold text-white/50">Top genre</p>
              <p className="text-lg font-extrabold text-white mt-0.5">{stats.topGenre}</p>
            </div>
            <div className="surface-card !rounded-2xl p-4">
              <p className="text-xs font-bold text-white/50">Lossless</p>
              <p className="text-lg font-extrabold text-emerald-300 mt-0.5 flex items-center gap-1.5">
                <Disc3 className="w-4 h-4" />
                {stats.losslessShare}%
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setRecapOpen(false)}
            className="btn-primary w-full"
            style={{ ['--i' as string]: 4 } as React.CSSProperties}
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
