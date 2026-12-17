import React, { useRef } from 'react';
import {
  CheckCircle2,
  ChevronRight,
  CircleDashed,
  Download,
  LogOut,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Unlink,
  Upload,
} from 'lucide-react';
import { useYuma } from '../context/YumaContext';
import { useSocial } from '../context/SocialContext';
import { SpotifyBlockedNote } from '../components/SpotifyBlockedNote';
import { DiscordLogo, SpotifyLogo, YouTubeMusicLogo } from '../components/BrandIcons';
import { describeAuthBackend } from '../platform/secureAuthStore';
import { isNativeApp } from '../platform/native';

interface ToggleRowProps {
  title: string;
  description: string;
  checked: boolean;
  onChange: () => void;
}

const ToggleRow: React.FC<ToggleRowProps> = ({ title, description, checked, onChange }) => (
  <div className="flex items-center justify-between gap-4 px-5 py-3.5">
    <div className="min-w-0">
      <p className="text-sm font-semibold text-white">{title}</p>
      <p className="text-xs text-white/50 mt-0.5">{description}</p>
    </div>
    <button
      type="button"
      onClick={onChange}
      role="switch"
      aria-checked={checked}
      aria-label={title}
      className={`w-12 h-7 rounded-full p-0.5 transition-colors duration-300 shrink-0 ${
        checked ? 'bg-signature' : 'bg-white/15'
      }`}
    >
      <span
        className={`block w-6 h-6 rounded-full bg-white shadow-md transition-transform duration-300 ease-[cubic-bezier(.34,1.56,.64,1)] ${
          checked ? 'translate-x-5' : 'translate-x-0'
        }`}
      />
    </button>
  </div>
);

const Group: React.FC<{ title: string; children: React.ReactNode; footer?: React.ReactNode; index: number }> = ({
  title,
  children,
  footer,
  index,
}) => (
  <section className="space-y-2 animate-fade-up" style={{ ['--i' as string]: index } as React.CSSProperties}>
    <h2 className="px-1 text-[13px] font-bold text-white/55">{title}</h2>
    <div className="surface-card rounded-2xl overflow-hidden divide-y divide-white/[0.06]">{children}</div>
    {footer && <div className="px-1 text-xs text-white/40">{footer}</div>}
  </section>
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
    activeAccentColor,
    integrationsStatus,
  } = useYuma();
  const {
    me: socialMe,
    authBackend,
    signOut,
    updateProfile,
    syncNow,
    syncing,
    lastSyncedAt,
  } = useSocial();

  const spotifyBlocked = Boolean(integrationsStatus.spotifyBlocked);
  const isDesktop = Boolean(window.yumaDesktop);
  const isMac = window.yumaDesktop?.platform === 'mac';
  const platformSubtitle = isNativeApp()
    ? 'Music player for Android'
    : isMac
      ? 'Music player for macOS'
      : isDesktop
        ? 'Music player for Windows'
        : 'Web music player';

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
    showToast('Backup downloaded');
  };

  const handleDownloadLogo = async (ext: 'png' | 'ico') => {
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}cyanide-icon.${ext}`);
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

  const accountRow = (
    provider: 'google' | 'spotify',
    label: string,
    _color: string,
  ) => {
    const account = connectedAccounts[provider];
    const blocked = provider === 'spotify' && spotifyBlocked;
    return (
      <div className="px-5 py-3.5 space-y-2.5" aria-disabled={blocked || undefined}>
      <div
        className={`flex items-center gap-4 ${blocked ? 'opacity-45 grayscale pointer-events-none select-none' : ''}`}
        aria-hidden={blocked || undefined}
      >
        <div className="w-9 h-9 rounded-xl bg-white/[0.06] flex items-center justify-center shrink-0">
          {provider === 'spotify' ? (
            <SpotifyLogo className="w-6 h-6" />
          ) : (
            <YouTubeMusicLogo className="w-6 h-6" />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-white">{label}</p>
          <p className="text-xs text-white/50 truncate">
            {blocked
              ? 'Unavailable'
              : account
                ? `Signed in as ${account.displayName || `${label} user`}`
                : 'Not connected'}
          </p>
        </div>
        {account ? (
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void syncPlaylistsFromProvider(provider)}
              disabled={blocked}
              className="btn-ghost h-8 px-3.5 text-xs font-semibold"
            >
              Sync
            </button>
            <button
              type="button"
              onClick={() => void disconnectAccount(provider)}
              disabled={blocked}
              className="w-8 h-8 rounded-full bg-white/[0.06] hover:bg-red-500/20 text-white/65 hover:text-red-200 flex items-center justify-center transition"
              title={`Disconnect ${label}`}
              aria-label={`Disconnect ${label}`}
            >
              <Unlink className="w-3.5 h-3.5" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setSetupWizardOpen(true)}
            disabled={blocked}
            className="btn-ghost h-8 px-3.5 text-xs font-semibold shrink-0"
          >
            Connect
          </button>
        )}
      </div>
      {blocked && <SpotifyBlockedNote />}
      </div>
    );
  };

  return (
    <div className="relative pb-10">
      <div
        aria-hidden
        className="pointer-events-none absolute -top-6 -left-4 -right-4 sm:-left-7 sm:-right-7 h-[300px] transition-[background] duration-700"
        style={{ background: `linear-gradient(180deg, ${activeAccentColor}40 0%, ${activeAccentColor}10 50%, transparent 100%)` }}
      />

      <div className="relative max-w-3xl space-y-8 stagger">
        <header className="pt-6 animate-fade-up">
          <h1 className="font-display text-4xl sm:text-6xl font-extrabold tracking-tight text-white">Settings</h1>
        </header>

        <Group title="Accounts" index={1}>
          {accountRow('google', 'YouTube', '#ff4e45')}
          {accountRow('spotify', 'Spotify', '#1ed760')}
          <button
            type="button"
            onClick={() => setSetupWizardOpen(true)}
            className="w-full flex items-center justify-between px-5 py-3.5 text-sm font-semibold text-white hover:bg-white/[0.04] transition"
          >
            Import playlists
            <ChevronRight className="w-4 h-4 text-white/40" />
          </button>
        </Group>

        <Group
          title="Discord"
          index={2}
          footer="Discord sign-in is required to use Cyanide. Turning off Listening Status or Desktop Integration never signs you out."
        >
          <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
            <div className="flex items-center gap-3.5 min-w-0 flex-1">
              {socialMe?.avatarUrl ? (
                <img
                  src={socialMe.avatarUrl}
                  alt={socialMe.displayName}
                  referrerPolicy="no-referrer"
                  className="w-10 h-10 rounded-full object-cover ring-1 ring-white/15 shrink-0"
                />
              ) : (
                <div className="w-10 h-10 rounded-xl flex items-center justify-center bg-[#5865f2] text-white shrink-0">
                  <DiscordLogo className="w-5 h-5" />
                </div>
              )}
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <p className="text-sm font-semibold text-white truncate">
                    {socialMe?.displayName || 'Discord Account'}
                  </p>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-[#5865f2]/25 text-indigo-200 border border-[#5865f2]/40">
                    Required
                  </span>
                </div>
                <p className="text-xs text-white/55 truncate mt-0.5">
                  {socialMe ? `@${socialMe.username}` : 'Signed in'} · {describeAuthBackend(authBackend)}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void signOut()}
              className="btn-ghost h-8 px-3 text-xs font-semibold text-red-300 hover:bg-red-500/10 flex items-center gap-1.5 shrink-0"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign out
            </button>
          </div>

          {isDesktop ? (
            <>
              <ToggleRow
                title="Discord Desktop integration"
                description="Connect to the local Discord Desktop app for Rich Presence. Turn off to stop all background connection attempts."
                checked={appearance.discordRpcEnabled}
                onChange={() => {
                  const next = !appearance.discordRpcEnabled;
                  updateAppearance({ discordRpcEnabled: next });
                  void window.yumaDesktop?.setDiscordEnabled?.(next);
                }}
              />
              <div className="flex items-center justify-between gap-4 px-5 py-3.5">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-white">Desktop connection</span>
                    <span
                      className={`text-xs font-semibold flex items-center gap-1 ${
                        !appearance.discordRpcEnabled
                          ? 'text-white/40'
                          : discordStatus?.connected
                            ? 'text-emerald-300'
                            : 'text-amber-300/80'
                      }`}
                    >
                      {discordStatus?.connected ? (
                        <>
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Connected
                        </>
                      ) : (
                        <>
                          <CircleDashed className="w-3.5 h-3.5" />
                          {appearance.discordRpcEnabled ? 'Offline' : 'Disabled'}
                        </>
                      )}
                    </span>
                  </div>
                  <p className="text-xs text-white/50 truncate mt-0.5">
                    {discordStatus?.connected
                      ? `Connected to Discord${discordStatus.username ? ` as ${discordStatus.username}` : ''}`
                      : discordStatus?.reason ||
                        (appearance.discordRpcEnabled
                          ? 'Waiting for local Discord Desktop client'
                          : 'Discord Desktop integration is disabled')}
                  </p>
                </div>
                {appearance.discordRpcEnabled && discordStatus?.connected ? (
                  <button
                    type="button"
                    onClick={() => {
                      updateAppearance({ discordRpcEnabled: false });
                      void window.yumaDesktop?.disconnectDiscord?.();
                    }}
                    className="btn-ghost h-8 px-3 text-xs font-semibold shrink-0"
                  >
                    Disconnect
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      updateAppearance({ discordRpcEnabled: true });
                      void window.yumaDesktop?.connectDiscord?.();
                    }}
                    className="btn-ghost h-8 px-3 text-xs font-semibold shrink-0"
                  >
                    Connect
                  </button>
                )}
              </div>
            </>
          ) : (
            <div className="flex items-start gap-3 px-5 py-3.5">
              <ShieldCheck className="w-4 h-4 text-white/45 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <p className="text-sm font-semibold text-white">Discord Desktop Rich Presence</p>
                <p className="text-xs text-white/50 mt-0.5 leading-relaxed">
                  Discord profile &ldquo;Listening to [Song]&rdquo; RPC requires the Cyanide desktop app with Discord Desktop running, as Discord provides no local RPC interface on Android or Web. Listening Status below still updates your Cyanide profile across all devices.
                </p>
              </div>
            </div>
          )}

          <ToggleRow
            title="Listening Status"
            description="Optional — show &ldquo;Listening to [Song]&rdquo; on Discord (desktop) and your Cyanide profile. Turning this off never signs you out."
            checked={appearance.discordPresenceEnabled}
            onChange={() => {
              const next = !appearance.discordPresenceEnabled;
              updateAppearance({ discordPresenceEnabled: next });
              if (socialMe) {
                void updateProfile({ showListening: next });
              }
            }}
          />

          <div className="flex items-center justify-between gap-4 px-5 py-3.5">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-white">Cloud library &amp; history sync</p>
              <p className="text-xs text-white/50 mt-0.5 truncate">
                {lastSyncedAt
                  ? `Last synced at ${new Date(lastSyncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                  : 'Synced across Windows, macOS, Android & Web'}
              </p>
            </div>
            <button
              type="button"
              disabled={syncing}
              onClick={async () => {
                const ok = await syncNow();
                showToast(ok ? 'Library & history synced' : 'Sync unavailable right now');
              }}
              className="btn-ghost h-8 px-3 text-xs font-semibold flex items-center gap-1.5 shrink-0 disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
              {syncing ? 'Syncing…' : 'Sync now'}
            </button>
          </div>
        </Group>

        <Group title="Appearance" index={2}>
          <ToggleRow
            title="Hide sidebar"
            description="Ctrl+B"
            checked={sidebarCollapsed}
            onChange={() => setSidebarCollapsed(!sidebarCollapsed)}
          />
          <ToggleRow
            title="Match artwork colors"
            description="Tint the app with the current song's colors."
            checked={appearance.dynamicTheme}
            onChange={() => updateAppearance({ dynamicTheme: !appearance.dynamicTheme })}
          />
          <ToggleRow
            title="Animated background"
            description="Moving color behind the full-screen player."
            checked={appearance.canvasBackdrop}
            onChange={() => updateAppearance({ canvasBackdrop: !appearance.canvasBackdrop })}
          />
          <ToggleRow
            title="Pure black"
            description="Darker background for OLED screens."
            checked={appearance.pureBlack}
            onChange={() => updateAppearance({ pureBlack: !appearance.pureBlack })}
          />
          <ToggleRow
            title="Lyrics romanization"
            description="Show pronunciation under non-Latin lyrics."
            checked={appearance.showLyricsRomanization}
            onChange={() => updateAppearance({ showLyricsRomanization: !appearance.showLyricsRomanization })}
          />
          <ToggleRow
            title="Lyrics translation"
            description="Show translated lines under lyrics."
            checked={appearance.showLyricsTranslation}
            onChange={() => updateAppearance({ showLyricsTranslation: !appearance.showLyricsTranslation })}
          />
        </Group>

        <Group title="Playback" index={3}>
          <ToggleRow
            title="SponsorBlock"
            description="Skip intros and non-music parts of videos."
            checked={appearance.sponsorBlockEnabled}
            onChange={() => updateAppearance({ sponsorBlockEnabled: !appearance.sponsorBlockEnabled })}
          />
          <ToggleRow
            title="Skip silence"
            description="Trim long quiet gaps between songs."
            checked={appearance.skipSilence}
            onChange={() => updateAppearance({ skipSilence: !appearance.skipSilence })}
          />
          <ToggleRow
            title="Hide AI music"
            description="Leave out tracks flagged as AI-made on Home and Explore."
            checked={appearance.aiContentFilterEnabled}
            onChange={() => updateAppearance({ aiContentFilterEnabled: !appearance.aiContentFilterEnabled })}
          />
          <ToggleRow
            title="Scrobbling"
            description="Keep a log of what you play for Stats."
            checked={appearance.autoScrobbleEnabled}
            onChange={() => updateAppearance({ autoScrobbleEnabled: !appearance.autoScrobbleEnabled })}
          />
        </Group>

        <Group
          title={`Hidden artists${blockedArtists.length > 0 ? ` · ${blockedArtists.length}` : ''}`}
          index={4}
          footer={blockedArtists.length === 0 ? 'Hide an artist from any song menu.' : 'Tap an artist to show them again.'}
        >
          {blockedArtists.length === 0 ? (
            <p className="px-5 py-4 text-sm text-white/45">None</p>
          ) : (
            <div className="px-5 py-4 flex flex-wrap gap-2">
              {blockedArtists.map((artist) => (
                <button
                  key={artist}
                  type="button"
                  onClick={() => unblockArtist(artist)}
                  className="chip flex items-center gap-2"
                >
                  {artist}
                  <span className="text-white/45">Restore</span>
                </button>
              ))}
            </div>
          )}
        </Group>

        <Group title="Keyboard shortcuts" index={6}>
          {[
            [isMac ? '⌘ + B' : 'Ctrl + B', 'Toggle sidebar'],
            [isMac ? '⌘ + K' : 'Ctrl + K', 'Quick search'],
            ['Space', 'Play / pause'],
            [isMac ? '⌘ + → / ←' : 'Ctrl + → / ←', 'Next / previous'],
            ['L / Q', 'Lyrics / queue'],
            ['M', 'Mute'],
            ['Esc', 'Close'],
          ].map(([keys, desc]) => (
            <div key={keys} className="flex items-center justify-between px-5 py-3 text-sm">
              <span className="text-white/80">{desc}</span>
              <kbd className="font-mono-tech text-[11px] px-2 py-1 rounded-md bg-white/[0.08] border border-white/[0.08] text-white">
                {keys}
              </kbd>
            </div>
          ))}
        </Group>

        <Group
          title="Data"
          index={6}
          footer="Backups include playlists, EQ, likes and history."
        >
          <button
            type="button"
            onClick={handleDownloadBackup}
            className="w-full flex items-center justify-between px-5 py-3.5 text-sm font-semibold text-white hover:bg-white/[0.04] transition"
          >
            <span className="flex items-center gap-3">
              <Download className="w-4 h-4 text-white/60" />
              Export backup
            </span>
            <ChevronRight className="w-4 h-4 text-white/40" />
          </button>
          <button
            type="button"
            onClick={() => restoreInputRef.current?.click()}
            className="w-full flex items-center justify-between px-5 py-3.5 text-sm font-semibold text-white hover:bg-white/[0.04] transition"
          >
            <span className="flex items-center gap-3">
              <Upload className="w-4 h-4 text-white/60" />
              Restore from file
            </span>
            <ChevronRight className="w-4 h-4 text-white/40" />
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
            className="w-full flex items-center gap-3 px-5 py-3.5 text-sm font-semibold text-red-300 hover:bg-red-500/10 transition"
          >
            <RotateCcw className="w-4 h-4" />
            Reset everything
          </button>
        </Group>

        <Group
          title="About"
          index={7}
          footer={
            <p className="text-xs text-white/40">
              Built on{' '}
              <a
                href="https://github.com/MuwMx/YumaPlayer"
                target="_blank"
                rel="noopener noreferrer"
                className="underline decoration-white/20 underline-offset-2 hover:text-white/70 transition"
              >
                YumaPlayer
              </a>{' '}
              (GPL)
            </p>
          }
        >
          <div className="flex items-center gap-4 px-5 py-4">
            <img src={`${import.meta.env.BASE_URL}cyanide-icon.png`} alt="Cyanide" className="w-11 h-11 rounded-xl object-cover shadow-lg" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold text-white">Cyanide</p>
              <p className="text-xs text-white/45">{platformSubtitle}</p>
            </div>
            {window.yumaDesktop?.checkForUpdates && (
              <button
                type="button"
                onClick={async () => {
                  showToast('Checking for updates…');
                  const res = await window.yumaDesktop?.checkForUpdates?.();
                  if (res?.state === 'available') {
                    showToast(`Update v${res.latestVersion} available`);
                  } else if (res?.state === 'error') {
                    showToast(res.error || 'Could not check for updates');
                  } else {
                    showToast(`Cyanide v${res?.currentVersion || '1.2.0'} is up to date`);
                  }
                }}
                className="btn-ghost h-8 px-3.5 text-xs shrink-0"
              >
                Check for updates
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => void handleDownloadLogo('png')}
            className="w-full flex items-center justify-between px-5 py-3.5 text-sm font-semibold text-white hover:bg-white/[0.04] transition"
          >
            <span className="flex items-center gap-3">
              <Download className="w-4 h-4 text-white/60" />
              Download logo (PNG)
            </span>
            <ChevronRight className="w-4 h-4 text-white/40" />
          </button>
        </Group>
      </div>
    </div>
  );
};
