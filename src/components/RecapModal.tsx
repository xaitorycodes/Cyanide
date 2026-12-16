import React, { useMemo } from 'react';
import { Disc3, Sparkles, X } from 'lucide-react';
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
        className="relative w-full max-w-md rounded-3xl border border-white/15 p-6 sm:p-7 shadow-2xl overflow-hidden animate-modal-enter"
        style={{
          background: `linear-gradient(155deg, ${activeAccentColor}44 0%, #0b111c 55%, #091822 100%)`,
        }}
      >
        <button
          type="button"
          onClick={() => setRecapOpen(false)}
          className="absolute top-4 right-4 p-2 rounded-full bg-white/10 hover:bg-white/20 text-white transition-transform hover:scale-105 active:scale-95"
          aria-label="Close recap"
        >
          <X className="w-4 h-4" />
        </button>

        <div className="space-y-6">
          <div className="inline-flex items-center gap-2 text-xs font-semibold text-cyan-200/90">
            <Sparkles className="w-3.5 h-3.5 text-cyan-300" />
            Cyanide Recap {new Date().getFullYear()}
          </div>

          <div>
            <h2 className="text-3xl font-extrabold tracking-tight text-white">
              {stats.minutes} minutes
            </h2>
            <p className="text-sm text-zinc-300 mt-1">
              across {stats.sessions} listening sessions and {likedTrackIds.length} liked tracks.
            </p>
          </div>

          {stats.topTrack && (
            <div className="rounded-2xl bg-black/35 border border-white/10 p-4 flex items-center gap-4">
              <ArtworkTile track={stats.topTrack} className="w-16 h-16" />
              <div className="min-w-0">
                <p className="text-[11px] font-mono-tech uppercase text-indigo-300">Top Track</p>
                <p className="text-base font-bold text-white truncate">{stats.topTrack.title}</p>
                <p className="text-xs text-zinc-400 truncate">{stats.topTrack.artist}</p>
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-2xl bg-white/[0.06] border border-white/10 p-3.5">
              <p className="text-[11px] text-zinc-400">Top Genre</p>
              <p className="text-base font-bold text-white mt-0.5">{stats.topGenre}</p>
            </div>
            <div className="rounded-2xl bg-white/[0.06] border border-white/10 p-3.5">
              <p className="text-[11px] text-zinc-400">Hi-Res Library</p>
              <p className="text-base font-bold text-emerald-300 mt-0.5 flex items-center gap-1.5">
                <Disc3 className="w-4 h-4" />
                {stats.losslessShare}%
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setRecapOpen(false)}
            className="w-full py-2.5 rounded-xl text-sm font-semibold text-white"
            style={{ backgroundColor: activeAccentColor }}
          >
            Back to Listening
          </button>
        </div>
      </div>
    </div>
  );
};
