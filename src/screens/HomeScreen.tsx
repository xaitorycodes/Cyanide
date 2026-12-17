import React, { useMemo, useState } from 'react';
import { Loader2, Mic, Pause, Play, Radio, Shuffle, Sliders, Sparkles, UserPlus } from 'lucide-react';
import { useYuma } from '../context/YumaContext';
import { useCatalogNav } from '../context/CatalogNavContext';
import type { HomeMoodChip, Track } from '../types/music';
import { ArtworkTile } from '../components/ArtworkTile';
import { TrackRow } from '../components/TrackRow';
import { AiSimilarTracksPanel } from '../components/AiSimilarTracksPanel';

const MOOD_CHIPS: HomeMoodChip[] = ['All', 'Relax', 'Focus', 'Energize', 'Workout', 'Commute'];

const stagger = (i: number) => ({ ['--i' as string]: i }) as React.CSSProperties;

interface MediaCardProps {
  title: string;
  subtitle: string;
  artworkUrl?: string;
  track?: Track;
  accentColor?: string;
  secondaryColor?: string;
  round?: boolean;
  active?: boolean;
  playing?: boolean;
  onPlay: () => void;
  onOpen?: () => void;
  style?: React.CSSProperties;
}

const MediaCard: React.FC<MediaCardProps> = ({
  title,
  subtitle,
  artworkUrl,
  track,
  accentColor,
  secondaryColor,
  round,
  active,
  playing,
  onPlay,
  onOpen,
  style,
}) => (
  <div
    role="button"
    tabIndex={0}
    onClick={onOpen ?? onPlay}
    onKeyDown={(e) => e.key === 'Enter' && (onOpen ?? onPlay)()}
    style={style}
    className="group card-lift rounded-xl p-3 bg-white/[0.03] cursor-pointer text-left outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/60"
  >
    <div className="relative mb-3">
      <ArtworkTile
        track={track}
        artworkUrl={artworkUrl}
        accentColor={accentColor}
        secondaryColor={secondaryColor}
        styleVariant={track ? undefined : 'prism'}
        title={title}
        className="w-full aspect-square shadow-[0_12px_30px_-10px_rgba(0,0,0,0.8)]"
        roundedClass={round ? 'rounded-full' : 'rounded-lg'}
      />
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onPlay();
        }}
        aria-label={`Play ${title}`}
        className={`play-fab absolute bottom-2 right-2 ${active ? 'is-visible' : ''}`}
      >
        {active && playing ? (
          <Pause className="w-5 h-5 fill-current" />
        ) : (
          <Play className="w-5 h-5 fill-current ml-0.5" />
        )}
      </button>
    </div>
    <p className={`text-[15px] font-bold truncate ${active ? 'text-cyan-300' : 'text-white'}`}>{title}</p>
    <p className="text-[13px] text-white/55 truncate mt-0.5">{subtitle}</p>
  </div>
);

const Shelf: React.FC<{ title: string; action?: React.ReactNode; children: React.ReactNode }> = ({
  title,
  action,
  children,
}) => (
  <section className="animate-fade-up">
    <div className="flex items-end justify-between mb-1">
      <h2 className="section-title">{title}</h2>
      {action}
    </div>
    <div className="shelf stagger">{children}</div>
  </section>
);

export const HomeScreen: React.FC = () => {
  const {
    tracks,
    allTracks,
    history,
    liveTrendingTracks,
    trendingLoading,
    playlists,
    connectedAccounts,
    appearance,
    updateAppearance,
    playTrack,
    playQueue,
    togglePlayPause,
    isPlaying,
    setActiveTab,
    setRecapOpen,
    setSetupWizardOpen,
    currentTrack,
    activeAccentColor,
    activeSecondaryColor,
  } = useYuma();
  const { openLocalPlaylist } = useCatalogNav();

  const [selectedMood, setSelectedMood] = useState<HomeMoodChip>('All');
  const [hoverColor, setHoverColor] = useState<string | null>(null);

  const greeting = useMemo(() => {
    const hr = new Date().getHours();
    if (hr < 5) return 'Good night';
    if (hr < 12) return 'Good morning';
    if (hr < 18) return 'Good afternoon';
    return 'Good evening';
  }, []);

  const trackMap = useMemo(() => {
    const m = new Map<string, Track>();
    allTracks.forEach((t) => m.set(t.id, t));
    tracks.forEach((t) => m.set(t.id, t));
    return m;
  }, [allTracks, tracks]);

  const syncedPlaylists = useMemo(
    () => playlists.filter((p) => p.source === 'yt_music' || p.source === 'spotify'),
    [playlists],
  );

  // Most popular first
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

  // Quick picks: tracks from the user's own playlists, otherwise the top 6
  const quickPicks = useMemo(() => {
    if (syncedPlaylists.length > 0) {
      const seen = new Set<string>();
      const personal: Track[] = [];
      for (const pl of syncedPlaylists) {
        for (const id of pl.trackIds) {
          if (seen.has(id)) continue;
          const found = trackMap.get(id);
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
  }, [syncedPlaylists, trackMap, popularRankedTracks]);

  const recentlyPlayed = useMemo(() => {
    const seen = new Set<string>();
    const list: Track[] = [];
    for (const entry of [...history].sort((a, b) => b.playedAt - a.playedAt)) {
      if (seen.has(entry.trackId)) continue;
      const t = trackMap.get(entry.trackId);
      if (!t) continue;
      seen.add(entry.trackId);
      list.push(t);
      if (list.length >= 12) break;
    }
    return list;
  }, [history, trackMap]);

  const resolvePlaylist = (ids: string[]) =>
    ids.map((id) => trackMap.get(id)).filter((t): t is Track => Boolean(t));

  const handleShufflePlay = () => {
    const pool = syncedPlaylists.length > 0 && quickPicks.length > 0 ? quickPicks : popularRankedTracks;
    if (pool.length === 0) return;
    const shuffled = [...pool].sort(() => Math.random() - 0.5);
    playQueue(shuffled, 0);
  };

  const playOrToggle = (track: Track, list: Track[]) => {
    if (currentTrack?.id === track.id) togglePlayPause();
    else playTrack(track, list);
  };

  const heroColor = hoverColor ?? activeAccentColor;
  const hasAccount = Boolean(connectedAccounts.google || connectedAccounts.spotify);

  return (
    <div className="relative space-y-8 sm:space-y-10">
      {/* Contained atmospheric top glow (tints softly to hovered quick pick) */}
      <div
        className="pointer-events-none absolute -top-6 -inset-x-6 h-[280px] -z-10 transition-[background] duration-700 opacity-55"
        style={{
          background: `radial-gradient(ellipse 75% 85% at 20% 0%, ${heroColor}55 0%, ${activeSecondaryColor}18 45%, transparent 75%)`,
        }}
      />

      <header className="space-y-4 pt-1">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="animate-fade-up min-w-0">
            <h1 className="font-display text-3xl sm:text-4xl font-extrabold tracking-tight text-white">
              {greeting}
            </h1>
          </div>
          <div className="flex flex-wrap items-center gap-2 animate-fade-up" style={{ animationDelay: '60ms' }}>
            <button
              type="button"
              onClick={handleShufflePlay}
              disabled={popularRankedTracks.length === 0 && quickPicks.length === 0}
              className="btn-primary h-9 sm:h-10 px-4 text-xs sm:text-sm"
            >
              <Shuffle className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
              Shuffle
            </button>
            <button type="button" onClick={() => setRecapOpen(true)} className="btn-ghost h-9 sm:h-10 px-3.5 text-xs sm:text-sm">
              <Sparkles className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
              Recap
            </button>
            {!hasAccount && (
              <button type="button" onClick={() => setSetupWizardOpen(true)} className="btn-ghost h-9 sm:h-10 px-3.5 text-xs sm:text-sm">
                <UserPlus className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                Connect
              </button>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar animate-fade-up" style={{ animationDelay: '120ms' }}>
          {MOOD_CHIPS.map((mood) => (
            <button
              key={mood}
              type="button"
              onClick={() => setSelectedMood(mood)}
              className={`chip shrink-0 ${selectedMood === mood ? 'chip-active' : ''}`}
            >
              {mood}
            </button>
          ))}
          <span className="w-px h-5 bg-white/15 mx-1 shrink-0" />
          <button
            type="button"
            onClick={() => updateAppearance({ homeFeedMode: 'yuma' })}
            className={`chip shrink-0 ${appearance.homeFeedMode === 'yuma' ? 'chip-active' : ''}`}
          >
            Charts
          </button>
          <button
            type="button"
            onClick={() => updateAppearance({ homeFeedMode: 'spotify' })}
            className={`chip shrink-0 ${appearance.homeFeedMode === 'spotify' ? 'chip-active' : ''}`}
          >
            Spotify
          </button>
        </div>
      </header>

      {/* Quick picks */}
      {trendingLoading && quickPicks.length === 0 ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="h-16 rounded-xl cy-skeleton" style={{ animationDelay: `${i * 80}ms` }} />
          ))}
          <p className="sr-only">
            <Loader2 className="w-4 h-4" /> Loading
          </p>
        </div>
      ) : quickPicks.length === 0 ? (
        <div className="surface-card p-10 text-center space-y-4 animate-fade-up">
          <p className="font-display text-2xl font-extrabold text-white">Let's find you some music</p>
          <p className="text-sm text-white/60">Search for a song or bring in your playlists.</p>
          <div className="flex items-center justify-center gap-2.5">
            <button type="button" onClick={() => setActiveTab('search')} className="btn-primary">
              Search
            </button>
            <button type="button" onClick={() => setSetupWizardOpen(true)} className="btn-ghost">
              Import playlists
            </button>
          </div>
        </div>
      ) : (
        <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3 stagger" onMouseLeave={() => setHoverColor(null)}>
          {quickPicks.map((track, idx) => {
            const active = currentTrack?.id === track.id;
            return (
              <div
                key={track.id}
                role="button"
                tabIndex={0}
                style={stagger(idx)}
                onMouseEnter={() => setHoverColor(track.accentColor)}
                onClick={() => playOrToggle(track, quickPicks)}
                onKeyDown={(e) => e.key === 'Enter' && playOrToggle(track, quickPicks)}
                className={`group relative h-16 flex items-center gap-3 rounded-lg overflow-hidden cursor-pointer transition-colors duration-200 ${
                  active ? 'bg-white/[0.16]' : 'bg-white/[0.08] hover:bg-white/[0.16]'
                }`}
              >
                <ArtworkTile track={track} className="w-16 h-16 shadow-[4px_0_16px_rgba(0,0,0,0.4)]" roundedClass="rounded-none" />
                <p className={`flex-1 min-w-0 pr-16 text-[15px] font-bold truncate ${active ? 'text-cyan-300' : 'text-white'}`}>
                  {track.title}
                </p>
                {active && isPlaying && (
                  <span className="eq-bars text-cyan-300 absolute right-5 group-hover:opacity-0 transition" aria-hidden>
                    <span />
                    <span />
                    <span />
                    <span />
                  </span>
                )}
                <span className="play-fab absolute right-2 !w-10 !h-10" aria-hidden>
                  {active && isPlaying ? <Pause className="w-4 h-4 fill-current" /> : <Play className="w-4 h-4 fill-current ml-0.5" />}
                </span>
              </div>
            );
          })}
        </section>
      )}

      {syncedPlaylists.length > 0 && (
        <Shelf
          title="Your playlists"
          action={
            <button
              type="button"
              onClick={() => setActiveTab('library')}
              className="text-sm font-bold text-white/55 hover:text-white hover:underline transition"
            >
              Show all
            </button>
          }
        >
          {syncedPlaylists.slice(0, 16).map((pl, idx) => {
            const plTracks = resolvePlaylist(pl.trackIds);
            return (
              <MediaCard
                key={pl.id}
                style={stagger(idx)}
                title={pl.name}
                subtitle={`${pl.source === 'yt_music' ? 'YouTube Music' : 'Spotify'} · ${plTracks.length} songs`}
                artworkUrl={pl.artworkUrl || plTracks[0]?.artworkUrl}
                accentColor={pl.accentColor}
                secondaryColor={pl.secondaryColor}
                onOpen={() => openLocalPlaylist(pl.id)}
                onPlay={() => plTracks.length > 0 && playQueue(plTracks, 0)}
              />
            );
          })}
        </Shelf>
      )}

      {recentlyPlayed.length > 0 && (
        <Shelf title="Recently played">
          {recentlyPlayed.map((track, idx) => (
            <MediaCard
              key={track.id}
              style={stagger(idx)}
              track={track}
              title={track.title}
              subtitle={track.artist}
              active={currentTrack?.id === track.id}
              playing={isPlaying}
              onPlay={() => playOrToggle(track, recentlyPlayed)}
            />
          ))}
        </Shelf>
      )}

      {popularRankedTracks.length > 6 && (
        <Shelf title={selectedMood === 'All' ? 'Top songs right now' : `${selectedMood} picks`}>
          {popularRankedTracks.slice(0, 20).map((track, idx) => (
            <MediaCard
              key={track.id}
              style={stagger(idx)}
              track={track}
              title={track.title}
              subtitle={track.artist}
              active={currentTrack?.id === track.id}
              playing={isPlaying}
              onPlay={() => playOrToggle(track, popularRankedTracks)}
            />
          ))}
        </Shelf>
      )}

      {currentTrack && (
        <section className="animate-fade-up">
          <AiSimilarTracksPanel compact />
        </section>
      )}

      {/* Studio & Social shortcuts (refined obsidian cards) */}
      <section className="grid grid-cols-1 sm:grid-cols-3 gap-3.5 stagger">
        {[
          { tab: 'audiolab' as const, title: 'Audio Lab', text: 'EQ, spatial effects & crossfade', icon: Sliders, accent: '#38e8ff' },
          { tab: 'together' as const, title: 'Listen Together', text: 'Sync playback with friends', icon: Radio, accent: '#34d399' },
          { tab: 'recognize' as const, title: 'Identify', text: "Find what's playing nearby", icon: Mic, accent: '#a78bfa' },
        ].map((tile, idx) => {
          const Icon = tile.icon;
          return (
            <button
              key={tile.tab}
              type="button"
              style={{
                ...stagger(idx),
                background: `linear-gradient(145deg, ${tile.accent}1a 0%, rgba(16, 19, 29, 0.9) 70%)`,
                borderColor: `${tile.accent}2c`,
              }}
              onClick={() => setActiveTab(tile.tab)}
              className="group card-lift relative h-24 sm:h-28 rounded-2xl p-4 sm:p-5 text-left overflow-hidden border transition-all"
            >
              <div className="relative z-10 flex flex-col justify-between h-full">
                <span
                  className="w-8 h-8 rounded-lg flex items-center justify-center bg-white/[0.07]"
                  style={{ color: tile.accent }}
                >
                  <Icon className="w-4 h-4" />
                </span>
                <div>
                  <h3 className="font-display text-base sm:text-lg font-bold text-white leading-tight">{tile.title}</h3>
                  <p className="text-xs text-white/55 mt-0.5 truncate">{tile.text}</p>
                </div>
              </div>
              <Icon
                className="absolute -right-2 -bottom-2 w-20 h-20 opacity-[0.08] rotate-[14deg] transition-transform duration-500 group-hover:rotate-[6deg] group-hover:scale-110"
                style={{ color: tile.accent }}
              />
            </button>
          );
        })}
      </section>

      {/* Charts */}
      {popularRankedTracks.length > 0 && (
        <section className="animate-fade-up">
          <div className="flex items-end justify-between mb-3">
            <h2 className="section-title">Charts{selectedMood !== 'All' ? ` · ${selectedMood}` : ''}</h2>
            <span className="text-xs text-white/45">{popularRankedTracks.length} songs</span>
          </div>
          <div className="hidden lg:flex items-center gap-3 px-3 pb-2 mb-1 border-b border-white/[0.07] text-xs font-semibold text-white/45">
            <span className="w-6 text-center">#</span>
            <span className="w-10" />
            <span className="flex-1">Title</span>
            <span className="w-[28%]">Album</span>
            <span className="w-[150px]" />
          </div>
          <div className="space-y-0.5">
            {popularRankedTracks.map((track, idx) => (
              <TrackRow key={track.id} track={track} queueContext={popularRankedTracks} index={idx} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
};
