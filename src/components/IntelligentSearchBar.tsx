import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, Clock, CornerDownLeft, Loader2, Play, Search, X } from 'lucide-react';
import { useYuma } from '../context/YumaContext';
import { useCatalogNav } from '../context/CatalogNavContext';
import {
  catalogPaths,
  fetchCatalog,
  kindLabel,
  type CatalogItem,
  type CatalogSuggestions,
} from '../hooks/useCatalog';
import { CatalogArt, useOpenCatalogItem, usePlayCatalogItem } from './CatalogViews';

interface IntelligentSearchBarProps {
  compact?: boolean;
  placeholder?: string;
  shortcutLabel?: string;
  className?: string;
}

/**
 * YouTube Music-powered predictive search bar for both desktop and mobile headers.
 * - Live autocomplete: predictive query completions + direct Artist/Song/Album/Playlist jumps.
 * - Pressing Enter opens the dedicated Full Search Overview.
 */
export const IntelligentSearchBar: React.FC<IntelligentSearchBarProps> = ({
  compact = false,
  placeholder = 'Search songs, artists, albums…',
  shortcutLabel,
  className = '',
}) => {
  const { searchHistory, addSearchQuery } = useYuma();
  const { openSearch, pendingSearchQuery } = useCatalogNav();
  const openItem = useOpenCatalogItem();
  const { play: playItem, busyId } = usePlayCatalogItem();

  const [value, setValue] = useState('');
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [suggestions, setSuggestions] = useState<CatalogSuggestions>({ queries: [], items: [] });
  const [activeIdx, setActiveIdx] = useState(-1);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // Keep input synced when a search is triggered from elsewhere (e.g. Related Searches chip)
  useEffect(() => {
    if (pendingSearchQuery) {
      setValue(pendingSearchQuery);
    }
  }, [pendingSearchQuery]);

  // Close popover on outside pointer down
  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointer);
    return () => window.removeEventListener('pointerdown', onPointer);
  }, [open]);

  // Fetch live YouTube Music suggestions as the user types
  useEffect(() => {
    const q = value.trim();
    if (!open || q.length < 1) {
      setSuggestions({ queries: [], items: [] });
      setLoading(false);
      setActiveIdx(-1);
      return;
    }

    const ctrl = new AbortController();
    setLoading(true);
    const timer = window.setTimeout(() => {
      void fetchCatalog<CatalogSuggestions>(catalogPaths.suggest(q), ctrl.signal)
        .then((res) => {
          if (!ctrl.signal.aborted) {
            setSuggestions({
              queries: Array.isArray(res?.queries) ? res.queries : [],
              items: Array.isArray(res?.items) ? res.items : [],
            });
            setActiveIdx(-1);
          }
        })
        .catch(() => {
          if (!ctrl.signal.aborted) setSuggestions({ queries: [], items: [] });
        })
        .finally(() => {
          if (!ctrl.signal.aborted) setLoading(false);
        });
    }, 130);

    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [value, open]);

  const trimmed = value.trim();

  const matchingHistory = useMemo(() => {
    const lower = trimmed.toLowerCase();
    const list = lower
      ? searchHistory.filter((h) => h.toLowerCase().includes(lower))
      : searchHistory;
    return list.slice(0, trimmed ? 3 : 6);
  }, [searchHistory, trimmed]);

  // Combined query list for keyboard Up/Down selection
  const queryRows = useMemo(() => {
    const seen = new Set<string>();
    const out: Array<{ text: string; isHistory: boolean }> = [];
    for (const h of matchingHistory) {
      const k = h.toLowerCase();
      if (!seen.has(k)) {
        seen.add(k);
        out.push({ text: h, isHistory: true });
      }
    }
    for (const q of suggestions.queries) {
      const k = q.toLowerCase();
      if (!seen.has(k)) {
        seen.add(k);
        out.push({ text: q, isHistory: false });
      }
    }
    return out.slice(0, 7);
  }, [matchingHistory, suggestions.queries]);

  const submitFullSearch = (raw: string) => {
    const q = raw.trim();
    if (!q) return;
    setValue(q);
    setOpen(false);
    inputRef.current?.blur();
    addSearchQuery(q);
    openSearch(q);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      setOpen(false);
      inputRef.current?.blur();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!open) setOpen(true);
      setActiveIdx((prev) => (prev + 1 < queryRows.length ? prev + 1 : 0));
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx((prev) => (prev - 1 >= 0 ? prev - 1 : queryRows.length - 1));
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (activeIdx >= 0 && queryRows[activeIdx]) {
        submitFullSearch(queryRows[activeIdx].text);
      } else {
        submitFullSearch(value);
      }
    }
  };

  const handleSelectItem = (item: CatalogItem) => {
    setOpen(false);
    inputRef.current?.blur();
    if (item.kind === 'song') {
      void playItem(item);
    } else {
      openItem(item);
    }
  };

  const showPopover =
    open &&
    (queryRows.length > 0 ||
      suggestions.items.length > 0 ||
      (trimmed.length > 0 && loading) ||
      trimmed.length > 0);

  return (
    <div ref={rootRef} className={`relative ${className}`}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submitFullSearch(value);
        }}
        className="relative flex items-center"
      >
        <div
          className={`flex items-center gap-2.5 w-full rounded-full border transition-all duration-200 ${
            compact ? 'h-9 pl-3.5 pr-2' : 'h-10 pl-4 pr-2.5'
          } ${
            open
              ? 'bg-[#141824] border-cyan-400/45 shadow-[0_0_0_3px_rgba(56,232,255,0.12)]'
              : 'bg-white/[0.06] hover:bg-white/[0.09] border-white/[0.08]'
          }`}
        >
          {loading ? (
            <Loader2 className="w-4 h-4 text-cyan-300 animate-spin shrink-0" />
          ) : (
            <Search className={`w-4 h-4 shrink-0 transition-colors ${open ? 'text-cyan-300' : 'text-white/50'}`} />
          )}
          <input
            ref={inputRef}
            type="search"
            enterKeyHint="search"
            value={value}
            onFocus={() => setOpen(true)}
            onChange={(e) => {
              setValue(e.target.value);
              if (!open) setOpen(true);
            }}
            onKeyDown={handleKeyDown}
            placeholder={placeholder}
            aria-label="Search music"
            className="flex-1 min-w-0 bg-transparent text-[13.5px] font-medium text-white placeholder:text-white/40 focus:outline-none [&::-webkit-search-cancel-button]:hidden"
          />
          {value ? (
            <button
              type="button"
              onClick={() => {
                setValue('');
                setSuggestions({ queries: [], items: [] });
                inputRef.current?.focus();
              }}
              className="w-6 h-6 rounded-full hover:bg-white/12 flex items-center justify-center text-white/55 hover:text-white transition shrink-0"
              aria-label="Clear search"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          ) : (
            shortcutLabel && (
              <kbd className="hidden lg:inline-flex font-mono-tech text-[10px] text-white/40 px-1.5 py-0.5 rounded bg-white/[0.06] border border-white/[0.08] whitespace-nowrap shrink-0">
                {shortcutLabel}
              </kbd>
            )
          )}
        </div>
      </form>

      {/* Live Autocomplete Popover */}
      {showPopover && (
        <div
          className="animate-modal-enter absolute left-0 right-0 top-[calc(100%+8px)] z-50 rounded-2xl bg-[#10131d]/96 backdrop-blur-2xl border border-white/[0.11] shadow-[0_28px_70px_-18px_rgba(0,0,0,0.92)] overflow-hidden"
          role="listbox"
        >
          <div className="max-h-[min(68vh,480px)] overflow-y-auto no-scrollbar py-2">
            {/* Predictive text queries */}
            {queryRows.length > 0 && (
              <div className="px-2">
                {!trimmed && (
                  <p className="px-2.5 pt-1 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-white/40">
                    Recent searches
                  </p>
                )}
                {queryRows.map((row, idx) => {
                  const selected = idx === activeIdx;
                  return (
                    <div
                      key={`${row.isHistory ? 'h' : 's'}-${row.text}`}
                      className={`group flex items-center gap-2 rounded-xl transition-colors ${
                        selected ? 'bg-white/[0.11]' : 'hover:bg-white/[0.07]'
                      }`}
                    >
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => submitFullSearch(row.text)}
                        className="flex-1 min-w-0 flex items-center gap-3 px-2.5 py-2 text-left"
                      >
                        {row.isHistory ? (
                          <Clock className="w-3.5 h-3.5 text-white/40 shrink-0" />
                        ) : (
                          <Search className="w-3.5 h-3.5 text-cyan-300/75 shrink-0" />
                        )}
                        <span className="text-[13.5px] font-medium text-white/90 truncate">{row.text}</span>
                      </button>
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          setValue(row.text);
                          inputRef.current?.focus();
                        }}
                        className="w-8 h-8 mr-1 rounded-lg flex items-center justify-center text-white/35 hover:text-white hover:bg-white/10 transition shrink-0"
                        title="Fill search bar"
                        aria-label={`Fill ${row.text}`}
                      >
                        <ArrowUpRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Direct rich entity hits (Artists, Songs, Albums, Playlists) */}
            {suggestions.items.length > 0 && (
              <div className={`px-2 ${queryRows.length > 0 ? 'mt-2 pt-2 border-t border-white/[0.07]' : ''}`}>
                <p className="px-2.5 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-white/40">
                  Top matches
                </p>
                <div className="space-y-0.5">
                  {suggestions.items.map((item) => (
                    <div
                      key={`${item.kind}-${item.id}`}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => handleSelectItem(item)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => e.key === 'Enter' && handleSelectItem(item)}
                      className="group flex items-center gap-3 px-2.5 py-2 rounded-xl hover:bg-white/[0.08] cursor-pointer transition-colors"
                    >
                      <CatalogArt
                        src={item.artworkUrl}
                        alt={item.title}
                        round={item.kind === 'artist'}
                        className="w-10 h-10 shrink-0"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="text-[13.5px] font-semibold text-white truncate">{item.title}</p>
                        <p className="text-[12px] text-white/50 truncate">
                          {kindLabel(item.kind)}
                          {item.artist && item.kind !== 'artist' ? ` · ${item.artist}` : item.subtitle ? ` · ${item.subtitle}` : ''}
                        </p>
                      </div>
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={(e) => {
                          e.stopPropagation();
                          setOpen(false);
                          void playItem(item);
                        }}
                        className="w-8 h-8 rounded-full bg-white/10 group-hover:bg-white text-white group-hover:text-black flex items-center justify-center transition shrink-0"
                        aria-label={`Play ${item.title}`}
                      >
                        {busyId === item.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
                        )}
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Full Search Overview CTA */}
            {trimmed.length > 0 && (
              <div className="px-2 mt-1.5 pt-1.5 border-t border-white/[0.07]">
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => submitFullSearch(trimmed)}
                  className="w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl bg-cyan-400/[0.09] hover:bg-cyan-400/[0.15] text-left transition-colors"
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Search className="w-4 h-4 text-cyan-300 shrink-0" />
                    <span className="text-[13px] font-semibold text-white truncate">
                      See full overview for &ldquo;{trimmed}&rdquo;
                    </span>
                  </span>
                  <span className="inline-flex items-center gap-1 text-[11px] font-mono-tech text-cyan-200/80 shrink-0">
                    <CornerDownLeft className="w-3 h-3" />
                    Enter
                  </span>
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
