import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  ChevronLeft,
  Headphones,
  Heart,
  Home,
  Library,
  Mic,
  Play,
  Plus,
  Radio,
  Search,
  Settings,
  Sliders,
  User,
  X,
} from 'lucide-react';
import { YumaProvider, useYuma } from './context/YumaContext';
import { CatalogNavProvider, useCatalogNav } from './context/CatalogNavContext';
import { SocialProvider, useSocial } from './context/SocialContext';
import { useFollowedArtists } from './hooks/useFollowedArtists';
import type { NavTab, Track } from './types/music';
import { WindowsTitleBar } from './components/WindowsTitleBar';
import { MiniPlayerBar } from './components/MiniPlayerBar';
import { UnifiedPlayerSheet } from './components/UnifiedPlayerSheet';
import { SetupWizardModal } from './components/SetupWizardModal';
import { RecapModal } from './components/RecapModal';
import { AodOverlay } from './components/AodOverlay';
import { QuickSearchModal } from './components/QuickSearchModal';
import { OfflineIndicator } from './components/OfflineIndicator';
import { YouTubeAudioDeck } from './components/YouTubeAudioDeck';
import { MiniWindow } from './components/MiniWindow';
import { ArtworkTile } from './components/ArtworkTile';
import { CatalogArt } from './components/CatalogViews';
import { NowPlayingSidePanel } from './components/NowPlayingSidePanel';
import { UpdateBanner } from './components/UpdateBanner';
import { HomeScreen } from './screens/HomeScreen';
import { SearchScreen } from './screens/SearchScreen';
import { LibraryScreen } from './screens/LibraryScreen';
import { AudioLabScreen } from './screens/AudioLabScreen';
import { TogetherScreen } from './screens/TogetherScreen';
import { RecognitionScreen } from './screens/RecognitionScreen';
import { StatsScreen } from './screens/StatsScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { ProfileScreen } from './screens/ProfileScreen';
import { CatalogDetailScreen } from './screens/CatalogDetailScreen';

type NavItem = {
  id: NavTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
};

const PRIMARY_NAV: NavItem[] = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'search', label: 'Search', icon: Search },
  { id: 'library', label: 'Library', icon: Library },
];

const SECONDARY_NAV: NavItem[] = [
  { id: 'profile', label: 'Profile', icon: User },
  { id: 'audiolab', label: 'Audio Lab', icon: Sliders },
  { id: 'together', label: 'Listen Together', icon: Radio },
  { id: 'recognize', label: 'Identify', icon: Mic },
  { id: 'stats', label: 'Stats', icon: BarChart3 },
  { id: 'settings', label: 'Settings', icon: Settings },
];

const ALL_NAV = [...PRIMARY_NAV, ...SECONDARY_NAV];

const AmbientBackdrop: React.FC = () => {
  const { appearance, activeAccentColor, activeSecondaryColor, currentTrack } = useYuma();
  if (appearance.pureBlack) return null;
  const art = appearance.canvasBackdrop ? currentTrack?.artworkUrl : undefined;

  return (
    <div className="pointer-events-none fixed inset-0 overflow-hidden z-0" aria-hidden>
      {art && (
        <img
          key={art}
          src={art}
          alt=""
          referrerPolicy="no-referrer"
          className="animate-ambient-in absolute inset-0 w-full h-full object-cover opacity-[0.28] blur-[110px] saturate-[1.8]"
        />
      )}
      <div
        className="animate-liquid-a absolute -top-[20vh] -left-[10vw] w-[60vw] h-[60vw] max-w-[820px] max-h-[820px] rounded-full blur-[140px] opacity-[0.22] transition-colors duration-[1500ms]"
        style={{ backgroundColor: activeAccentColor }}
      />
      <div
        className="animate-liquid-b absolute -bottom-[25vh] -right-[10vw] w-[55vw] h-[55vw] max-w-[760px] max-h-[760px] rounded-full blur-[150px] opacity-[0.18] transition-colors duration-[1500ms]"
        style={{ backgroundColor: activeSecondaryColor }}
      />
      <div className="animate-liquid-c absolute top-[30vh] left-[35vw] w-[40vw] h-[40vw] max-w-[560px] max-h-[560px] rounded-full blur-[160px] opacity-[0.1] bg-violet-500" />
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,transparent_0%,rgba(7,7,11,0.55)_70%,rgba(7,7,11,0.85)_100%)]" />
    </div>
  );
};

const Sidebar: React.FC = () => {
  const {
    activeTab,
    setActiveTab,
    sidebarCollapsed,
    playlists,
    allTracks,
    likedTrackIds,
    playQueue,
    createPlaylist,
    showToast,
  } = useYuma();
  const { openArtist, openLocalPlaylist, closeAll } = useCatalogNav();
  const { followedArtists } = useFollowedArtists();

  const trackMap = useMemo(() => {
    const m = new Map<string, Track>();
    allTracks.forEach((t) => m.set(t.id, t));
    return m;
  }, [allTracks]);

  const resolve = (ids: string[]) =>
    ids.map((id) => trackMap.get(id)).filter((t): t is Track => Boolean(t));

  const playIds = (ids: string[]) => {
    const list = resolve(ids);
    if (list.length > 0) playQueue(list, 0);
    else showToast('Nothing to play yet');
  };

  const collapsed = sidebarCollapsed;

  const renderNav = (item: NavItem) => {
    const Icon = item.icon;
    const active = activeTab === item.id;
    return (
      <button
        key={item.id}
        type="button"
        onClick={() => {
          closeAll();
          setActiveTab(item.id);
        }}
        title={collapsed ? item.label : undefined}
        className={`nav-item w-full h-10 rounded-lg flex items-center gap-4 text-[14px] font-semibold whitespace-nowrap ${
          collapsed ? 'justify-center px-0' : 'px-3'
        } ${active ? 'is-active text-white bg-white/[0.07]' : 'text-white/55 hover:text-white'}`}
      >
        <Icon className={`w-[20px] h-[20px] shrink-0 transition-transform duration-300 ${active ? 'scale-110' : ''}`} />
        {!collapsed && <span className="truncate">{item.label}</span>}
      </button>
    );
  };

  return (
    <aside
      className={`hidden md:flex shrink-0 flex-col gap-2 transition-[width] duration-300 ease-out ${
        collapsed ? 'w-[76px]' : 'w-[280px]'
      }`}
    >
      <nav className="liquid-glass rounded-2xl p-2 space-y-0.5">{PRIMARY_NAV.map(renderNav)}</nav>

      <div className="liquid-glass rounded-2xl flex-1 min-h-0 flex flex-col overflow-hidden">
        <div className={`flex items-center gap-2 pt-3 pb-2 ${collapsed ? 'justify-center px-2' : 'justify-between px-4'}`}>
          <button
            type="button"
            onClick={() => setActiveTab('library')}
            className="flex items-center gap-3 text-white/60 hover:text-white transition font-semibold text-[14px]"
            title="Your Library"
          >
            <Library className="w-5 h-5" />
            {!collapsed && <span>Your Library</span>}
          </button>
          {!collapsed && (
            <button
              type="button"
              onClick={() => {
                const pl = createPlaylist(`My Playlist #${playlists.length + 1}`, '', []);
                showToast(`Created ${pl.name}`);
              }}
              className="w-8 h-8 rounded-full hover:bg-white/10 flex items-center justify-center text-white/60 hover:text-white transition active:scale-90"
              title="Create playlist"
              aria-label="Create playlist"
            >
              <Plus className="w-4 h-4" />
            </button>
          )}
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar px-2 pb-2 space-y-0.5">
          <div
            role="button"
            tabIndex={0}
            onClick={() => openLocalPlaylist('liked')}
            onKeyDown={(e) => e.key === 'Enter' && openLocalPlaylist('liked')}
            title={collapsed ? 'Liked Songs' : undefined}
            className={`group w-full flex items-center gap-3 p-2 rounded-lg hover:bg-white/[0.06] transition cursor-pointer ${
              collapsed ? 'justify-center' : ''
            }`}
          >
            <div className="relative w-12 h-12 rounded-md shrink-0 bg-signature flex items-center justify-center shadow-lg">
              <Heart className="w-5 h-5 text-white fill-white" />
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  playIds(likedTrackIds);
                }}
                aria-label="Play Liked Songs"
                className="absolute inset-0 rounded-md bg-black/40 opacity-0 group-hover:opacity-100 transition flex items-center justify-center"
              >
                <Play className="w-5 h-5 text-white fill-white" />
              </button>
            </div>
            {!collapsed && (
              <div className="min-w-0 text-left">
                <p className="text-[14px] font-semibold text-white truncate">Liked Songs</p>
                <p className="text-xs text-white/50 truncate">Playlist · {likedTrackIds.length} songs</p>
              </div>
            )}
          </div>

          {playlists.map((pl) => {
            const first = trackMap.get(pl.trackIds[0] ?? '');
            return (
              <div
                key={pl.id}
                role="button"
                tabIndex={0}
                onClick={() => openLocalPlaylist(pl.id)}
                onKeyDown={(e) => e.key === 'Enter' && openLocalPlaylist(pl.id)}
                title={collapsed ? pl.name : undefined}
                className={`group w-full flex items-center gap-3 p-2 rounded-lg hover:bg-white/[0.06] transition cursor-pointer ${
                  collapsed ? 'justify-center' : ''
                }`}
              >
                <div className="relative shrink-0">
                  <ArtworkTile
                    artworkUrl={pl.artworkUrl || first?.artworkUrl}
                    accentColor={pl.accentColor}
                    secondaryColor={pl.secondaryColor}
                    styleVariant="prism"
                    title={pl.name}
                    className="w-12 h-12"
                    roundedClass="rounded-md"
                  />
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      playIds(pl.trackIds);
                    }}
                    aria-label={`Play ${pl.name}`}
                    className="absolute inset-0 rounded-md bg-black/40 opacity-0 group-hover:opacity-100 transition flex items-center justify-center"
                  >
                    <Play className="w-5 h-5 text-white fill-white" />
                  </button>
                </div>
                {!collapsed && (
                  <div className="min-w-0 text-left">
                    <p className="text-[14px] font-semibold text-white truncate">{pl.name}</p>
                    <p className="text-xs text-white/50 truncate">
                      {pl.source === 'spotify' ? 'Spotify' : pl.source === 'yt_music' ? 'YouTube Music' : 'Playlist'} ·{' '}
                      {pl.trackIds.length} songs
                    </p>
                  </div>
                )}
              </div>
            );
          })}

          {followedArtists.map((artist) => (
            <button
              key={artist.id}
              type="button"
              onClick={() => openArtist(artist.id)}
              title={collapsed ? artist.name : undefined}
              className={`group w-full flex items-center gap-3 p-2 rounded-lg hover:bg-white/[0.06] transition ${
                collapsed ? 'justify-center' : ''
              }`}
            >
              <CatalogArt src={artist.artworkUrl} alt={artist.name} round className="w-12 h-12 shrink-0" />
              {!collapsed && (
                <div className="min-w-0 text-left">
                  <p className="text-[14px] font-semibold text-white truncate">{artist.name}</p>
                  <p className="text-xs text-white/50 truncate">Artist</p>
                </div>
              )}
            </button>
          ))}

          {!collapsed && playlists.length === 0 && followedArtists.length === 0 && (
            <div className="m-2 p-4 rounded-xl bg-white/[0.05] space-y-2">
              <p className="text-sm font-bold text-white">Create your first playlist</p>
              <p className="text-xs text-white/55">It's easy, we'll help you.</p>
              <button
                type="button"
                onClick={() => setActiveTab('library')}
                className="mt-1 h-8 px-4 rounded-full bg-white text-black text-xs font-bold hover:scale-105 transition"
              >
                Open Library
              </button>
            </div>
          )}
        </div>

        <nav className="border-t border-white/[0.06] p-2 space-y-0.5">{SECONDARY_NAV.map(renderNav)}</nav>
      </div>
    </aside>
  );
};

const YumaDesktopShell: React.FC = () => {
  const { activeTab, setActiveTab, appearance, miniWindowMode, toastMessage } = useYuma();
  const { current: catalogRoute, back: catalogBack, closeAll, title: catalogTitle } = useCatalogNav();
  const { listenAlongTarget, stopListenAlong } = useSocial();
  const mainRef = useRef<HTMLElement | null>(null);
  const [scrolled, setScrolled] = useState(false);
  const [sidePanelOpen, setSidePanelOpen] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('cyanide_side_panel_v1') !== '0';
    } catch {
      return true;
    }
  });

  const toggleSidePanel = () => {
    setSidePanelOpen((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('cyanide_side_panel_v1', next ? '1' : '0');
      } catch {
        // ignore
      }
      return next;
    });
  };

  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 });
    setScrolled(false);
  }, [activeTab, catalogRoute]);

  if (miniWindowMode) {
    return <MiniWindow />;
  }

  const activeLabel = catalogRoute ? catalogTitle : (ALL_NAV.find((n) => n.id === activeTab)?.label ?? '');

  return (
    <div
      className={`h-screen flex flex-col overflow-hidden text-white relative ${
        appearance.pureBlack ? 'bg-black' : 'bg-[#07070b]'
      }`}
    >
      <AmbientBackdrop />

      <WindowsTitleBar />

      <div className="relative z-10 flex-1 flex min-h-0 gap-2 px-2 pb-2">
        <Sidebar />

        <main
          ref={mainRef}
          onScroll={(e) => {
            const next = e.currentTarget.scrollTop > 40;
            if (next !== scrolled) setScrolled(next);
          }}
          className="relative flex-1 min-w-0 overflow-y-auto overflow-x-hidden rounded-2xl bg-[#0c0c11]/70 border border-white/[0.06] backdrop-blur-xl"
        >
          {/* Sticky header that solidifies on scroll */}
          <div
            className={`sticky top-0 z-20 h-14 -mb-14 px-6 flex items-center gap-3 transition-[background-color,backdrop-filter,box-shadow] duration-300 ${
              scrolled ? 'bg-[#0c0c11]/85 backdrop-blur-xl shadow-[0_8px_24px_-12px_rgba(0,0,0,0.8)]' : 'bg-transparent'
            }`}
          >
            {catalogRoute && (
              <button
                type="button"
                onClick={catalogBack}
                className="w-8 h-8 rounded-full bg-black/50 hover:bg-black/75 border border-white/15 flex items-center justify-center text-white transition active:scale-90 shrink-0"
                aria-label="Go back"
                title="Back"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
            )}
            <span
              className={`font-display text-lg font-extrabold tracking-tight truncate transition-all duration-300 ${
                scrolled ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-2'
              }`}
            >
              {activeLabel}
            </span>
          </div>

          <div
            key={catalogRoute ? `${catalogRoute.kind}-${catalogRoute.id}` : activeTab}
            className="relative max-w-[1500px] mx-auto px-4 sm:px-6 lg:px-8 pt-8 pb-16 animate-view-enter"
          >
            {catalogRoute ? (
              <CatalogDetailScreen route={catalogRoute} />
            ) : (
              <>
                {activeTab === 'home' && <HomeScreen />}
                {activeTab === 'search' && <SearchScreen />}
                {activeTab === 'library' && <LibraryScreen />}
                {activeTab === 'profile' && <ProfileScreen />}
                {activeTab === 'audiolab' && <AudioLabScreen />}
                {activeTab === 'together' && <TogetherScreen />}
                {activeTab === 'recognize' && <RecognitionScreen />}
                {activeTab === 'stats' && <StatsScreen />}
                {activeTab === 'settings' && <SettingsScreen />}
              </>
            )}
          </div>
        </main>

        <NowPlayingSidePanel open={sidePanelOpen} onClose={() => setSidePanelOpen(false)} />
      </div>

      {/* Active Listen Along bar */}
      {listenAlongTarget && (
        <div className="relative z-30 mx-2 mb-1.5 px-4 py-1.5 rounded-xl bg-emerald-500/20 border border-emerald-400/35 text-xs text-emerald-100 flex items-center justify-between gap-3">
          <span className="flex items-center gap-2 truncate">
            <Headphones className="w-3.5 h-3.5 text-emerald-300 shrink-0" />
            <span className="truncate">
              Listening along with <strong className="text-white">{listenAlongTarget.displayName}</strong>
            </span>
          </span>
          <button
            type="button"
            onClick={stopListenAlong}
            className="h-6 px-2.5 rounded-full bg-white/15 hover:bg-white/25 text-[11px] font-semibold text-white flex items-center gap-1 shrink-0"
          >
            <X className="w-3 h-3" />
            Leave
          </button>
        </div>
      )}

      <MiniPlayerBar sidePanelOpen={sidePanelOpen} onToggleSidePanel={toggleSidePanel} />

      {/* Mobile tab bar */}
      <nav className="md:hidden relative z-30 h-14 shrink-0 px-2 bg-[#07070b]/95 backdrop-blur-2xl border-t border-white/10 flex items-center justify-around">
        {[...PRIMARY_NAV, SECONDARY_NAV[0], SECONDARY_NAV[4]].map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
          closeAll();
          setActiveTab(item.id);
        }}
              className={`flex flex-col items-center justify-center gap-0.5 px-2 py-1 text-[10px] font-semibold transition active:scale-90 ${
                active ? 'text-white' : 'text-white/45'
              }`}
            >
              <Icon className="w-5 h-5" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      <UnifiedPlayerSheet />
      <SetupWizardModal />
      <RecapModal />
      <AodOverlay />
      <QuickSearchModal />
      <OfflineIndicator />
      <UpdateBanner />

      {toastMessage && (
        <div
          key={toastMessage}
          className="animate-toast-enter fixed top-14 left-1/2 z-50 rounded-full px-5 py-2.5 text-[13px] font-semibold text-black bg-white shadow-2xl pointer-events-none"
        >
          {toastMessage}
        </div>
      )}
    </div>
  );
};

export function App() {
  return (
    <YumaProvider>
      <SocialProvider>
        <CatalogNavProvider>
          {/* Kept outside the shell so switching to the mini player never interrupts playback */}
          <YouTubeAudioDeck />
          <YumaDesktopShell />
        </CatalogNavProvider>
      </SocialProvider>
    </YumaProvider>
  );
}

export default App;
