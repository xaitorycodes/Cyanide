import React, { useRef } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ChevronRight,
  CircleDashed,
  Download,
  LogOut,
  Music,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Unlink,
  Upload,
} from 'lucide-react';
import { useYuma } from '../context/YumaContext';
import { useSocial } from '../context/SocialContext';
import { SpotifyBlockedNote } from '../components/SpotifyBlockedNote';
import { DiscordLogo, SpotifyLogo, YouTubeMusicLogo } from '../components/BrandIcons';
import { CROSSFADE_DURATION_OPTIONS, DEFAULT_EQ_PRESETS } from '../data/catalog';
import { describeAuthBackend } from '../platform/secureAuthStore';
import { isNativeApp } from '../platform/native';
import { runOAuthPopup } from '../utils/oauthPopup';
import { sanitizeAlbumName } from '../utils/albumSanitizer';
import type {
  AudioQualityTier,
  DiscordActivityLayout,
  DiscordStatusDisplayMode,
  LosslessProviderId,
} from '../types/music';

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
    currentTrack,
    isPlaying,
    sidebarCollapsed,
    setSidebarCollapsed,
    setSetupWizardOpen,
    connectedAccounts,
    refreshConnectedAccounts,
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
    audioLab,
    updateAudioLab,
    applyEqPreset,
    resetAudioLab,
    audioCapabilities,
    losslessProviders,
    configureLosslessProvider,
    reorderLosslessProviders,
    testLosslessProvider,
    clearLosslessProviderCredentials,
  } = useYuma();
  const {
    me: socialMe,
    authBackend,
    signOut,
    updateProfile,
    syncNow,
    syncing,
    lastSyncedAt,
    remoteNowPlaying,
    androidDiscordSdk,
    reauthorizeDiscord,
  } = useSocial();

  const spotifyBlocked = Boolean(integrationsStatus.spotifyBlocked);
  const [connectingLastfm, setConnectingLastfm] = React.useState(false);
  const [lastfmError, setLastfmError] = React.useState<string | null>(null);

  const handleConnectLastfm = async () => {
    setLastfmError(null);
    setConnectingLastfm(true);
    try {
      const urlPath = isNativeApp() ? '/api/auth/lastfm/url?native=1' : '/api/auth/lastfm/url';
      const res = await fetch(urlPath, { credentials: 'include' });
      const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
      if (!res.ok || !data.url) {
        setLastfmError(data.error || 'Last.fm sign-in is not configured yet on the server.');
        setConnectingLastfm(false);
        return;
      }
      const result = await runOAuthPopup('lastfm', data.url);
      setConnectingLastfm(false);
      if (result.type === 'error') {
        setLastfmError(result.error || 'Last.fm sign-in failed.');
        return;
      }
      const accounts = await refreshConnectedAccounts();
      if (result.type === 'success' || Boolean(accounts?.lastfm?.connected)) {
        window.dispatchEvent(new CustomEvent('cyanide:linked-account-changed', { detail: { provider: 'lastfm', action: 'connected' } }));
        showToast(`Connected Last.fm as ${accounts?.lastfm?.displayName || 'Last.fm user'}`);
      }
    } catch {
      setLastfmError('Unable to reach Last.fm sign-in server.');
      setConnectingLastfm(false);
    }
  };
  const [licensesOpen, setLicensesOpen] = React.useState(false);
  const [expandedProvider, setExpandedProvider] = React.useState<LosslessProviderId | null>(null);
  const [providerForm, setProviderForm] = React.useState<{
    baseUrl: string;
    appId: string;
    appSecret: string;
    userAuthToken: string;
    email: string;
    username: string;
    password: string;
    apiKey: string;
  }>({
    baseUrl: '',
    appId: '',
    appSecret: '',
    userAuthToken: '',
    email: '',
    username: '',
    password: '',
    apiKey: '',
  });
  const [providerBusyId, setProviderBusyId] = React.useState<LosslessProviderId | null>(null);

  const qualityTiers: { id: AudioQualityTier; label: string; desc: string }[] = [
    { id: 'standard', label: 'Standard', desc: 'Data-saver compressed audio' },
    { id: 'high', label: 'High', desc: 'High bitrate AAC / Opus' },
    { id: 'cd_lossless', label: 'Lossless CD', desc: '16-bit / 44.1 kHz FLAC' },
    { id: 'hi_res', label: 'Hi-Res Lossless', desc: '24-bit / up to 96 kHz FLAC' },
    { id: 'max', label: 'Maximum Available', desc: 'Up to 24-bit / 192 kHz FLAC' },
  ];

  const moveLosslessPriority = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= losslessProviders.length) return;
    const ids = losslessProviders.map((p) => p.id);
    const copy = [...ids];
    const [picked] = copy.splice(index, 1);
    copy.splice(target, 0, picked);
    void reorderLosslessProviders(copy);
  };
  const allEqPresets = [...DEFAULT_EQ_PRESETS, ...(audioLab.customEqPresets || [])];
  const activeEqPresetName =
    allEqPresets.find((p) => p.id === audioLab.activePresetId)?.name || 'Custom';
  const pitchSupported = audioCapabilities.independentPitch || audioCapabilities.varispeedPitch;
  const targetLufs = typeof audioLab.loudnessTargetLufs === 'number' ? audioLab.loudnessTargetLufs : -14;
  const preservePitch = audioLab.preservePitch !== false;
  const engineLabel =
    audioCapabilities.engine === 'web_audio_dual_deck'
      ? 'Web Audio Dual-Deck DSP'
      : audioCapabilities.engine === 'android_native'
        ? 'Android Hardware Audio DSP'
        : audioCapabilities.engine === 'electron_iframe_dsp'
          ? 'Desktop Audio Capture DSP'
          : audioCapabilities.engine === 'youtube_iframe'
            ? 'YouTube IFrame (Restricted DSP)'
            : 'Standby (Ready)';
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

        <Group
          title="Accounts"
          index={1}
          footer="Connected YouTube and Spotify accounts sync automatically with your Discord sign-in across devices."
        >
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
          title="Last.fm (.fmbot)"
          index={2}
          footer="Last.fm login is required for .fmbot scrobbling and Now Playing. Connected Last.fm accounts sync with your Discord sign-in across devices."
        >
          <div className="px-5 py-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-3.5 min-w-0 flex-1">
                <div className="w-9 h-9 rounded-xl bg-red-500/15 border border-red-400/25 flex items-center justify-center shrink-0">
                  <span className="text-[11px] font-extrabold tracking-tight text-red-400">as</span>
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-white">Last.fm account</p>
                  <p className="text-xs text-white/50 truncate">
                    {connectedAccounts.lastfm?.connected
                      ? `Signed in as ${connectedAccounts.lastfm.displayName || 'Last.fm user'}`
                      : 'Sign in with Last.fm required to use .fmbot'}
                  </p>
                </div>
              </div>
              {connectedAccounts.lastfm?.connected ? (
                <button
                  type="button"
                  onClick={() => void disconnectAccount('lastfm')}
                  className="btn-ghost h-8 px-3.5 text-xs font-semibold text-red-200 border-red-400/20 hover:bg-red-500/15 flex items-center gap-1.5 shrink-0"
                >
                  <Unlink className="w-3.5 h-3.5" />
                  Disconnect
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleConnectLastfm()}
                  disabled={connectingLastfm}
                  className="btn-ghost h-8 px-3.5 text-xs font-semibold shrink-0 disabled:opacity-50"
                >
                  {connectingLastfm ? 'Connecting...' : 'Connect Last.fm'}
                </button>
              )}
            </div>

            <div className="rounded-xl bg-white/[0.04] border border-white/[0.07] px-3.5 py-2.5 text-[11px] text-white/60 leading-relaxed">
              Note: The Last.fm login prompt uses an API key reused from an old project, so it shows a different app name when you authorize. It is still Cyanide.
            </div>

            {lastfmError && (
              <p className="text-xs text-amber-300">{lastfmError}</p>
            )}
          </div>

          {connectedAccounts.lastfm?.connected && (
            <ToggleRow
              title="Automatic .fmbot scrobbling & Now Playing"
              description="Send Now Playing updates and scrobble tracks automatically to Last.fm / .fmbot. Turn off anytime without signing out."
              checked={appearance.lastfmScrobbleEnabled !== false}
              onChange={() => updateAppearance({ lastfmScrobbleEnabled: appearance.lastfmScrobbleEnabled === false })}
            />
          )}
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
                  {discordStatus?.connected &&
                    !isPlaying &&
                    remoteNowPlaying?.isPlaying &&
                    appearance.discordRpcEnabled &&
                    appearance.discordPresenceEnabled && (
                      <p className="text-xs text-emerald-300/90 truncate mt-1">
                        Relaying from another device: {remoteNowPlaying.title} · {remoteNowPlaying.artist}
                      </p>
                    )}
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
          ) : isNativeApp() ? (
            <div className="flex items-center justify-between gap-4 px-5 py-3.5">
              <div className="flex items-start gap-3 min-w-0 flex-1">
                <ShieldCheck className="w-4 h-4 text-white/45 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <p className="text-sm font-semibold text-white">Discord Social SDK (Android)</p>
                    <span
                      className={`text-xs font-semibold flex items-center gap-1 ${
                        !appearance.discordPresenceEnabled
                          ? 'text-white/40'
                          : androidDiscordSdk?.connected
                            ? 'text-emerald-300'
                            : androidDiscordSdk?.needsReauth || (androidDiscordSdk && !androidDiscordSdk.sdkBundled)
                              ? 'text-amber-300/85'
                              : 'text-white/60'
                      }`}
                    >
                      {!appearance.discordPresenceEnabled ? (
                        'Disabled'
                      ) : androidDiscordSdk?.connected ? (
                        <>
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Connected
                        </>
                      ) : androidDiscordSdk?.needsReauth ? (
                        'Re-authorize needed'
                      ) : androidDiscordSdk && !androidDiscordSdk.sdkBundled ? (
                        'SDK binaries needed'
                      ) : (
                        <>
                          <CircleDashed className="w-3.5 h-3.5" />
                          Connecting
                        </>
                      )}
                    </span>
                  </div>
                  <p className="text-xs text-white/50 mt-0.5 leading-relaxed">
                    {!appearance.discordPresenceEnabled
                      ? 'Listening Status is turned off.'
                      : androidDiscordSdk?.needsReauth
                        ? 'Grant the Discord Listening permission so your status updates directly from Android.'
                        : androidDiscordSdk && !androidDiscordSdk.sdkBundled
                          ? 'Native Discord presence is unavailable in this build.'
                          : androidDiscordSdk?.connected
                            ? 'Showing live "Listening to..." status directly from Android.'
                            : 'Connecting directly to Discord using your session.'}
                  </p>
                </div>
              </div>
              {androidDiscordSdk?.needsReauth && (
                <button
                  type="button"
                  onClick={() => void reauthorizeDiscord()}
                  className="btn-ghost h-8 px-3 text-xs font-semibold shrink-0"
                >
                  Re-authorize
                </button>
              )}
            </div>
          ) : (
            <div className="flex items-start gap-3 px-5 py-3.5">
              <ShieldCheck className="w-4 h-4 text-white/45 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <p className="text-sm font-semibold text-white">Discord Desktop Rich Presence</p>
                <p className="text-xs text-white/50 mt-0.5 leading-relaxed">
                  Web browsers do not expose a local Discord RPC socket. Keeping Cyanide Desktop open and signed into the same account on your PC automatically relays your Web Listening Status to Discord Desktop Rich Presence.
                </p>
              </div>
            </div>
          )}

          <ToggleRow
            title="Listening Status"
            description="Show your listening activity on Discord and your Cyanide profile. Turning this off never signs you out."
            checked={appearance.discordPresenceEnabled}
            onChange={() => {
              const next = !appearance.discordPresenceEnabled;
              updateAppearance({ discordPresenceEnabled: next });
              if (socialMe) {
                void updateProfile({ showListening: next });
              }
            }}
          />

          {appearance.discordPresenceEnabled && (() => {
            const statusDisplay: DiscordStatusDisplayMode = appearance.discordStatusDisplay ?? 'artist';
            const activityLayout: DiscordActivityLayout = appearance.discordActivityLayout ?? 'artist_first';
            const showAlbum = appearance.discordShowAlbum !== false;
            const showTimestamps = appearance.discordShowTimestamps !== false;
            const showButton = appearance.discordShowButton !== false;

            const sampleTitle = currentTrack?.title || 'decline';
            const sampleArtist = currentTrack?.artist || 'Skyte';
            const sampleAlbum = sanitizeAlbumName(currentTrack?.album) || 'Single';
            const sampleArtwork = currentTrack?.artworkUrl;
            const statusLabel =
              statusDisplay === 'artist'
                ? sampleArtist
                : statusDisplay === 'song'
                  ? sampleTitle
                  : 'Cyanide';
            const lineOne = activityLayout === 'artist_first' ? sampleArtist : sampleTitle;
            const lineTwo = activityLayout === 'artist_first' ? sampleTitle : sampleArtist;

            const displayModes: { id: DiscordStatusDisplayMode; label: string }[] = [
              { id: 'artist', label: 'Artist name' },
              { id: 'song', label: 'Song title' },
              { id: 'app', label: 'App name' },
            ];
            const cardLayouts: { id: DiscordActivityLayout; label: string }[] = [
              { id: 'artist_first', label: 'Artist then Song' },
              { id: 'song_first', label: 'Song then Artist' },
            ];

            return (
              <div className="px-5 py-4 space-y-4 bg-white/[0.015]">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold text-white">Profile display</p>
                    <p className="text-xs text-white/50 mt-0.5">
                      Customize how your listening card appears in Discord.
                    </p>
                  </div>
                </div>

                {/* Live Discord preview card */}
                <div className="rounded-xl border border-white/[0.08] bg-[#111214]/90 p-3 space-y-2.5">
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="inline-flex items-center gap-1.5 text-emerald-300 font-semibold truncate">
                      <Music className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">Listening to {statusLabel}</span>
                    </span>
                    <span className="text-white/35 shrink-0">Status preview</span>
                  </div>
                  <div className="flex items-center gap-3">
                    {sampleArtwork ? (
                      <img
                        src={sampleArtwork}
                        alt=""
                        className="w-12 h-12 rounded-lg object-cover shrink-0 bg-white/10"
                      />
                    ) : (
                      <div className="w-12 h-12 rounded-lg bg-white/10 flex items-center justify-center shrink-0">
                        <DiscordLogo className="w-6 h-6 text-white/50" />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-semibold text-white truncate">{lineOne}</p>
                      <p className="text-[11px] text-white/75 truncate">{lineTwo}</p>
                      {showAlbum && <p className="text-[11px] text-white/45 truncate">{sampleAlbum}</p>}
                      {showTimestamps && (
                        <div className="mt-1.5 flex items-center gap-2 text-[10px] font-mono-tech text-white/50">
                          <span>0:38</span>
                          <div className="h-1 flex-1 rounded-full bg-white/15 overflow-hidden">
                            <div className="h-full w-1/3 rounded-full bg-white/80" />
                          </div>
                          <span>2:18</span>
                        </div>
                      )}
                    </div>
                  </div>
                  {!isNativeApp() && showButton && (
                    <div className="pt-0.5">
                      <span className="inline-flex items-center justify-center w-full py-1.5 rounded-lg bg-white/[0.08] text-[11px] font-semibold text-white/80">
                        Open Cyanide
                      </span>
                    </div>
                  )}
                </div>

                {/* Show after "Listening to" */}
                <div className="space-y-1.5">
                  <p className="text-xs font-semibold text-white/70">Show after &ldquo;Listening to&rdquo;</p>
                  <div className="flex flex-wrap gap-1.5">
                    {displayModes.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => updateAppearance({ discordStatusDisplay: m.id })}
                        className={`chip text-xs ${statusDisplay === m.id ? 'chip-active' : ''}`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Activity card order */}
                <div className="space-y-1.5">
                  <p className="text-xs font-semibold text-white/70">Activity card order</p>
                  <div className="flex flex-wrap gap-1.5">
                    {cardLayouts.map((l) => (
                      <button
                        key={l.id}
                        type="button"
                        onClick={() => updateAppearance({ discordActivityLayout: l.id })}
                        className={`chip text-xs ${activityLayout === l.id ? 'chip-active' : ''}`}
                      >
                        {l.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Extra visibility switches */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => updateAppearance({ discordShowAlbum: !showAlbum })}
                    className={`flex items-center justify-between px-3.5 py-2.5 rounded-xl border text-xs transition ${
                      showAlbum
                        ? 'border-cyan-400/35 bg-cyan-500/10 text-white'
                        : 'border-white/[0.08] bg-white/[0.03] text-white/55'
                    }`}
                  >
                    <span>Show album name</span>
                    <span className="font-semibold">{showAlbum ? 'On' : 'Off'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => updateAppearance({ discordShowTimestamps: !showTimestamps })}
                    className={`flex items-center justify-between px-3.5 py-2.5 rounded-xl border text-xs transition ${
                      showTimestamps
                        ? 'border-cyan-400/35 bg-cyan-500/10 text-white'
                        : 'border-white/[0.08] bg-white/[0.03] text-white/55'
                    }`}
                  >
                    <span>Show progress bar</span>
                    <span className="font-semibold">{showTimestamps ? 'On' : 'Off'}</span>
                  </button>
                  {!isNativeApp() && (
                    <button
                      type="button"
                      onClick={() => updateAppearance({ discordShowButton: !showButton })}
                      className={`flex items-center justify-between px-3.5 py-2.5 rounded-xl border text-xs transition sm:col-span-2 ${
                        showButton
                          ? 'border-cyan-400/35 bg-cyan-500/10 text-white'
                          : 'border-white/[0.08] bg-white/[0.03] text-white/55'
                      }`}
                    >
                      <span>Show Open Cyanide button</span>
                      <span className="font-semibold">{showButton ? 'On' : 'Off'}</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })()}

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

        <Group title="Audio & DSP" index={3}>
          <div className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-sm font-semibold text-white">Active audio engine</p>
              <p className="text-xs text-white/50 mt-0.5">{engineLabel}</p>
            </div>
            <span
              className={`px-2.5 py-1 rounded-full text-[11px] font-semibold ${
                audioCapabilities.equalizer
                  ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-400/25'
                  : 'bg-amber-500/15 text-amber-200 border border-amber-400/25'
              }`}
            >
              {audioCapabilities.gapless ? 'Dual-deck ready' : 'Single deck'}
            </span>
          </div>

          <div className="px-5 py-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-sm font-semibold text-white">Crossfade</p>
                <p className="text-xs text-white/50 mt-0.5">
                  Blend smoothly into the next song instead of a hard cut.
                </p>
              </div>
              <span className="text-xs font-mono-tech text-white/75 shrink-0">
                {audioLab.crossfadeDurationSec > 0 ? `${audioLab.crossfadeDurationSec}s` : 'Off'}
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {CROSSFADE_DURATION_OPTIONS.map((sec) => {
                const selected = audioLab.crossfadeDurationSec === sec;
                return (
                  <button
                    key={sec}
                    type="button"
                    onClick={() =>
                      updateAudioLab({
                        crossfadeDurationSec: sec,
                        transitionMode: sec > 0 ? 'crossfade' : 'off',
                      })
                    }
                    className={`chip text-xs ${selected ? 'chip-active' : ''}`}
                  >
                    {sec === 0 ? 'Off' : `${sec}s`}
                  </button>
                );
              })}
            </div>
            {!audioCapabilities.crossfade && audioCapabilities.engine !== 'idle' && (
              <p className="text-[11px] text-amber-200/80">
                {audioCapabilities.reasons.crossfade ||
                  'Crossfade is unavailable for this playback source; your saved preference will apply when direct streaming or local playback is active.'}
              </p>
            )}
          </div>

          <div className="px-5 py-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-white">5-band Equalizer</p>
                <p className="text-xs text-white/50 mt-0.5">
                  Preset: <span className="text-white/80 font-medium">{activeEqPresetName}</span>
                  {!audioCapabilities.equalizer && audioCapabilities.engine !== 'idle'
                    ? ' · Unavailable on current source'
                    : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => updateAudioLab({ eqEnabled: !audioLab.eqEnabled, bypassed: false })}
                role="switch"
                aria-checked={audioLab.eqEnabled && !audioLab.bypassed}
                aria-label="5-band Equalizer"
                className={`w-12 h-7 rounded-full p-0.5 transition-colors duration-300 shrink-0 ${
                  audioLab.eqEnabled && !audioLab.bypassed ? 'bg-signature' : 'bg-white/15'
                }`}
              >
                <span
                  className={`block w-6 h-6 rounded-full bg-white shadow-md transition-transform duration-300 ease-[cubic-bezier(.34,1.56,.64,1)] ${
                    audioLab.eqEnabled && !audioLab.bypassed ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {allEqPresets.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => applyEqPreset(preset)}
                  className={`chip text-xs ${audioLab.activePresetId === preset.id ? 'chip-active' : ''}`}
                >
                  {preset.name}
                </button>
              ))}
            </div>
            {!audioCapabilities.equalizer && audioCapabilities.engine !== 'idle' && (
              <p className="text-[11px] text-amber-200/80">
                {audioCapabilities.reasons.equalizer ||
                  'Browser restrictions prevent processing cross-origin YouTube iframe audio directly.'}
              </p>
            )}
          </div>

          <div className="px-5 py-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-white">Loudness normalization</p>
                <p className="text-xs text-white/50 mt-0.5">
                  Target {targetLufs.toFixed(1)} LUFS ·{' '}
                  {audioCapabilities.loudnessMode === 'metadata_lufs'
                    ? 'Integrated track loudness'
                    : audioCapabilities.loudnessMode === 'dynamic_fallback'
                      ? 'Peak limiter & dynamics fallback'
                      : 'Managed by source player'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => updateAudioLab({ loudnessEnabled: !audioLab.loudnessEnabled })}
                role="switch"
                aria-checked={audioLab.loudnessEnabled}
                aria-label="Loudness normalization"
                className={`w-12 h-7 rounded-full p-0.5 transition-colors duration-300 shrink-0 ${
                  audioLab.loudnessEnabled ? 'bg-signature' : 'bg-white/15'
                }`}
              >
                <span
                  className={`block w-6 h-6 rounded-full bg-white shadow-md transition-transform duration-300 ease-[cubic-bezier(.34,1.56,.64,1)] ${
                    audioLab.loudnessEnabled ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>
            <div className="flex items-center gap-3">
              <span className="text-[11px] text-white/45 w-14 shrink-0">-20 LUFS</span>
              <input
                type="range"
                min={-20}
                max={-11}
                step={0.5}
                value={targetLufs}
                onChange={(e) =>
                  updateAudioLab({ loudnessTargetLufs: Number(e.target.value), loudnessEnabled: true })
                }
                aria-label="Target loudness LUFS"
                className="yuma-slider flex-1"
              />
              <span className="text-[11px] text-white/45 w-14 text-right shrink-0">-11 LUFS</span>
            </div>
          </div>

          <div className="px-5 py-3.5 space-y-3">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-sm font-semibold text-white">Playback speed</span>
                <div className="flex items-center gap-2">
                  <span className="font-mono-tech text-white/80">{audioLab.tempo.toFixed(2)}x</span>
                  {audioLab.tempo !== 1 && (
                    <button
                      type="button"
                      onClick={() => updateAudioLab({ tempo: 1 })}
                      className="text-[11px] text-sky-300 hover:text-sky-200 font-semibold"
                    >
                      1.0x
                    </button>
                  )}
                </div>
              </div>
              <input
                type="range"
                min={0.5}
                max={2.0}
                step={0.05}
                value={audioLab.tempo}
                onChange={(e) => updateAudioLab({ tempo: Number(e.target.value) })}
                aria-label="Playback speed"
                className="yuma-slider w-full"
              />
            </div>

            <div className="flex items-center justify-between gap-4 pt-1">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-white">Preserve pitch with speed</p>
                <p className="text-xs text-white/50 mt-0.5">
                  Keep vocals natural when changing speed, or disable for varispeed tape shift.
                </p>
              </div>
              <button
                type="button"
                onClick={() => updateAudioLab({ preservePitch: !preservePitch })}
                role="switch"
                aria-checked={preservePitch}
                aria-label="Preserve pitch with speed"
                className={`w-12 h-7 rounded-full p-0.5 transition-colors duration-300 shrink-0 ${
                  preservePitch ? 'bg-signature' : 'bg-white/15'
                }`}
              >
                <span
                  className={`block w-6 h-6 rounded-full bg-white shadow-md transition-transform duration-300 ease-[cubic-bezier(.34,1.56,.64,1)] ${
                    preservePitch ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className={`text-sm font-semibold ${pitchSupported ? 'text-white' : 'text-white/45'}`}>
                  Pitch shift {audioCapabilities.varispeedPitch ? '(varispeed)' : ''}
                </span>
                <span className="font-mono-tech text-white/75">
                  {audioLab.pitchSemitones >= 0 ? `+${audioLab.pitchSemitones}` : audioLab.pitchSemitones} st
                </span>
              </div>
              <input
                type="range"
                min={-6}
                max={6}
                step={1}
                disabled={!pitchSupported}
                value={audioLab.pitchSemitones}
                onChange={(e) => updateAudioLab({ pitchSemitones: Number(e.target.value) })}
                aria-label="Pitch shift semitones"
                className="yuma-slider w-full disabled:opacity-35"
              />
              {!pitchSupported && (
                <p className="text-[11px] text-white/45">
                  {audioCapabilities.reasons.pitch ||
                    'Turn off Preserve pitch above to shift pitch on desktop/web, or play on Android hardware DSP.'}
                </p>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              resetAudioLab();
              showToast('Audio settings reset');
            }}
            className="w-full px-5 py-3.5 flex items-center justify-between text-left hover:bg-white/[0.04] transition"
          >
            <div>
              <p className="text-sm font-semibold text-white">Reset audio settings</p>
              <p className="text-xs text-white/50 mt-0.5">
                Restore Flat EQ, normal speed, loudness normalization, and default crossfade.
              </p>
            </div>
            <RotateCcw className="w-4 h-4 text-white/50 shrink-0" />
          </button>
        </Group>

        <Group title="Music Quality & Lossless Providers" index={4}>
          <div className="px-5 py-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-sm font-semibold text-white">Streaming &amp; Download Quality</p>
                <p className="text-xs text-white/50 mt-0.5">
                  Selects the target tier when playing or downloading from authorized providers.
                </p>
              </div>
              <span className="text-xs font-mono-tech text-cyan-300 shrink-0">
                {qualityTiers.find((t) => t.id === (audioLab.qualityTier || 'cd_lossless'))?.label}
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {qualityTiers.map((tier) => {
                const selected = (audioLab.qualityTier || 'cd_lossless') === tier.id;
                return (
                  <button
                    key={tier.id}
                    type="button"
                    onClick={() => updateAudioLab({ qualityTier: tier.id })}
                    className={`chip text-xs ${selected ? 'chip-active' : ''}`}
                    title={tier.desc}
                  >
                    {tier.label}
                  </button>
                );
              })}
            </div>
          </div>

          <ToggleRow
            title="Smart Lossless Matching"
            description="Automatically match catalog tracks with enabled lossless providers (falls back cleanly if unavailable)."
            checked={audioLab.autoLosslessMatch !== false}
            onChange={() => updateAudioLab({ autoLosslessMatch: !(audioLab.autoLosslessMatch !== false) })}
          />

          <ToggleRow
            title="Bypass DSP (Direct Path)"
            description="Skip EQ, reverb, and loudness processing for uncolored PCM playback (OS/browser mixers may still resample)."
            checked={Boolean(audioLab.bypassed)}
            onChange={() => updateAudioLab({ bypassed: !audioLab.bypassed })}
          />

          {losslessProviders.map((prov, pIdx) => {
            const isOpen = expandedProvider === prov.id;
            return (
              <div key={prov.id} className="px-5 py-3.5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-mono-tech text-white/40">#{pIdx + 1}</span>
                      <p className="text-sm font-semibold text-white truncate">{prov.name}</p>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                          prov.health === 'healthy'
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : prov.health === 'error'
                              ? 'bg-red-500/15 text-red-300'
                              : prov.configured
                                ? 'bg-cyan-500/15 text-cyan-300'
                                : 'bg-white/10 text-white/50'
                        }`}
                      >
                        {prov.health === 'healthy'
                          ? 'Healthy'
                          : prov.health === 'error'
                            ? 'Error'
                            : prov.authenticated
                              ? 'Authenticated'
                              : prov.configured
                                ? 'Configured'
                                : 'Not configured'}
                      </span>
                    </div>
                    <p className="text-xs text-white/45 mt-0.5">{prov.lastError || prov.requirementsHint}</p>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={pIdx === 0}
                      onClick={() => moveLosslessPriority(pIdx, -1)}
                      className="w-7 h-7 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] flex items-center justify-center text-white/70 disabled:opacity-25"
                      aria-label={`Move ${prov.name} up`}
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={pIdx === losslessProviders.length - 1}
                      onClick={() => moveLosslessPriority(pIdx, 1)}
                      className="w-7 h-7 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] flex items-center justify-center text-white/70 disabled:opacity-25"
                      aria-label={`Move ${prov.name} down`}
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (isOpen) {
                          setExpandedProvider(null);
                        } else {
                          setExpandedProvider(prov.id);
                          setProviderForm({
                            baseUrl: prov.baseUrl || '',
                            appId: prov.appId || '',
                            appSecret: '',
                            userAuthToken: '',
                            email: prov.username || '',
                            username: prov.username || '',
                            password: '',
                            apiKey: '',
                          });
                        }
                      }}
                      className="btn-ghost h-8 px-3 text-xs"
                    >
                      {isOpen ? 'Close' : 'Configure'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void configureLosslessProvider(prov.id, { enabled: !prov.enabled })}
                      role="switch"
                      aria-checked={prov.enabled}
                      aria-label={`Enable ${prov.name}`}
                      className={`w-11 h-6 rounded-full p-0.5 transition-colors duration-300 ${
                        prov.enabled ? 'bg-signature' : 'bg-white/15'
                      }`}
                    >
                      <span
                        className={`block w-5 h-5 rounded-full bg-white shadow transition-transform duration-300 ${
                          prov.enabled ? 'translate-x-5' : 'translate-x-0'
                        }`}
                      />
                    </button>
                  </div>
                </div>

                {isOpen && (
                  <div className="rounded-xl bg-black/30 border border-white/[0.08] p-3.5 space-y-2.5">
                    {prov.id === 'qobuz' ? (
                      <>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <input
                            type="text"
                            placeholder="Qobuz App ID"
                            value={providerForm.appId}
                            onChange={(e) => setProviderForm((f) => ({ ...f, appId: e.target.value }))}
                            className="h-9 px-3 rounded-lg bg-white/[0.06] border border-white/[0.1] text-xs text-white placeholder:text-white/35 focus:outline-none"
                          />
                          <input
                            type="password"
                            placeholder={prov.hasSecret ? 'App Secret (saved, leave blank to keep)' : 'Qobuz App Secret'}
                            value={providerForm.appSecret}
                            onChange={(e) => setProviderForm((f) => ({ ...f, appSecret: e.target.value }))}
                            className="h-9 px-3 rounded-lg bg-white/[0.06] border border-white/[0.1] text-xs text-white placeholder:text-white/35 focus:outline-none"
                          />
                          <input
                            type="email"
                            placeholder="Qobuz Email (to sign in)"
                            value={providerForm.email}
                            onChange={(e) => setProviderForm((f) => ({ ...f, email: e.target.value }))}
                            className="h-9 px-3 rounded-lg bg-white/[0.06] border border-white/[0.1] text-xs text-white placeholder:text-white/35 focus:outline-none"
                          />
                          <input
                            type="password"
                            placeholder="Qobuz Password (exchanged for token, never saved)"
                            value={providerForm.password}
                            onChange={(e) => setProviderForm((f) => ({ ...f, password: e.target.value }))}
                            className="h-9 px-3 rounded-lg bg-white/[0.06] border border-white/[0.1] text-xs text-white placeholder:text-white/35 focus:outline-none"
                          />
                        </div>
                        <input
                          type="password"
                          placeholder={
                            prov.hasToken
                              ? 'Or paste User Auth Token (saved in AES-256 vault)'
                              : 'Or paste Qobuz User Auth Token directly'
                          }
                          value={providerForm.userAuthToken}
                          onChange={(e) => setProviderForm((f) => ({ ...f, userAuthToken: e.target.value }))}
                          className="w-full h-9 px-3 rounded-lg bg-white/[0.06] border border-white/[0.1] text-xs text-white placeholder:text-white/35 focus:outline-none"
                        />
                      </>
                    ) : prov.id === 'subsonic' ? (
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        <input
                          type="url"
                          placeholder="https://music.example.com"
                          value={providerForm.baseUrl}
                          onChange={(e) => setProviderForm((f) => ({ ...f, baseUrl: e.target.value }))}
                          className="h-9 px-3 rounded-lg bg-white/[0.06] border border-white/[0.1] text-xs text-white placeholder:text-white/35 focus:outline-none"
                        />
                        <input
                          type="text"
                          placeholder="Username"
                          value={providerForm.username}
                          onChange={(e) => setProviderForm((f) => ({ ...f, username: e.target.value }))}
                          className="h-9 px-3 rounded-lg bg-white/[0.06] border border-white/[0.1] text-xs text-white placeholder:text-white/35 focus:outline-none"
                        />
                        <input
                          type="password"
                          placeholder={prov.hasSecret ? 'Password (encrypted)' : 'Password'}
                          value={providerForm.password}
                          onChange={(e) => setProviderForm((f) => ({ ...f, password: e.target.value }))}
                          className="h-9 px-3 rounded-lg bg-white/[0.06] border border-white/[0.1] text-xs text-white placeholder:text-white/35 focus:outline-none"
                        />
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <input
                          type="url"
                          placeholder="https://your-lossless-api.example.com"
                          value={providerForm.baseUrl}
                          onChange={(e) => setProviderForm((f) => ({ ...f, baseUrl: e.target.value }))}
                          className="h-9 px-3 rounded-lg bg-white/[0.06] border border-white/[0.1] text-xs text-white placeholder:text-white/35 focus:outline-none"
                        />
                        <input
                          type="password"
                          placeholder={prov.hasSecret ? 'API Key (encrypted)' : 'Optional Bearer API Key'}
                          value={providerForm.apiKey}
                          onChange={(e) => setProviderForm((f) => ({ ...f, apiKey: e.target.value }))}
                          className="h-9 px-3 rounded-lg bg-white/[0.06] border border-white/[0.1] text-xs text-white placeholder:text-white/35 focus:outline-none"
                        />
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        disabled={providerBusyId === prov.id}
                        onClick={async () => {
                          setProviderBusyId(prov.id);
                          const res = await configureLosslessProvider(prov.id, {
                            enabled: true,
                            baseUrl: providerForm.baseUrl,
                            appId: providerForm.appId,
                            appSecret: providerForm.appSecret,
                            userAuthToken: providerForm.userAuthToken,
                            email: providerForm.email,
                            username: providerForm.username,
                            password: providerForm.password,
                            apiKey: providerForm.apiKey,
                          });
                          setProviderBusyId(null);
                          showToast(res.ok ? `${prov.name} saved (encrypted)` : res.error || 'Could not save credentials');
                        }}
                        className="btn-primary h-8 px-3.5 text-xs font-bold disabled:opacity-40"
                      >
                        Save &amp; Enable
                      </button>
                      <button
                        type="button"
                        disabled={providerBusyId === prov.id}
                        onClick={async () => {
                          setProviderBusyId(prov.id);
                          const res = await testLosslessProvider(prov.id);
                          setProviderBusyId(null);
                          showToast(res.message);
                        }}
                        className="btn-ghost h-8 px-3 text-xs"
                      >
                        Test connection
                      </button>
                      {prov.configured && (
                        <button
                          type="button"
                          onClick={async () => {
                            await clearLosslessProviderCredentials(prov.id);
                            showToast(`Cleared credentials for ${prov.name}`);
                          }}
                          className="h-8 px-3 rounded-full text-xs text-red-300 hover:bg-red-500/15 flex items-center gap-1"
                        >
                          <Trash2 className="w-3 h-3" />
                          Clear keys
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </Group>

        <Group title="Playback" index={5}>
          {isNativeApp() && (
            <ToggleRow
              title="Low Data Mode"
              description="Stream lower-bitrate audio (48 to 64 kbps), pause next-track preloading, skip lossless upgrades, and use smaller artwork on mobile data."
              checked={Boolean(appearance.lowDataMode)}
              onChange={() => {
                const next = !appearance.lowDataMode;
                updateAppearance({ lowDataMode: next });
                showToast(next ? 'Low Data Mode enabled for upcoming tracks' : 'Low Data Mode turned off');
              }}
            />
          )}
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
              (MuwMix) &amp; ArchiveTune (Rukamori) · Licensed under GNU GPL-3.0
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
                    showToast(`Cyanide v${res?.currentVersion || '1.5.0'} is up to date`);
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
            onClick={() => setLicensesOpen((v) => !v)}
            aria-expanded={licensesOpen}
            className="w-full flex items-center justify-between px-5 py-3.5 text-sm font-semibold text-white hover:bg-white/[0.04] transition"
          >
            <span className="flex items-center gap-3">
              <ShieldCheck className="w-4 h-4 text-white/60" />
              Open-Source Licenses &amp; Attribution
            </span>
            <ChevronRight className={`w-4 h-4 text-white/40 transition-transform ${licensesOpen ? 'rotate-90' : ''}`} />
          </button>
          {licensesOpen && (
            <div className="px-5 py-4 bg-white/[0.02] space-y-2.5 text-xs text-white/65 leading-relaxed">
              <p className="font-semibold text-white/90">GNU General Public License v3.0 (GPL-3.0-or-later)</p>
              <p>
                Cyanide derives features and design architecture from{' '}
                <a
                  href="https://github.com/MuwMx/YumaPlayer"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-cyan-300 underline underline-offset-2"
                >
                  YumaPlayer
                </a>{' '}
                by MuwMix (GPL-3.0), which builds upon ArchiveTune (© Rukamori, GPL-3.0), Metrolist, SimpMusic, and Mochy-Music.
              </p>
              <p className="text-white/50">
                Core libraries: React, Vite, Tailwind CSS, Express, Electron, Capacitor, Lucide Icons. Full notices in{' '}
                <code className="text-white/75">THIRD_PARTY_NOTICES.md</code> and{' '}
                <code className="text-white/75">LICENSE</code>.
              </p>
            </div>
          )}
        </Group>
      </div>
    </div>
  );
};
