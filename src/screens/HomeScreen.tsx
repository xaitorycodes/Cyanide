import React, { useMemo, useState } from 'react';
import { Loader2, Mic, Play, Radio, Shuffle, Sliders, Sparkles, TrendingUp, Wand2 } from 'lucide-react';
import { useYuma } from '../context/YumaContext';
import type { HomeMoodChip } from '../types/music';
import { ArtworkTile } from '../components/ArtworkTile';
import { TrackRow } from '../components/TrackRow';
import { AiSimilarTracksPanel } from '../components/AiSimilarTracksPanel';

const MOOD_CHIPS: HomeMoodChip[] = ['All', 'Relax', 'Focus', 'Energize', 'Workout', 'Commute'];

export const HomeScreen: React.FC = () => {
  const {
    tracks,
    liveTrendingTracks,
    trendingLoading,
    playlists,
    connectedAccounts,
    appearance,
    updateAppearance,
    playTrack,
    playQueue,
    setActiveTab,
    setRecapOpen,
    setSetupWizardOpen,
    currentTrack,
    activeAccentColor,
    activeSecondaryColor,
  } = useYuma();

  const [selectedMood, setSelectedMood] = useState<HomeMoodChip>('All');

  const greeting = useMemo(() => {
    const hr = new Date().getHours();
    if (hr < 12) return 'Good morning';
    if (hr < 18) return 'Good afternoon';
    return 'Good evening';
  }, []);

  const syncedPlaylists = useMemo(
    () => playlists.filter((p) => p.source === 'yt_music' || p.source === 'spotify'),
    [playlists],
  );

  // Popular songs ranked highest first (real popularity score from global charts / Spotify)
  const popularRankedTracks = useMemo(() => {
    const sourcePool = liveTrendingTracks.length > 0 ? liveTrendingTracks : tracks;
    const byFeed =
      appearance.homeFeedMode === 'spotify'
        ? sourcePool.filter((t) => t.source === 'spotify' || t.source === 'flac' || t.source === 'yt_music')
        : sourcePool;
    const moodFiltered =
      selectedMood === 'All' ? byFeed : byFeed.filter((t) => t.moods.includes(selectedMood));
    const list = moodFiltered.length > 0 ? moodFiltered : byFeed;
    return [...list].sort((a, b) => (b.popularity ?? 0) - (a.popularity ?? 0));
  }, [liveTrendingTracks, tracks, appearance.homeFeedMode, selectedMood]);

  // If user imported their own playlists, pull their top tracks for Speed Dial; otherwise show #1–#6 global popular hits
  const speedDial = useMemo(() => {
    if (syncedPlaylists.length > 0) {
      const seen = new Set<string>();
      const personal: typeof tracks = [];
      for (const pl of syncedPlaylists) {
        for (const id of pl.trackIds) {
          if (seen.has(id)) continue;
          const found = tracks.find((t) => t.id === id);
          if (found) {
            seen.add(id);
            personal.push(found);
          }
          if (personal.length >= 6) break;
        }
        if (personal.length >= 6) break;
      }
      if (personal.length > 0) return personal;
    }
    return popularRankedTracks.slice(0, 6);
  }, [syncedPlaylists, tracks, popularRankedTracks]);

  const handleShufflePlay = () => {
    const pool = speedDial.length > 0 && syncedPlaylists.length > 0 ? speedDial : popularRankedTracks;
    if (pool.length === 0) return;
    const shuffled = [...pool].sort(() => Math.random() - 0.5);
    playQueue(shuffled, 0);
  };

  return (
    <div className="space-y-8 pb-10">
      {/* Hero Liquid Glass Header */}
      <section className="liquid-glass rounded-3xl p-6 sm:p-8 relative overflow-hidden">
        <div
          className="pointer-events-none absolute -right-16 -top-20 w-72 h-72 rounded-full blur-3xl opacity-30 transition-colors duration-1000"
          style={{ background: `linear-gradient(135deg, ${activeAccentColor}, ${activeSecondaryColor})` }}
        />

        <div className="relative flex flex-col lg:flex-row lg:items-end justify-between gap-6">
          <div className="space-y-2.5 max-w-xl">
            <p className="text-xs uppercase tracking-widest text-cyan-300/80 font-medium">
              {syncedPlaylists.length > 0
                ? 'Personalized Cyanide Feed'
                : appearance.homeFeedMode === 'yuma'
                  ? 'Popular Global Charts'
                  : 'Spotify & YouTube Discovery'}
            </p>
            <h1 className="font-display text-3xl sm:text-5xl font-bold tracking-tight text-white">
              {greeting}
            </h1>
            <p className="text-sm text-white/65 leading-relaxed">
              {syncedPlaylists.length > 0
                ? `Synced with your ${[connectedAccounts.google && 'YouTube', connectedAccounts.spotify && 'Spotify'].filter(Boolean).join(' & ') || 'personal'} playlists, synced lyrics, and 3D Audio Lab.`
                : 'Real popular hits ranked first, full-length YouTube & Spotify search, word-gliding lyrics, and 3D spatial audio.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={handleShufflePlay}
              disabled={popularRankedTracks.length === 0 && speedDial.length === 0}
              className="cyanide-interactive h-10 px-5 rounded-xl bg-white text-black font-semibold text-sm flex items-center gap-2 hover:bg-white/90 whitespace-nowrap disabled:opacity-40"
            >
              <Shuffle className="w-4 h-4" />
              Quick Mix
            </button>
            <button
              type="button"
              onClick={() => setSetupWizardOpen(true)}
              className="cyanide-interactive h-10 px-4 rounded-xl bg-cyan-400/15 hover:bg-cyan-400/25 border border-cyan-300/30 text-cyan-100 text-sm font-medium flex items-center gap-2 whitespace-nowrap"
            >
              <Wand2 className="w-4 h-4 text-cyan-300" />
              {syncedPlaylists.length > 0 ? 'Sync Playlists' : 'Connect Google / Spotify'}
            </button>
            <button
              type="button"
              onClick={() => setRecapOpen(true)}
              className="cyanide-interactive h-10 px-4 rounded-xl bg-white/[0.08] hover:bg-white/[0.15] border border-white/12 text-white text-sm font-medium flex items-center gap-2 whitespace-nowrap"
            >
              <Sparkles className="w-4 h-4 text-cyan-300" />
              Recap
            </button>

            {/* Dual Feed Switcher */}
            <div className="flex items-center p-1 rounded-xl bg-black/30 border border-white/10">
              <button
                type="button"
                onClick={() => updateAppearance({ homeFeedMode: 'yuma' })}
                className={`h-8 px-3 rounded-lg text-xs font-medium transition whitespace-nowrap ${
                  appearance.homeFeedMode === 'yuma' ? 'bg-white text-black' : 'text-white/65 hover:text-white'
                }`}
              >
                Popular Charts
              </button>
              <button
                type="button"
                onClick={() => updateAppearance({ homeFeedMode: 'spotify' })}
                className={`h-8 px-3 rounded-lg text-xs font-medium transition whitespace-nowrap ${
                  appearance.homeFeedMode === 'spotify' ? 'bg-white text-black' : 'text-white/65 hover:text-white'
                }`}
              >
                Spotify View
              </button>
            </div>
          </div>
        </div>

        {/* Mood Filters */}
        <div className="relative flex items-center gap-2 overflow-x-auto pt-6">
          {MOOD_CHIPS.map((mood) => (
            <button
              key={mood}
              type="button"
              onClick={() => setSelectedMood(mood)}
              className={`h-8 px-3.5 rounded-lg text-xs font-medium transition whitespace-nowrap shrink-0 active:scale-95 ${
                selectedMood === mood
                  ? 'bg-white text-black font-semibold'
                  : 'bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-white/75'
              }`}
            >
              {mood}
            </button>
          ))}
        </div>
      </section>

      {/* User's Synced YouTube & Spotify Playlists FIRST (replaces generic recommendations once connected) */}
      {syncedPlaylists.length > 0 && (
        <section className="space-y-3.5">
          <div className="flex items-baseline justify-between">
            <h2 className="font-display text-lg font-semibold text-white">Your Synced Playlists</h2>
            <button
              type="button"
              onClick={() => setActiveTab('library')}
              className="text-xs text-cyan-300 hover:text-cyan-200 transition"
            >
              Open Library
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {syncedPlaylists.slice(0, 8).map((pl) => {
              const plTracks = pl.trackIds
                .map((id) => tracks.find((t) => t.id === id))
                .filter((x): x is NonNullable<typeof x> => Boolean(x));
              return (
                <button
                  key={pl.id}
                  type="button"
                  onClick={() => {
                    if (plTracks.length > 0) playQueue(plTracks, 0);
                  }}
                  className="cyanide-interactive liquid-glass-subtle hover:bg-white/[0.08] rounded-2xl p-4 text-left space-y-3 group"
                >
                  <ArtworkTile
                    artworkUrl={pl.artworkUrl || plTracks[0]?.artworkUrl}
                    accentColor={pl.accentColor}
                    secondaryColor={pl.secondaryColor}
                    styleVariant="prism"
                    className="w-full aspect-square"
                  />
                  <div>
                    <p className="font-display font-semibold text-sm text-white truncate">{pl.name}</p>
                    <p className="text-xs text-white/50 truncate mt-0.5">
                      {plTracks.length} songs · {pl.source === 'yt_music' ? 'YouTube' : 'Spotify'}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Speed Dial 2x3 Grid (Your Music or #1-#6 Popular Hits) */}
      <section className="space-y-3.5">
        <div className="flex items-baseline justify-between">
          <h2 className="font-display text-lg font-semibold text-white flex items-center gap-2">
            <TrendingUp className="w-4 h-4 text-cyan-300" />
            {syncedPlaylists.length > 0 ? 'Jump Back Into Your Music' : 'Most Popular Right Now'}
          </h2>
          <span className="text-xs text-white/45">
            {syncedPlaylists.length > 0 ? 'From your synced playlists' : 'Ranked by global popularity'}
          </span>
        </div>

        {trendingLoading && speedDial.length === 0 ? (
          <div className="liquid-glass-subtle rounded-2xl p-10 flex items-center justify-center gap-3 text-sm text-white/60">
            <Loader2 className="w-4 h-4 animate-spin text-cyan-300" />
            Loading top global popular charts…
          </div>
        ) : speedDial.length === 0 ? (
          <div className="liquid-glass-subtle rounded-2xl p-8 text-center space-y-3">
            <p className="text-sm text-white/75">Search any song in Explore or import your YouTube / Spotify playlists to start listening.</p>
            <div className="flex items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => setActiveTab('search')}
                className="h-9 px-4 rounded-xl bg-white text-black font-semibold text-xs"
              >
                Explore Music
              </button>
              <button
                type="button"
                onClick={() => setSetupWizardOpen(true)}
                className="h-9 px-4 rounded-xl bg-white/10 hover:bg-white/15 text-white font-medium text-xs"
              >
                Import Playlists
              </button>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {speedDial.map((track, idx) => {
              const active = currentTrack?.id === track.id;
              return (
                <button
                  key={track.id}
                  type="button"
                  style={{ animationDelay: `${idx * 45}ms` }}
                  onClick={() => playTrack(track, speedDial)}
                  className={`animate-card-enter cyanide-interactive group liquid-glass-subtle rounded-2xl p-3 flex items-center gap-3.5 text-left hover:bg-white/[0.09] ${
                    active ? 'border-cyan-300/35 bg-white/[0.1]' : ''
                  }`}
                >
                  <ArtworkTile track={track} size="md" />
                  <div className="min-w-0 flex-1">
                    <p className={`text-sm font-semibold truncate ${active ? 'text-cyan-300' : 'text-white'}`}>
                      {syncedPlaylists.length === 0 ? `#${idx + 1} · ${track.title}` : track.title}
                    </p>
                    <p className="text-xs text-white/55 truncate mt-0.5">{track.artist}</p>
                    <p className="text-[11px] font-mono-tech text-white/40 truncate mt-1">
                      {track.codecLabel}
                    </p>
                  </div>
                  <div className="w-9 h-9 rounded-full bg-white text-black opacity-0 group-hover:opacity-100 scale-90 group-hover:scale-100 flex items-center justify-center transition-all duration-200 shrink-0">
                    <Play className="w-4 h-4 fill-current ml-0.5" />
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* Gemini AI Similar Songs Section */}
      {currentTrack && (
        <section className="liquid-glass rounded-3xl p-5 sm:p-6">
          <AiSimilarTracksPanel compact />
        </section>
      )}

      {/* Feature Shortcuts Row */}
      <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <button
          type="button"
          onClick={() => setActiveTab('audiolab')}
          className="cyanide-interactive liquid-glass-subtle hover:bg-white/[0.08] rounded-2xl p-5 text-left space-y-2"
        >
          <Sliders className="w-5 h-5 text-cyan-300" />
          <h3 className="font-display font-semibold text-base text-white">Audio Lab &amp; 3D Stage</h3>
          <p className="text-xs text-white/55 leading-relaxed">
            5-band parametric EQ, interactive soundstage positioning, and 12 Crossmix transitions.
          </p>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('together')}
          className="cyanide-interactive liquid-glass-subtle hover:bg-white/[0.08] rounded-2xl p-5 text-left space-y-2"
        >
          <Radio className="w-5 h-5 text-emerald-300" />
          <h3 className="font-display font-semibold text-base text-white">Music Together Rooms</h3>
          <p className="text-xs text-white/55 leading-relaxed">
            Host live synchronized listening sessions with shareable room codes and session chat.
          </p>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('recognize')}
          className="cyanide-interactive liquid-glass-subtle hover:bg-white/[0.08] rounded-2xl p-5 text-left space-y-2"
        >
          <Mic className="w-5 h-5 text-fuchsia-300" />
          <h3 className="font-display font-semibold text-base text-white">Music Recognition</h3>
          <p className="text-xs text-white/55 leading-relaxed">
            Sample live ambient audio through your Windows microphone with real-time FFT visualization.
          </p>
        </button>
      </section>

      {/* Popular Top Charts Tracklist */}
      {popularRankedTracks.length > 0 && (
        <section className="space-y-3">
          <div className="flex items-baseline justify-between">
            <h2 className="font-display text-lg font-semibold text-white">
              Popular Top Charts {selectedMood !== 'All' ? `· ${selectedMood}` : ''}
            </h2>
            <span className="text-xs font-mono-tech text-white/45">{popularRankedTracks.length} songs</span>
          </div>
          <div className="liquid-glass rounded-2xl p-2 space-y-0.5">
            {popularRankedTracks.map((track, idx) => (
              <TrackRow key={track.id} track={track} queueContext={popularRankedTracks} index={idx} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
};
