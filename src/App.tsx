import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  ChevronLeft,
  Headphones,
  Heart,
  Home,
  Library,
  Menu,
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
import { isNativeApp } from './platform/native';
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
import { StartupSplash } from './components/StartupSplash';
import { DiscordAuthGate } from './components/DiscordAuthGate';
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

const STUDIO_NAV: NavItem[] = [
  { id: 'audiolab', label: 'Audio Lab', icon: Sliders },
  { id: 'together', label: 'Listen Together', icon: Radio },
  { id: 'recognize', label: 'Identify', icon: Mic },
  { id: 'profile', label: 'Profile', icon: User },
  { id: 'stats', label: 'Stats', icon: BarChart3 },
  { id: 'settings', label: 'Settings', icon: Settings },
];

const ALL_NAV = [...PRIMARY_NAV, ...STUDIO_NAV];

const MOBILE_PRIMARY_TABS: NavItem[] = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'search', label: 'Search', icon: Search },
  { id: 'library', label: 'Library', icon: Library },
  { id: 'audiolab', label: 'Audio', icon: Sliders },
];

const MOBILE_MORE_TABS: NavItem[] = [
  { id: 'profile', label: 'Profile', icon: User },
  { id: 'together', label: 'Listen Together', icon: Radio },
  { id: 'recognize', label: 'Identify Song', icon: Mic },
  { id: 'stats', label: 'Listening Stats', icon: BarChart3 },
  { id: 'settings', label: 'Settings', icon: Settings },
];

const AmbientBackdrop: React.FC = () => {
  const { appearance, activeAccentColor, activeSecondaryColor, currentTrack } = useYuma();
  if (appearance.pureBlack) return null;

  if (isNativeApp()) {
    return (
      <div
        className="pointer-events-none fixed inset-0 z-0"
        aria-hidden
        style={{
          background: `radial-gradient(circle at 20% 0%, ${activeAccentColor}26 0%, transparent 55%), radial-gradient(circle at 85% 95%, ${activeSecondaryColor}1f 0%, transparent 52%), #06070a`,
        }}
      />
    );
  }

  const art = appearance.canvasBackdrop ? currentTrack?.artworkUrl : undefined;

  return (
    <div className="pointer-events-none fixed inset-0 overflow-hidden z-0" aria-hidden>
      {art && (
        <img
          key={art}
          src={art}
          alt=""
          referrerPolicy="no-referrer"
          className="animate-ambient-in absolute inset-0 w-full h-full object-cover opacity-[0.16] blur-[120px] saturate-[1.5]"
        />
      )}
      <div
        className="animate-liquid-a absolute -top-[22vh] -left-[12vw] w-[52vw] h-[52vw] max-w-[720px] max-h-[720px] rounded-full blur-[150px] opacity-[0.14] transition-colors duration-[1500ms]"
        style={{ backgroundColor: activeAccentColor }}
      />
      <div
        className="animate-liquid-b absolute -bottom-[26vh] -right-[12vw] w-[48vw] h-[48vw] max-w-[680px] max-h-[680px] rounded-full blur-[150px] opacity-[0.12] transition-colors duration-[1500ms]"
        style={{ backgroundColor: activeSecondaryColor }}
      />
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,transparent_0%,rgba(6,7,10,0.62)_65%,rgba(6,7,10,0.92)_100%)]" />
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
        className={`nav-item w-full h-9 rounded-lg flex items-center gap-3 text-[13.5px] font-medium whitespace-nowrap ${
          collapsed ? 'justify-center px-0' : 'px-3'
        } ${active ? 'is-active text-white bg-white/[0.08] font-semibold' : 'text-white/55 hover:text-white hover:bg-white/[0.04]'}`}
      >
        <Icon className={`w-[18px] h-[18px] shrink-0 transition-transform duration-200 ${active ? 'text-cyan-300' : ''}`} />
        {!collapsed && <span className="truncate">{item.label}</span>}
      </button>
    );
  };

  return (
    <aside
      className={`hidden md:flex shrink-0 flex-col bg-[#080a10]/90 border-r border-white/[0.06] transition-[width] duration-300 ease-out overflow-hidden ${
        collapsed ? 'w-[68px]' : 'w-[238px]'
      }`}
    >
      {/* Primary navigation */}
      <div className="p-2.5 space-y-0.5">{PRIMARY_NAV.map(renderNav)}</div>

      {/* Studio & Social navigation */}
      <div className="px-2.5 pt-2 pb-2.5 border-t border-white/[0.05] space-y-0.5">
        {!collapsed && (
          <p className="px-3 pb-1 text-[10.5px] font-semibold uppercase tracking-wider text-white/35">
            Cyanide
          </p>
        )}
        {STUDIO_NAV.map(renderNav)}
      </div>

      {/* Scrollable Library / Playlists section */}
      <div className="flex-1 min-h-0 flex flex-col border-t border-white/[0.05] overflow-hidden">
        <div
          className={`flex items-center gap-2 pt-2.5 pb-1.5 shrink-0 ${
            collapsed ? 'justify-center px-2' : 'justify-between px-4'
          }`}
        >
          {!collapsed ? (
            <span className="text-[10.5px] font-semibold uppercase tracking-wider text-white/35">
              Playlists
            </span>
          ) : (
            <span className="w-5 h-px bg-white/10" />
          )}
          {!collapsed && (
            <button
              type="button"
              onClick={() => {
                const pl = createPlaylist(`My Playlist #${playlists.length + 1}`, '', []);
                showToast(`Created ${pl.name}`);
              }}
              className="w-6 h-6 rounded-md hover:bg-white/10 flex items-center justify-center text-white/50 hover:text-white transition active:scale-90"
              title="Create playlist"
              aria-label="Create playlist"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar px-2 pb-3 space-y-0.5">
          {/* Liked Songs */}
          <div
            role="button"
            tabIndex={0}
            onClick={() => openLocalPlaylist('liked')}
            onKeyDown={(e) => e.key === 'Enter' && openLocalPlaylist('liked')}
            title={collapsed ? 'Liked Songs' : undefined}
            className={`group w-full flex items-center gap-2.5 p-1.5 rounded-lg hover:bg-white/[0.05] transition cursor-pointer ${
              collapsed ? 'justify-center' : ''
            }`}
          >
            <div className="relative w-9 h-9 rounded-md shrink-0 bg-signature flex items-center justify-center shadow">
              <Heart className="w-4 h-4 text-black fill-black" />
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  playIds(likedTrackIds);
                }}
                aria-label="Play Liked Songs"
                className="absolute inset-0 rounded-md bg-black/50 opacity-0 group-hover:opacity-100 transition flex items-center justify-center"
              >
                <Play className="w-4 h-4 text-white fill-white" />
              </button>
            </div>
            {!collapsed && (
              <div className="min-w-0 text-left">
                <p className="text-[13px] font-semibold text-white/90 truncate">Liked Songs</p>
                <p className="text-[11px] text-white/40 truncate">{likedTrackIds.length} songs</p>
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
                className={`group w-full flex items-center gap-2.5 p-1.5 rounded-lg hover:bg-white/[0.05] transition cursor-pointer ${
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
                    className="w-9 h-9"
                    roundedClass="rounded-md"
                  />
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      playIds(pl.trackIds);
                    }}
                    aria-label={`Play ${pl.name}`}
                    className="absolute inset-0 rounded-md bg-black/50 opacity-0 group-hover:opacity-100 transition flex items-center justify-center"
                  >
                    <Play className="w-4 h-4 text-white fill-white" />
                  </button>
                </div>
                {!collapsed && (
                  <div className="min-w-0 text-left">
                    <p className="text-[13px] font-medium text-white/85 truncate">{pl.name}</p>
                    <p className="text-[11px] text-white/40 truncate">{pl.trackIds.length} songs</p>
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
              className={`group w-full flex items-center gap-2.5 p-1.5 rounded-lg hover:bg-white/[0.05] transition ${
                collapsed ? 'justify-center' : ''
              }`}
            >
              <CatalogArt src={artist.artworkUrl} alt={artist.name} round className="w-9 h-9 shrink-0" />
              {!collapsed && (
                <div className="min-w-0 text-left">
                  <p className="text-[13px] font-medium text-white/85 truncate">{artist.name}</p>
                  <p className="text-[11px] text-white/40 truncate">Artist</p>
                </div>
              )}
            </button>
          ))}
        </div>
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
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [sidePanelOpen, setSidePanelOpen] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('cyanide_side_panel_v1') === '1';
    } catch {
      return false;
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
  const isMoreTabActive = MOBILE_MORE_TABS.some((t) => t.id === activeTab);

  return (
    <div
      className={`cy-app-shell flex flex-col overflow-hidden text-white relative ${
        appearance.pureBlack ? 'bg-black' : 'bg-[#06070a]'
      }`}
    >
      <AmbientBackdrop />

      <WindowsTitleBar />

      <div className="relative z-10 flex-1 flex min-h-0 min-w-0">
        <Sidebar />

        <main
          ref={mainRef}
          onScroll={(e) => {
            const next = e.currentTarget.scrollTop > 36;
            if (next !== scrolled) setScrolled(next);
          }}
          className="relative flex-1 min-w-0 overflow-y-auto overflow-x-hidden bg-[#0a0c12]/65"
        >
          {/* Sticky back/title bar when viewing a detail route or scrolled */}
          {(catalogRoute || scrolled) && (
            <div
              className={`sticky top-0 z-20 h-12 -mb-12 px-4 sm:px-6 lg:px-8 flex items-center gap-2.5 transition-all duration-200 ${
                scrolled
                  ? 'bg-[#0a0c12]/88 backdrop-blur-xl border-b border-white/[0.06]'
                  : 'bg-transparent'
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
                className={`font-display text-sm sm:text-base font-bold tracking-tight truncate transition-all duration-200 ${
                  scrolled ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-1'
                }`}
              >
                {activeLabel}
              </span>
            </div>
          )}

          <div
            key={catalogRoute ? `${catalogRoute.kind}-${catalogRoute.id}` : activeTab}
            className="relative max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-9 pt-5 sm:pt-6 pb-10 sm:pb-14"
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
        <div className="relative z-30 mx-3 mb-1.5 px-3.5 py-1.5 rounded-xl bg-emerald-500/15 border border-emerald-400/30 text-xs text-emerald-100 flex items-center justify-between gap-3">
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

      {/* Native-quality Mobile Bottom Tab Bar (S26 FE safe-area aware) */}
      <nav className="md:hidden relative z-30 shrink-0 bg-[#080a10]/96 backdrop-blur-2xl border-t border-white/[0.08] px-1 pt-1.5 cy-safe-bottom flex items-center justify-around">
        {MOBILE_PRIMARY_TABS.map((item) => {
          const Icon = item.icon;
          const active = !mobileMenuOpen && activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setMobileMenuOpen(false);
                closeAll();
                setActiveTab(item.id);
              }}
              className={`flex flex-col items-center justify-center gap-1 min-w-[58px] py-1 rounded-xl text-[10.5px] font-semibold transition active:scale-90 ${
                active ? 'text-cyan-300' : 'text-white/50'
              }`}
            >
              <Icon className={`w-[20px] h-[20px] transition-transform ${active ? 'scale-105' : ''}`} />
              <span>{item.label}</span>
            </button>
          );
        })}

        <button
          type="button"
          onClick={() => setMobileMenuOpen((v) => !v)}
          className={`flex flex-col items-center justify-center gap-1 min-w-[58px] py-1 rounded-xl text-[10.5px] font-semibold transition active:scale-90 ${
            mobileMenuOpen || isMoreTabActive ? 'text-cyan-300' : 'text-white/50'
          }`}
          aria-label="More pages"
        >
          <Menu className="w-[20px] h-[20px]" />
          <span>More</span>
        </button>
      </nav>

      {/* Mobile "More" Drawer Sheet so every Cyanide screen is 1 tap away on Android */}
      {mobileMenuOpen && (
        <div
          className="md:hidden fixed inset-0 z-40 bg-black/65 backdrop-blur-sm flex items-end animate-backdrop-enter"
          onClick={() => setMobileMenuOpen(false)}
        >
          <div
            className="w-full rounded-t-3xl bg-[#10131d] border-t border-white/[0.1] p-4 pb-6 cy-safe-bottom space-y-2 animate-panel-enter"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1 rounded-full bg-white/20 mx-auto mb-3" />
            <p className="px-2 pb-1 text-xs font-semibold uppercase tracking-wider text-white/40">
              More in Cyanide
            </p>
            <div className="grid grid-cols-1 gap-1">
              {MOBILE_MORE_TABS.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      closeAll();
                      setActiveTab(item.id);
                    }}
                    className={`w-full flex items-center gap-3.5 px-3.5 py-3 rounded-2xl text-left text-sm font-semibold transition active:scale-[0.98] ${
                      active ? 'bg-cyan-400/15 text-cyan-200' : 'text-white/85 hover:bg-white/[0.06]'
                    }`}
                  >
                    <Icon className="w-5 h-5 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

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
          className="animate-toast-enter fixed top-16 left-1/2 z-50 rounded-full px-4 py-2 text-[13px] font-semibold text-black bg-white shadow-2xl pointer-events-none max-w-[90vw] truncate"
        >
          {toastMessage}
        </div>
      )}
    </div>
  );
};

const AuthenticatedApp: React.FC = () => {
  const { me, authChecked } = useSocial();

  if (!authChecked) {
    return (
      <div className="min-h-screen w-full bg-[#06070a] text-white flex items-center justify-center">
        <div className="flex flex-col items-center gap-3">
          <div className="w-8 h-8 rounded-full border-2 border-white/15 border-t-cyan-300 animate-spin" />
          <p className="text-xs font-medium text-white/50">Verifying Discord session…</p>
        </div>
      </div>
    );
  }

  if (!me) {
    return <DiscordAuthGate />;
  }

  return (
    <>
      {/* Kept outside the shell so switching to the mini player never interrupts playback */}
      <YouTubeAudioDeck />
      <YumaDesktopShell />
    </>
  );
};

export function App() {
  return (
    <YumaProvider>
      <SocialProvider>
        <CatalogNavProvider>
          <StartupSplash />
          <AuthenticatedApp />
        </CatalogNavProvider>
      </SocialProvider>
    </YumaProvider>
  );
}

export default App;
