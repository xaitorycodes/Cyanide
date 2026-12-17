import React, { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Clock, Disc3, Loader2, Play, Search, User, X } from 'lucide-react';
import { useYuma } from '../context/YumaContext';
import { useCatalogNav } from '../context/CatalogNavContext';
import { useSocial, type SocialUser } from '../context/SocialContext';
import {
  catalogPaths,
  fetchCatalog,
  kindLabel,
  useArtworkColor,
  type CatalogItem,
  type CatalogSearchAll,
  type CatalogSuggestions,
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

type SearchTab = 'all' | 'songs' | 'artists' | 'albums' | 'playlists' | 'profiles';

const BROWSE_TILES = [
  { label: 'Pop', accent: '#db2777' },
  { label: 'Hip-Hop', accent: '#ea580c' },
  { label: 'R&B', accent: '#7c3aed' },
  { label: 'Rock', accent: '#dc2626' },
  { label: 'Electronic', accent: '#0891b2' },
  { label: 'Indie', accent: '#059669' },
  { label: 'Country', accent: '#b45309' },
  { label: 'Latin', accent: '#e11d48' },
  { label: 'K-Pop', accent: '#c026d3' },
  { label: 'Chill', accent: '#2563eb' },
  { label: 'Workout', accent: '#16a34a' },
  { label: 'Throwbacks', accent: '#6366f1' },
];

const SEARCH_TABS: { id: SearchTab; label: string }[] = [
  { id: 'all', label: 'Overview' },
  { id: 'songs', label: 'Songs' },
  { id: 'artists', label: 'Artists' },
  { id: 'albums', label: 'Albums' },
  { id: 'playlists', label: 'Playlists' },
  { id: 'profiles', label: 'Profiles' },
];

const SearchOverviewSkeleton: React.FC = () => (
  <div className="space-y-8 animate-fade-up">
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      <div className="lg:col-span-5 space-y-3">
        <div className="h-5 w-28 rounded-md cy-skeleton" />
        <div className="h-[228px] rounded-2xl cy-skeleton" />
      </div>
      <div className="lg:col-span-7 space-y-3">
        <div className="h-5 w-24 rounded-md cy-skeleton" />
        <div className="space-y-2">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="h-14 rounded-xl cy-skeleton" />
          ))}
        </div>
      </div>
    </div>
    <div className="space-y-3">
      <div className="h-5 w-32 rounded-md cy-skeleton" />
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-4">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="aspect-[4/5] rounded-2xl cy-skeleton" />
        ))}
      </div>
    </div>
  </div>
);

export const SearchScreen: React.FC = () => {
  const { searchHistory, addSearchQuery } = useYuma();
  const { openProfile, pendingSearchQuery, pendingSearchSeq } = useCatalogNav();
  const { searchUsers } = useSocial();
  const { play: playItem, busyId: loadingId } = usePlayCatalogItem();
  const openItem = useOpenCatalogItem();

  const [input, setInput] = useState(pendingSearchQuery || '');
  const [submittedQuery, setSubmittedQuery] = useState(pendingSearchQuery || '');
  const [tab, setTab] = useState<SearchTab>('all');
  const [allData, setAllData] = useState<CatalogSearchAll | null>(null);
  const [tabItems, setTabItems] = useState<CatalogItem[]>([]);
  const [userResults, setUserResults] = useState<SocialUser[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Inline live autocomplete while typing directly in SearchScreen
  const [focused, setFocused] = useState(false);
  const [liveSuggest, setLiveSuggest] = useState<CatalogSuggestions>({ queries: [], items: [] });

  const inputRef = useRef<HTMLInputElement | null>(null);
  const lastSeqRef = useRef(0);

  // Sync when a search is submitted from the top header bar or QuickSearch
  useEffect(() => {
    if (pendingSearchSeq > 0 && pendingSearchSeq !== lastSeqRef.current) {
      lastSeqRef.current = pendingSearchSeq;
      const q = pendingSearchQuery.trim();
      setInput(q);
      setSubmittedQuery(q);
      setTab('all');
      setFocused(false);
      if (q) addSearchQuery(q);
    }
  }, [pendingSearchQuery, pendingSearchSeq, addSearchQuery]);

  // Live autocomplete inside the SearchScreen input
  useEffect(() => {
    const q = input.trim();
    if (!focused || q.length < 1 || q === submittedQuery) {
      setLiveSuggest({ queries: [], items: [] });
      return;
    }
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => {
      void fetchCatalog<CatalogSuggestions>(catalogPaths.suggest(q), ctrl.signal)
        .then((res) => {
          if (!ctrl.signal.aborted) {
            setLiveSuggest({
              queries: Array.isArray(res?.queries) ? res.queries : [],
              items: Array.isArray(res?.items) ? res.items : [],
            });
          }
        })
        .catch(() => {
          if (!ctrl.signal.aborted) setLiveSuggest({ queries: [], items: [] });
        });
    }, 130);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [input, focused, submittedQuery]);

  const runSearch = (rawQuery: string, nextTab: SearchTab = tab) => {
    const q = rawQuery.trim();
    setFocused(false);
    inputRef.current?.blur();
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
    runSearch(input, 'all');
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
  const bestMatchColor = useArtworkColor(top?.artworkUrl, top?.title || submittedQuery || 'cyanide');
  const relatedQueries = allData?.relatedQueries ?? [];
  const showInlineDropdown =
    focused && input.trim().length > 0 && input.trim() !== submittedQuery && (liveSuggest.queries.length > 0 || liveSuggest.items.length > 0);

  return (
    <div className="relative space-y-6 pb-12">
      {/* Subtle context-aware atmospheric glow derived from Best Match */}
      {submittedQuery && top && (
        <div
          className="pointer-events-none absolute -top-10 -inset-x-8 h-72 -z-10 opacity-35 transition-[background] duration-700"
          style={{
            background: `radial-gradient(ellipse 75% 80% at 22% 0%, ${bestMatchColor}66 0%, transparent 72%)`,
          }}
        />
      )}

      {/* Search input & filter bar */}
      <div className="space-y-3">
        <div className="relative">
          <form onSubmit={handleSubmit} className="relative flex items-center gap-2">
            <div className="relative flex-1 min-w-0">
              <Search className="w-4 h-4 text-white/45 absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={inputRef}
                type="search"
                enterKeyHint="search"
                value={input}
                onFocus={() => setFocused(true)}
                onBlur={() => window.setTimeout(() => setFocused(false), 160)}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Songs, artists, albums, or playlists…"
                className="w-full h-11 pl-11 pr-10 rounded-full bg-white/[0.06] hover:bg-white/[0.09] focus:bg-[#141824] border border-white/[0.09] focus:border-cyan-400/45 text-sm text-white placeholder:text-white/40 focus:outline-none transition [&::-webkit-search-cancel-button]:hidden"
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

          {/* Inline autocomplete dropdown */}
          {showInlineDropdown && (
            <div className="animate-modal-enter absolute left-0 right-0 top-[calc(100%+8px)] z-30 rounded-2xl bg-[#10131d]/96 backdrop-blur-2xl border border-white/[0.11] shadow-2xl overflow-hidden py-2">
              {liveSuggest.queries.slice(0, 5).map((q) => (
                <button
                  key={q}
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => runSearch(q, 'all')}
                  className="w-full flex items-center justify-between gap-3 px-4 py-2 hover:bg-white/[0.07] text-left transition-colors"
                >
                  <span className="flex items-center gap-3 min-w-0">
                    <Search className="w-3.5 h-3.5 text-cyan-300/75 shrink-0" />
                    <span className="text-sm text-white/90 truncate">{q}</span>
                  </span>
                  <ArrowUpRight className="w-3.5 h-3.5 text-white/35 shrink-0" />
                </button>
              ))}
              {liveSuggest.items.length > 0 && (
                <div className="mt-1.5 pt-1.5 border-t border-white/[0.07] px-2 space-y-0.5">
                  {liveSuggest.items.slice(0, 3).map((item) => (
                    <button
                      key={`${item.kind}-${item.id}`}
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        setFocused(false);
                        if (item.kind === 'song') void playItem(item);
                        else openItem(item);
                      }}
                      className="w-full flex items-center gap-3 px-2.5 py-2 rounded-xl hover:bg-white/[0.08] text-left transition-colors"
                    >
                      <CatalogArt
                        src={item.artworkUrl}
                        alt={item.title}
                        round={item.kind === 'artist'}
                        className="w-9 h-9 shrink-0"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-semibold text-white truncate">{item.title}</p>
                        <p className="text-xs text-white/50 truncate">
                          {kindLabel(item.kind)}
                          {item.artist && item.kind !== 'artist' ? ` · ${item.artist}` : ''}
                        </p>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Filter pills */}
        {submittedQuery && (
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-0.5">
            {SEARCH_TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`chip shrink-0 ${tab === t.id ? 'chip-active' : ''}`}
              >
                {t.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Empty state: Recent searches + Refined Genre Discovery */}
      {!submittedQuery && (
        <div className="space-y-8 animate-fade-up">
          {searchHistory.length > 0 && (
            <section className="space-y-3">
              <h2 className="section-title text-lg sm:text-xl">Recent searches</h2>
              <div className="flex flex-wrap gap-2">
                {searchHistory.slice(0, 10).map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => runSearch(q, 'all')}
                    className="chip flex items-center gap-1.5 hover:bg-white/15"
                  >
                    <Clock className="w-3 h-3 opacity-55" />
                    {q}
                  </button>
                ))}
              </div>
            </section>
          )}

          <section className="space-y-3.5">
            <h2 className="section-title text-lg sm:text-xl">Explore by genre</h2>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-4 stagger">
              {BROWSE_TILES.map((tile, i) => (
                <button
                  key={tile.label}
                  type="button"
                  onClick={() => runSearch(tile.label, 'all')}
                  style={{
                    ...idxStyle(i),
                    background: `linear-gradient(145deg, ${tile.accent}30 0%, rgba(16, 19, 29, 0.92) 72%)`,
                    borderColor: `${tile.accent}38`,
                  }}
                  className="animate-card-enter card-lift relative h-24 sm:h-28 rounded-2xl p-4 text-left overflow-hidden border transition-all"
                >
                  <span
                    className="absolute top-0 left-0 w-1 h-full opacity-80"
                    style={{ backgroundColor: tile.accent }}
                    aria-hidden
                  />
                  <span className="font-display text-lg sm:text-xl font-bold text-white tracking-tight">
                    {tile.label}
                  </span>
                  <Disc3
                    className="w-14 h-14 absolute -right-2 -bottom-2 rotate-12 opacity-20"
                    style={{ color: tile.accent }}
                  />
                </button>
              ))}
            </div>
          </section>
        </div>
      )}

      {/* Skeleton loading */}
      {submittedQuery && loading && <SearchOverviewSkeleton />}

      {/* Error */}
      {submittedQuery && !loading && error && (
        <div className="surface-card rounded-2xl p-6 text-center space-y-2.5">
          <p className="text-sm font-semibold text-white">{error}</p>
          <button type="button" onClick={() => runSearch(submittedQuery, tab)} className="btn-ghost h-9 px-4 text-xs">
            Try again
          </button>
        </div>
      )}

      {/* FULL SEARCH OVERVIEW */}
      {submittedQuery && !loading && !error && tab === 'all' && allData && (
        <div className="space-y-9 animate-fade-up">
          {/* Best Match + Top Songs */}
          {(top || allData.songs.length > 0) && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 lg:gap-6 items-start">
              {top && (
                <section className="lg:col-span-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="section-title text-lg sm:text-xl">Best match</h2>
                  </div>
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
                    style={{
                      background: `linear-gradient(145deg, ${bestMatchColor}2e 0%, rgba(16, 19, 29, 0.94) 68%)`,
                    }}
                    className="group relative rounded-2xl p-5 border border-white/[0.09] hover:border-white/[0.16] card-lift cursor-pointer space-y-4 overflow-hidden"
                  >
                    <div className="flex items-center gap-4">
                      <CatalogArt
                        src={top.artworkUrl}
                        alt={top.title}
                        round={top.kind === 'artist'}
                        className="w-24 h-24 sm:w-28 sm:h-28 shadow-2xl shrink-0"
                      />
                      <div className="min-w-0 flex-1 space-y-1.5 pr-2">
                        <span className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-white/[0.1] text-[11px] font-semibold text-white/85">
                          {kindLabel(top.kind)}
                        </span>
                        <h3 className="font-display text-2xl sm:text-3xl font-extrabold text-white tracking-tight truncate">
                          {top.title}
                        </h3>
                        <div className="flex items-center gap-1.5 text-xs sm:text-sm text-white/65 truncate">
                          {top.explicit && <ExplicitBadge />}
                          {top.artist && top.kind !== 'artist' ? (
                            <span className="truncate font-medium text-white/80">{top.artist}</span>
                          ) : (
                            <span className="truncate text-white/60">{top.subtitle}</span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2.5 pt-1">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void playItem(top);
                        }}
                        className="btn-primary h-10 px-5 text-xs sm:text-sm"
                        aria-label={`Play ${top.title}`}
                      >
                        {loadingId === top.id ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <Play className="w-4 h-4 fill-current" />
                        )}
                        Play
                      </button>
                      {top.kind !== 'song' && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openItem(top);
                          }}
                          className="btn-ghost h-10 px-4 text-xs sm:text-sm"
                        >
                          Open {kindLabel(top.kind).toLowerCase()}
                        </button>
                      )}
                    </div>
                  </div>
                </section>
              )}

              {allData.songs.length > 0 && (
                <section className={`${top ? 'lg:col-span-7' : 'lg:col-span-12'} space-y-3`}>
                  <div className="flex items-center justify-between">
                    <h2 className="section-title text-lg sm:text-xl">Songs</h2>
                    {allData.songs.length > 5 && (
                      <button
                        type="button"
                        onClick={() => setTab('songs')}
                        className="text-xs font-semibold text-white/55 hover:text-white transition"
                      >
                        See all
                      </button>
                    )}
                  </div>
                  <div className="space-y-0.5 stagger">
                    {allData.songs.slice(0, 5).map((song, i) => (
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
                <h2 className="section-title text-lg sm:text-xl">Profiles</h2>
                {userResults.length > 5 && (
                  <button
                    type="button"
                    onClick={() => setTab('profiles')}
                    className="text-xs font-semibold text-white/55 hover:text-white transition"
                  >
                    See all
                  </button>
                )}
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-3 sm:gap-4">
                {userResults.slice(0, 5).map((u) => (
                  <button
                    key={u.id}
                    type="button"
                    onClick={() => openProfile(u.username)}
                    className="surface-card rounded-2xl p-3.5 card-lift text-left space-y-2.5"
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

          {/* Related Searches */}
          {relatedQueries.length > 0 && (
            <section className="space-y-3 pt-2 border-t border-white/[0.06]">
              <h2 className="section-title text-base sm:text-lg text-white/85">Related searches</h2>
              <div className="flex flex-wrap gap-2">
                {relatedQueries.map((rq) => (
                  <button
                    key={rq}
                    type="button"
                    onClick={() => runSearch(rq, 'all')}
                    className="chip flex items-center gap-1.5 hover:bg-white/15"
                  >
                    <Search className="w-3 h-3 text-cyan-300/75" />
                    {rq}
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
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-3 sm:gap-4 stagger">
              {userResults.map((u, i) => (
                <button
                  key={u.id}
                  type="button"
                  style={idxStyle(i)}
                  onClick={() => openProfile(u.username)}
                  className="animate-card-enter surface-card rounded-2xl p-3.5 card-lift text-left space-y-2.5"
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
