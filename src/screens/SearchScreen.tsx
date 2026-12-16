import React, { useEffect, useRef, useState } from 'react';
import { Disc3, Loader2, Play, Search, User, X } from 'lucide-react';
import { useYuma } from '../context/YumaContext';
import { useCatalogNav } from '../context/CatalogNavContext';
import { useSocial, type SocialUser } from '../context/SocialContext';
import {
  catalogPaths,
  fetchCatalog,
  kindLabel,
  type CatalogItem,
  type CatalogSearchAll,
} from '../hooks/useCatalog';
import {
  CatalogArt,
  CatalogGrid,
  CatalogShelf,
  CatalogSongRow,
  ExplicitBadge,
  idxStyle,
  useOpenCatalogItem,
  usePlayCatalogItem,
} from '../components/CatalogViews';
import { RoleBadge } from '../components/RoleBadge';

type SearchTab = 'all' | 'songs' | 'albums' | 'artists' | 'playlists' | 'profiles';

const BROWSE_TILES = [
  { label: 'Pop', from: '#ec4899', to: '#8b5cf6' },
  { label: 'Hip-Hop', from: '#f97316', to: '#dc2626' },
  { label: 'Country', from: '#d97706', to: '#92400e' },
  { label: 'R&B', from: '#a855f7', to: '#4f46e5' },
  { label: 'Rock', from: '#ef4444', to: '#7f1d1d' },
  { label: 'Electronic', from: '#06b6d4', to: '#2563eb' },
  { label: 'Indie', from: '#10b981', to: '#0f766e' },
  { label: 'Latin', from: '#f59e0b', to: '#e11d48' },
  { label: 'K-Pop', from: '#f472b6', to: '#6366f1' },
  { label: 'Chill', from: '#0ea5e9', to: '#312e81' },
  { label: 'Workout', from: '#22c55e', to: '#15803d' },
  { label: 'Throwbacks', from: '#8b5cf6', to: '#be185d' },
];

const SEARCH_TABS: { id: SearchTab; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'songs', label: 'Songs' },
  { id: 'albums', label: 'Albums' },
  { id: 'artists', label: 'Artists' },
  { id: 'playlists', label: 'Playlists' },
  { id: 'profiles', label: 'Profiles' },
];

export const SearchScreen: React.FC = () => {
  const { searchHistory, addSearchQuery } = useYuma();
  const { openProfile } = useCatalogNav();
  const { searchUsers } = useSocial();
  const { play: playItem, busyId: loadingId } = usePlayCatalogItem();
  const openItem = useOpenCatalogItem();

  const [input, setInput] = useState('');
  const [submittedQuery, setSubmittedQuery] = useState('');
  const [tab, setTab] = useState<SearchTab>('all');
  const [allData, setAllData] = useState<CatalogSearchAll | null>(null);
  const [tabItems, setTabItems] = useState<CatalogItem[]>([]);
  const [userResults, setUserResults] = useState<SocialUser[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const runSearch = (rawQuery: string, nextTab: SearchTab = tab) => {
    const q = rawQuery.trim();
    if (!q) {
      setSubmittedQuery('');
      setAllData(null);
      setTabItems([]);
      setUserResults([]);
      setError(null);
      return;
    }
    setInput(q);
    setSubmittedQuery(q);
    setTab(nextTab);
    addSearchQuery(q);
  };

  useEffect(() => {
    if (!submittedQuery) return;
    const ctrl = new AbortController();
    setLoading(true);
    setError(null);

    if (tab === 'profiles') {
      void searchUsers(submittedQuery)
        .then((users) => {
          if (!ctrl.signal.aborted) setUserResults(users);
        })
        .finally(() => {
          if (!ctrl.signal.aborted) setLoading(false);
        });
      return () => ctrl.abort();
    }

    if (tab === 'all') {
      void Promise.all([
        fetchCatalog<CatalogSearchAll>(catalogPaths.searchAll(submittedQuery), ctrl.signal),
        searchUsers(submittedQuery).catch(() => [] as SocialUser[]),
      ])
        .then(([cat, users]) => {
          if (ctrl.signal.aborted) return;
          setAllData(cat);
          setUserResults(users);
        })
        .catch((err) => {
          if (!ctrl.signal.aborted) setError(err instanceof Error ? err.message : 'Search failed');
        })
        .finally(() => {
          if (!ctrl.signal.aborted) setLoading(false);
        });
      return () => ctrl.abort();
    }

    void fetchCatalog<{ items: CatalogItem[] }>(catalogPaths.searchType(submittedQuery, tab), ctrl.signal)
      .then((res) => {
        if (!ctrl.signal.aborted) setTabItems(res.items ?? []);
      })
      .catch((err) => {
        if (!ctrl.signal.aborted) setError(err instanceof Error ? err.message : 'Search failed');
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });

    return () => ctrl.abort();
  }, [submittedQuery, tab, searchUsers]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    runSearch(input, tab);
  };

  const handleClear = () => {
    setInput('');
    setSubmittedQuery('');
    setAllData(null);
    setTabItems([]);
    setUserResults([]);
    setError(null);
    inputRef.current?.focus();
  };

  const top = allData?.top ?? null;

  return (
    <div className="space-y-6 pb-12">
      {/* Sticky search bar + filter chips */}
      <div className="sticky top-14 z-20 -mx-2 px-2 py-2.5 bg-[#0c0c11]/85 backdrop-blur-2xl rounded-2xl space-y-3">
        <form onSubmit={handleSubmit} className="relative flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-white/45 absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={inputRef}
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="What do you want to listen to? Press Enter to search"
              className="w-full h-11 pl-11 pr-10 rounded-full bg-white/[0.08] hover:bg-white/[0.11] focus:bg-white/[0.13] border border-white/10 focus:border-white/30 text-sm text-white placeholder:text-white/45 focus:outline-none transition"
            />
            {input && (
              <button
                type="button"
                onClick={handleClear}
                className="w-7 h-7 rounded-full hover:bg-white/15 flex items-center justify-center text-white/60 hover:text-white absolute right-2 top-1/2 -translate-y-1/2 transition"
                aria-label="Clear search"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
          <button type="submit" className="btn-primary h-11 px-5 shrink-0">
            Search
          </button>
        </form>

        {submittedQuery && (
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar">
            {SEARCH_TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`chip ${tab === t.id ? 'chip-active' : ''}`}
              >
                {t.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Empty state: Recent searches + Browse genres */}
      {!submittedQuery && (
        <div className="space-y-8 animate-fade-up">
          {searchHistory.length > 0 && (
            <section className="space-y-3">
              <h2 className="section-title">Recent searches</h2>
              <div className="flex flex-wrap gap-2">
                {searchHistory.slice(0, 10).map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => runSearch(q, 'all')}
                    className="chip hover:bg-white/15"
                  >
                    <Search className="w-3 h-3 opacity-60" />
                    {q}
                  </button>
                ))}
              </div>
            </section>
          )}

          <section className="space-y-4">
            <h2 className="section-title">Browse all</h2>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4 stagger">
              {BROWSE_TILES.map((tile, i) => (
                <button
                  key={tile.label}
                  type="button"
                  onClick={() => runSearch(tile.label, 'all')}
                  style={{
                    ...idxStyle(i),
                    background: `linear-gradient(135deg, ${tile.from}, ${tile.to})`,
                  }}
                  className="animate-card-enter card-lift relative h-28 sm:h-32 rounded-2xl p-4 text-left overflow-hidden shadow-lg"
                >
                  <span className="font-display text-xl font-extrabold text-white drop-shadow-sm">
                    {tile.label}
                  </span>
                  <Disc3 className="w-16 h-16 text-white/20 absolute -right-3 -bottom-3 rotate-12" />
                </button>
              ))}
            </div>
          </section>
        </div>
      )}

      {/* Loading */}
      {submittedQuery && loading && (
        <div className="py-20 flex flex-col items-center justify-center gap-3 text-white/60">
          <Loader2 className="w-7 h-7 animate-spin text-cyan-300" />
          <p className="text-sm">Searching for &ldquo;{submittedQuery}&rdquo;…</p>
        </div>
      )}

      {/* Error */}
      {submittedQuery && !loading && error && (
        <div className="surface-card rounded-2xl p-6 text-center space-y-2">
          <p className="text-sm font-semibold text-white">{error}</p>
          <button type="button" onClick={() => runSearch(submittedQuery, tab)} className="btn-ghost h-9 px-4 text-xs">
            Try again
          </button>
        </div>
      )}

      {/* ALL TAB (Spotify layout: Top result + Songs + Shelves) */}
      {submittedQuery && !loading && !error && tab === 'all' && allData && (
        <div className="space-y-9 animate-fade-up">
          {/* Top result + Songs */}
          {(top || allData.songs.length > 0) && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {top && (
                <section className="lg:col-span-5 space-y-3">
                  <h2 className="section-title">Top result</h2>
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => openItem(top)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        openItem(top);
                      }
                    }}
                    className="group relative surface-card rounded-2xl p-5 card-lift cursor-pointer space-y-4 overflow-hidden"
                  >
                    <CatalogArt
                      src={top.artworkUrl}
                      alt={top.title}
                      round={top.kind === 'artist'}
                      className="w-24 h-24 shadow-2xl"
                    />
                    <div className="space-y-1 pr-14">
                      <h3 className="font-display text-2xl sm:text-3xl font-extrabold text-white truncate">
                        {top.title}
                      </h3>
                      <div className="flex items-center gap-2 text-xs text-white/65 truncate">
                        {top.explicit && <ExplicitBadge />}
                        <span className="px-2 py-0.5 rounded-full bg-white/10 text-white/85 font-semibold">
                          {kindLabel(top.kind)}
                        </span>
                        {top.artist && top.kind !== 'artist' && (
                          <span className="truncate font-medium text-white/80">{top.artist}</span>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void playItem(top);
                      }}
                      className="play-fab absolute bottom-5 right-5 w-12 h-12"
                      aria-label={`Play ${top.title}`}
                    >
                      {loadingId === top.id ? (
                        <Loader2 className="w-5 h-5 animate-spin" />
                      ) : (
                        <Play className="w-5 h-5 fill-current ml-0.5" />
                      )}
                    </button>
                  </div>
                </section>
              )}

              {allData.songs.length > 0 && (
                <section className={`${top ? 'lg:col-span-7' : 'lg:col-span-12'} space-y-3`}>
                  <div className="flex items-center justify-between">
                    <h2 className="section-title">Songs</h2>
                    {allData.songs.length > 5 && (
                      <button
                        type="button"
                        onClick={() => setTab('songs')}
                        className="text-xs font-semibold text-white/55 hover:text-white transition"
                      >
                        Show all
                      </button>
                    )}
                  </div>
                  <div className="space-y-0.5 stagger">
                    {allData.songs.slice(0, 6).map((song, i) => (
                      <CatalogSongRow key={song.id} item={song} index={i} showAlbum={false} />
                    ))}
                  </div>
                </section>
              )}
            </div>
          )}

          {allData.artists.length > 0 && (
            <CatalogShelf title="Artists" items={allData.artists} onShowAll={() => setTab('artists')} />
          )}
          {allData.albums.length > 0 && (
            <CatalogShelf title="Albums" items={allData.albums} onShowAll={() => setTab('albums')} />
          )}
          {allData.playlists.length > 0 && (
            <CatalogShelf title="Playlists" items={allData.playlists} onShowAll={() => setTab('playlists')} />
          )}

          {userResults.length > 0 && (
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="section-title">Profiles</h2>
                {userResults.length > 6 && (
                  <button
                    type="button"
                    onClick={() => setTab('profiles')}
                    className="text-xs font-semibold text-white/55 hover:text-white transition"
                  >
                    Show all
                  </button>
                )}
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-4">
                {userResults.slice(0, 5).map((u) => (
                  <button
                    key={u.id}
                    type="button"
                    onClick={() => openProfile(u.username)}
                    className="surface-card rounded-2xl p-4 card-lift text-left space-y-3"
                  >
                    <div className="w-full aspect-square rounded-full overflow-hidden bg-white/10 flex items-center justify-center">
                      {u.avatarUrl ? (
                        <img src={u.avatarUrl} alt={u.displayName} className="w-full h-full object-cover" />
                      ) : (
                        <User className="w-10 h-10 text-white/40" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <p className="text-sm font-bold text-white truncate">{u.displayName}</p>
                        <RoleBadge role={u.role ?? null} size="xs" />
                      </div>
                      <p className="text-xs text-white/50 truncate">@{u.username}</p>
                    </div>
                  </button>
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      {/* SONGS TAB */}
      {submittedQuery && !loading && !error && tab === 'songs' && (
        <div className="space-y-1 animate-fade-up stagger">
          {tabItems.length === 0 ? (
            <p className="text-sm text-white/55 py-12 text-center">No songs found for &ldquo;{submittedQuery}&rdquo;.</p>
          ) : (
            tabItems.map((song, i) => <CatalogSongRow key={song.id} item={song} index={i} showAlbum />)
          )}
        </div>
      )}

      {/* ALBUMS / ARTISTS / PLAYLISTS TABS */}
      {submittedQuery && !loading && !error && (tab === 'albums' || tab === 'artists' || tab === 'playlists') && (
        <div className="animate-fade-up">
          {tabItems.length === 0 ? (
            <p className="text-sm text-white/55 py-12 text-center">No {tab} found for &ldquo;{submittedQuery}&rdquo;.</p>
          ) : (
            <CatalogGrid items={tabItems} />
          )}
        </div>
      )}

      {/* PROFILES TAB */}
      {submittedQuery && !loading && !error && tab === 'profiles' && (
        <div className="animate-fade-up">
          {userResults.length === 0 ? (
            <p className="text-sm text-white/55 py-12 text-center">
              No Cyanide profiles found for &ldquo;{submittedQuery}&rdquo;.
            </p>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-4 stagger">
              {userResults.map((u, i) => (
                <button
                  key={u.id}
                  type="button"
                  style={idxStyle(i)}
                  onClick={() => openProfile(u.username)}
                  className="animate-card-enter surface-card rounded-2xl p-4 card-lift text-left space-y-3"
                >
                  <div className="w-full aspect-square rounded-full overflow-hidden bg-white/10 flex items-center justify-center">
                    {u.avatarUrl ? (
                      <img src={u.avatarUrl} alt={u.displayName} className="w-full h-full object-cover" />
                    ) : (
                      <User className="w-10 h-10 text-white/40" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <p className="text-sm font-bold text-white truncate">{u.displayName}</p>
                      <RoleBadge role={u.role ?? null} size="xs" />
                    </div>
                    <p className="text-xs text-white/50 truncate">@{u.username}</p>
                    {u.bio && <p className="text-xs text-white/45 line-clamp-2 mt-1">{u.bio}</p>}
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
