import React, { useMemo, useRef, useState } from 'react';
import {
  Ban,
  Clock,
  Copy,
  Download,
  FileAudio,
  FolderOpen,
  Heart,
  ListMusic,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import { useYuma } from '../context/YumaContext';
import { useCatalogNav } from '../context/CatalogNavContext';
import { formatQualityBadge } from '../audio/audioMetadata';
import { TrackRow } from '../components/TrackRow';
import { ArtworkTile } from '../components/ArtworkTile';
import { isNativeApp } from '../platform/native';
import { formatBytes, formatRelativeTime } from '../utils/format';

type LibrarySection = 'playlists' | 'liked' | 'downloads' | 'local' | 'history';

const idx = (i: number) => ({ ['--i' as string]: i }) as React.CSSProperties;

const inputClass =
  'w-full h-10 px-4 rounded-full bg-white/[0.06] border border-white/[0.1] text-sm text-white placeholder:text-white/40 focus:outline-none focus:ring-2 focus:ring-white/20';

export const LibraryScreen: React.FC = () => {
  const {
    tracks,
    playlists,
    likedTrackIds,
    downloadedTrackIds,
    blockedArtists,
    history,
    addLocalFiles,
    localFolders,
    localScanning,
    importLocalFolders,
    importDesktopLocalFiles,
    rescanLocalFolders,
    removeLocalFolder,
    downloadTasks,
    downloadDir,
    toggleDownload,
    cancelDownload,
    retryDownload,
    selectDownloadDir,
    createPlaylist,
    duplicatePlaylist,
    deletePlaylist,
    removeTrackFromPlaylist,
    playQueue,
    setActiveTab,
    setSetupWizardOpen,
    showToast,
    activeAccentColor,
    integrationsStatus,
  } = useYuma();
  const { openLocalPlaylist } = useCatalogNav();

  const [section, setSection] = useState<LibrarySection>('playlists');
  const [selectedPlaylistId, setSelectedPlaylistId] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newTags, setNewTags] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const webDirInputRef = useRef<HTMLInputElement | null>(null);
  const hasNativeFolderPicker = Boolean(window.yumaDesktop?.pickMusicFolders) || isNativeApp();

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

  const tracksFor = (ids: string[]) =>
    ids.map((id) => trackMap.get(id)).filter((t): t is NonNullable<typeof t> => Boolean(t));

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

  const sectionHeader = (title: string, sub: string | null, onPlay: (() => void) | null, disabled: boolean) => (
    <div className="flex items-end justify-between gap-4 pb-3">
      <div>
        <h2 className="section-title">{title}</h2>
        {sub && <p className="text-xs text-white/50 mt-1">{sub}</p>}
      </div>
      {onPlay && (
        <button
          type="button"
          onClick={onPlay}
          disabled={disabled}
          className="btn-primary h-10 px-5 text-xs font-bold flex items-center gap-1.5 disabled:opacity-40"
        >
          <Play className="w-3.5 h-3.5 fill-current" />
          Play
        </button>
      )}
    </div>
  );

  return (
    <div className="relative pb-10">
      <div
        aria-hidden
        className="pointer-events-none absolute -top-6 -left-4 -right-4 sm:-left-7 sm:-right-7 h-[320px] transition-[background] duration-700"
        style={{ background: `linear-gradient(180deg, ${activeAccentColor}4d 0%, ${activeAccentColor}14 50%, transparent 100%)` }}
      />

      <div className="relative space-y-6">
        <header className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pt-6 animate-fade-up">
          <div>
            <h1 className="font-display text-4xl sm:text-6xl font-extrabold tracking-tight text-white">Your Library</h1>
            <p className="text-sm text-white/55 mt-2">
              {playlists.length} playlists · {likedTracks.length} liked songs
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {blockedArtists.length > 0 && (
              <button
                type="button"
                onClick={() => setActiveTab('settings')}
                className="btn-ghost h-10 px-4 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap"
              >
                <Ban className="w-3.5 h-3.5 text-amber-300" />
                {blockedArtists.length} hidden
              </button>
            )}
            <button
              type="button"
              onClick={() => setSetupWizardOpen(true)}
              className="btn-ghost h-10 px-4 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap"
            >
              <Wand2 className="w-3.5 h-3.5" />
              Import playlists
            </button>
            <button
              type="button"
              onClick={() => {
                if (window.yumaDesktop?.pickMusicFiles && integrationsStatus.localLibrary) {
                  void importDesktopLocalFiles();
                  setSection('local');
                } else {
                  fileInputRef.current?.click();
                }
              }}
              className="btn-ghost h-10 px-4 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap"
            >
              <Upload className="w-3.5 h-3.5" />
              Add files
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="audio/*,.flac,.alac,.m4a,.wav,.aif,.aiff,.mp3,.aac,.ogg,.opus,.oga,.wma"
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
            <input
              ref={webDirInputRef}
              type="file"
              multiple
              {...({ webkitdirectory: '', directory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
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
        </header>

        <div className="sticky top-14 z-10 -mx-4 sm:-mx-6 lg:-mx-8 px-4 sm:px-6 lg:px-8 py-3 bg-[#0c0c11]/80 backdrop-blur-xl">
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar">
            {(
              [
                { id: 'playlists', label: 'Playlists', count: playlists.length, icon: ListMusic },
                { id: 'liked', label: 'Liked', count: likedTracks.length, icon: Heart },
                { id: 'downloads', label: 'Offline', count: downloadedTracks.length, icon: Download },
                { id: 'local', label: 'Local files', count: localTracks.length, icon: FileAudio },
                { id: 'history', label: 'History', count: history.length, icon: Clock },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setSection(tab.id)}
                  className={`chip flex items-center gap-1.5 whitespace-nowrap shrink-0 ${section === tab.id ? 'chip-active' : ''}`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {tab.label}
                  <span className="opacity-60">{tab.count}</span>
                </button>
              );
            })}
          </div>
        </div>

        {section === 'playlists' && (
          <div key="playlists" className="space-y-8">
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-4 stagger">
              <button
                type="button"
                onClick={() => setCreateOpen((v) => !v)}
                className="group surface-card rounded-2xl p-3 card-lift text-left animate-card-enter"
                style={idx(0)}
              >
                <div className="w-full aspect-square rounded-xl border-2 border-dashed border-white/15 group-hover:border-white/35 flex items-center justify-center transition">
                  <Plus className="w-10 h-10 text-white/50 group-hover:text-white transition" />
                </div>
                <p className="text-sm font-semibold text-white mt-3">New playlist</p>
                <p className="text-xs text-white/45 mt-0.5">Start from scratch</p>
              </button>

              {playlists.map((pl, i) => {
                const selected = activePlaylist?.id === pl.id;
                const plTracks = tracksFor(pl.trackIds);
                return (
                  <div
                    key={pl.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => openLocalPlaylist(pl.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') openLocalPlaylist(pl.id);
                    }}
                    className={`group relative surface-card rounded-2xl p-3 card-lift cursor-pointer animate-card-enter ${
                      selected ? 'ring-2 ring-white/70' : ''
                    }`}
                    style={idx(Math.min(i + 1, 12))}
                  >
                    <div className="relative">
                      <ArtworkTile
                        artworkUrl={pl.artworkUrl || plTracks[0]?.artworkUrl}
                        accentColor={pl.accentColor}
                        secondaryColor={pl.secondaryColor}
                        styleVariant="prism"
                        className="w-full aspect-square shadow-lg"
                        roundedClass="rounded-xl"
                      />
                      {plTracks.length > 0 && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            playQueue(plTracks, 0);
                          }}
                          className="play-fab absolute bottom-2 right-2"
                          aria-label={`Play ${pl.name}`}
                        >
                          <Play className="w-4 h-4 fill-current" />
                        </button>
                      )}
                    </div>
                    <p className="text-sm font-semibold text-white truncate mt-3">{pl.name}</p>
                    <p className="text-xs text-white/45 truncate mt-0.5">
                      {pl.trackIds.length} songs{pl.tags.length > 0 ? ` · ${pl.tags.join(' · ')}` : ''}
                    </p>
                  </div>
                );
              })}
            </div>

            {createOpen && (
              <form
                onSubmit={handleCreatePlaylist}
                className="surface-card rounded-3xl p-5 grid grid-cols-1 md:grid-cols-4 gap-3"
              >
                <input
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Playlist name"
                  required
                  autoFocus
                  className={inputClass}
                />
                <input
                  type="text"
                  value={newDesc}
                  onChange={(e) => setNewDesc(e.target.value)}
                  placeholder="Description"
                  className={inputClass}
                />
                <input
                  type="text"
                  value={newTags}
                  onChange={(e) => setNewTags(e.target.value)}
                  placeholder="Tags, comma separated"
                  className={inputClass}
                />
                <button type="submit" className="btn-primary h-10 text-sm font-bold">
                  Create
                </button>
              </form>
            )}

            {activePlaylist ? (
              <section key={activePlaylist.id} className="relative surface-card rounded-3xl overflow-hidden">
                <div
                  aria-hidden
                  className="absolute inset-x-0 top-0 h-56 pointer-events-none"
                  style={{ background: `linear-gradient(180deg, ${activePlaylist.accentColor}55, transparent)` }}
                />
                <div className="relative p-5 sm:p-6 space-y-5">
                  <div className="flex flex-col sm:flex-row sm:items-end gap-5">
                    <ArtworkTile
                      artworkUrl={activePlaylist.artworkUrl || activePlaylistTracks[0]?.artworkUrl}
                      accentColor={activePlaylist.accentColor}
                      secondaryColor={activePlaylist.secondaryColor}
                      styleVariant="prism"
                      className="w-36 h-36 shadow-2xl"
                      roundedClass="rounded-2xl"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-semibold text-white/60">Playlist</p>
                      <h2 className="font-display text-3xl sm:text-5xl font-extrabold tracking-tight text-white truncate mt-1">
                        {activePlaylist.name}
                      </h2>
                      {activePlaylist.description && (
                        <p className="text-sm text-white/60 mt-2 line-clamp-2">{activePlaylist.description}</p>
                      )}
                      <p className="text-xs text-white/45 mt-1">
                        {activePlaylistTracks.length} songs
                        {activePlaylist.tags.length > 0 ? ` · ${activePlaylist.tags.join(' · ')}` : ''}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        if (activePlaylistTracks.length > 0) playQueue(activePlaylistTracks, 0);
                      }}
                      disabled={activePlaylistTracks.length === 0}
                      className="btn-primary w-12 h-12 flex items-center justify-center disabled:opacity-40"
                      aria-label="Play playlist"
                    >
                      <Play className="w-5 h-5 fill-current" />
                    </button>
                    <button
                      type="button"
                      onClick={() => duplicatePlaylist(activePlaylist.id)}
                      className="btn-ghost h-10 px-4 text-xs font-semibold flex items-center gap-1.5"
                      title="Duplicate playlist"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      Duplicate
                    </button>
                    <button
                      type="button"
                      onClick={handleExportM3u}
                      className="btn-ghost h-10 px-4 text-xs font-semibold flex items-center gap-1.5"
                      title="Export M3U8 playlist file"
                    >
                      <Download className="w-3.5 h-3.5" />
                      M3U8
                    </button>
                    <button
                      type="button"
                      onClick={() => deletePlaylist(activePlaylist.id)}
                      className="w-10 h-10 rounded-full bg-white/[0.06] hover:bg-red-500/25 text-white/60 hover:text-red-300 flex items-center justify-center transition"
                      aria-label="Delete playlist"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>

                  {activePlaylistTracks.length === 0 ? (
                    <p className="py-10 text-center text-sm text-white/45">
                      Empty for now. Add songs from any track menu.
                    </p>
                  ) : (
                    <div className="space-y-0.5">
                      {activePlaylistTracks.map((tr, i) => (
                        <TrackRow
                          key={tr.id}
                          track={tr}
                          queueContext={activePlaylistTracks}
                          index={i}
                          trailingAction={
                            <button
                              type="button"
                              onClick={() => removeTrackFromPlaylist(activePlaylist.id, tr.id)}
                              className="w-8 h-8 rounded-full hover:bg-red-500/20 text-white/35 hover:text-red-300 flex items-center justify-center transition"
                              title="Remove from playlist"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          }
                        />
                      ))}
                    </div>
                  )}
                </div>
              </section>
            ) : (
              <p className="py-12 text-center text-sm text-white/45">Create a playlist to get started.</p>
            )}
          </div>
        )}

        {section === 'liked' && (
          <section key="liked" className="">
            {sectionHeader(
              'Liked Songs',
              `${likedTracks.length} songs`,
              () => likedTracks.length > 0 && playQueue(likedTracks, 0),
              likedTracks.length === 0,
            )}
            {likedTracks.length === 0 ? (
              <p className="py-10 text-center text-sm text-white/45">Tap the heart on any song to save it here.</p>
            ) : (
              <div className="space-y-0.5">
                {likedTracks.map((t, i) => (
                  <TrackRow key={t.id} track={t} queueContext={likedTracks} index={i} />
                ))}
              </div>
            )}
          </section>
        )}

        {section === 'downloads' && (
          <section key="downloads" className="space-y-5">
            {sectionHeader(
              'Offline & Lossless Downloads',
              `${downloadedTracks.length} ${downloadedTracks.length === 1 ? 'song' : 'songs'} ready offline${
                downloadDir ? ` · ${downloadDir}` : ''
              }`,
              () => downloadedTracks.length > 0 && playQueue(downloadedTracks, 0),
              downloadedTracks.length === 0,
            )}

            {(window.yumaDesktop?.pickDownloadDir || integrationsStatus.serverDownloads) && (
              <div className="surface-card rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-white">Download Storage Folder</p>
                  <p className="text-[11px] font-mono-tech text-white/50 truncate max-w-md mt-0.5">
                    {downloadDir || 'Application offline storage'}
                  </p>
                </div>
                {window.yumaDesktop?.pickDownloadDir && (
                  <button
                    type="button"
                    onClick={() => void selectDownloadDir()}
                    className="btn-ghost h-8 px-3 text-xs flex items-center gap-1.5"
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                    Choose folder
                  </button>
                )}
              </div>
            )}

            {downloadTasks.some((t) => t.status !== 'completed') && (
              <div className="surface-card rounded-2xl p-4 space-y-2.5">
                <p className="text-xs font-bold uppercase tracking-wider text-white/50">Active &amp; Recent Queue</p>
                {downloadTasks
                  .filter((t) => t.status !== 'completed')
                  .map((task) => (
                    <div
                      key={task.trackId}
                      className="flex flex-wrap items-center justify-between gap-3 py-2 border-t border-white/[0.06] first:border-t-0"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-semibold text-white truncate">{task.title}</p>
                        <p className="text-xs text-white/50 truncate">
                          {task.artist} ·{' '}
                          <span className={task.isLossless ? 'text-cyan-300' : 'text-white/60'}>
                            {task.qualityLabel}
                          </span>
                        </p>
                        {task.status === 'downloading' && (
                          <div className="mt-1.5 flex items-center gap-2">
                            <div className="flex-1 h-1.5 rounded-full bg-white/10 overflow-hidden">
                              <div
                                className="h-full bg-signature transition-all"
                                style={{ width: `${Math.round(task.progress * 100)}%` }}
                              />
                            </div>
                            <span className="text-[11px] font-mono-tech text-white/55">
                              {formatBytes(task.bytesDownloaded)}
                            </span>
                          </div>
                        )}
                        {task.error && <p className="text-[11px] text-amber-300/90 mt-1">{task.error}</p>}
                      </div>
                      <div className="flex items-center gap-1.5">
                        {task.status === 'downloading' ? (
                          <button
                            type="button"
                            onClick={() => void cancelDownload(task.trackId)}
                            className="btn-ghost h-8 px-2.5 text-xs flex items-center gap-1"
                          >
                            <X className="w-3.5 h-3.5" />
                            Cancel
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void retryDownload(task.trackId)}
                            className="btn-ghost h-8 px-2.5 text-xs flex items-center gap-1"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            Retry
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
              </div>
            )}

            {downloadedTracks.length === 0 ? (
              <p className="py-10 text-center text-sm text-white/45">
                Nothing downloaded on this device yet. Tap Download on any song to store lossless or offline audio.
              </p>
            ) : (
              <div className="space-y-0.5">
                {downloadedTracks.map((t, i) => {
                  const task = downloadTasks.find((d) => d.trackId === t.id && d.status === 'completed');
                  const qb = formatQualityBadge(task ? { ...t, ...task } : t);
                  return (
                    <TrackRow
                      key={t.id}
                      track={t}
                      queueContext={downloadedTracks}
                      index={i}
                      trailingAction={
                        <div className="flex items-center gap-2 pr-1">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-mono-tech font-bold ${
                              task?.isLossless
                                ? 'bg-cyan-400/15 text-cyan-300'
                                : 'bg-white/10 text-white/60'
                            }`}
                          >
                            {qb.badge}
                          </span>
                          {task?.totalBytes ? (
                            <span className="hidden md:inline-block text-[11px] font-mono-tech text-white/40">
                              {formatBytes(task.totalBytes)}
                            </span>
                          ) : null}
                          <button
                            type="button"
                            onClick={() => toggleDownload(t.id)}
                            className="w-7 h-7 rounded-full hover:bg-red-500/20 text-white/45 hover:text-red-300 flex items-center justify-center"
                            aria-label={`Delete download ${t.title}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      }
                    />
                  );
                })}
              </div>
            )}
          </section>
        )}

        {section === 'local' && (
          <div key="local" className="space-y-5">
            <div className="surface-card rounded-2xl p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-bold text-white">Imported Music Folders</h2>
                  <p className="text-xs text-white/50 mt-0.5">
                    {hasNativeFolderPicker
                      ? 'Original FLAC, ALAC, WAV, AIFF, MP3, AAC, OGG, Opus & WMA files stay untouched on disk.'
                      : 'Select files or a folder via your browser. Browsers cannot persist background folder watchers; use the desktop or Android app for automatic rescanning.'}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      if (hasNativeFolderPicker) {
                        void importLocalFolders();
                      } else {
                        webDirInputRef.current?.click();
                      }
                    }}
                    className="btn-primary h-8 px-3.5 text-xs font-bold flex items-center gap-1.5"
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                    Add folder
                  </button>
                  {hasNativeFolderPicker && (
                    <button
                      type="button"
                      disabled={localScanning}
                      onClick={() => void rescanLocalFolders()}
                      className="btn-ghost h-8 px-3 text-xs flex items-center gap-1.5 disabled:opacity-40"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${localScanning ? 'animate-spin' : ''}`} />
                      {localScanning ? 'Scanning…' : 'Rescan'}
                    </button>
                  )}
                </div>
              </div>

              {localFolders.length > 0 && (
                <div className="divide-y divide-white/[0.06] border-t border-white/[0.06] pt-2">
                  {localFolders.map((fld) => (
                    <div key={fld.id} className="flex items-center justify-between gap-3 py-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-medium text-white truncate">{fld.name}</span>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                              fld.available
                                ? 'bg-emerald-500/15 text-emerald-300'
                                : 'bg-amber-500/15 text-amber-300'
                            }`}
                          >
                            {fld.available ? `${fld.trackCount} tracks` : 'Offline'}
                          </span>
                        </div>
                        <p className="text-[11px] font-mono-tech text-white/40 truncate max-w-lg">
                          {fld.error || fld.path}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void removeLocalFolder(fld.id)}
                        className="w-7 h-7 rounded-full hover:bg-red-500/20 text-white/45 hover:text-red-300 flex items-center justify-center shrink-0"
                        aria-label={`Remove folder ${fld.name}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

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
              className={`rounded-3xl p-8 text-center border-2 border-dashed transition ${
                isDragging ? 'border-white/60 bg-white/[0.06] scale-[1.01]' : 'border-white/15 bg-white/[0.02]'
              }`}
            >
              <FileAudio className="w-9 h-9 mx-auto" style={{ color: activeAccentColor }} />
              <h2 className="font-display text-lg font-extrabold text-white mt-2.5">Drop audio files here</h2>
              <p className="text-xs text-white/50 mt-1">
                FLAC, ALAC, WAV, AIFF, MP3, AAC/M4A, OGG/Opus &amp; WMA. Embedded artwork and tags are read automatically.
              </p>
              <button
                type="button"
                onClick={() => {
                  if (window.yumaDesktop?.pickMusicFiles && integrationsStatus.localLibrary) {
                    void importDesktopLocalFiles();
                  } else {
                    fileInputRef.current?.click();
                  }
                }}
                className="btn-primary mt-4 h-9 px-5 text-xs font-bold"
              >
                Browse files
              </button>
            </div>

            {localTracks.length > 0 && (
              <div className="space-y-0.5">
                {localTracks.map((tr, i) => {
                  const qb = formatQualityBadge(tr);
                  return (
                    <TrackRow
                      key={tr.id}
                      track={tr}
                      queueContext={localTracks}
                      index={i}
                      trailingAction={
                        <div className="flex items-center gap-2 pr-1">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-mono-tech font-bold ${
                              qb.tone === 'hires'
                                ? 'bg-amber-400/15 text-amber-300'
                                : qb.tone === 'lossless'
                                  ? 'bg-cyan-400/15 text-cyan-300'
                                  : 'bg-white/10 text-white/65'
                            }`}
                          >
                            {qb.badge}
                          </span>
                          {tr.fileSizeBytes ? (
                            <span className="hidden md:inline-block text-[11px] font-mono-tech text-white/40">
                              {formatBytes(tr.fileSizeBytes)}
                            </span>
                          ) : null}
                        </div>
                      }
                    />
                  );
                })}
              </div>
            )}
          </div>
        )}

        {section === 'history' && (
          <section key="history" className="">
            {sectionHeader('Recently played', null, null, true)}
            {history.length === 0 ? (
              <p className="py-10 text-center text-sm text-white/45">Nothing played yet.</p>
            ) : (
              <div className="space-y-0.5">
                {history.slice(0, 40).map((entry) => {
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
                })}
              </div>
            )}
          </section>
        )}
      </div>
    </div>
  );
};
