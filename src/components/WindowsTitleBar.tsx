import React, { useState } from 'react';
import {
  Download,
  Minimize2,
  Minus,
  MoonStar,
  PanelLeftClose,
  PanelLeftOpen,
  PictureInPicture2,
  Search,
  Square,
  Wand2,
  X,
} from 'lucide-react';
import { useYuma } from '../context/YumaContext';
import { usePWAInstall } from '../hooks/usePWAInstall';
import type { NavTab } from '../types/music';

const TAB_LABELS: Record<NavTab, string> = {
  home: 'Home',
  search: 'Explore & Search',
  library: 'Library',
  audiolab: 'Audio Lab',
  together: 'Music Together',
  recognize: 'Music Recognition',
  stats: 'Listening Stats',
  settings: 'Settings',
};

export const WindowsTitleBar: React.FC = () => {
  const {
    activeTab,
    sidebarCollapsed,
    toggleSidebar,
    setSetupWizardOpen,
    setQuickSearchOpen,
    aodMode,
    setAodMode,
    miniWindowMode,
    setMiniWindowMode,
    showToast,
  } = useYuma();
  const { isInstallable, isInstalled, isIOS, isElectron, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const handleMinimize = () => {
    if (window.yumaDesktop) {
      window.yumaDesktop.minimize();
    } else {
      setMiniWindowMode(!miniWindowMode);
      showToast(miniWindowMode ? 'Restored full desktop view' : 'Switched to compact mini-window');
    }
  };

  const handleMaximize = async () => {
    if (window.yumaDesktop) {
      window.yumaDesktop.toggleMaximize();
      return;
    }
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
        setIsFullscreen(true);
      } else {
        await document.exitFullscreen();
        setIsFullscreen(false);
      }
    } catch {
      setMiniWindowMode(false);
    }
  };

  const handleClose = () => {
    if (window.yumaDesktop) {
      window.yumaDesktop.close();
    } else {
      setAodMode(true);
    }
  };

  const handleInstallClick = async () => {
    if (isIOS) {
      setShowIOSGuide(true);
      return;
    }
    const ok = await install();
    if (ok) showToast('Cyanide installed as a Windows desktop app');
  };

  const showInstallBtn = !isInstalled && !isElectron && (isInstallable || isIOS);

  return (
    <>
      <header className="win-drag h-11 shrink-0 px-3 md:px-4 flex items-center justify-between gap-3 border-b border-white/[0.08] bg-[#060b14]/80 backdrop-blur-2xl select-none z-30">
        {/* Left: Sidebar Toggle + App Icon + Breadcrumb */}
        <div className="win-no-drag flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={toggleSidebar}
            className="hidden md:flex w-8 h-7 rounded-lg hover:bg-white/[0.1] items-center justify-center text-white/70 hover:text-white transition active:scale-95 shrink-0"
            title={sidebarCollapsed ? 'Show sidebar (Ctrl+B)' : 'Hide sidebar (Ctrl+B)'}
            aria-label={sidebarCollapsed ? 'Show sidebar' : 'Hide sidebar'}
          >
            {sidebarCollapsed ? <PanelLeftOpen className="w-4 h-4" /> : <PanelLeftClose className="w-4 h-4" />}
          </button>
          <img
            src="/cyanide-icon.png"
            alt="Cyanide"
            className="w-6 h-6 rounded-lg object-cover shadow-md ring-1 ring-cyan-300/25 shrink-0 transition-transform duration-300 hover:scale-110"
          />
          <span className="font-display font-bold text-[13.5px] tracking-tight text-white whitespace-nowrap">
            Cyanide
          </span>
          <span className="text-white/25 text-xs hidden sm:inline">/</span>
          <span className="text-xs text-white/55 truncate hidden sm:inline">
            {TAB_LABELS[activeTab]}
          </span>
        </div>

        {/* Center: Windows Command Palette Search Trigger */}
        <button
          type="button"
          onClick={() => setQuickSearchOpen(true)}
          className="win-no-drag hidden md:flex items-center justify-between gap-3 w-72 lg:w-96 h-7 px-3 rounded-lg bg-white/[0.06] hover:bg-white/[0.11] border border-white/[0.09] text-xs text-white/55 hover:text-white/85 transition"
          aria-label="Open quick command search"
        >
          <span className="flex items-center gap-2 truncate">
            <Search className="w-3.5 h-3.5 shrink-0 text-white/45" />
            <span className="truncate">Search tracks, DSP presets, commands...</span>
          </span>
          <kbd className="font-mono-tech text-[10px] text-white/40 whitespace-nowrap shrink-0">
            Ctrl K
          </kbd>
        </button>

        {/* Right: Desktop Utility & Window Controls */}
        <div className="win-no-drag flex items-center gap-1 shrink-0">
          {showInstallBtn && (
            <button
              type="button"
              onClick={handleInstallClick}
              className="flex items-center gap-1.5 h-7 px-2.5 rounded-lg bg-white/[0.1] hover:bg-white/[0.18] border border-white/15 text-[11px] font-medium text-white transition whitespace-nowrap shrink-0 mr-1"
            >
              <Download className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Install App</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setSetupWizardOpen(true)}
            className="hidden sm:flex items-center gap-1.5 h-7 px-2.5 rounded-lg bg-cyan-400/12 hover:bg-cyan-400/22 border border-cyan-300/25 text-[11px] font-medium text-cyan-200 transition whitespace-nowrap shrink-0 mr-0.5"
            title="Pre-Customization & Playlist Sync Wizard"
          >
            <Wand2 className="w-3.5 h-3.5" />
            <span className="hidden lg:inline">Setup</span>
          </button>

          <button
            type="button"
            onClick={() => setQuickSearchOpen(true)}
            className="md:hidden w-8 h-7 rounded-md hover:bg-white/[0.08] flex items-center justify-center text-white/65 hover:text-white transition"
            title="Quick Search (Ctrl+K)"
            aria-label="Quick Search"
          >
            <Search className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={() => setAodMode(!aodMode)}
            className={`w-8 h-7 rounded-md flex items-center justify-center transition ${
              aodMode
                ? 'bg-white/15 text-white'
                : 'text-white/55 hover:text-white hover:bg-white/[0.08]'
            }`}
            title="Always-On Display (OLED Clock Mode)"
            aria-label="Toggle Always-On Display"
          >
            <MoonStar className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={() => setMiniWindowMode(!miniWindowMode)}
            className={`w-8 h-7 rounded-md hidden sm:flex items-center justify-center transition ${
              miniWindowMode
                ? 'bg-white/15 text-white'
                : 'text-white/55 hover:text-white hover:bg-white/[0.08]'
            }`}
            title="Toggle Compact Mini-Window"
            aria-label="Toggle Compact Mini-Window"
          >
            <PictureInPicture2 className="w-3.5 h-3.5" />
          </button>

          <div className="w-px h-4 bg-white/10 mx-1 hidden sm:block" />

          {/* Windows 11 Caption Controls */}
          <button
            type="button"
            onClick={handleMinimize}
            className="hidden sm:flex w-9 h-7 rounded-md hover:bg-white/[0.09] items-center justify-center text-white/65 hover:text-white transition"
            title="Minimize"
            aria-label="Minimize window"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={handleMaximize}
            className="hidden sm:flex w-9 h-7 rounded-md hover:bg-white/[0.09] items-center justify-center text-white/65 hover:text-white transition"
            title={isFullscreen ? 'Restore' : 'Maximize / Fullscreen'}
            aria-label="Maximize window"
          >
            {isFullscreen ? <Minimize2 className="w-3 h-3" /> : <Square className="w-3 h-3" />}
          </button>
          <button
            type="button"
            onClick={handleClose}
            className="hidden sm:flex w-9 h-7 rounded-md hover:bg-red-500/85 items-center justify-center text-white/65 hover:text-white transition"
            title={window.yumaDesktop ? 'Close to Tray' : 'Enter Ambient Display'}
            aria-label="Close window"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </header>

      {showIOSGuide && (
        <div
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-md flex items-center justify-center p-4"
          onClick={() => setShowIOSGuide(false)}
        >
          <div
            className="liquid-glass rounded-2xl max-w-sm w-full p-6 text-white space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display font-semibold text-base">Install Cyanide</h3>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="w-7 h-7 rounded-lg hover:bg-white/10 flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-sm text-white/70 leading-relaxed">
              Tap the Share icon in your browser toolbar, then choose <span className="text-white font-medium">Add to Home Screen</span> to launch Cyanide in standalone desktop mode.
            </p>
            <button
              type="button"
              onClick={() => setShowIOSGuide(false)}
              className="w-full py-2.5 rounded-xl bg-white text-black font-semibold text-sm hover:bg-white/90 transition"
            >
              Got it
            </button>
          </div>
        </div>
      )}
    </>
  );
};
