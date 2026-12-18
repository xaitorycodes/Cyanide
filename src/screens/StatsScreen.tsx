import React, { useEffect, useMemo, useState } from 'react';
import { BarChart3, Clock, Disc3, Download, Heart, Play, Sparkles, Trash2 } from 'lucide-react';
import { useYuma } from '../context/YumaContext';
import { useFollowedArtists } from '../hooks/useFollowedArtists';
import { useCatalogNav } from '../context/CatalogNavContext';
import { ArtworkTile } from '../components/ArtworkTile';
import { formatDuration, formatRelativeTime } from '../utils/format';

const ARTIST_ART_CACHE_KEY = 'cyanide_artist_art_v1';

function readArtistArtCache(): Record<string, string> {
  try {
    const raw = window.localStorage.getItem(ARTIST_ART_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string' && v.startsWith('http')) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

const idx = (i: number) => ({ ['--i' as string]: i }) as React.CSSProperties;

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

  const { followedArtists } = useFollowedArtists();
  const { openArtist } = useCatalogNav();
  const [artistArtMap, setArtistArtMap] = useState<Record<string, string>>(() => readArtistArtCache());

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
        const g = (tr.genre || '').trim();
        if (g && !/^(youtube music|spotify stream|unknown)$/i.test(g)) {
          genreCounts.set(g, (genreCounts.get(g) ?? 0) + 1);
        }
      }
    });

    scrobbles.forEach((s) => {
      const hr = new Date(s.scrobbledAt).getHours();
      hourlyBuckets[hr] += 1;
    });

    const artistTrackArt = new Map<string, string>();
    const sortedTrackEntries = Array.from(trackCounts.entries()).sort((a, b) => b[1] - a[1]);
    for (const [id] of sortedTrackEntries) {
      const tr = trackMap.get(id);
      if (tr?.artworkUrl && tr.artist) {
        const key = tr.artist.trim().toLowerCase();
        if (!artistTrackArt.has(key)) {
          artistTrackArt.set(key, tr.artworkUrl);
        }
      }
    }

    const topTracks = sortedTrackEntries
      .map(([id, plays]) => ({ track: trackMap.get(id), plays }))
      .filter((x): x is { track: NonNullable<typeof x.track>; plays: number } => Boolean(x.track))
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
      artistTrackArt,
      hourlyBuckets,
      maxHourCount,
    };
  }, [tracks, history, scrobbles]);

  useEffect(() => {
    const names = stats.topArtists.map(([artist]) => artist);
    if (names.length === 0) return;

    const followedByName = new Map<string, string>();
    for (const fa of followedArtists) {
      if (fa.artworkUrl) {
        followedByName.set(fa.name.trim().toLowerCase(), fa.artworkUrl);
      }
    }

    const pending: string[] = [];
    const discoveredFromFollows: Record<string, string> = {};
    for (const name of names) {
      const key = name.trim().toLowerCase();
      if (artistArtMap[key]) continue;
      const followedArt = followedByName.get(key);
      if (followedArt) {
        discoveredFromFollows[key] = followedArt;
      } else {
        pending.push(name);
      }
    }

    if (Object.keys(discoveredFromFollows).length > 0) {
      setArtistArtMap((prev) => {
        const merged = { ...prev, ...discoveredFromFollows };
        try {
          window.localStorage.setItem(ARTIST_ART_CACHE_KEY, JSON.stringify(merged));
        } catch {
          // ignore storage quota
        }
        return merged;
      });
    }

    if (pending.length === 0) return;
    let cancelled = false;
    void (async () => {
      const fetched: Record<string, string> = {};
      for (const artistName of pending) {
        if (cancelled) break;
        const key = artistName.trim().toLowerCase();
        try {
          const res = await fetch(`/api/catalog/search?q=${encodeURIComponent(artistName)}`);
          if (!res.ok) continue;
          const data = (await res.json()) as {
            artists?: Array<{ name?: string; artworkUrl?: string }>;
            tracks?: Array<{ artist?: string; artworkUrl?: string }>;
          };
          const exactArtist =
            (data.artists || []).find((a) => a.name?.trim().toLowerCase() === key && a.artworkUrl) ||
            (data.artists || []).find((a) => Boolean(a.artworkUrl));
          const art =
            exactArtist?.artworkUrl ||
            (data.tracks || []).find((t) => t.artist?.trim().toLowerCase() === key && t.artworkUrl)?.artworkUrl;
          if (art && art.startsWith('http')) {
            fetched[key] = art;
          }
        } catch {
          // ignore lookup failure; fallback uses track artwork
        }
      }
      if (!cancelled && Object.keys(fetched).length > 0) {
        setArtistArtMap((prev) => {
          const merged = { ...prev, ...fetched };
          try {
            window.localStorage.setItem(ARTIST_ART_CACHE_KEY, JSON.stringify(merged));
          } catch {
            // ignore storage quota
          }
          return merged;
        });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [stats.topArtists, followedArtists, artistArtMap]);

  const maxGenrePlays = Math.max(1, stats.topGenres[0]?.[1] ?? 1);
  const maxArtistPlays = Math.max(1, stats.topArtists[0]?.[1] ?? 1);
  const maxTrackPlays = Math.max(1, stats.topTracks[0]?.plays ?? 1);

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

  const kpis = [
    { label: 'Scrobbles', value: String(scrobbles.length), unit: '', sub: 'Plays logged', icon: BarChart3 },
    { label: 'Time listened', value: String(stats.totalMinutes), unit: 'min', sub: `${stats.playCount} sessions`, icon: Clock },
    { label: 'Lossless', value: `${stats.losslessRatio}%`, unit: '', sub: 'Hi-res and FLAC plays', icon: Disc3 },
    { label: 'Liked', value: String(likedTrackIds.length), unit: '', sub: 'Saved songs', icon: Heart },
  ];

  return (
    <div className="relative pb-10">
      <div
        aria-hidden
        className="pointer-events-none absolute -top-6 -left-4 -right-4 sm:-left-7 sm:-right-7 h-[340px] transition-[background] duration-700"
        style={{ background: `linear-gradient(180deg, ${activeAccentColor}55 0%, ${activeAccentColor}1a 45%, transparent 100%)` }}
      />

      <div className="relative space-y-8">
        <header className="flex flex-col sm:flex-row sm:items-end justify-between gap-5 pt-6 animate-fade-up">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-white/60">Stats</p>
            <h1 className="font-display text-4xl sm:text-6xl font-extrabold tracking-tight text-white mt-2">
              Your listening
            </h1>
            <p className="text-sm text-white/55 mt-2">
              {stats.totalMinutes} minutes across {stats.playCount} plays
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleDownloadCsv}
              disabled={scrobbles.length === 0}
              className="btn-ghost h-10 px-4 text-xs font-semibold flex items-center gap-1.5 disabled:opacity-40 whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              Export CSV
            </button>
            <button
              type="button"
              onClick={() => setRecapOpen(true)}
              className="btn-primary h-10 px-5 text-xs font-bold flex items-center gap-2 whitespace-nowrap"
            >
              <Sparkles className="w-3.5 h-3.5" />
              Recap
            </button>
          </div>
        </header>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 stagger">
          {kpis.map((k, i) => {
            const Icon = k.icon;
            return (
              <div key={k.label} className="surface-card rounded-2xl p-5 animate-card-enter" style={idx(i)}>
                <div className="flex items-center justify-between text-white/55 text-xs font-medium">
                  <span>{k.label}</span>
                  <Icon className="w-4 h-4" style={{ color: activeAccentColor }} />
                </div>
                <p className="font-display text-3xl sm:text-4xl font-extrabold text-white mt-3 tracking-tight">
                  {k.value}
                  {k.unit && <span className="text-sm font-medium text-white/50 ml-1">{k.unit}</span>}
                </p>
                <p className="text-xs text-white/45 mt-1">{k.sub}</p>
              </div>
            );
          })}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <section className="lg:col-span-7 surface-card rounded-3xl p-6 space-y-4">
            <h2 className="section-title">Top tracks</h2>
            {stats.topTracks.length === 0 ? (
              <p className="text-sm text-white/45 py-6">Play a few songs to build your chart.</p>
            ) : (
              <div className="space-y-1 stagger">
                {stats.topTracks.map(({ track, plays }, i) => (
                  <div
                    key={track.id}
                    className="group relative flex items-center gap-3.5 px-2 py-2 rounded-xl hover:bg-white/[0.05] transition animate-fade-up"
                    style={idx(i)}
                  >
                    <span className="w-6 text-center font-display text-lg font-extrabold text-white/35">{i + 1}</span>
                    <div className="relative">
                      <ArtworkTile track={track} size="sm" />
                      <button
                        type="button"
                        onClick={() => playTrack(track, tracks)}
                        className="absolute inset-0 flex items-center justify-center bg-black/50 opacity-0 group-hover:opacity-100 transition rounded-[inherit]"
                        aria-label={`Play ${track.title}`}
                      >
                        <Play className="w-4 h-4 fill-current text-white" />
                      </button>
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-white truncate">{track.title}</p>
                      <p className="text-xs text-white/50 truncate">
                        {track.artist} · {formatDuration(track.durationSec)}
                      </p>
                      <div className="mt-1.5 h-1 rounded-full bg-white/[0.07] overflow-hidden">
                        <div
                          className="h-full rounded-full bg-signature"
                          style={{ width: `${(plays / maxTrackPlays) * 100}%` }}
                        />
                      </div>
                    </div>
                    <span className="text-xs font-mono-tech text-white/55 whitespace-nowrap">
                      {plays} {plays === 1 ? 'play' : 'plays'}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="lg:col-span-5 surface-card rounded-3xl p-6 space-y-4">
            <h2 className="section-title">Top artists</h2>
            {stats.topArtists.length === 0 ? (
              <p className="text-sm text-white/45 py-6">No artists yet.</p>
            ) : (
              <div className="space-y-3 stagger">
                {stats.topArtists.map(([artist, count], i) => {
                  const key = artist.trim().toLowerCase();
                  const artUrl = artistArtMap[key] || stats.artistTrackArt.get(key) || '';
                  return (
                    <button
                      key={artist}
                      type="button"
                      onClick={() => openArtist(artist)}
                      className="w-full flex items-center gap-3 p-1.5 -mx-1.5 rounded-xl hover:bg-white/[0.05] transition text-left animate-fade-up"
                      style={idx(i)}
                    >
                      {artUrl ? (
                        <img
                          src={artUrl}
                          alt={artist}
                          referrerPolicy="no-referrer"
                          className="w-10 h-10 rounded-full object-cover ring-1 ring-white/10 shrink-0 bg-white/5"
                        />
                      ) : (
                        <div className="w-10 h-10 rounded-full flex items-center justify-center font-display font-extrabold text-black shrink-0 bg-signature">
                          {artist.charAt(0).toUpperCase()}
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between text-sm">
                          <span className="text-white font-semibold truncate">{artist}</span>
                          <span className="text-xs font-mono-tech text-white/50 shrink-0 ml-2">{count}</span>
                        </div>
                        <div className="mt-1.5 h-1 rounded-full bg-white/[0.07] overflow-hidden">
                          <div
                            className="h-full rounded-full"
                            style={{ width: `${(count / maxArtistPlays) * 100}%`, backgroundColor: activeAccentColor }}
                          />
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <section className="lg:col-span-7 surface-card rounded-3xl p-6 flex flex-col gap-4">
            <div>
              <h2 className="section-title">Time of day</h2>
              <p className="text-xs text-white/50 mt-1">When you listen, by hour</p>
            </div>
            <div className="h-44 flex items-end gap-1 sm:gap-1.5 pt-2 stagger">
              {stats.hourlyBuckets.map((count, hour) => {
                const pct = Math.max(8, Math.round((count / stats.maxHourCount) * 100));
                return (
                  <div
                    key={hour}
                    className="flex-1 h-full flex flex-col justify-end items-center"
                    title={`${hour.toString().padStart(2, '0')}:00 · ${count} scrobble${count === 1 ? '' : 's'}`}
                  >
                    <div
                      className="w-full rounded-md animate-card-enter transition-[height] duration-500 hover:brightness-125"
                      style={{
                        ...idx(hour),
                        height: `${count === 0 ? 5 : pct}%`,
                        background:
                          count === 0
                            ? 'rgba(255,255,255,0.08)'
                            : `linear-gradient(180deg, ${activeAccentColor}, ${activeAccentColor}66)`,
                      }}
                    />
                  </div>
                );
              })}
            </div>
            <div className="flex justify-between text-[10px] font-mono-tech text-white/40">
              <span>00</span>
              <span>06</span>
              <span>12</span>
              <span>18</span>
              <span>23</span>
            </div>
          </section>

          <section className="lg:col-span-5 surface-card rounded-3xl p-6 space-y-4">
            <h2 className="section-title">Top genres</h2>
            {stats.topGenres.length === 0 ? (
              <p className="text-sm text-white/45">No genre data yet.</p>
            ) : (
              <div className="space-y-3.5 stagger">
                {stats.topGenres.map(([genre, count], i) => (
                  <div key={genre} className="space-y-1.5 animate-fade-up" style={idx(i)}>
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-white font-semibold">{genre}</span>
                      <span className="text-xs font-mono-tech text-white/50">{count} plays</span>
                    </div>
                    <div className="h-2 rounded-full bg-white/[0.07] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-signature"
                        style={{ width: `${(count / maxGenrePlays) * 100}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        <section className="surface-card rounded-3xl p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="section-title">Recent plays</h2>
            {scrobbles.length > 0 && (
              <button
                type="button"
                onClick={clearScrobbles}
                className="chip flex items-center gap-1.5"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Clear
              </button>
            )}
          </div>

          {scrobbles.length === 0 ? (
            <p className="text-sm text-white/45 py-8 text-center">Plays show up here as you listen.</p>
          ) : (
            <div className="divide-y divide-white/[0.06] max-h-[360px] overflow-y-auto pr-1 no-scrollbar">
              {scrobbles.slice(0, 20).map((scr) => {
                const tr = tracks.find((t) => t.id === scr.trackId);
                return (
                  <div key={scr.id} className="group py-2.5 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-white truncate">{scr.title}</p>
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
                          className="w-8 h-8 rounded-full hover:bg-white/10 flex items-center justify-center text-white/60 hover:text-white transition"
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
        </section>
      </div>
    </div>
  );
};
