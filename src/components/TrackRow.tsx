import React, { useState } from 'react';
import {
  Ban,
  Check,
  Download,
  Heart,
  ListPlus,
  MoreHorizontal,
  Pause,
  Play,
  PlusCircle,
} from 'lucide-react';
import { useYuma } from '../context/YumaContext';
import type { Track } from '../types/music';
import { formatDuration } from '../utils/format';
import { ArtworkTile } from './ArtworkTile';

interface TrackRowProps {
  track: Track;
  queueContext?: Track[];
  /** Start a similar-songs radio instead of queueing the surrounding list */
  radio?: boolean;
  index?: number;
  trailingAction?: React.ReactNode;
}

export const TrackRow: React.FC<TrackRowProps> = ({
  track,
  queueContext,
  radio,
  index,
  trailingAction,
}) => {
  const {
    currentTrack,
    isPlaying,
    likedTrackIds,
    downloadedTrackIds,
    playlists,
    playTrack,
    playTrackWithRadio,
    togglePlayPause,
    toggleLike,
    toggleDownload,
    blockArtist,
    playNextInQueue,
    addToQueueEnd,
    addTrackToPlaylist,
  } = useYuma();

  const [menuOpen, setMenuOpen] = useState(false);

  const isCurrent = currentTrack?.id === track.id;
  const isLiked = likedTrackIds.includes(track.id);
  const isDownloaded = downloadedTrackIds.includes(track.id);

  const handlePlayClick = () => {
    if (isCurrent) {
      togglePlayPause();
    } else {
      if (radio) playTrackWithRadio(track);
      else playTrack(track, queueContext);
    }
  };

  return (
    <div
      onDoubleClick={handlePlayClick}
      className={`group relative flex items-center gap-3 px-3 py-2 rounded-lg transition-colors duration-150 ${
        isCurrent ? 'bg-white/[0.08]' : 'hover:bg-white/[0.06]'
      }`}
    >
      {typeof index === 'number' && (
        <button
          type="button"
          onClick={handlePlayClick}
          className="relative w-6 h-6 shrink-0 flex items-center justify-center"
          aria-label={isCurrent && isPlaying ? 'Pause' : `Play ${track.title}`}
        >
          {isCurrent && isPlaying ? (
            <span className="eq-bars text-cyan-300 group-hover:hidden" aria-hidden>
              <span />
              <span />
              <span />
              <span />
            </span>
          ) : (
            <span
              className={`text-sm font-mono-tech tabular-nums group-hover:hidden ${
                isCurrent ? 'text-cyan-300' : 'text-white/45'
              }`}
            >
              {index + 1}
            </span>
          )}
          {isCurrent && isPlaying ? (
            <Pause className="w-4 h-4 text-white fill-current hidden group-hover:block" />
          ) : (
            <Play className="w-4 h-4 text-white fill-current hidden group-hover:block" />
          )}
        </button>
      )}

      <button
        type="button"
        onClick={handlePlayClick}
        className="relative shrink-0 focus:outline-none"
        aria-label={`Play ${track.title}`}
      >
        <ArtworkTile track={track} className="w-10 h-10" roundedClass="rounded-md" />
        {typeof index !== 'number' && (
          <div className="absolute inset-0 rounded-md bg-black/50 opacity-0 group-hover:opacity-100 flex items-center justify-center transition">
            {isCurrent && isPlaying ? (
              <Pause className="w-4 h-4 text-white fill-current" />
            ) : (
              <Play className="w-4 h-4 text-white fill-current ml-0.5" />
            )}
          </div>
        )}
        {typeof index !== 'number' && isCurrent && isPlaying && (
          <div className="absolute inset-0 rounded-md bg-black/45 flex items-center justify-center group-hover:opacity-0 transition">
            <span className="eq-bars text-cyan-300" aria-hidden>
              <span />
              <span />
              <span />
              <span />
            </span>
          </div>
        )}
      </button>

      <button
        type="button"
        onClick={handlePlayClick}
        className="min-w-0 flex-1 text-left focus:outline-none"
      >
        <p
          className={`text-[15px] font-medium truncate transition-colors ${
            isCurrent ? 'text-cyan-300' : 'text-white'
          }`}
        >
          {track.title}
        </p>
        <p className="text-[13px] text-white/55 truncate group-hover:text-white/75 transition-colors">
          {track.artist}
        </p>
      </button>

      <p className="hidden lg:block w-[28%] min-w-0 truncate text-[13px] text-white/50 group-hover:text-white/70 transition-colors">
        {track.album}
      </p>

      <div className="flex items-center gap-1 shrink-0">
        <button
          type="button"
          onClick={() => toggleDownload(track.id)}
          className={`w-8 h-8 rounded-full flex items-center justify-center transition ${
            isDownloaded
              ? 'text-cyan-300 hover:bg-white/10'
              : 'text-white/35 opacity-0 group-hover:opacity-100 hover:text-white hover:bg-white/10'
          }`}
          title={isDownloaded ? 'Cached for offline' : 'Cache for offline'}
          aria-label={isDownloaded ? 'Remove offline cache' : 'Cache for offline'}
        >
          {isDownloaded ? <Check className="w-3.5 h-3.5" /> : <Download className="w-3.5 h-3.5" />}
        </button>

        <button
          type="button"
          onClick={() => toggleLike(track.id)}
          className={`w-8 h-8 rounded-full flex items-center justify-center transition active:scale-75 ${
            isLiked
              ? 'text-cyan-300'
              : 'text-white/45 opacity-0 group-hover:opacity-100 hover:text-white hover:scale-110'
          }`}
          aria-label={isLiked ? 'Unlike track' : 'Like track'}
        >
          <Heart className={`w-3.5 h-3.5 ${isLiked ? 'fill-current' : ''}`} />
        </button>

        <span className="hidden sm:inline-block w-11 text-right text-xs font-mono-tech text-white/45">
          {formatDuration(track.durationSec)}
        </span>

        {trailingAction}

        <div className="relative">
          <button
            type="button"
            onClick={() => setMenuOpen((v) => !v)}
            className="w-8 h-8 rounded-full flex items-center justify-center text-white/45 hover:text-white opacity-60 group-hover:opacity-100 transition"
            aria-label="Track options"
          >
            <MoreHorizontal className="w-4 h-4" />
          </button>

          {menuOpen && (
            <>
              <div className="fixed inset-0 z-30" onClick={() => setMenuOpen(false)} />
              <div className="animate-modal-enter absolute right-0 top-9 z-40 w-56 rounded-xl p-1.5 bg-[#1c1c24]/95 backdrop-blur-xl border border-white/10 shadow-2xl space-y-0.5 text-left">
                <button
                  type="button"
                  onClick={() => {
                    playNextInQueue(track);
                    setMenuOpen(false);
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg hover:bg-white/10 text-xs text-white/90"
                >
                  <Play className="w-3.5 h-3.5" />
                  Play Next
                </button>
                <button
                  type="button"
                  onClick={() => {
                    addToQueueEnd(track);
                    setMenuOpen(false);
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg hover:bg-white/10 text-xs text-white/90"
                >
                  <ListPlus className="w-3.5 h-3.5" />
                  Add to Queue
                </button>
                <button
                  type="button"
                  onClick={() => {
                    toggleDownload(track.id);
                    setMenuOpen(false);
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg hover:bg-white/10 text-xs text-white/90"
                >
                  <Download className="w-3.5 h-3.5" />
                  {isDownloaded ? 'Remove Offline Cache' : 'Save Offline'}
                </button>
                {playlists.length > 0 && (
                  <div className="border-t border-white/10 pt-1 mt-1">
                    <p className="px-3 py-1 text-[10px] uppercase tracking-wider text-white/40">
                      Add to Playlist
                    </p>
                    <div className="max-h-48 overflow-y-auto">
                      {playlists.map((pl) => (
                        <button
                          key={pl.id}
                          type="button"
                          onClick={() => {
                            addTrackToPlaylist(pl.id, track.id);
                            setMenuOpen(false);
                          }}
                          className="w-full flex items-center gap-2 px-3 py-1.5 rounded-lg hover:bg-white/10 text-xs text-white/80 truncate"
                        >
                          <PlusCircle className="w-3.5 h-3.5 shrink-0 text-white/50" />
                          <span className="truncate">{pl.name}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <div className="border-t border-white/10 pt-1 mt-1">
                  <button
                    type="button"
                    onClick={() => {
                      blockArtist(track.artist);
                      setMenuOpen(false);
                    }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg hover:bg-red-500/20 text-xs text-red-300"
                  >
                    <Ban className="w-3.5 h-3.5" />
                    Hide Artist &ldquo;{track.artist}&rdquo;
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
