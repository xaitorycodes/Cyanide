import React, { useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Link2,
  Loader2,
  Music2,
  RefreshCw,
  Unlink,
  X,
} from 'lucide-react';
import { useYuma } from '../context/YumaContext';
import { isNativeApp } from '../platform/native';
import { runOAuthPopup } from '../utils/oauthPopup';
import { SpotifyBlockedNote, isSpotifyUrl } from './SpotifyBlockedNote';
import { SpotifyLogo, YouTubeLogo } from './BrandIcons';

export const SetupWizardModal: React.FC = () => {
  const {
    setupWizardOpen,
    setSetupWizardOpen,
    markSetupCompleted,
    appearance,
    updateAppearance,
    sidebarCollapsed,
    setSidebarCollapsed,
    integrationsStatus,
    connectedAccounts,
    refreshConnectedAccounts,
    disconnectAccount,
    syncPlaylistsFromProvider,
    importPlaylistFromUrl,
    playlists,
    showToast,
  } = useYuma();

  const [step, setStep] = useState<0 | 1 | 2>(0);
  const [connectingProvider, setConnectingProvider] = useState<'google' | 'spotify' | null>(null);
  const [syncingProvider, setSyncingProvider] = useState<'google' | 'spotify' | null>(null);
  const [oauthError, setOauthError] = useState<string | null>(null);
  const [playlistUrl, setPlaylistUrl] = useState('');
  const [importingUrl, setImportingUrl] = useState(false);
  const [urlResult, setUrlResult] = useState<{ ok: boolean; text: string } | null>(null);

  if (!setupWizardOpen) return null;

  const spotifyBlocked = Boolean(integrationsStatus.spotifyBlocked);
  const urlIsBlockedSpotify = spotifyBlocked && isSpotifyUrl(playlistUrl);

  const startOAuthFlow = async (provider: 'google' | 'spotify') => {
    setOauthError(null);
    setConnectingProvider(provider);
    try {
      const urlPath = isNativeApp() ? `/api/auth/${provider}/url?native=1` : `/api/auth/${provider}/url`;
      const res = await fetch(urlPath, { credentials: 'include' });
      const data = (await res.json()) as { url?: string; error?: string };
      if (!res.ok || !data.url) {
        setOauthError(data.error || `Could not start ${provider} sign-in.`);
        setConnectingProvider(null);
        return;
      }

      const result = await runOAuthPopup(provider, data.url);
      setConnectingProvider(null);

      if (result.type === 'error') {
        setOauthError(result.error || 'Sign-in was cancelled or failed.');
        return;
      }

      const accounts = await refreshConnectedAccounts();
      const connected = result.type === 'success' || Boolean(accounts?.[provider]);
      if (!connected) return; // user closed the window without finishing

      window.dispatchEvent(new CustomEvent('cyanide:linked-account-changed', { detail: { provider, action: 'connected' } }));

      setSyncingProvider(provider);
      const syncRes = await syncPlaylistsFromProvider(provider);
      setSyncingProvider(null);
      if (!syncRes.ok && syncRes.error) {
        setOauthError(syncRes.error);
      } else {
        showToast(`Connected ${provider === 'google' ? 'YouTube' : 'Spotify'}`);
      }
    } catch {
      setOauthError('Unable to reach the sign-in server.');
      setConnectingProvider(null);
    }
  };

  const handleManualSync = async (provider: 'google' | 'spotify') => {
    setOauthError(null);
    setSyncingProvider(provider);
    const res = await syncPlaylistsFromProvider(provider);
    setSyncingProvider(null);
    if (!res.ok && res.error) {
      setOauthError(res.error);
    }
  };

  const handleImportUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = playlistUrl.trim();
    if (!trimmed) return;
    if (spotifyBlocked && isSpotifyUrl(trimmed)) return;
    setImportingUrl(true);
    setUrlResult(null);
    const res = await importPlaylistFromUrl(trimmed);
    setImportingUrl(false);
    if (res.ok) {
      setUrlResult({
        ok: true,
        text: `Imported "${res.playlistName}" (${res.trackCount ?? 0} tracks)`,
      });
      setPlaylistUrl('');
    } else {
      setUrlResult({ ok: false, text: res.error || 'Could not import that link.' });
    }
  };

  const syncedPlaylistsCount = playlists.filter((p) => p.source === 'yt_music' || p.source === 'spotify').length;

  const steps = [
    { idx: 0 as const, label: 'Preferences' },
    { idx: 1 as const, label: 'Accounts' },
    { idx: 2 as const, label: 'Done' },
  ];

  const heading =
    step === 0
      ? { title: 'Welcome to Cyanide', sub: 'Set a few preferences. You can change these later.' }
      : step === 1
        ? { title: 'Connect your accounts', sub: 'Bring in your playlists from YouTube or Spotify.' }
        : { title: 'You\u2019re all set', sub: 'Time to press play.' };

  const options = [
    {
      title: 'Match colors to artwork',
      desc: 'Tint the app with the current album\u2019s colors.',
      active: appearance.dynamicTheme,
      toggle: () => updateAppearance({ dynamicTheme: !appearance.dynamicTheme }),
    },
    {
      title: 'Pure black',
      desc: 'True black background for OLED screens.',
      active: appearance.pureBlack,
      toggle: () => updateAppearance({ pureBlack: !appearance.pureBlack }),
    },
    {
      title: 'Discord status',
      desc: 'Show what you\u2019re listening to on Discord.',
      active: appearance.discordPresenceEnabled,
      toggle: () => updateAppearance({ discordPresenceEnabled: !appearance.discordPresenceEnabled }),
    },
    {
      title: 'Collapsed sidebar',
      desc: 'Start with the sidebar minimized.',
      active: sidebarCollapsed,
      toggle: () => setSidebarCollapsed(!sidebarCollapsed),
    },
    {
      title: 'Skip intros',
      desc: 'Use SponsorBlock to skip non-music segments.',
      active: appearance.sponsorBlockEnabled,
      toggle: () => updateAppearance({ sponsorBlockEnabled: !appearance.sponsorBlockEnabled }),
    },
    {
      title: 'Listening stats',
      desc: 'Keep track of your top songs for Recap.',
      active: appearance.autoScrobbleEnabled,
      toggle: () => updateAppearance({ autoScrobbleEnabled: !appearance.autoScrobbleEnabled }),
    },
  ];

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xl flex items-center justify-center p-4 animate-backdrop-enter"
      onClick={() => setSetupWizardOpen(false)}
    >
      <div
        className="animate-modal-enter relative isolate w-full max-w-2xl liquid-glass rounded-3xl border border-white/[0.1] shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 top-0 h-56 -z-10 bg-signature opacity-25"
          style={{
            maskImage: 'linear-gradient(to bottom, black 0%, transparent 100%)',
            WebkitMaskImage: 'linear-gradient(to bottom, black 0%, transparent 100%)',
          }}
        />

        <div className="px-7 pt-6 pb-4 flex items-start justify-between gap-4">
          <div className="flex items-center gap-4 min-w-0">
            <img
              src={`${import.meta.env.BASE_URL}cyanide-icon.png`}
              alt="Cyanide"
              className="w-12 h-12 rounded-2xl object-cover ring-1 ring-white/15 shadow-lg shrink-0"
            />
            <div key={step} className="min-w-0 animate-fade-up">
              <h2 className="font-display text-3xl font-extrabold tracking-tight text-white truncate">
                {heading.title}
              </h2>
              <p className="text-sm text-white/60 truncate mt-0.5">{heading.sub}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setSetupWizardOpen(false)}
            className="w-8 h-8 rounded-full hover:bg-white/10 flex items-center justify-center text-white/60 hover:text-white transition shrink-0"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-7 flex items-center gap-2">
          {steps.map((item) => (
            <button
              key={item.idx}
              type="button"
              onClick={() => setStep(item.idx)}
              className={`chip ${step === item.idx ? 'chip-active' : ''} flex items-center gap-1.5`}
            >
              {step > item.idx ? (
                <Check className="w-3.5 h-3.5" />
              ) : (
                <span className="font-mono-tech text-[11px] opacity-70">{item.idx + 1}</span>
              )}
              {item.label}
            </button>
          ))}
        </div>

        <div key={step} className="flex-1 overflow-y-auto px-7 py-5 space-y-5 animate-fade-up">
          {step === 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 stagger">
              {options.map((opt, idx) => (
                <button
                  key={opt.title}
                  type="button"
                  onClick={opt.toggle}
                  style={{ ['--i' as string]: idx } as React.CSSProperties}
                  className={`animate-card-enter p-4 rounded-2xl border text-left transition flex items-start justify-between gap-3 ${
                    opt.active
                      ? 'bg-cyan-400/10 border-cyan-300/35'
                      : 'bg-white/[0.03] border-white/[0.08] hover:bg-white/[0.06]'
                  }`}
                >
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-white">{opt.title}</p>
                    <p className="text-xs text-white/55 mt-1 leading-relaxed">{opt.desc}</p>
                  </div>
                  <div
                    className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 mt-0.5 border transition ${
                      opt.active ? 'bg-signature border-transparent text-black' : 'border-white/25 bg-black/20 text-transparent'
                    }`}
                  >
                    <Check className="w-3.5 h-3.5 stroke-[3]" />
                  </div>
                </button>
              ))}
            </div>
          )}

          {step === 1 && (
            <div className="space-y-4">
              {oauthError && (
                <div className="rounded-2xl px-4 py-3 bg-amber-500/10 border border-amber-400/30 text-xs text-amber-200 leading-relaxed">
                  {oauthError}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div className="surface-card p-4 space-y-3.5 flex flex-col justify-between">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-display font-bold text-base text-white flex items-center gap-2">
                        <YouTubeLogo className="w-5 h-3.5 shrink-0" />
                        YouTube
                      </span>
                      {connectedAccounts.google && (
                        <span className="flex items-center gap-1 text-[11px] font-medium text-emerald-300">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Connected
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-white/55 leading-relaxed">
                      {connectedAccounts.google
                        ? `Signed in as ${connectedAccounts.google.displayName || 'Google user'}`
                        : 'Sign in with Google to import your playlists.'}
                    </p>
                  </div>

                  {connectedAccounts.google ? (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleManualSync('google')}
                        disabled={syncingProvider === 'google'}
                        className="btn-primary flex-1 h-9 text-xs justify-center gap-1.5 disabled:opacity-50"
                      >
                        {syncingProvider === 'google' ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="w-3.5 h-3.5" />
                        )}
                        Sync playlists
                      </button>
                      <button
                        type="button"
                        onClick={() => void disconnectAccount('google')}
                        className="btn-ghost h-9 w-9 !p-0 flex items-center justify-center hover:!bg-red-500/20"
                        title="Disconnect Google"
                      >
                        <Unlink className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void startOAuthFlow('google')}
                      disabled={connectingProvider === 'google'}
                      className="btn-primary w-full h-9 text-xs justify-center gap-2 disabled:opacity-50"
                    >
                      {connectingProvider === 'google' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <YouTubeLogo className="w-4 h-3" />
                      )}
                      {integrationsStatus.googleOAuth ? 'Sign in with Google' : 'Sign in with Google (not configured)'}
                    </button>
                  )}
                </div>

                <div
                  aria-disabled={spotifyBlocked || undefined}
                  className="surface-card p-4 space-y-3.5 flex flex-col justify-between"
                >
                  <div className={`space-y-1.5 ${spotifyBlocked ? 'opacity-45 grayscale select-none' : ''}`}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-display font-bold text-base text-white flex items-center gap-2">
                        <SpotifyLogo className="w-5 h-5 shrink-0" />
                        Spotify
                      </span>
                      {connectedAccounts.spotify && (
                        <span className="flex items-center gap-1 text-[11px] font-medium text-emerald-300">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Connected
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-white/55 leading-relaxed">
                      {connectedAccounts.spotify
                        ? `Signed in as ${connectedAccounts.spotify.displayName || 'Spotify user'}`
                        : 'Import your Liked Songs and playlists.'}
                    </p>
                  </div>

                  {spotifyBlocked && <SpotifyBlockedNote />}
                  <div className={spotifyBlocked ? 'opacity-45 grayscale pointer-events-none select-none' : ''} aria-hidden={spotifyBlocked || undefined}>
                  {connectedAccounts.spotify ? (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleManualSync('spotify')}
                        disabled={spotifyBlocked || syncingProvider === 'spotify'}
                        className="flex-1 h-9 px-3 rounded-full bg-emerald-400 text-black font-semibold text-xs flex items-center justify-center gap-1.5 hover:bg-emerald-300 transition disabled:opacity-50"
                      >
                        {syncingProvider === 'spotify' ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="w-3.5 h-3.5" />
                        )}
                        Sync playlists
                      </button>
                      <button
                        type="button"
                        onClick={() => void disconnectAccount('spotify')}
                        disabled={spotifyBlocked}
                        className="btn-ghost h-9 w-9 !p-0 flex items-center justify-center hover:!bg-red-500/20"
                        title="Disconnect Spotify"
                      >
                        <Unlink className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void startOAuthFlow('spotify')}
                      disabled={spotifyBlocked || connectingProvider === 'spotify'}
                      className="w-full h-9 px-3.5 rounded-full bg-emerald-400 text-black font-semibold text-xs flex items-center justify-center gap-2 hover:bg-emerald-300 transition disabled:opacity-50"
                    >
                      {connectingProvider === 'spotify' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Music2 className="w-3.5 h-3.5" />
                      )}
                      {integrationsStatus.spotifyOAuth ? 'Sign in with Spotify' : 'Sign in with Spotify (not configured)'}
                    </button>
                  )}
                  </div>
                </div>
              </div>

              <form onSubmit={handleImportUrl} className="surface-card p-4 space-y-2.5">
                <div className="flex items-center gap-2 text-sm font-semibold text-white">
                  <Link2 className="w-4 h-4 text-cyan-300" />
                  <span>Or paste a playlist link</span>
                </div>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="url"
                    value={playlistUrl}
                    onChange={(e) => setPlaylistUrl(e.target.value)}
                    placeholder={spotifyBlocked ? 'YouTube playlist URL (Spotify links unavailable)' : 'YouTube or Spotify playlist URL'}
                    className="flex-1 h-9 px-3.5 rounded-full bg-black/35 border border-white/[0.1] text-xs text-white placeholder:text-white/35 focus:outline-none focus:border-cyan-300/45"
                  />
                  <button
                    type="submit"
                    disabled={importingUrl || !playlistUrl.trim() || urlIsBlockedSpotify}
                    className="btn-ghost h-9 text-xs justify-center gap-1.5 disabled:opacity-40 whitespace-nowrap shrink-0"
                  >
                    {importingUrl ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Import'}
                  </button>
                </div>
                {urlIsBlockedSpotify && <SpotifyBlockedNote />}
                {urlResult && (
                  <p className={`text-xs ${urlResult.ok ? 'text-emerald-300' : 'text-amber-300'}`}>{urlResult.text}</p>
                )}
              </form>
            </div>
          )}

          {step === 2 && (
            <div className="py-4 text-center space-y-5">
              <div className="w-16 h-16 rounded-full bg-signature flex items-center justify-center mx-auto shadow-lg animate-card-enter">
                <Check className="w-8 h-8 text-black stroke-[3]" />
              </div>
              <p className="text-sm text-white/65 max-w-md mx-auto">
                {syncedPlaylistsCount > 0
                  ? `${syncedPlaylistsCount} playlist${syncedPlaylistsCount === 1 ? '' : 's'} imported. Find them on Home.`
                  : 'You can connect accounts anytime in Settings.'}
              </p>
              <div className="grid grid-cols-3 gap-2.5 max-w-md mx-auto pt-1 text-left stagger">
                {[
                  {
                    label: 'YouTube',
                    value: connectedAccounts.google ? connectedAccounts.google.displayName || 'Connected' : 'Not connected',
                  },
                  {
                    label: 'Spotify',
                    value: spotifyBlocked
                      ? 'Unavailable'
                      : connectedAccounts.spotify
                        ? connectedAccounts.spotify.displayName || 'Connected'
                        : 'Not connected',
                  },
                  { label: 'Discord', value: appearance.discordPresenceEnabled ? 'On' : 'Off' },
                ].map((item, idx) => (
                  <div
                    key={item.label}
                    className="liquid-glass-subtle rounded-2xl p-3 animate-card-enter"
                    style={{ ['--i' as string]: idx } as React.CSSProperties}
                  >
                    <p className="text-[11px] text-white/45">{item.label}</p>
                    <p className="text-xs font-semibold text-white mt-0.5 truncate">{item.value}</p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="px-7 py-4 border-t border-white/[0.06] flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => (step === 0 ? setSetupWizardOpen(false) : setStep((s) => (s - 1) as 0 | 1 | 2))}
            className="btn-ghost h-9 text-xs flex items-center gap-1.5"
          >
            {step > 0 && <ChevronLeft className="w-3.5 h-3.5" />}
            {step === 0 ? 'Skip' : 'Back'}
          </button>

          {step < 2 ? (
            <button
              type="button"
              onClick={() => setStep((s) => (s + 1) as 0 | 1 | 2)}
              className="btn-primary h-9 text-xs flex items-center gap-1.5"
            >
              Continue
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                markSetupCompleted();
                showToast('All set');
              }}
              className="btn-primary h-9 text-xs flex items-center gap-1.5"
            >
              Start listening
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
