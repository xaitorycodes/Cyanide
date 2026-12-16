import React, { useMemo, useRef, useState } from 'react';
import {
  Ban,
  Clock,
  Copy,
  Download,
  FileAudio,
  Heart,
  ListMusic,
  Play,
  Plus,
  Trash2,
  Upload,
  Wand2,
} from 'lucide-react';
import { useYuma } from '../context/YumaContext';
import { TrackRow } from '../components/TrackRow';
import { ArtworkTile } from '../components/ArtworkTile';
import { formatBytes, formatRelativeTime } from '../utils/format';

type LibrarySection = 'playlists' | 'liked' | 'downloads' | 'local' | 'history';

export const LibraryScreen: React.FC = () => {
  const {
    tracks,
    playlists,
    likedTrackIds,
    downloadedTrackIds,
    blockedArtists,
    history,
    addLocalFiles,
    createPlaylist,
    duplicatePlaylist,
    deletePlaylist,
    removeTrackFromPlaylist,
    playQueue,
    setActiveTab,
    setSetupWizardOpen,
    showToast,
  } = useYuma();

  const [section, setSection] = useState<LibrarySection>('playlists');
  const [selectedPlaylistId, setSelectedPlaylistId] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newTags, setNewTags] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const trackMap = useMemo(() => new Map(tracks.map((t) => [t.id, t])), [tracks]);
  const likedTracks = useMemo(
    () => likedTrackIds.map((id) => trackMap.get(id)).filter((t): t is NonNullable<typeof t> => Boolean(t)),
    [likedTrackIds, trackMap],
  );
  const downloadedTracks = useMemo(
    () => downloadedTrackIds.map((id) => trackMap.get(id)).filter((t): t is NonNullable<typeof t> => Boolean(t)),
    [downloadedTrackIds, trackMap],
  );
  const localTracks = useMemo(() => tracks.filter((t) => t.source === 'local'), [tracks]);

  const activePlaylist = playlists.find((p) => p.id === selectedPlaylistId) ?? playlists[0] ?? null;
  const activePlaylistTracks = useMemo(() => {
    if (!activePlaylist) return [];
    return activePlaylist.trackIds
      .map((id) => trackMap.get(id))
      .filter((t): t is NonNullable<typeof t> => Boolean(t));
  }, [activePlaylist, trackMap]);

  const handleCreatePlaylist = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    const tags = newTags
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const created = createPlaylist(newName, newDesc, tags);
    setSelectedPlaylistId(created.id);
    setNewName('');
    setNewDesc('');
    setNewTags('');
    setCreateOpen(false);
  };

  const handleExportM3u = () => {
    if (!activePlaylist) return;
    const lines = ['#EXTM3U', `#PLAYLIST:${activePlaylist.name}`];
    activePlaylistTracks.forEach((tr) => {
      lines.push(`#EXTINF:${tr.durationSec},${tr.artist} - ${tr.title}`);
      lines.push(`${tr.artist} - ${tr.title}.flac`);
    });
    const blob = new Blob([lines.join('\n')], { type: 'audio/x-mpegurl' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activePlaylist.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.m3u8`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`Exported "${activePlaylist.name}" as M3U8`);
  };

  return (
    <div className="space-y-6 pb-10">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs uppercase tracking-widest text-white/45 font-medium">
            Personal Collection
          </p>
          <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-white mt-1">
            Library
          </h1>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {blockedArtists.length > 0 && (
            <button
              type="button"
              onClick={() => setActiveTab('settings')}
              className="h-9 px-3 rounded-xl liquid-glass-subtle text-xs text-white/70 hover:text-white flex items-center gap-1.5 whitespace-nowrap"
            >
              <Ban className="w-3.5 h-3.5 text-amber-300" />
              {blockedArtists.length} Hidden
            </button>
          )}
          <button
            type="button"
            onClick={() => setSetupWizardOpen(true)}
            className="h-9 px-3.5 rounded-xl bg-cyan-400/15 hover:bg-cyan-400/25 border border-cyan-300/30 text-xs font-semibold text-cyan-100 flex items-center gap-1.5 transition whitespace-nowrap"
          >
            <Wand2 className="w-3.5 h-3.5 text-cyan-300" />
            Import YouTube / Spotify
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="h-9 px-3.5 rounded-xl bg-white/[0.1] hover:bg-white/[0.17] border border-white/15 text-xs font-semibold text-white flex items-center gap-1.5 transition whitespace-nowrap"
          >
            <Upload className="w-3.5 h-3.5" />
            Import Local Audio
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="audio/*,.flac,.mp3,.wav,.ogg,.m4a,.opus,.aac"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.length) {
                void addLocalFiles(e.target.files);
                setSection('local');
              }
              e.target.value = '';
            }}
          />
        </div>
      </div>

      {/* Section Tabs */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
        {(
          [
            { id: 'playlists', label: `Playlists (${playlists.length})`, icon: ListMusic },
            { id: 'liked', label: `Liked (${likedTracks.length})`, icon: Heart },
            { id: 'downloads', label: `Offline Cache (${downloadedTracks.length})`, icon: Download },
            { id: 'local', label: `Local Files (${localTracks.length})`, icon: FileAudio },
            { id: 'history', label: `History (${history.length})`, icon: Clock },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSection(tab.id)}
              className={`h-9 px-3.5 rounded-xl text-xs font-medium flex items-center gap-1.5 transition whitespace-nowrap shrink-0 ${
                section === tab.id
                  ? 'bg-white text-black font-semibold'
                  : 'liquid-glass-subtle text-white/70 hover:text-white'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Playlists */}
      {section === 'playlists' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-4 space-y-3">
            <button
              type="button"
              onClick={() => setCreateOpen((v) => !v)}
              className="w-full h-10 rounded-xl bg-white text-black font-semibold text-xs flex items-center justify-center gap-1.5 hover:bg-white/90 transition"
            >
              <Plus className="w-4 h-4" />
              New Playlist
            </button>

            {createOpen && (
              <form onSubmit={handleCreatePlaylist} className="liquid-glass rounded-2xl p-4 space-y-3">
                <input
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Playlist title"
                  required
                  className="w-full h-9 px-3 rounded-xl bg-white/[0.06] border border-white/12 text-xs text-white focus:outline-none"
                />
                <input
                  type="text"
                  value={newDesc}
                  onChange={(e) => setNewDesc(e.target.value)}
                  placeholder="Short description"
                  className="w-full h-9 px-3 rounded-xl bg-white/[0.06] border border-white/12 text-xs text-white focus:outline-none"
                />
                <input
                  type="text"
                  value={newTags}
                  onChange={(e) => setNewTags(e.target.value)}
                  placeholder="Tags (comma-separated)"
                  className="w-full h-9 px-3 rounded-xl bg-white/[0.06] border border-white/12 text-xs text-white focus:outline-none"
                />
                <button
                  type="submit"
                  className="w-full h-9 rounded-xl bg-white/[0.15] hover:bg-white/[0.22] text-xs font-semibold text-white"
                >
                  Create Playlist
                </button>
              </form>
            )}

            <div className="liquid-glass rounded-2xl p-2 space-y-1">
              {playlists.map((pl) => {
                const selected = activePlaylist?.id === pl.id;
                return (
                  <button
                    key={pl.id}
                    type="button"
                    onClick={() => setSelectedPlaylistId(pl.id)}
                    className={`w-full flex items-center gap-3 p-2.5 rounded-xl text-left transition ${
                      selected ? 'bg-white/[0.12]' : 'hover:bg-white/[0.06]'
                    }`}
                  >
                    <ArtworkTile
                      artworkUrl={pl.artworkUrl}
                      accentColor={pl.accentColor}
                      secondaryColor={pl.secondaryColor}
                      styleVariant="prism"
                      size="xs"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium text-white truncate">{pl.name}</p>
                      <p className="text-xs text-white/45 truncate">
                        {pl.trackIds.length} tracks · {pl.tags.join(' · ')}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="lg:col-span-8 liquid-glass rounded-2xl p-5 space-y-4">
            {activePlaylist ? (
              <>
                <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-white/[0.08]">
                  <div className="flex items-center gap-4 min-w-0">
                    <ArtworkTile
                      artworkUrl={activePlaylist.artworkUrl || activePlaylistTracks[0]?.artworkUrl}
                      accentColor={activePlaylist.accentColor}
                      secondaryColor={activePlaylist.secondaryColor}
                      styleVariant="prism"
                      size="lg"
                    />
                    <div className="min-w-0">
                      <h2 className="font-display text-xl font-bold text-white truncate">
                        {activePlaylist.name}
                      </h2>
                      <p className="text-xs text-white/60 mt-1">{activePlaylist.description}</p>
                      <p className="text-xs text-white/40 mt-1">
                        {activePlaylistTracks.length} tracks · {activePlaylist.tags.join(' · ')}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        if (activePlaylistTracks.length > 0) playQueue(activePlaylistTracks, 0);
                      }}
                      disabled={activePlaylistTracks.length === 0}
                      className="h-9 px-4 rounded-xl bg-white text-black font-semibold text-xs flex items-center gap-1.5 disabled:opacity-40"
                    >
                      <Play className="w-3.5 h-3.5 fill-current" />
                      Play All
                    </button>
                    <button
                      type="button"
                      onClick={() => duplicatePlaylist(activePlaylist.id)}
                      className="h-9 px-3 rounded-xl bg-white/[0.08] hover:bg-white/[0.15] text-xs text-white/85 flex items-center gap-1.5"
                      title="Duplicate playlist"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      Copy
                    </button>
                    <button
                      type="button"
                      onClick={handleExportM3u}
                      className="h-9 px-3 rounded-xl bg-white/[0.08] hover:bg-white/[0.15] text-xs text-white/85 flex items-center gap-1.5"
                      title="Export M3U8 playlist file"
                    >
                      <Download className="w-3.5 h-3.5" />
                      M3U8
                    </button>
                    <button
                      type="button"
                      onClick={() => deletePlaylist(activePlaylist.id)}
                      className="w-9 h-9 rounded-xl bg-white/[0.06] hover:bg-red-500/25 text-white/60 hover:text-red-300 flex items-center justify-center"
                      aria-label="Delete playlist"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {activePlaylistTracks.length === 0 ? (
                  <p className="py-10 text-center text-sm text-white/45">
                    This playlist is empty. Use the track menu on any song to add it here.
                  </p>
                ) : (
                  <div className="space-y-0.5">
                    {activePlaylistTracks.map((tr, idx) => (
                      <TrackRow
                        key={tr.id}
                        track={tr}
                        queueContext={activePlaylistTracks}
                        index={idx}
                        trailingAction={
                          <button
                            type="button"
                            onClick={() => removeTrackFromPlaylist(activePlaylist.id, tr.id)}
                            className="w-7 h-7 rounded-lg hover:bg-red-500/20 text-white/35 hover:text-red-300 flex items-center justify-center"
                            title="Remove from playlist"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        }
                      />
                    ))}
                  </div>
                )}
              </>
            ) : (
              <p className="py-12 text-center text-sm text-white/45">Create a playlist to get started.</p>
            )}
          </div>
        </div>
      )}

      {/* Liked Songs */}
      {section === 'liked' && (
        <div className="liquid-glass rounded-2xl p-4 space-y-2">
          <div className="flex items-center justify-between px-2 pb-2">
            <h2 className="font-display text-lg font-semibold text-white">Liked Songs</h2>
            <button
              type="button"
              onClick={() => likedTracks.length > 0 && playQueue(likedTracks, 0)}
              disabled={likedTracks.length === 0}
              className="h-8 px-3.5 rounded-xl bg-white text-black font-semibold text-xs flex items-center gap-1.5 disabled:opacity-40"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              Play Liked
            </button>
          </div>
          {likedTracks.length === 0 ? (
            <p className="py-10 text-center text-sm text-white/45">Tap the heart on any track to save it here.</p>
          ) : (
            likedTracks.map((t, idx) => <TrackRow key={t.id} track={t} queueContext={likedTracks} index={idx} />)
          )}
        </div>
      )}

      {/* Offline Downloads Cache */}
      {section === 'downloads' && (
        <div className="liquid-glass rounded-2xl p-4 space-y-2">
          <div className="flex items-center justify-between px-2 pb-2">
            <div>
              <h2 className="font-display text-lg font-semibold text-white">Offline Cache</h2>
              <p className="text-xs text-white/50">Tracks pinned for offline listening and low-latency local playback.</p>
            </div>
            <button
              type="button"
              onClick={() => downloadedTracks.length > 0 && playQueue(downloadedTracks, 0)}
              disabled={downloadedTracks.length === 0}
              className="h-8 px-3.5 rounded-xl bg-white text-black font-semibold text-xs flex items-center gap-1.5 disabled:opacity-40"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              Play Offline
            </button>
          </div>
          {downloadedTracks.length === 0 ? (
            <p className="py-10 text-center text-sm text-white/45">
              No tracks cached offline yet. Click the download icon on any track row.
            </p>
          ) : (
            downloadedTracks.map((t, idx) => (
              <TrackRow key={t.id} track={t} queueContext={downloadedTracks} index={idx} />
            ))
          )}
        </div>
      )}

      {/* Local Audio Files */}
      {section === 'local' && (
        <div className="space-y-4">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              if (e.dataTransfer.files?.length) {
                void addLocalFiles(e.dataTransfer.files);
              }
            }}
            className={`liquid-glass rounded-2xl p-8 text-center border-2 border-dashed transition ${
              isDragging ? 'border-sky-400 bg-sky-500/10' : 'border-white/15'
            }`}
          >
            <FileAudio className="w-9 h-9 text-sky-300 mx-auto" />
            <h2 className="font-display text-lg font-semibold text-white mt-3">
              Drop Local FLAC, WAV, MP3, or OPUS Files
            </h2>
            <p className="text-xs text-white/55 mt-1 max-w-md mx-auto">
              Files play directly through the Web Audio 5-band EQ, 3D Spatial Stage, and Crossmix engine without leaving your Windows PC.
            </p>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="mt-4 h-9 px-4 rounded-xl bg-white text-black font-semibold text-xs hover:bg-white/90 transition"
            >
              Browse Windows Files
            </button>
          </div>

          {localTracks.length > 0 && (
            <div className="liquid-glass rounded-2xl p-3 space-y-0.5">
              {localTracks.map((tr, idx) => (
                <TrackRow
                  key={tr.id}
                  track={tr}
                  queueContext={localTracks}
                  index={idx}
                  trailingAction={
                    tr.fileSizeBytes ? (
                      <span className="hidden md:inline-block text-[11px] font-mono-tech text-white/40 pr-2">
                        {formatBytes(tr.fileSizeBytes)}
                      </span>
                    ) : null
                  }
                />
              ))}
            </div>
          )}
        </div>
      )}

      {/* Listening History */}
      {section === 'history' && (
        <div className="liquid-glass rounded-2xl p-4 space-y-1">
          {history.length === 0 ? (
            <p className="py-10 text-center text-sm text-white/45">No listening history recorded yet.</p>
          ) : (
            history.slice(0, 40).map((entry) => {
              const tr = trackMap.get(entry.trackId);
              if (!tr) return null;
              return (
                <TrackRow
                  key={entry.id}
                  track={tr}
                  queueContext={tracks}
                  trailingAction={
                    <span className="hidden md:inline-block text-[11px] font-mono-tech text-white/40 pr-2 whitespace-nowrap">
                      {formatRelativeTime(entry.playedAt)}
                    </span>
                  }
                />
              );
            })
          )}
        </div>
      )}
    </div>
  );
};
