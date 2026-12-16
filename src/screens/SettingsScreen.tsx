import React, { useRef } from 'react';
import {
  Ban,
  CheckCircle2,
  CircleDashed,
  Download,
  ExternalLink,
  Keyboard,
  Monitor,
  Radio,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Star,
  Unlink,
  Upload,
  Wand2,
} from 'lucide-react';
import { useYuma } from '../context/YumaContext';

interface ToggleRowProps {
  title: string;
  description: string;
  checked: boolean;
  onChange: () => void;
}

const ToggleRow: React.FC<ToggleRowProps> = ({ title, description, checked, onChange }) => (
  <div className="flex items-center justify-between gap-4 py-3">
    <div className="min-w-0">
      <p className="text-sm font-medium text-white">{title}</p>
      <p className="text-xs text-white/55 mt-0.5">{description}</p>
    </div>
    <button
      type="button"
      onClick={onChange}
      role="switch"
      aria-checked={checked}
      className={`w-11 h-6 rounded-full p-0.5 transition shrink-0 ${
        checked ? 'bg-sky-400' : 'bg-white/15'
      }`}
    >
      <span
        className={`block w-5 h-5 rounded-full bg-white shadow transition-transform ${
          checked ? 'translate-x-5' : 'translate-x-0'
        }`}
      />
    </button>
  </div>
);

export const SettingsScreen: React.FC = () => {
  const {
    appearance,
    updateAppearance,
    sidebarCollapsed,
    setSidebarCollapsed,
    setSetupWizardOpen,
    connectedAccounts,
    disconnectAccount,
    syncPlaylistsFromProvider,
    discordStatus,
    blockedArtists,
    unblockArtist,
    exportBackupJson,
    importBackupJson,
    resetAllData,
    showToast,
  } = useYuma();

  const restoreInputRef = useRef<HTMLInputElement | null>(null);

  const handleDownloadBackup = () => {
    const json = exportBackupJson();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cyanide-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Downloaded Cyanide backup JSON');
  };

  const handleDownloadLogo = async (ext: 'png' | 'ico') => {
    try {
      const res = await fetch(`/cyanide-icon.${ext}`);
      if (!res.ok) throw new Error('Failed');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `cyanide-logo.${ext}`;
      a.click();
      URL.revokeObjectURL(url);
      showToast(`Downloaded cyanide-logo.${ext}`);
    } catch {
      showToast('Could not download logo file');
    }
  };

  return (
    <div className="space-y-6 pb-10 max-w-5xl">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs uppercase tracking-widest text-white/45 font-medium">
            Preferences, Connected Accounts &amp; Credits
          </p>
          <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-white mt-1">
            Settings
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleDownloadLogo('png')}
            className="h-9 px-3.5 rounded-xl bg-white/[0.08] hover:bg-white/[0.16] border border-white/15 text-xs font-semibold text-white flex items-center gap-2 transition whitespace-nowrap"
          >
            <img src="/cyanide-icon.png" alt="Cyanide logo" className="w-4 h-4 rounded object-cover" />
            <Download className="w-3.5 h-3.5" />
            Download Logo (.PNG)
          </button>
          <button
            type="button"
            onClick={() => setSetupWizardOpen(true)}
            className="h-9 px-4 rounded-xl bg-cyan-400/15 hover:bg-cyan-400/25 border border-cyan-300/30 text-xs font-semibold text-cyan-100 flex items-center gap-2 transition whitespace-nowrap"
          >
            <Wand2 className="w-3.5 h-3.5 text-cyan-300" />
            Launch Setup &amp; Playlist Wizard
          </button>
        </div>
      </div>

      {/* Connected Accounts (Google YouTube + Spotify) & Discord Background Status */}
      <section className="liquid-glass rounded-2xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-white/[0.08]">
          <div className="flex items-center gap-2">
            <Radio className="w-4 h-4 text-cyan-300" />
            <h2 className="font-display text-base font-semibold text-white">Connected Music Accounts &amp; Discord</h2>
          </div>
          <button
            type="button"
            onClick={() => setSetupWizardOpen(true)}
            className="text-xs text-cyan-300 hover:text-cyan-200 font-medium"
          >
            Manage in Setup Wizard
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {/* Google */}
          <div className="p-4 rounded-xl bg-white/[0.035] border border-white/[0.08] flex flex-col justify-between gap-3">
            <div>
              <p className="text-sm font-semibold text-white">Google / YouTube</p>
              <p className="text-xs text-white/55 mt-0.5">
                {connectedAccounts.google
                  ? `Connected as ${connectedAccounts.google.displayName || 'Google User'}`
                  : 'Sign in to pull your YouTube playlists.'}
              </p>
            </div>
            <div className="flex items-center gap-2">
              {connectedAccounts.google ? (
                <>
                  <button
                    type="button"
                    onClick={() => void syncPlaylistsFromProvider('google')}
                    className="flex-1 h-8 px-3 rounded-lg bg-white text-black font-semibold text-xs hover:bg-white/90"
                  >
                    Re-sync
                  </button>
                  <button
                    type="button"
                    onClick={() => void disconnectAccount('google')}
                    className="h-8 px-2.5 rounded-lg bg-white/10 hover:bg-red-500/20 text-white/75 hover:text-red-200"
                    title="Disconnect Google"
                  >
                    <Unlink className="w-3.5 h-3.5" />
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setSetupWizardOpen(true)}
                  className="w-full h-8 px-3 rounded-lg bg-white/10 hover:bg-white/18 text-xs font-medium text-white"
                >
                  Connect Google
                </button>
              )}
            </div>
          </div>

          {/* Spotify */}
          <div className="p-4 rounded-xl bg-white/[0.035] border border-white/[0.08] flex flex-col justify-between gap-3">
            <div>
              <p className="text-sm font-semibold text-white">Spotify Account</p>
              <p className="text-xs text-white/55 mt-0.5">
                {connectedAccounts.spotify
                  ? `Connected as ${connectedAccounts.spotify.displayName || 'Spotify User'}`
                  : 'Sign in to import your Spotify playlists.'}
              </p>
            </div>
            <div className="flex items-center gap-2">
              {connectedAccounts.spotify ? (
                <>
                  <button
                    type="button"
                    onClick={() => void syncPlaylistsFromProvider('spotify')}
                    className="flex-1 h-8 px-3 rounded-lg bg-emerald-400 text-black font-semibold text-xs hover:bg-emerald-300"
                  >
                    Re-sync
                  </button>
                  <button
                    type="button"
                    onClick={() => void disconnectAccount('spotify')}
                    className="h-8 px-2.5 rounded-lg bg-white/10 hover:bg-red-500/20 text-white/75 hover:text-red-200"
                    title="Disconnect Spotify"
                  >
                    <Unlink className="w-3.5 h-3.5" />
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setSetupWizardOpen(true)}
                  className="w-full h-8 px-3 rounded-lg bg-white/10 hover:bg-white/18 text-xs font-medium text-white"
                >
                  Connect Spotify
                </button>
              )}
            </div>
          </div>

          {/* Discord Desktop Auto-Presence */}
          <div className="p-4 rounded-xl bg-white/[0.035] border border-white/[0.08] flex flex-col justify-between gap-3">
            <div>
              <p className="text-sm font-semibold text-white">Discord Background IPC</p>
              <p className="text-xs text-white/55 mt-0.5 leading-relaxed">
                {discordStatus
                  ? discordStatus.connected
                    ? `Broadcasting automatically${discordStatus.username ? ` to ${discordStatus.username}` : ''}.`
                    : discordStatus.reason || 'Waiting for Discord Desktop in the background.'
                  : 'Auto-detects Discord Desktop and updates your Listening status inside the Windows .exe app.'}
              </p>
            </div>
            <span
              className={`text-xs font-medium flex items-center gap-1.5 ${
                discordStatus?.connected ? 'text-emerald-300' : 'text-white/50'
              }`}
            >
              {discordStatus?.connected ? (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Live Auto-Broadcast Active
                </>
              ) : (
                <>
                  <CircleDashed className="w-3.5 h-3.5" />
                  {appearance.discordPresenceEnabled ? 'Auto-Detect Enabled' : 'Disabled in Settings'}
                </>
              )}
            </span>
          </div>
        </div>
      </section>

      {/* Open-Source Attribution: YumaPlayer (Android) */}
      <section className="liquid-glass rounded-2xl p-6 border border-amber-300/20 relative overflow-hidden">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1.5 max-w-2xl">
            <div className="flex items-center gap-2">
              <Star className="w-4 h-4 text-amber-300 fill-amber-300" />
              <h2 className="font-display text-base font-semibold text-white">
                Built on YumaPlayer&apos;s Structure
              </h2>
            </div>
            <p className="text-xs text-white/70 leading-relaxed">
              Cyanide was partially built on <span className="text-white font-semibold">YumaPlayer&apos;s</span> structure — an open-source{' '}
              <span className="text-white font-medium">Android music player app</span>. If you enjoy Cyanide, please support the original project and make sure to star YumaPlayer on GitHub!
            </p>
          </div>
          <a
            href="https://github.com/MuwMx/YumaPlayer"
            target="_blank"
            rel="noopener noreferrer"
            className="cyanide-interactive h-10 px-4 rounded-xl bg-amber-300 hover:bg-amber-200 text-black font-semibold text-xs flex items-center justify-center gap-2 shrink-0 whitespace-nowrap shadow-lg"
          >
            <Star className="w-4 h-4 fill-current" />
            Star YumaPlayer on GitHub
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        </div>
      </section>

      {/* Appearance & Liquid Glass */}
      <section className="liquid-glass rounded-2xl p-6 space-y-2">
        <div className="flex items-center gap-2 pb-2 border-b border-white/[0.08]">
          <Sparkles className="w-4 h-4 text-sky-300" />
          <h2 className="font-display text-base font-semibold text-white">Liquid Glass &amp; Appearance</h2>
        </div>
        <div className="divide-y divide-white/[0.06]">
          <ToggleRow
            title="Hide Left Navigation Sidebar"
            description="Collapse Home, Explore, Library, and navigation rail for a distraction-free player (shortcut: Ctrl+B)."
            checked={sidebarCollapsed}
            onChange={() => setSidebarCollapsed(!sidebarCollapsed)}
          />
          <ToggleRow
            title="Dynamic Artwork Accent"
            description="Adapt ambient lighting and progress bars to the active track's color palette."
            checked={appearance.dynamicTheme}
            onChange={() => updateAppearance({ dynamicTheme: !appearance.dynamicTheme })}
          />
          <ToggleRow
            title="Canvas Backdrop Motion"
            description="Render fluid ambient aura lighting behind the expanded player sheet."
            checked={appearance.canvasBackdrop}
            onChange={() => updateAppearance({ canvasBackdrop: !appearance.canvasBackdrop })}
          />
          <ToggleRow
            title="Pure Black OLED Mode"
            description="Deepen the desktop canvas for high-contrast OLED monitors."
            checked={appearance.pureBlack}
            onChange={() => updateAppearance({ pureBlack: !appearance.pureBlack })}
          />
          <ToggleRow
            title="Lyrics Romanization Tier"
            description="Display phonetic romanization directly beneath non-Latin lyrics."
            checked={appearance.showLyricsRomanization}
            onChange={() => updateAppearance({ showLyricsRomanization: !appearance.showLyricsRomanization })}
          />
          <ToggleRow
            title="Lyrics Translation Tier"
            description="Display translated lines in the 3-tier synced lyrics sheet."
            checked={appearance.showLyricsTranslation}
            onChange={() => updateAppearance({ showLyricsTranslation: !appearance.showLyricsTranslation })}
          />
        </div>
      </section>

      {/* Playback Intelligence, Content Filter & Artist Blocklist */}
      <section className="liquid-glass rounded-2xl p-6 space-y-4">
        <div className="flex items-center gap-2 pb-2 border-b border-white/[0.08]">
          <SlidersHorizontal className="w-4 h-4 text-sky-300" />
          <h2 className="font-display text-base font-semibold text-white">Playback Filters &amp; Artist Blocklist</h2>
        </div>

        <div className="divide-y divide-white/[0.06]">
          <ToggleRow
            title="SponsorBlock Auto-Skip"
            description="Skip non-music video intros and off-topic segments automatically so lyrics stay aligned."
            checked={appearance.sponsorBlockEnabled}
            onChange={() => updateAppearance({ sponsorBlockEnabled: !appearance.sponsorBlockEnabled })}
          />
          <ToggleRow
            title="Skip Silence"
            description="Trim extended quiet tails between queued tracks."
            checked={appearance.skipSilence}
            onChange={() => updateAppearance({ skipSilence: !appearance.skipSilence })}
          />
          <ToggleRow
            title="AI Content Filter"
            description="Hide tracks flagged as AI-generated across Home and Explore feeds."
            checked={appearance.aiContentFilterEnabled}
            onChange={() => updateAppearance({ aiContentFilterEnabled: !appearance.aiContentFilterEnabled })}
          />
          <ToggleRow
            title="Built-in Cyanide Auto-Scrobbler"
            description="Automatically record every played track to your scrobble log (and optional ListenBrainz mirror)."
            checked={appearance.autoScrobbleEnabled}
            onChange={() =>
              updateAppearance({ autoScrobbleEnabled: !appearance.autoScrobbleEnabled })
            }
          />
          <ToggleRow
            title="Discord Background Auto-Broadcast"
            description="Automatically detect Discord running in the background and show your Listening status."
            checked={appearance.discordPresenceEnabled}
            onChange={() =>
              updateAppearance({ discordPresenceEnabled: !appearance.discordPresenceEnabled })
            }
          />
        </div>

        <div className="pt-3 border-t border-white/[0.08] space-y-2.5">
          <div className="flex items-center gap-2 text-xs text-white/60">
            <Ban className="w-3.5 h-3.5" />
            <span>Hidden Artists ({blockedArtists.length})</span>
          </div>
          {blockedArtists.length === 0 ? (
            <p className="text-xs text-white/40">
              No hidden artists. Use the &ldquo;...&rdquo; menu on any track to hide an artist from your feeds.
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {blockedArtists.map((artist) => (
                <button
                  key={artist}
                  type="button"
                  onClick={() => unblockArtist(artist)}
                  className="px-3 py-1.5 rounded-lg bg-white/[0.07] hover:bg-white/[0.15] border border-white/12 text-xs text-white flex items-center gap-2"
                >
                  <span>{artist}</span>
                  <span className="text-sky-300">Restore</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Windows Desktop Packaging & Shortcuts */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="liquid-glass rounded-2xl p-6 space-y-4">
          <div className="flex items-center gap-2">
            <Keyboard className="w-4 h-4 text-sky-300" />
            <h2 className="font-display text-base font-semibold text-white">Windows Keyboard Shortcuts</h2>
          </div>
          <div className="space-y-2 text-xs">
            {[
              ['Ctrl + B', 'Hide / Show Left Navigation Sidebar'],
              ['Ctrl + K', 'Open Command Palette Quick Search'],
              ['Space', 'Play / Pause active track'],
              ['Ctrl + Right / Left', 'Next / Previous or Rewind track'],
              ['L / Q', 'Open Synced Lyrics / Queue Sheet'],
              ['M', 'Mute / Unmute audio output'],
              ['Esc', 'Close modals or exit Always-On Display'],
            ].map(([keys, desc]) => (
              <div key={keys} className="flex items-center justify-between py-1.5 border-b border-white/[0.05] last:border-0">
                <span className="text-white/70">{desc}</span>
                <kbd className="font-mono-tech text-[11px] px-2 py-0.5 rounded-md bg-white/[0.08] text-white">
                  {keys}
                </kbd>
              </div>
            ))}
          </div>
        </div>

        <div className="liquid-glass rounded-2xl p-6 space-y-4 flex flex-col justify-between">
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <Monitor className="w-4 h-4 text-sky-300" />
              <h2 className="font-display text-base font-semibold text-white">Backup, Restore &amp; Windows Installer</h2>
            </div>
            <p className="text-xs text-white/60 leading-relaxed">
              Export your playlists, EQ curves, 3D stage layout, and listening history to JSON, or build the branded Windows installer (<code className="font-mono-tech text-white/85">Cyanide-Setup.exe</code>) by double-clicking <code className="font-mono-tech text-white/85">build-windows.bat</code> or running <code className="font-mono-tech text-white/85">npm run build:win</code>.
            </p>
          </div>

          <div className="flex flex-wrap gap-2 pt-2">
            <button
              type="button"
              onClick={handleDownloadBackup}
              className="h-9 px-3.5 rounded-xl bg-white text-black font-semibold text-xs flex items-center gap-1.5 hover:bg-white/90 transition"
            >
              <Download className="w-3.5 h-3.5" />
              Export Backup
            </button>
            <button
              type="button"
              onClick={() => restoreInputRef.current?.click()}
              className="h-9 px-3.5 rounded-xl bg-white/[0.1] hover:bg-white/[0.17] border border-white/15 text-xs font-medium text-white flex items-center gap-1.5 transition"
            >
              <Upload className="w-3.5 h-3.5" />
              Restore JSON
            </button>
            <input
              ref={restoreInputRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) {
                  void file.text().then((txt) => importBackupJson(txt));
                }
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={resetAllData}
              className="h-9 px-3.5 rounded-xl bg-red-500/15 hover:bg-red-500/25 border border-red-400/25 text-xs font-medium text-red-200 flex items-center gap-1.5 transition"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Factory Reset
            </button>
          </div>
        </div>
      </section>
    </div>
  );
};
