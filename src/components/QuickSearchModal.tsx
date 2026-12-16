import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AudioLines,
  BarChart3,
  Compass,
  Home,
  Library,
  Loader2,
  Mic,
  Play,
  Radio,
  Search,
  Settings,
  Sliders,
  X,
} from 'lucide-react';
import { useYuma } from '../context/YumaContext';
import { SOUND_PROFILES } from '../data/catalog';
import type { NavTab, Track } from '../types/music';
import { livePayloadToTrack, type LiveTrackPayload } from '../utils/liveTrack';
import { ArtworkTile } from './ArtworkTile';

const NAV_COMMANDS: { id: NavTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'home', label: 'Go to Home Feed', icon: Home },
  { id: 'search', label: 'Go to Explore & Search', icon: Compass },
  { id: 'library', label: 'Go to Library & Offline Cache', icon: Library },
  { id: 'audiolab', label: 'Go to Audio Lab & 3D Stage', icon: Sliders },
  { id: 'together', label: 'Go to Music Together Rooms', icon: Radio },
  { id: 'recognize', label: 'Go to Music Recognition', icon: Mic },
  { id: 'stats', label: 'Go to Listening Stats', icon: BarChart3 },
  { id: 'settings', label: 'Go to Settings & Integrations', icon: Settings },
];

export const QuickSearchModal: React.FC = () => {
  const {
    quickSearchOpen,
    setQuickSearchOpen,
    tracks,
    registerLiveTracks,
    playTrack,
    setActiveTab,
    applySoundProfile,
  } = useYuma();

  const [query, setQuery] = useState('');
  const [liveResults, setLiveResults] = useState<Track[]>([]);
  const [liveLoading, setLiveLoading] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (quickSearchOpen) {
      setQuery('');
      setLiveResults([]);
      window.setTimeout(() => inputRef.current?.focus(), 40);
    }
  }, [quickSearchOpen]);

  // Live combined Spotify + YouTube Music search right inside Ctrl+K command palette
  useEffect(() => {
    const trimmed = query.trim();
    if (!quickSearchOpen || trimmed.length < 2) {
      setLiveResults([]);
      setLiveLoading(false);
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setLiveLoading(true);
      fetch(`/api/music/search?q=${encodeURIComponent(trimmed)}&limit=8`, {
        signal: controller.signal,
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((data: { allItems?: LiveTrackPayload[] } | null) => {
          if (controller.signal.aborted) return;
          const converted = (data?.allItems ?? []).slice(0, 8).map(livePayloadToTrack);
          setLiveResults(converted);
          if (converted.length > 0) registerLiveTracks(converted);
        })
        .catch(() => {
          // ignore abort/network error
        })
        .finally(() => {
          if (!controller.signal.aborted) setLiveLoading(false);
        });
    }, 320);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, quickSearchOpen, registerLiveTracks]);

  const q = query.trim().toLowerCase();

  const matchedTracks = useMemo(() => {
    if (!q) return tracks.slice(0, 5);
    return tracks
      .filter(
        (t) =>
          t.title.toLowerCase().includes(q) ||
          t.artist.toLowerCase().includes(q) ||
          t.album.toLowerCase().includes(q) ||
          t.genre.toLowerCase().includes(q),
      )
      .slice(0, 5);
  }, [tracks, q]);

  const matchedNav = useMemo(() => {
    if (!q) return NAV_COMMANDS.slice(0, 4);
    return NAV_COMMANDS.filter((n) => n.label.toLowerCase().includes(q));
  }, [q]);

  const matchedProfiles = useMemo(() => {
    if (!q) return SOUND_PROFILES.slice(0, 3);
    return SOUND_PROFILES.filter(
      (p) => p.name.toLowerCase().includes(q) || p.subtitle.toLowerCase().includes(q),
    );
  }, [q]);

  if (!quickSearchOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/65 backdrop-blur-md flex items-start justify-center pt-[10vh] px-4 animate-backdrop-enter"
      onClick={() => setQuickSearchOpen(false)}
    >
      <div
        className="animate-modal-enter liquid-glass rounded-2xl w-full max-w-xl overflow-hidden shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 px-4 py-3.5 border-b border-white/10">
          {liveLoading ? (
            <Loader2 className="w-4 h-4 text-cyan-300 animate-spin shrink-0" />
          ) : (
            <Search className="w-4 h-4 text-white/50 shrink-0" />
          )}
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search any song on Spotify & YouTube Music, or jump to a screen..."
            className="flex-1 bg-transparent text-sm text-white placeholder:text-white/40 focus:outline-none"
          />
          <button
            type="button"
            onClick={() => setQuickSearchOpen(false)}
            className="w-7 h-7 rounded-lg hover:bg-white/10 flex items-center justify-center text-white/55 hover:text-white"
            aria-label="Close quick search"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-[62vh] overflow-y-auto p-2 space-y-3">
          {liveResults.length > 0 && (
            <div>
              <p className="px-3 py-1 text-[11px] font-medium uppercase tracking-wider text-cyan-300/80">
                Spotify &amp; YouTube Music Live
              </p>
              {liveResults.map((track) => (
                <button
                  key={track.id}
                  type="button"
                  onClick={() => {
                    playTrack(track, liveResults);
                    setQuickSearchOpen(false);
                  }}
                  className="w-full flex items-center gap-3 px-3 py-2 rounded-xl hover:bg-white/[0.08] text-left transition group"
                >
                  <ArtworkTile track={track} size="xs" />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-white truncate group-hover:text-cyan-200 transition">
                      {track.title}
                    </p>
                    <p className="text-xs text-white/50 truncate">
                      {track.artist} · {track.source === 'spotify' ? 'Spotify' : 'YouTube Music'}
                    </p>
                  </div>
                  <Play className="w-3.5 h-3.5 text-white/35 group-hover:text-white shrink-0" />
                </button>
              ))}
            </div>
          )}

          {matchedTracks.length > 0 && (
            <div>
              <p className="px-3 py-1 text-[11px] font-medium uppercase tracking-wider text-white/40">
                Library Tracks
              </p>
              {matchedTracks.map((track) => (
                <button
                  key={track.id}
                  type="button"
                  onClick={() => {
                    playTrack(track, tracks);
                    setQuickSearchOpen(false);
                  }}
                  className="w-full flex items-center gap-3 px-3 py-2 rounded-xl hover:bg-white/[0.08] text-left transition group"
                >
                  <ArtworkTile track={track} size="xs" />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-white truncate">{track.title}</p>
                    <p className="text-xs text-white/50 truncate">
                      {track.artist} · {track.codecLabel}
                    </p>
                  </div>
                  <Play className="w-3.5 h-3.5 text-white/35 group-hover:text-white shrink-0" />
                </button>
              ))}
            </div>
          )}

          {matchedNav.length > 0 && (
            <div>
              <p className="px-3 py-1 text-[11px] font-medium uppercase tracking-wider text-white/40">
                Navigation
              </p>
              {matchedNav.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setQuickSearchOpen(false);
                    }}
                    className="w-full flex items-center gap-3 px-3 py-2 rounded-xl hover:bg-white/[0.08] text-left text-sm text-white/85 hover:text-white transition"
                  >
                    <Icon className="w-4 h-4 text-white/55 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>
          )}

          {matchedProfiles.length > 0 && (
            <div>
              <p className="px-3 py-1 text-[11px] font-medium uppercase tracking-wider text-white/40">
                Audio Lab Profiles
              </p>
              {matchedProfiles.map((profile) => (
                <button
                  key={profile.id}
                  type="button"
                  onClick={() => {
                    applySoundProfile(profile.id);
                    setQuickSearchOpen(false);
                  }}
                  className="w-full flex items-center gap-3 px-3 py-2 rounded-xl hover:bg-white/[0.08] text-left transition"
                >
                  <AudioLines className="w-4 h-4 text-cyan-400 shrink-0" />
                  <div className="min-w-0">
                    <p className="text-sm text-white">{profile.name}</p>
                    <p className="text-xs text-white/45 truncate">{profile.subtitle}</p>
                  </div>
                </button>
              ))}
            </div>
          )}

          {!liveLoading &&
            liveResults.length === 0 &&
            matchedTracks.length === 0 &&
            matchedNav.length === 0 &&
            matchedProfiles.length === 0 && (
              <div className="py-10 text-center text-sm text-white/45">
                No matching tracks or commands for &ldquo;{query}&rdquo;
              </div>
            )}
        </div>
      </div>
    </div>
  );
};
