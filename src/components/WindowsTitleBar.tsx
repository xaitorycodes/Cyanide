import React, { useState } from 'react';
import {
  Download,
  Minimize2,
  Minus,
  MoonStar,
  PanelLeftClose,
  PanelLeftOpen,
  PictureInPicture2,
  Square,
  UserRound,
  X,
} from 'lucide-react';
import { useYuma } from '../context/YumaContext';
import { useSocial } from '../context/SocialContext';
import { useCatalogNav } from '../context/CatalogNavContext';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { isNativeApp } from '../platform/native';
import { IntelligentSearchBar } from './IntelligentSearchBar';

export const WindowsTitleBar: React.FC = () => {
  const {
    setActiveTab,
    sidebarCollapsed,
    toggleSidebar,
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

  const nativeAndroid = isNativeApp();
  const isMac = window.yumaDesktop?.platform === 'mac';
  const showWindowControls = Boolean(window.yumaDesktop) && !isMac;

  const handleMinimize = () => {
    if (window.yumaDesktop) {
      window.yumaDesktop.minimize();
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

  const showInstallBtn = !nativeAndroid && !isInstalled && !isElectron && (isInstallable || isIOS);
  const account = connectedAccounts.spotify ?? connectedAccounts.google;
  const iconBtn = 'w-8 h-8 rounded-full flex items-center justify-center transition active:scale-90 shrink-0';

  return (
    <>
      <header
        className={`win-drag relative z-30 h-14 shrink-0 border-b border-white/[0.06] bg-[#080a10]/90 backdrop-blur-xl flex items-center justify-between gap-2.5 sm:gap-3 select-none ${
          isMac ? 'pl-[84px] pr-3' : 'px-3'
        }`}
      >
        {/* Left: Sidebar toggle + Cyanide brand */}
        <div className="win-no-drag flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={toggleSidebar}
            className={`hidden md:flex ${iconBtn} text-white/55 hover:text-white hover:bg-white/[0.08]`}
            title={sidebarCollapsed ? 'Expand sidebar (Ctrl+B)' : 'Collapse sidebar (Ctrl+B)'}
            aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {sidebarCollapsed ? <PanelLeftOpen className="w-4 h-4" /> : <PanelLeftClose className="w-4 h-4" />}
          </button>

          <button
            type="button"
            onClick={() => {
              closeAll();
              setActiveTab('home');
            }}
            className="flex items-center gap-2 rounded-lg py-1 pr-1 hover:opacity-90 active:scale-95 transition"
            aria-label="Cyanide Home"
          >
            <img
              src={`${import.meta.env.BASE_URL}cyanide-icon.png`}
              alt=""
              className="w-7 h-7 rounded-lg object-cover shadow-md shadow-cyan-500/15 shrink-0"
            />
            <span className="hidden sm:inline font-display font-extrabold text-[15px] tracking-tight text-white whitespace-nowrap">
              Cyanide
            </span>
          </button>
        </div>

        {/* Center: Intelligent YouTube Music Predictive Search (both desktop & mobile) */}
        <div className="win-no-drag flex-1 min-w-0 max-w-[540px] mx-auto">
          <IntelligentSearchBar
            compact
            placeholder="Search songs, artists, albums…"
            shortcutLabel={isMac ? '⌘K' : 'Ctrl K'}
          />
        </div>

        {/* Right: Utilities + Profile + Desktop Window Controls */}
        <div className="win-no-drag flex items-center gap-1 shrink-0">
          {showInstallBtn && (
            <button
              type="button"
              onClick={handleInstallClick}
              className="hidden sm:flex items-center gap-1.5 h-8 px-3 rounded-full bg-white text-black text-xs font-bold hover:scale-105 transition whitespace-nowrap shrink-0 mr-1"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Install</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setAodMode(!aodMode)}
            className={`hidden md:flex ${iconBtn} ${
              aodMode ? 'bg-white/15 text-white' : 'text-white/55 hover:text-white hover:bg-white/[0.08]'
            }`}
            title="Always-On Display"
            aria-label="Toggle Always-On Display"
          >
            <MoonStar className="w-4 h-4" />
          </button>

          {!nativeAndroid && (
            <button
              type="button"
              onClick={() => setMiniWindowMode(!miniWindowMode)}
              className={`hidden md:flex ${iconBtn} ${
                miniWindowMode ? 'bg-white/15 text-white' : 'text-white/55 hover:text-white hover:bg-white/[0.08]'
              }`}
              title="Mini player"
              aria-label="Toggle mini player"
            >
              <PictureInPicture2 className="w-4 h-4" />
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              closeAll();
              setActiveTab('profile');
            }}
            className="w-8 h-8 rounded-full bg-white/[0.08] ring-1 ring-white/[0.12] hover:ring-white/30 hover:scale-105 active:scale-95 flex items-center justify-center overflow-hidden transition shrink-0"
            title={socialMe ? `${socialMe.displayName} (@${socialMe.username})` : 'Profile'}
            aria-label="Profile"
          >
            {socialMe?.avatarUrl || account?.avatarUrl ? (
              <img
                src={socialMe?.avatarUrl || account?.avatarUrl}
                alt=""
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            ) : socialMe?.displayName || account?.displayName ? (
              <span className="w-full h-full bg-signature text-black text-xs font-extrabold flex items-center justify-center">
                {(socialMe?.displayName || account?.displayName || 'C').charAt(0).toUpperCase()}
              </span>
            ) : (
              <UserRound className="w-4 h-4 text-white/70" />
            )}
          </button>

          {showWindowControls && (
            <>
              <div className="w-px h-4 bg-white/10 mx-1 hidden md:block" />
              <button
                type="button"
                onClick={handleMinimize}
                className="hidden md:flex w-10 h-8 rounded-md hover:bg-white/[0.08] items-center justify-center text-white/60 hover:text-white transition"
                title="Minimize"
                aria-label="Minimize window"
              >
                <Minus className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={handleMaximize}
                className="hidden md:flex w-10 h-8 rounded-md hover:bg-white/[0.08] items-center justify-center text-white/60 hover:text-white transition"
                title={isFullscreen ? 'Restore' : 'Maximize'}
                aria-label="Maximize window"
              >
                {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Square className="w-3 h-3" />}
              </button>
              <button
                type="button"
                onClick={handleClose}
                className="hidden md:flex w-10 h-8 rounded-md hover:bg-red-500/90 items-center justify-center text-white/60 hover:text-white transition"
                title="Close"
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
