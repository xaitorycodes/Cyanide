import React, { useMemo } from 'react';
import { BarChart3, Clock, Disc3, Download, Play, Sparkles, Trash2, TrendingUp } from 'lucide-react';
import { useYuma } from '../context/YumaContext';
import { ArtworkTile } from '../components/ArtworkTile';
import { formatDuration, formatRelativeTime } from '../utils/format';

const WHATS_NEW_ITEMS = [
  {
    version: '2.0.0',
    title: 'Cyanide Liquid Glass & Fluid Motion',
    summary: 'Custom Cyanide icon, gliding sheet & view transitions, Apple Music word-synced lyrics with auto-fetch, and Windows .exe packaging.',
  },
  {
    version: '2.0.0',
    title: 'Gemini AI Similar Songs Discovery',
    summary: 'Real-time AI music taste engine that analyzes the active track and resolves playable similar songs with album covers.',
  },
  {
    version: '2.0.0',
    title: 'Built-in Cyanide Scrobbler & Track Insights',
    summary: 'Zero-subscription automatic play scrobbling, hourly listening telemetry, Last.fm-compatible CSV export, and free MusicBrainz + Apple Catalog metadata.',
  },
  {
    version: '2.0.0',
    title: 'Interactive 3D Spatial Stage & Audio Pass',
    summary: 'Reposition Vocals, Sub Bass, and stereo stems around the listener head with live Web Audio spatial balance and output device routing.',
  },
];

export const StatsScreen: React.FC = () => {
  const {
    tracks,
    history,
    scrobbles,
    likedTrackIds,
    playTrack,
    setRecapOpen,
    clearScrobbles,
    exportScrobblesCsv,
    showToast,
    activeAccentColor,
  } = useYuma();

  const stats = useMemo(() => {
    const trackMap = new Map(tracks.map((t) => [t.id, t]));
    let totalSec = 0;
    let losslessCount = 0;
    const trackCounts = new Map<string, number>();
    const artistCounts = new Map<string, number>();
    const genreCounts = new Map<string, number>();
    const hourlyBuckets = Array.from({ length: 24 }, () => 0);

    history.forEach((h) => {
      totalSec += h.durationListenedSec;
      trackCounts.set(h.trackId, (trackCounts.get(h.trackId) ?? 0) + 1);
      const tr = trackMap.get(h.trackId);
      if (tr) {
        if (tr.source === 'flac' || tr.bitDepth >= 24) losslessCount += 1;
        artistCounts.set(tr.artist, (artistCounts.get(tr.artist) ?? 0) + 1);
        genreCounts.set(tr.genre, (genreCounts.get(tr.genre) ?? 0) + 1);
      }
    });

    scrobbles.forEach((s) => {
      const hr = new Date(s.scrobbledAt).getHours();
      hourlyBuckets[hr] += 1;
    });

    const topTracks = Array.from(trackCounts.entries())
      .map(([id, plays]) => ({ track: trackMap.get(id), plays }))
      .filter((x): x is { track: NonNullable<typeof x.track>; plays: number } => Boolean(x.track))
      .sort((a, b) => b.plays - a.plays)
      .slice(0, 5);

    const topArtists = Array.from(artistCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5);

    const topGenres = Array.from(genreCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5);

    const losslessRatio = history.length > 0 ? Math.round((losslessCount / history.length) * 100) : 100;
    const maxHourCount = Math.max(1, ...hourlyBuckets);

    return {
      totalMinutes: Math.max(1, Math.round(totalSec / 60)),
      playCount: history.length,
      losslessRatio,
      topTracks,
      topArtists,
      topGenres,
      hourlyBuckets,
      maxHourCount,
    };
  }, [tracks, history, scrobbles]);

  const maxGenrePlays = Math.max(1, stats.topGenres[0]?.[1] ?? 1);

  const handleDownloadCsv = () => {
    const csv = exportScrobblesCsv();
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cyanide-scrobbles-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`Exported ${scrobbles.length} scrobbles to CSV`);
  };

  return (
    <div className="space-y-7 pb-10">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs uppercase tracking-widest text-white/45 font-medium">
            Built-in Cyanide Scrobbler &amp; Insights
          </p>
          <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-white mt-1">
            Listening Stats &amp; Scrobbles
          </h1>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleDownloadCsv}
            disabled={scrobbles.length === 0}
            className="h-9 px-3.5 rounded-xl liquid-glass-subtle text-xs font-medium text-white/85 hover:text-white flex items-center gap-1.5 transition disabled:opacity-40 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            Export Scrobbles CSV
          </button>
          <button
            type="button"
            onClick={() => setRecapOpen(true)}
            className="h-9 px-4 rounded-xl bg-white text-black font-semibold text-xs flex items-center gap-2 hover:bg-white/90 transition whitespace-nowrap"
          >
            <Sparkles className="w-3.5 h-3.5" />
            Open Recap Story
          </button>
        </div>
      </div>

      {/* KPI Row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="liquid-glass rounded-2xl p-5">
          <div className="flex items-center justify-between text-white/50 text-xs">
            <span>Total Scrobbles</span>
            <BarChart3 className="w-4 h-4" />
          </div>
          <p className="font-display text-3xl font-bold text-white mt-2 font-mono-tech">
            {scrobbles.length}
          </p>
          <p className="text-xs text-white/45 mt-1">Logged by Cyanide Scrobbler</p>
        </div>

        <div className="liquid-glass rounded-2xl p-5">
          <div className="flex items-center justify-between text-white/50 text-xs">
            <span>Time Listened</span>
            <Clock className="w-4 h-4" />
          </div>
          <p className="font-display text-3xl font-bold text-white mt-2 font-mono-tech">
            {stats.totalMinutes} <span className="text-sm font-normal text-white/50">min</span>
          </p>
          <p className="text-xs text-white/45 mt-1">{stats.playCount} sessions recorded</p>
        </div>

        <div className="liquid-glass rounded-2xl p-5">
          <div className="flex items-center justify-between text-white/50 text-xs">
            <span>Lossless Ratio</span>
            <Disc3 className="w-4 h-4" />
          </div>
          <p className="font-display text-3xl font-bold text-white mt-2 font-mono-tech">
            {stats.losslessRatio}%
          </p>
          <p className="text-xs text-white/45 mt-1">24-bit FLAC &amp; hi-res playback</p>
        </div>

        <div className="liquid-glass rounded-2xl p-5">
          <div className="flex items-center justify-between text-white/50 text-xs">
            <span>Liked Tracks</span>
            <TrendingUp className="w-4 h-4" />
          </div>
          <p className="font-display text-3xl font-bold text-white mt-2 font-mono-tech">
            {likedTrackIds.length}
          </p>
          <p className="text-xs text-white/45 mt-1">Saved to personal favorites</p>
        </div>
      </div>

      {/* Yuma Scrobbler Live Log + 24-Hour Listening Rhythm */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-7 liquid-glass rounded-2xl p-6 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="font-display text-lg font-semibold text-white">Recent Scrobbles</h2>
              <p className="text-xs text-white/50">Automatic play log — no paid subscription required</p>
            </div>
            {scrobbles.length > 0 && (
              <button
                type="button"
                onClick={clearScrobbles}
                className="text-xs text-white/45 hover:text-white flex items-center gap-1 transition"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Clear
              </button>
            )}
          </div>

          {scrobbles.length === 0 ? (
            <p className="text-sm text-white/45 py-8 text-center">
              Play any track to automatically record scrobbles here.
            </p>
          ) : (
            <div className="divide-y divide-white/[0.06] max-h-[320px] overflow-y-auto pr-1">
              {scrobbles.slice(0, 20).map((scr) => {
                const tr = tracks.find((t) => t.id === scr.trackId);
                return (
                  <div key={scr.id} className="py-2.5 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-white truncate">{scr.title}</p>
                      <p className="text-xs text-white/50 truncate">
                        {scr.artist} · {scr.album} · {scr.genre}
                      </p>
                    </div>
                    <div className="flex items-center gap-2.5 shrink-0">
                      <span className="text-[11px] font-mono-tech text-white/45 whitespace-nowrap">
                        {formatRelativeTime(scr.scrobbledAt)}
                      </span>
                      {tr && (
                        <button
                          type="button"
                          onClick={() => playTrack(tr, tracks)}
                          className="w-7 h-7 rounded-lg hover:bg-white/10 flex items-center justify-center text-white/65 hover:text-white"
                          aria-label={`Replay ${tr.title}`}
                        >
                          <Play className="w-3.5 h-3.5 fill-current" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="lg:col-span-5 liquid-glass rounded-2xl p-6 flex flex-col justify-between gap-5">
          <div>
            <h2 className="font-display text-lg font-semibold text-white">24-Hour Listening Rhythm</h2>
            <p className="text-xs text-white/50 mt-0.5">Distribution of your scrobbles across the day</p>
          </div>

          <div className="h-44 flex items-end gap-1.5 pt-4">
            {stats.hourlyBuckets.map((count, hour) => {
              const pct = Math.max(8, Math.round((count / stats.maxHourCount) * 100));
              return (
                <div
                  key={hour}
                  className="flex-1 h-full flex flex-col justify-end items-center gap-1"
                  title={`${hour.toString().padStart(2, '0')}:00 — ${count} scrobble${count === 1 ? '' : 's'}`}
                >
                  <div
                    className="w-full rounded-t-sm transition-all"
                    style={{
                      height: `${count === 0 ? 6 : pct}%`,
                      backgroundColor: count === 0 ? 'rgba(255,255,255,0.09)' : activeAccentColor,
                      opacity: count === 0 ? 1 : 0.85,
                    }}
                  />
                </div>
              );
            })}
          </div>
          <div className="flex justify-between text-[10px] font-mono-tech text-white/40">
            <span>00:00</span>
            <span>06:00</span>
            <span>12:00</span>
            <span>18:00</span>
            <span>23:00</span>
          </div>
        </div>
      </div>

      {/* Top Tracks & Genre Breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-7 liquid-glass rounded-2xl p-6 space-y-4">
          <h2 className="font-display text-lg font-semibold text-white">Most Played Tracks</h2>
          {stats.topTracks.length === 0 ? (
            <p className="text-sm text-white/45 py-6">Play a few tracks to build your personal chart.</p>
          ) : (
            <div className="divide-y divide-white/[0.06]">
              {stats.topTracks.map(({ track, plays }, i) => (
                <div key={track.id} className="py-3 flex items-center gap-3.5">
                  <span className="w-5 text-xs font-mono-tech text-white/40">{i + 1}</span>
                  <ArtworkTile track={track} size="xs" />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-white truncate">{track.title}</p>
                    <p className="text-xs text-white/50 truncate">
                      {track.artist} · {formatDuration(track.durationSec)}
                    </p>
                  </div>
                  <span className="text-xs font-mono-tech text-white/60 whitespace-nowrap">
                    {plays} {plays === 1 ? 'play' : 'plays'}
                  </span>
                  <button
                    type="button"
                    onClick={() => playTrack(track, tracks)}
                    className="w-8 h-8 rounded-lg hover:bg-white/10 flex items-center justify-center text-white/70 hover:text-white"
                    aria-label={`Play ${track.title}`}
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="lg:col-span-5 space-y-5">
          <div className="liquid-glass rounded-2xl p-6 space-y-4">
            <h2 className="font-display text-lg font-semibold text-white">Genre Affinity</h2>
            {stats.topGenres.length === 0 ? (
              <p className="text-sm text-white/45">No genre data yet.</p>
            ) : (
              <div className="space-y-3">
                {stats.topGenres.map(([genre, count]) => (
                  <div key={genre} className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-white/85 font-medium">{genre}</span>
                      <span className="font-mono-tech text-white/50">{count} plays</span>
                    </div>
                    <div className="h-1.5 rounded-full bg-white/[0.08] overflow-hidden">
                      <div
                        className="h-full rounded-full transition-all"
                        style={{
                          width: `${(count / maxGenrePlays) * 100}%`,
                          backgroundColor: activeAccentColor,
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="liquid-glass rounded-2xl p-6 space-y-3">
            <h2 className="font-display text-lg font-semibold text-white">Top Artists</h2>
            <div className="divide-y divide-white/[0.06]">
              {stats.topArtists.map(([artist, count]) => (
                <div key={artist} className="py-2 flex items-center justify-between text-sm">
                  <span className="text-white/90">{artist}</span>
                  <span className="text-xs font-mono-tech text-white/50">{count} plays</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* What's New Changelog */}
      <div className="liquid-glass rounded-2xl p-6 space-y-4">
        <div className="flex items-baseline justify-between">
          <h2 className="font-display text-lg font-semibold text-white">What&apos;s New in Cyanide</h2>
          <span className="text-xs font-mono-tech text-white/45">Build v2.0.0 Windows</span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {WHATS_NEW_ITEMS.map((item) => (
            <div key={item.title} className="p-4 rounded-xl bg-white/[0.035] border border-white/[0.07] space-y-1.5">
              <p className="text-sm font-semibold text-white">{item.title}</p>
              <p className="text-xs text-white/60 leading-relaxed">{item.summary}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
