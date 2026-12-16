import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Globe, Layers, Loader2, Play, Search, ShieldCheck, Trash2, X, Youtube } from 'lucide-react';
import { useYuma } from '../context/YumaContext';
import { MOOD_GENRES } from '../data/catalog';
import type { Track } from '../types/music';
import { livePayloadToTrack, type LiveTrackPayload } from '../utils/liveTrack';
import { TrackRow } from '../components/TrackRow';
import { formatDuration } from '../utils/format';

interface SponsorSegment {
  category: string;
  segment: [number, number];
}

export const SearchScreen: React.FC = () => {
  const {
    tracks,
    searchHistory,
    addSearchQuery,
    clearSearchHistory,
    registerLiveTracks,
    playQueue,
    showToast,
  } = useYuma();

  const [query, setQuery] = useState('');
  const [selectedGenre, setSelectedGenre] = useState<string | null>(null);
  const [sourceTab, setSourceTab] = useState<'all' | 'youtube' | 'spotify' | 'library'>('all');

  const [allLiveTracks, setAllLiveTracks] = useState<Track[]>([]);
  const [youtubeTracks, setYoutubeTracks] = useState<Track[]>([]);
  const [spotifyTracks, setSpotifyTracks] = useState<Track[]>([]);
  const [spotifyNote, setSpotifyNote] = useState<string | null>(null);
  const [loadingLive, setLoadingLive] = useState(false);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [lastSearchedQuery, setLastSearchedQuery] = useState('');

  const [videoIdInput, setVideoIdInput] = useState('');
  const [sbSegments, setSbSegments] = useState<SponsorSegment[] | null>(null);
  const [sbLoading, setSbLoading] = useState(false);
  const [sbError, setSbError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  const filteredLocal = useMemo(() => {
    const q = query.trim().toLowerCase();
    return tracks.filter((t) => {
      if (selectedGenre && !t.genre.toLowerCase().includes(selectedGenre.toLowerCase())) {
        return false;
      }
      if (!q) return true;
      return (
        t.title.toLowerCase().includes(q) ||
        t.artist.toLowerCase().includes(q) ||
        t.album.toLowerCase().includes(q) ||
        t.genre.toLowerCase().includes(q) ||
        t.codecLabel.toLowerCase().includes(q)
      );
    });
  }, [tracks, query, selectedGenre]);

  const runLiveSearch = useCallback(
    async (rawQuery: string, saveHistory = true) => {
      const q = rawQuery.trim();
      if (!q) {
        if (saveHistory) showToast('Type any song, artist, lyrics, or album to search');
        return;
      }

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      if (saveHistory) addSearchQuery(q);
      setLoadingLive(true);
      setLiveError(null);
      setSpotifyNote(null);

      try {
        const res = await fetch(`/api/music/search?q=${encodeURIComponent(q)}&limit=24`, {
          signal: controller.signal,
        });
        const data = (await res.json()) as {
          allItems?: LiveTrackPayload[];
          youtubeItems?: LiveTrackPayload[];
          spotifyItems?: LiveTrackPayload[];
          spotifyNote?: string;
          error?: string;
        };
        if (!res.ok) throw new Error(data.error || 'Music search failed');
        if (controller.signal.aborted) return;

        const mergedAll = (data.allItems ?? []).map(livePayloadToTrack);
        const yt = (data.youtubeItems ?? []).map(livePayloadToTrack);
        const sp = (data.spotifyItems ?? []).map(livePayloadToTrack);

        setAllLiveTracks(mergedAll);
        setYoutubeTracks(yt);
        setSpotifyTracks(sp);
        setSpotifyNote(data.spotifyNote ?? null);
        setLastSearchedQuery(q);

        const registerBatch = [...mergedAll, ...yt, ...sp];
        if (registerBatch.length > 0) {
          registerLiveTracks(registerBatch);
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setLiveError(err instanceof Error ? err.message : 'Unable to complete live music search.');
      } finally {
        if (!controller.signal.aborted) {
          setLoadingLive(false);
        }
      }
    },
    [addSearchQuery, registerLiveTracks, showToast],
  );

  // Instant search-as-you-type across BOTH Spotify & YouTube Music
  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length < 2 || trimmed === lastSearchedQuery) return;
    const timer = window.setTimeout(() => {
      void runLiveSearch(trimmed, false);
    }, 440);
    return () => window.clearTimeout(timer);
  }, [query, lastSearchedQuery, runLiveSearch]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void runLiveSearch(query, true);
  };

  const handleSponsorBlockCheck = async (e: React.FormEvent) => {
    e.preventDefault();
    const id = videoIdInput.trim();
    if (!id) return;
    setSbLoading(true);
    setSbError(null);
    setSbSegments(null);
    try {
      const res = await fetch(`/api/sponsorblock/segments?videoId=${encodeURIComponent(id)}`);
      const data = await res.json();
      if (!res.ok) {
        setSbError(data.error || 'SponsorBlock lookup failed');
        return;
      }
      setSbSegments((data.segments ?? []) as SponsorSegment[]);
    } catch {
      setSbError('Unable to reach SponsorBlock service.');
    } finally {
      setSbLoading(false);
    }
  };

  const activeLiveList =
    sourceTab === 'all' ? allLiveTracks : sourceTab === 'youtube' ? youtubeTracks : spotifyTracks;

  return (
    <div className="space-y-7 pb-10">
      <div>
        <p className="text-xs uppercase tracking-widest text-cyan-300/75 font-medium">
          Unified Spotify + YouTube Music Search
        </p>
        <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-white mt-1">
          Find Any Song
        </h1>
      </div>

      {/* Unified Live Search Bar */}
      <form onSubmit={handleSubmit} className="flex flex-col sm:flex-row gap-2.5">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-white/45 absolute left-4 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search any song, artist, remix, album, or lyric on Spotify & YouTube Music..."
            className="w-full h-12 pl-11 pr-10 rounded-2xl liquid-glass text-sm text-white placeholder:text-white/40 focus:outline-none focus:border-cyan-300/40 transition"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                setLastSearchedQuery('');
              }}
              className="absolute right-3 top-1/2 -translate-y-1/2 w-6 h-6 rounded-md hover:bg-white/10 flex items-center justify-center text-white/50"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <button
          type="submit"
          disabled={loadingLive || !query.trim()}
          className="h-12 px-5 rounded-2xl bg-white text-black font-semibold text-xs flex items-center justify-center gap-2 hover:bg-white/90 transition active:scale-95 whitespace-nowrap shrink-0 disabled:opacity-45"
        >
          {loadingLive ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
          Search Both
        </button>
      </form>

      {/* Recent Searches */}
      {searchHistory.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-white/40 mr-1">Recent:</span>
          {searchHistory.map((item) => (
            <button
              key={item}
              type="button"
              onClick={() => {
                setQuery(item);
                void runLiveSearch(item, true);
              }}
              className="px-2.5 py-1 rounded-lg bg-white/[0.05] hover:bg-white/[0.12] border border-white/[0.08] text-white/75 hover:text-white transition"
            >
              {item}
            </button>
          ))}
          <button
            type="button"
            onClick={clearSearchHistory}
            className="text-white/40 hover:text-white flex items-center gap-1 ml-1"
          >
            <Trash2 className="w-3 h-3" />
            Clear
          </button>
        </div>
      )}

      {/* Source Tabs */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
        <button
          type="button"
          onClick={() => setSourceTab('all')}
          className={`h-9 px-4 rounded-xl text-xs font-medium flex items-center gap-1.5 transition whitespace-nowrap shrink-0 ${
            sourceTab === 'all'
              ? 'bg-white text-black font-semibold shadow-sm'
              : 'liquid-glass-subtle text-white/70 hover:text-white'
          }`}
        >
          <Layers className="w-3.5 h-3.5" />
          All Sources {allLiveTracks.length > 0 ? `(${allLiveTracks.length})` : ''}
        </button>
        <button
          type="button"
          onClick={() => setSourceTab('youtube')}
          className={`h-9 px-4 rounded-xl text-xs font-medium flex items-center gap-1.5 transition whitespace-nowrap shrink-0 ${
            sourceTab === 'youtube'
              ? 'bg-white text-black font-semibold shadow-sm'
              : 'liquid-glass-subtle text-white/70 hover:text-white'
          }`}
        >
          <Youtube className="w-3.5 h-3.5" />
          YouTube Music {youtubeTracks.length > 0 ? `(${youtubeTracks.length})` : ''}
        </button>
        <button
          type="button"
          onClick={() => setSourceTab('spotify')}
          className={`h-9 px-4 rounded-xl text-xs font-medium flex items-center gap-1.5 transition whitespace-nowrap shrink-0 ${
            sourceTab === 'spotify'
              ? 'bg-white text-black font-semibold shadow-sm'
              : 'liquid-glass-subtle text-white/70 hover:text-white'
          }`}
        >
          <Globe className="w-3.5 h-3.5" />
          Spotify {spotifyTracks.length > 0 ? `(${spotifyTracks.length})` : ''}
        </button>
        <button
          type="button"
          onClick={() => setSourceTab('library')}
          className={`h-9 px-4 rounded-xl text-xs font-medium transition whitespace-nowrap shrink-0 ${
            sourceTab === 'library'
              ? 'bg-white text-black font-semibold shadow-sm'
              : 'liquid-glass-subtle text-white/70 hover:text-white'
          }`}
        >
          Library ({filteredLocal.length})
        </button>
      </div>

      {liveError && (
        <div className="liquid-glass-subtle rounded-xl px-4 py-3 border-amber-400/25 text-xs text-amber-200">
          {liveError}
        </div>
      )}

      {(sourceTab === 'spotify' || sourceTab === 'all') && spotifyNote && (
        <p className="text-xs text-white/50">{spotifyNote}</p>
      )}

      {/* Live Combined / YouTube Music / Spotify Results */}
      {sourceTab !== 'library' ? (
        <section key={sourceTab} className="space-y-3 animate-panel-enter">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-lg font-semibold text-white">
              {sourceTab === 'all'
                ? 'Combined Spotify & YouTube Music'
                : sourceTab === 'youtube'
                  ? 'YouTube Music Results'
                  : 'Spotify Results'}
            </h2>
            {activeLiveList.length > 0 && (
              <button
                type="button"
                onClick={() => playQueue(activeLiveList, 0)}
                className="h-8 px-3.5 rounded-xl bg-white text-black font-semibold text-xs flex items-center gap-1.5 hover:bg-white/90 transition active:scale-95"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                Play All
              </button>
            )}
          </div>

          <div className="liquid-glass rounded-2xl p-2 space-y-0.5">
            {loadingLive ? (
              <div className="py-12 flex items-center justify-center gap-2.5 text-sm text-white/65">
                <Loader2 className="w-4 h-4 text-cyan-300 animate-spin" />
                Searching Spotify &amp; YouTube Music in parallel...
              </div>
            ) : activeLiveList.length === 0 ? (
              <div className="py-12 text-center space-y-4">
                <p className="text-sm text-white/60">
                  Start typing any song, artist, album, or remix to pull live streams &amp; album covers from both Spotify and YouTube Music.
                </p>
                <div className="flex flex-wrap justify-center gap-2">
                  {['Daft Punk', 'The Weeknd', 'Frank Ocean', 'SZA', 'Travis Scott', 'Billie Eilish'].map((sample) => (
                    <button
                      key={sample}
                      type="button"
                      onClick={() => {
                        setQuery(sample);
                        void runLiveSearch(sample, true);
                      }}
                      className="cyanide-interactive px-3.5 py-1.5 rounded-xl bg-white/[0.08] hover:bg-white/[0.16] text-xs text-white"
                    >
                      Try &ldquo;{sample}&rdquo;
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              activeLiveList.map((track, idx) => (
                <div
                  key={track.id}
                  style={{ animationDelay: `${Math.min(idx * 25, 250)}ms` }}
                  className="animate-card-enter"
                >
                  <TrackRow track={track} queueContext={activeLiveList} index={idx} />
                </div>
              ))
            )}
          </div>
        </section>
      ) : (
        <div key="library-tab" className="space-y-6 animate-panel-enter">
          {/* Moods & Genres Grid */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold text-white">Moods &amp; Genres</h2>
              {selectedGenre && (
                <button
                  type="button"
                  onClick={() => setSelectedGenre(null)}
                  className="text-xs text-cyan-300 hover:text-white"
                >
                  Reset Filter ({selectedGenre})
                </button>
              )}
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {MOOD_GENRES.map((cat) => {
                const active = selectedGenre === cat.name;
                return (
                  <button
                    key={cat.name}
                    type="button"
                    onClick={() => setSelectedGenre(active ? null : cat.name)}
                    style={{
                      background: `linear-gradient(135deg, ${cat.color}44 0%, rgba(16,20,31,0.75) 100%)`,
                    }}
                    className={`cyanide-interactive rounded-2xl p-4 text-left border ${
                      active ? 'border-white/50 scale-[1.01]' : 'border-white/10 hover:border-white/25'
                    }`}
                  >
                    <p className="font-display font-semibold text-sm text-white">{cat.name}</p>
                    <p className="text-[11px] text-white/55 mt-1">Filter genre</p>
                  </button>
                );
              })}
            </div>
          </section>

          <section className="space-y-3">
            <div className="flex items-baseline justify-between">
              <h2 className="font-display text-lg font-semibold text-white">Library &amp; Masters</h2>
              <span className="text-xs font-mono-tech text-white/45">{filteredLocal.length} tracks</span>
            </div>
            <div className="liquid-glass rounded-2xl p-2 space-y-0.5">
              {filteredLocal.map((track, idx) => (
                <TrackRow key={track.id} track={track} queueContext={filteredLocal} index={idx} />
              ))}
            </div>
          </section>
        </div>
      )}

      {/* SponsorBlock Segment Inspector */}
      <section className="liquid-glass rounded-2xl p-5 space-y-3">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-cyan-300" />
          <h2 className="font-display text-base font-semibold text-white">SponsorBlock Skip Inspector</h2>
        </div>
        <p className="text-xs text-white/55">
          Query live community non-music intro/outro skip segments for any 11-character YouTube Video ID.
        </p>
        <form onSubmit={handleSponsorBlockCheck} className="flex gap-2 max-w-md">
          <input
            type="text"
            value={videoIdInput}
            onChange={(e) => setVideoIdInput(e.target.value)}
            maxLength={11}
            placeholder="e.g. J7p4bzqLvCw"
            className="flex-1 h-9 px-3 rounded-xl bg-white/[0.06] border border-white/12 font-mono-tech text-xs text-white placeholder:font-sans placeholder:text-white/35 focus:outline-none"
          />
          <button
            type="submit"
            disabled={sbLoading || videoIdInput.trim().length !== 11}
            className="h-9 px-4 rounded-xl bg-white text-black font-semibold text-xs disabled:opacity-40 whitespace-nowrap"
          >
            {sbLoading ? 'Checking...' : 'Check Segments'}
          </button>
        </form>
        {sbError && <p className="text-xs text-amber-200">{sbError}</p>}
        {sbSegments && (
          <div className="text-xs text-white/75 space-y-1">
            {sbSegments.length === 0 ? (
              <p className="text-white/50">No skip segments registered for this video ID.</p>
            ) : (
              sbSegments.map((seg, i) => (
                <p key={i} className="font-mono-tech">
                  {seg.category}: {formatDuration(seg.segment[0])} → {formatDuration(seg.segment[1])}
                </p>
              ))
            )}
          </div>
        )}
      </section>
    </div>
  );
};
