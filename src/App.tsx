import React from 'react';
import {
  BarChart3,
  Compass,
  Home,
  Library,
  Mic,
  Pause,
  Play,
  Radio,
  Settings,
  SkipBack,
  SkipForward,
  Sliders,
  Star,
  Maximize2,
} from 'lucide-react';
import { YumaProvider, useYuma } from './context/YumaContext';
import type { NavTab } from './types/music';
import { WindowsTitleBar } from './components/WindowsTitleBar';
import { MiniPlayerBar } from './components/MiniPlayerBar';
import { UnifiedPlayerSheet } from './components/UnifiedPlayerSheet';
import { SetupWizardModal } from './components/SetupWizardModal';
import { RecapModal } from './components/RecapModal';
import { AodOverlay } from './components/AodOverlay';
import { QuickSearchModal } from './components/QuickSearchModal';
import { OfflineIndicator } from './components/OfflineIndicator';
import { YouTubeAudioDeck } from './components/YouTubeAudioDeck';
import { ArtworkTile } from './components/ArtworkTile';
import { HomeScreen } from './screens/HomeScreen';
import { SearchScreen } from './screens/SearchScreen';
import { LibraryScreen } from './screens/LibraryScreen';
import { AudioLabScreen } from './screens/AudioLabScreen';
import { TogetherScreen } from './screens/TogetherScreen';
import { RecognitionScreen } from './screens/RecognitionScreen';
import { StatsScreen } from './screens/StatsScreen';
import { SettingsScreen } from './screens/SettingsScreen';

const NAV_ITEMS: {
  id: NavTab;
  label: string;
  shortLabel: string;
  icon: React.ComponentType<{ className?: string }>;
}[] = [
  { id: 'home', label: 'Home', shortLabel: 'Home', icon: Home },
  { id: 'search', label: 'Explore', shortLabel: 'Search', icon: Compass },
  { id: 'library', label: 'Library', shortLabel: 'Library', icon: Library },
  { id: 'audiolab', label: 'Audio Lab', shortLabel: 'DSP', icon: Sliders },
  { id: 'together', label: 'Music Together', shortLabel: 'Together', icon: Radio },
  { id: 'recognize', label: 'Recognition', shortLabel: 'ID', icon: Mic },
  { id: 'stats', label: 'Stats & News', shortLabel: 'Stats', icon: BarChart3 },
  { id: 'settings', label: 'Settings', shortLabel: 'Settings', icon: Settings },
];

const YumaDesktopShell: React.FC = () => {
  const {
    activeTab,
    setActiveTab,
    sidebarCollapsed,
    appearance,
    activeAccentColor,
    activeSecondaryColor,
    miniWindowMode,
    setMiniWindowMode,
    currentTrack,
    isPlaying,
    togglePlayPause,
    nextTrack,
    prevTrack,
    toastMessage,
  } = useYuma();

  // Compact Windows Mini-Window Mode
  if (miniWindowMode) {
    return (
      <div className="min-h-screen bg-[#050a12] text-white flex flex-col items-center justify-center p-4 relative overflow-hidden">
        <div
          className="pointer-events-none absolute inset-0 opacity-30"
          style={{
            background: `radial-gradient(circle at 50% 40%, ${activeAccentColor}66 0%, transparent 65%)`,
          }}
        />
        <div className="animate-modal-enter relative w-full max-w-sm liquid-glass rounded-3xl p-5 space-y-5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <img src="/cyanide-icon.png" alt="Cyanide" className="w-5 h-5 rounded-md object-cover" />
              <span className="font-display text-xs font-semibold text-white/90">Cyanide Mini</span>
            </div>
            <button
              type="button"
              onClick={() => setMiniWindowMode(false)}
              className="h-7 px-2.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs text-white flex items-center gap-1.5 transition"
            >
              <Maximize2 className="w-3 h-3" />
              Expand
            </button>
          </div>

          {currentTrack && (
            <div className="flex items-center gap-3.5">
              <ArtworkTile track={currentTrack} size="md" />
              <div className="min-w-0 flex-1">
                <p className="font-display font-semibold text-base text-white truncate">{currentTrack.title}</p>
                <p className="text-xs text-white/55 truncate">{currentTrack.artist}</p>
                <p className="text-[11px] font-mono-tech text-white/40 truncate mt-0.5">{currentTrack.codecLabel}</p>
              </div>
            </div>
          )}

          <div className="flex items-center justify-center gap-4">
            <button
              type="button"
              onClick={prevTrack}
              className="w-9 h-9 rounded-full hover:bg-white/10 flex items-center justify-center text-white/80 transition active:scale-90"
              aria-label="Previous"
            >
              <SkipBack className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={togglePlayPause}
              className="w-12 h-12 rounded-full bg-white text-black flex items-center justify-center hover:scale-105 active:scale-95 transition"
              aria-label={isPlaying ? 'Pause' : 'Play'}
            >
              {isPlaying ? <Pause className="w-5 h-5 fill-current" /> : <Play className="w-5 h-5 fill-current ml-0.5" />}
            </button>
            <button
              type="button"
              onClick={nextTrack}
              className="w-9 h-9 rounded-full hover:bg-white/10 flex items-center justify-center text-white/80 transition active:scale-90"
              aria-label="Next"
            >
              <SkipForward className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`h-screen flex flex-col overflow-hidden text-white relative ${
        appearance.pureBlack ? 'bg-black' : 'bg-[#050a12]'
      }`}
    >
      {/* Fluid Liquid Ambient Background Orbs */}
      {!appearance.pureBlack && (
        <div className="pointer-events-none fixed inset-0 overflow-hidden z-0">
          <div
            className="animate-liquid-a absolute -top-32 -left-24 w-[540px] h-[540px] rounded-full blur-[145px] opacity-25 transition-colors duration-1000"
            style={{ backgroundColor: activeAccentColor }}
          />
          <div
            className="animate-liquid-b absolute -bottom-36 -right-24 w-[580px] h-[580px] rounded-full blur-[155px] opacity-20 transition-colors duration-1000"
            style={{ backgroundColor: activeSecondaryColor }}
          />
        </div>
      )}

      {/* Windows 11 Frameless Liquid Glass Title Bar */}
      <WindowsTitleBar />

      {/* Desktop Body: Collapsible Mica Sidebar + Fluid Main Canvas */}
      <div className="relative z-10 flex-1 flex min-h-0">
        {/* Left Navigation Rail (Desktop — smoothly collapses with title bar toggle or Ctrl+B) */}
        <aside
          aria-hidden={sidebarCollapsed}
          className={`hidden md:flex shrink-0 flex-col justify-between bg-[#070d18]/60 backdrop-blur-2xl transition-all duration-300 ease-out overflow-hidden ${
            sidebarCollapsed
              ? 'w-0 p-0 border-r-0 opacity-0 pointer-events-none'
              : 'w-[240px] p-3 border-r border-white/[0.08] opacity-100'
          }`}
        >
          <nav className="space-y-1 min-w-[216px]">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`w-full h-10 px-3.5 rounded-xl flex items-center gap-3 text-sm font-medium transition-all duration-200 whitespace-nowrap shrink-0 active:scale-[0.98] ${
                    active
                      ? 'bg-white/[0.13] text-white border border-white/[0.14] shadow-sm translate-x-0.5'
                      : 'text-white/60 hover:text-white hover:bg-white/[0.06] border border-transparent'
                  }`}
                >
                  <Icon className={`w-4 h-4 shrink-0 transition-transform duration-200 ${active ? 'text-cyan-300 scale-105' : ''}`} />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </nav>

          {/* Compact YumaPlayer Open-Source Attribution + GitHub Star CTA */}
          <div className="space-y-2 min-w-[216px]">
            <a
              href="https://github.com/MuwMx/YumaPlayer"
              target="_blank"
              rel="noopener noreferrer"
              className="group block px-3 py-2.5 rounded-xl bg-white/[0.04] hover:bg-white/[0.09] border border-white/[0.08] hover:border-amber-300/30 transition space-y-1.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-white/90 truncate">
                  Built on YumaPlayer
                </span>
                <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-amber-300 group-hover:text-amber-200 shrink-0">
                  <Star className="w-3 h-3 fill-amber-300" />
                  Star
                </span>
              </div>
              <p className="text-[10px] text-white/45 leading-snug">
                Partially built on YumaPlayer&apos;s Android architecture. Star it on GitHub!
              </p>
            </a>
          </div>
        </aside>

        {/* Scrollable Workspace with Fluid View Glide */}
        <main className="flex-1 overflow-y-auto px-4 sm:px-7 pt-6 pb-36 md:pb-28">
          <div key={activeTab} className="max-w-6xl mx-auto animate-view-enter">
            {activeTab === 'home' && <HomeScreen />}
            {activeTab === 'search' && <SearchScreen />}
            {activeTab === 'library' && <LibraryScreen />}
            {activeTab === 'audiolab' && <AudioLabScreen />}
            {activeTab === 'together' && <TogetherScreen />}
            {activeTab === 'recognize' && <RecognitionScreen />}
            {activeTab === 'stats' && <StatsScreen />}
            {activeTab === 'settings' && <SettingsScreen />}
          </div>
        </main>
      </div>

      {/* Mobile Bottom Navigation */}
      <nav className="md:hidden fixed bottom-0 inset-x-0 z-30 h-14 px-2 bg-[#070d18]/92 backdrop-blur-2xl border-t border-white/10 flex items-center justify-around">
        {NAV_ITEMS.slice(0, 5).map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={`flex flex-col items-center justify-center gap-0.5 px-2 py-1 rounded-lg text-[10px] transition ${
                active ? 'text-cyan-300 font-semibold' : 'text-white/50'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span>{item.shortLabel}</span>
            </button>
          );
        })}
      </nav>

      {/* Floating Dock & Modals */}
      <YouTubeAudioDeck />
      <MiniPlayerBar />
      <UnifiedPlayerSheet />
      <SetupWizardModal />
      <RecapModal />
      <AodOverlay />
      <QuickSearchModal />
      <OfflineIndicator />

      {/* Toast Notification */}
      {toastMessage && (
        <div
          key={toastMessage}
          className="animate-toast-enter fixed top-14 left-1/2 z-50 liquid-glass rounded-xl px-4 py-2 text-xs font-medium text-white shadow-2xl pointer-events-none"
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
      <YumaDesktopShell />
    </YumaProvider>
  );
}

export default App;
