import React, { useState } from 'react';
import {
  Download,
  Home,
  Minimize2,
  Minus,
  MoonStar,
  PanelLeftClose,
  PanelLeftOpen,
  PictureInPicture2,
  Search,
  Square,
  UserRound,
  X,
} from 'lucide-react';
import { useYuma } from '../context/YumaContext';
import { useSocial } from '../context/SocialContext';
import { useCatalogNav } from '../context/CatalogNavContext';
import { usePWAInstall } from '../hooks/usePWAInstall';

export const WindowsTitleBar: React.FC = () => {
  const {
    activeTab,
    setActiveTab,
    sidebarCollapsed,
    toggleSidebar,
    setQuickSearchOpen,
    aodMode,
    setAodMode,
    miniWindowMode,
    setMiniWindowMode,
    connectedAccounts,
    showToast,
  } = useYuma();
  const { isInstallable, isInstalled, isIOS, isElectron, install } = usePWAInstall();
  const { me: socialMe } = useSocial();
  const { closeAll } = useCatalogNav();
  const [showIOSGuide, setShowIOSGuide] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const handleMinimize = () => {
    if (window.yumaDesktop) {
      window.yumaDesktop.minimize();
    } else {
      setMiniWindowMode(!miniWindowMode);
      showToast(miniWindowMode ? 'Back to full view' : 'Mini player');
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
    if (ok) showToast('Cyanide installed');
  };

  const showInstallBtn = !isInstalled && !isElectron && (isInstallable || isIOS);
  const account = connectedAccounts.spotify ?? connectedAccounts.google;

  const iconBtn = 'w-8 h-8 rounded-full flex items-center justify-center transition active:scale-90';
  const isMac = window.yumaDesktop?.platform === 'mac';

  return (
    <>
      <header
        className={`win-drag relative z-30 h-14 shrink-0 pr-1 flex items-center justify-between gap-3 select-none ${
          isMac ? 'pl-[84px]' : 'pl-3'
        }`}
      >
        {/* Left: sidebar toggle + brand */}
        <div className="win-no-drag flex items-center gap-2.5 min-w-0 w-[260px]">
          <button
            type="button"
            onClick={toggleSidebar}
            className={`hidden md:flex ${iconBtn} text-white/60 hover:text-white hover:bg-white/10`}
            title={sidebarCollapsed ? 'Expand sidebar (Ctrl+B)' : 'Collapse sidebar (Ctrl+B)'}
            aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {sidebarCollapsed ? <PanelLeftOpen className="w-4 h-4" /> : <PanelLeftClose className="w-4 h-4" />}
          </button>
          <img
            src="/cyanide-icon.png"
            alt=""
            className="w-7 h-7 rounded-lg object-cover shadow-lg shadow-cyan-500/20 shrink-0 transition-transform duration-500 hover:rotate-[-8deg] hover:scale-110"
          />
          <span className="font-display font-extrabold text-[15px] tracking-tight text-white whitespace-nowrap">
            Cyanide
          </span>
        </div>

        {/* Center: home + search pill */}
        <div className="win-no-drag hidden md:flex items-center gap-2 flex-1 justify-center max-w-[560px]">
          <button
            type="button"
            onClick={() => setActiveTab('home')}
            className={`w-11 h-11 rounded-full flex items-center justify-center transition active:scale-90 shrink-0 ${
              activeTab === 'home' ? 'bg-white/[0.14] text-white' : 'bg-white/[0.07] text-white/60 hover:text-white hover:scale-105'
            }`}
            aria-label="Home"
            title="Home"
          >
            <Home className="w-5 h-5" />
          </button>
          <button
            type="button"
            onClick={() => setQuickSearchOpen(true)}
            className="group flex-1 flex items-center justify-between gap-3 h-11 pl-4 pr-3 rounded-full bg-white/[0.07] hover:bg-white/[0.11] border border-transparent hover:border-white/15 text-sm text-white/50 hover:text-white/80 transition"
            aria-label="Search"
          >
            <span className="flex items-center gap-3 truncate">
              <Search className="w-5 h-5 shrink-0 text-white/60 group-hover:text-white transition" />
              <span className="truncate">What do you want to play?</span>
            </span>
            <kbd className="font-mono-tech text-[10px] text-white/40 px-1.5 py-0.5 rounded border border-white/10 whitespace-nowrap shrink-0">
              {isMac ? '⌘ K' : 'Ctrl K'}
            </kbd>
          </button>
        </div>

        {/* Right: utilities + window controls */}
        <div className="win-no-drag flex items-center gap-1 shrink-0">
          {showInstallBtn && (
            <button
              type="button"
              onClick={handleInstallClick}
              className="flex items-center gap-1.5 h-8 px-3 rounded-full bg-white text-black text-xs font-bold hover:scale-105 transition whitespace-nowrap shrink-0 mr-1"
            >
              <Download className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Install app</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setQuickSearchOpen(true)}
            className={`md:hidden ${iconBtn} text-white/65 hover:text-white hover:bg-white/10`}
            title="Search (Ctrl+K)"
            aria-label="Search"
          >
            <Search className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => setAodMode(!aodMode)}
            className={`${iconBtn} ${aodMode ? 'bg-white/15 text-white' : 'text-white/55 hover:text-white hover:bg-white/10'}`}
            title="Clock display"
            aria-label="Toggle clock display"
          >
            <MoonStar className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => setMiniWindowMode(!miniWindowMode)}
            className={`hidden sm:flex ${iconBtn} ${
              miniWindowMode ? 'bg-white/15 text-white' : 'text-white/55 hover:text-white hover:bg-white/10'
            }`}
            title="Mini player"
            aria-label="Toggle mini player"
          >
            <PictureInPicture2 className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => {
              closeAll();
              setActiveTab('profile');
            }}
            className="ml-1 w-8 h-8 rounded-full bg-black/40 ring-1 ring-white/10 hover:ring-white/30 hover:scale-105 flex items-center justify-center overflow-hidden transition shrink-0"
            title={socialMe ? `${socialMe.displayName} (@${socialMe.username})` : 'Profile'}
            aria-label="Profile"
          >
            {socialMe?.avatarUrl || account?.avatarUrl ? (
              <img src={socialMe?.avatarUrl || account?.avatarUrl} alt="" referrerPolicy="no-referrer" className="w-full h-full object-cover" />
            ) : socialMe?.displayName || account?.displayName ? (
              <span className="w-full h-full bg-signature text-black text-xs font-extrabold flex items-center justify-center">
                {(socialMe?.displayName || account?.displayName || 'C').charAt(0).toUpperCase()}
              </span>
            ) : (
              <UserRound className="w-4 h-4 text-white/70" />
            )}
          </button>

          {/* Window controls (macOS uses native traffic lights instead) */}
          {!isMac && (
          <>
          <div className="w-px h-5 bg-white/10 mx-1.5 hidden sm:block" />
          <button
            type="button"
            onClick={handleMinimize}
            className="hidden sm:flex w-11 h-9 rounded-md hover:bg-white/[0.09] items-center justify-center text-white/65 hover:text-white transition"
            title="Minimize"
            aria-label="Minimize window"
          >
            <Minus className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={handleMaximize}
            className="hidden sm:flex w-11 h-9 rounded-md hover:bg-white/[0.09] items-center justify-center text-white/65 hover:text-white transition"
            title={isFullscreen ? 'Restore' : 'Maximize'}
            aria-label="Maximize window"
          >
            {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Square className="w-3 h-3" />}
          </button>
          <button
            type="button"
            onClick={handleClose}
            className="hidden sm:flex w-11 h-9 rounded-md hover:bg-red-500/90 items-center justify-center text-white/65 hover:text-white transition"
            title={window.yumaDesktop ? 'Close' : 'Clock display'}
            aria-label="Close window"
          >
            <X className="w-4 h-4" />
          </button>
          </>
          )}
        </div>
      </header>

      {showIOSGuide && (
        <div
          className="animate-backdrop-enter fixed inset-0 z-50 bg-black/70 backdrop-blur-md flex items-center justify-center p-4"
          onClick={() => setShowIOSGuide(false)}
        >
          <div
            className="animate-modal-enter liquid-glass rounded-3xl max-w-sm w-full p-6 text-white space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display font-extrabold text-lg">Install Cyanide</h3>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="w-8 h-8 rounded-full hover:bg-white/10 flex items-center justify-center"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-sm text-white/70 leading-relaxed">
              Tap the Share icon in your browser, then choose{' '}
              <span className="text-white font-semibold">Add to Home Screen</span>.
            </p>
            <button
              type="button"
              onClick={() => setShowIOSGuide(false)}
              className="w-full h-11 rounded-full bg-white text-black font-bold text-sm hover:scale-[1.02] transition"
            >
              Got it
            </button>
          </div>
        </div>
      )}
    </>
  );
};
