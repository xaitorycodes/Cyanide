import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useYuma } from './YumaContext';

export type CatalogRoute =
  | { kind: 'album'; id: string }
  | { kind: 'artist'; id: string }
  | { kind: 'playlist'; id: string }
  | { kind: 'local-playlist'; id: string }
  | { kind: 'profile'; id: string }; // id = username

interface CatalogNavValue {
  stack: CatalogRoute[];
  current: CatalogRoute | null;
  openAlbum: (id: string) => void;
  openArtist: (id: string) => void;
  openPlaylist: (id: string) => void;
  openLocalPlaylist: (id: string) => void;
  openProfile: (username: string) => void;
  back: () => void;
  closeAll: () => void;
  /** Title of the open detail page, shown in the sticky header */
  title: string;
  setTitle: (title: string) => void;
  /** Shared search query triggered from the top bar or quick search */
  pendingSearchQuery: string;
  pendingSearchSeq: number;
  openSearch: (query: string) => void;
}

const CatalogNavContext = createContext<CatalogNavValue | null>(null);

/** Tiny in-app router for album / artist / playlist detail pages, layered over the active tab. */
export const CatalogNavProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { activeTab, setActiveTab } = useYuma();
  const [stack, setStack] = useState<CatalogRoute[]>([]);
  const [title, setTitle] = useState('');
  const [pendingSearchQuery, setPendingSearchQuery] = useState('');
  const [pendingSearchSeq, setPendingSearchSeq] = useState(0);

  const push = useCallback((route: CatalogRoute) => {
    if (!route.id) return;
    setStack((prev) => {
      const top = prev[prev.length - 1];
      if (top && top.kind === route.kind && top.id === route.id) return prev;
      return [...prev.slice(-24), route];
    });
  }, []);

  const openAlbum = useCallback((id: string) => push({ kind: 'album', id }), [push]);
  const openArtist = useCallback((id: string) => push({ kind: 'artist', id }), [push]);
  const openPlaylist = useCallback((id: string) => push({ kind: 'playlist', id }), [push]);
  const openLocalPlaylist = useCallback((id: string) => push({ kind: 'local-playlist', id }), [push]);
  const openProfile = useCallback((username: string) => push({ kind: 'profile', id: username.toLowerCase() }), [push]);
  const back = useCallback(() => setStack((prev) => prev.slice(0, -1)), []);
  const closeAll = useCallback(() => setStack([]), []);
  const openSearch = useCallback(
    (query: string) => {
      const q = query.trim();
      setStack([]);
      setPendingSearchQuery(q);
      setPendingSearchSeq((n) => n + 1);
      setActiveTab('search');
    },
    [setActiveTab],
  );

  // Switching sidebar tab closes any open detail page
  const lastTab = useRef(activeTab);
  useEffect(() => {
    if (lastTab.current !== activeTab) {
      lastTab.current = activeTab;
      setStack([]);
    }
  }, [activeTab]);

  // Mouse "back" button / Alt+Left navigates back through detail pages
  useEffect(() => {
    const onMouse = (e: MouseEvent) => {
      if (e.button === 3) setStack((prev) => (prev.length ? prev.slice(0, -1) : prev));
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey && e.key === 'ArrowLeft') setStack((prev) => (prev.length ? prev.slice(0, -1) : prev));
    };
    window.addEventListener('mouseup', onMouse);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mouseup', onMouse);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  const value = useMemo<CatalogNavValue>(
    () => ({
      stack,
      current: stack[stack.length - 1] ?? null,
      openAlbum,
      openArtist,
      openPlaylist,
      openLocalPlaylist,
      openProfile,
      back,
      closeAll,
      title,
      setTitle,
      pendingSearchQuery,
      pendingSearchSeq,
      openSearch,
    }),
    [
      stack,
      openAlbum,
      openArtist,
      openPlaylist,
      openLocalPlaylist,
      openProfile,
      back,
      closeAll,
      title,
      pendingSearchQuery,
      pendingSearchSeq,
      openSearch,
    ],
  );

  return <CatalogNavContext.Provider value={value}>{children}</CatalogNavContext.Provider>;
};

export function useCatalogNav(): CatalogNavValue {
  const ctx = useContext(CatalogNavContext);
  if (!ctx) throw new Error('useCatalogNav must be used inside CatalogNavProvider');
  return ctx;
}
