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
  Sliders,
  Sparkles,
  Unlink,
  X,
} from 'lucide-react';
import { useYuma } from '../context/YumaContext';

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
  const [lastStartedProvider, setLastStartedProvider] = useState<'google' | 'spotify' | null>(null);
  const [syncingProvider, setSyncingProvider] = useState<'google' | 'spotify' | null>(null);
  const [oauthError, setOauthError] = useState<string | null>(null);
  const [pastedCallbackUrl, setPastedCallbackUrl] = useState('');
  const [completingCallback, setCompletingCallback] = useState(false);
  const [playlistUrl, setPlaylistUrl] = useState('');
  const [importingUrl, setImportingUrl] = useState(false);
  const [urlResult, setUrlResult] = useState<{ ok: boolean; text: string } | null>(null);

  if (!setupWizardOpen) return null;

  const startOAuthFlow = async (provider: 'google' | 'spotify') => {
    setOauthError(null);
    setConnectingProvider(provider);
    setLastStartedProvider(provider);
    setPastedCallbackUrl('');
    try {
      const res = await fetch(`/api/auth/${provider}/url`, { credentials: 'include' });
      const data = (await res.json()) as { url?: string; error?: string };
      if (!res.ok || !data.url) {
        setOauthError(data.error || `Could not start ${provider} sign-in.`);
        setConnectingProvider(null);
        return;
      }

      const popup = window.open(
        data.url,
        `cyanide_oauth_${provider}`,
        'width=540,height=680,resizable=yes,scrollbars=yes',
      );
      if (!popup) {
        setOauthError('Popup blocked by browser. Please allow popups for this site and try again.');
        setConnectingProvider(null);
        return;
      }

      let finished = false;
      const cleanup = () => {
        window.removeEventListener('message', onMessage);
        window.clearInterval(pollTimer);
      };

      const onMessage = async (event: MessageEvent) => {
        if (event.origin !== window.location.origin) return;
        const msg = event.data as { type?: string; provider?: string; error?: string } | null;
        if (!msg || msg.provider !== provider) return;

        if (msg.type === 'OAUTH_AUTH_SUCCESS') {
          finished = true;
          cleanup();
          setConnectingProvider(null);
          setLastStartedProvider(null);
          await refreshConnectedAccounts();
          setSyncingProvider(provider);
          const syncRes = await syncPlaylistsFromProvider(provider);
          setSyncingProvider(null);
          if (!syncRes.ok && syncRes.error) {
            setOauthError(syncRes.error);
          }
        } else if (msg.type === 'OAUTH_AUTH_ERROR') {
          finished = true;
          cleanup();
          setConnectingProvider(null);
          setOauthError(msg.error || 'Sign-in was cancelled or failed.');
        }
      };

      window.addEventListener('message', onMessage);
      const pollTimer = window.setInterval(() => {
        if (popup.closed && !finished) {
          cleanup();
          setConnectingProvider(null);
          void refreshConnectedAccounts();
        }
      }, 500);
    } catch {
      setOauthError('Unable to reach authentication server.');
      setConnectingProvider(null);
    }
  };

  const handleCompleteFromPopupUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    const provider = lastStartedProvider || 'google';
    const trimmed = pastedCallbackUrl.trim();
    if (!trimmed) return;
    setOauthError(null);
    setCompletingCallback(true);
    try {
      const res = await fetch(`/api/auth/${provider}/complete`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ callbackUrl: trimmed }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setOauthError(data.error || 'Could not complete sign-in from that link.');
        return;
      }
      setPastedCallbackUrl('');
      setConnectingProvider(null);
      setLastStartedProvider(null);
      await refreshConnectedAccounts();
      setSyncingProvider(provider);
      const syncRes = await syncPlaylistsFromProvider(provider);
      setSyncingProvider(null);
      if (!syncRes.ok && syncRes.error) {
        setOauthError(syncRes.error);
      } else {
        showToast(`Connected ${provider === 'google' ? 'Google / YouTube' : 'Spotify'} & synced playlists`);
      }
    } catch {
      setOauthError('Unable to reach authentication server.');
    } finally {
      setCompletingCallback(false);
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

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xl flex items-center justify-center p-4 animate-backdrop-enter"
      onClick={() => setSetupWizardOpen(false)}
    >
      <div
        className="animate-modal-enter relative w-full max-w-2xl liquid-glass rounded-3xl border border-white/15 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-6 py-5 border-b border-white/[0.08] flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <img
              src="/cyanide-icon.png"
              alt="Cyanide"
              className="w-10 h-10 rounded-xl object-cover ring-1 ring-cyan-300/30 shadow-md shrink-0"
            />
            <div className="min-w-0">
              <h2 className="font-display text-lg font-bold text-white truncate">
                Cyanide Setup &amp; Pre-Customization
              </h2>
              <p className="text-xs text-white/55 truncate">
                Personalize your desktop player and import your real YouTube &amp; Spotify playlists
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setSetupWizardOpen(false)}
            className="w-8 h-8 rounded-xl hover:bg-white/10 flex items-center justify-center text-white/60 hover:text-white transition shrink-0"
            aria-label="Close setup wizard"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Step Indicator */}
        <div className="px-6 pt-4 flex items-center gap-2">
          {[
            { idx: 0 as const, label: '1. Appearance & Discord' },
            { idx: 1 as const, label: '2. Google & Spotify Playlists' },
            { idx: 2 as const, label: '3. Ready to Play' },
          ].map((item) => (
            <button
              key={item.idx}
              type="button"
              onClick={() => setStep(item.idx)}
              className={`flex-1 py-2 px-3 rounded-xl text-xs font-medium transition text-center whitespace-nowrap ${
                step === item.idx
                  ? 'bg-white text-black font-semibold'
                  : step > item.idx
                    ? 'bg-cyan-400/15 text-cyan-200 border border-cyan-300/25'
                    : 'bg-white/[0.05] text-white/55 hover:text-white'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
          {step === 0 && (
            <div className="space-y-4">
              <div className="flex items-center gap-2 text-xs text-cyan-200 font-medium">
                <Sliders className="w-4 h-4" />
                <span>Tailor Cyanide before you start listening</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {[
                  {
                    title: 'Dynamic Artwork Glass',
                    desc: 'Adapt Liquid Glass glow to each album cover.',
                    active: appearance.dynamicTheme,
                    toggle: () => updateAppearance({ dynamicTheme: !appearance.dynamicTheme }),
                  },
                  {
                    title: 'Pure Black OLED Canvas',
                    desc: 'Ultra-deep contrast for dark rooms & OLED displays.',
                    active: appearance.pureBlack,
                    toggle: () => updateAppearance({ pureBlack: !appearance.pureBlack }),
                  },
                  {
                    title: 'Discord Background Status',
                    desc: 'Auto-broadcast Listening status when Discord is open.',
                    active: appearance.discordPresenceEnabled,
                    toggle: () => updateAppearance({ discordPresenceEnabled: !appearance.discordPresenceEnabled }),
                  },
                  {
                    title: 'Compact Collapsed Sidebar',
                    desc: 'Hide the left navigation rail for a wider music canvas.',
                    active: sidebarCollapsed,
                    toggle: () => setSidebarCollapsed(!sidebarCollapsed),
                  },
                  {
                    title: 'SponsorBlock Intro Skip',
                    desc: 'Skip non-music video intros so lyrics stay tight.',
                    active: appearance.sponsorBlockEnabled,
                    toggle: () => updateAppearance({ sponsorBlockEnabled: !appearance.sponsorBlockEnabled }),
                  },
                  {
                    title: 'Auto-Scrobble Listening Stats',
                    desc: 'Track top songs and minutes in your Cyanide Recap.',
                    active: appearance.autoScrobbleEnabled,
                    toggle: () => updateAppearance({ autoScrobbleEnabled: !appearance.autoScrobbleEnabled }),
                  },
                ].map((opt) => (
                  <button
                    key={opt.title}
                    type="button"
                    onClick={opt.toggle}
                    className={`p-4 rounded-2xl border text-left transition flex items-start justify-between gap-3 ${
                      opt.active
                        ? 'bg-cyan-400/12 border-cyan-300/35'
                        : 'bg-white/[0.03] border-white/10 hover:bg-white/[0.06]'
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-white">{opt.title}</p>
                      <p className="text-xs text-white/55 mt-1 leading-relaxed">{opt.desc}</p>
                    </div>
                    <div
                      className={`w-5 h-5 rounded-md flex items-center justify-center shrink-0 mt-0.5 border ${
                        opt.active
                          ? 'bg-cyan-400 border-cyan-300 text-black'
                          : 'border-white/25 bg-black/20 text-transparent'
                      }`}
                    >
                      <Check className="w-3.5 h-3.5 stroke-[3]" />
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {step === 1 && (
            <div className="space-y-4">
              <p className="text-xs text-white/65 leading-relaxed">
                Sign in with <span className="text-white font-medium">Google (YouTube)</span> and/or{' '}
                <span className="text-white font-medium">Spotify</span> to grab your own playlists so Home shows your personal music instead of generic recommendations.
              </p>

              {oauthError && (
                <div className="rounded-xl px-4 py-3 bg-amber-500/12 border border-amber-400/30 text-xs text-amber-200 leading-relaxed">
                  {oauthError}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                {/* Google / YouTube Card */}
                <div className="rounded-2xl bg-white/[0.04] border border-white/12 p-4 space-y-3.5 flex flex-col justify-between">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-display font-semibold text-sm text-white">Google / YouTube</span>
                      {connectedAccounts.google && (
                        <span className="flex items-center gap-1 text-[11px] font-medium text-emerald-300">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Connected
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-white/55 leading-relaxed">
                      {connectedAccounts.google
                        ? `Signed in as ${connectedAccounts.google.displayName || 'Google User'}`
                        : 'Grab your saved YouTube & YouTube Music playlists automatically.'}
                    </p>
                  </div>

                  {connectedAccounts.google ? (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleManualSync('google')}
                        disabled={syncingProvider === 'google'}
                        className="flex-1 h-9 px-3 rounded-xl bg-white text-black font-semibold text-xs flex items-center justify-center gap-1.5 hover:bg-white/90 disabled:opacity-50"
                      >
                        {syncingProvider === 'google' ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="w-3.5 h-3.5" />
                        )}
                        Sync Playlists
                      </button>
                      <button
                        type="button"
                        onClick={() => void disconnectAccount('google')}
                        className="h-9 px-2.5 rounded-xl bg-white/[0.08] hover:bg-red-500/20 text-white/70 hover:text-red-200 transition"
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
                      className="w-full h-9 px-3.5 rounded-xl bg-white text-black font-semibold text-xs flex items-center justify-center gap-2 hover:bg-white/90 transition disabled:opacity-50"
                    >
                      {connectingProvider === 'google' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Music2 className="w-3.5 h-3.5" />
                      )}
                      {integrationsStatus.googleOAuth ? 'Sign in with Google' : 'Sign in with Google (Setup Required)'}
                    </button>
                  )}
                </div>

                {/* Spotify Card */}
                <div className="rounded-2xl bg-white/[0.04] border border-white/12 p-4 space-y-3.5 flex flex-col justify-between">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-display font-semibold text-sm text-white">Spotify Account</span>
                      {connectedAccounts.spotify && (
                        <span className="flex items-center gap-1 text-[11px] font-medium text-emerald-300">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Connected
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-white/55 leading-relaxed">
                      {connectedAccounts.spotify
                        ? `Signed in as ${connectedAccounts.spotify.displayName || 'Spotify User'}`
                        : 'Import your Spotify Liked Songs & playlists and forward playback strictly to YouTube Music.'}
                    </p>
                  </div>

                  {connectedAccounts.spotify ? (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleManualSync('spotify')}
                        disabled={syncingProvider === 'spotify'}
                        className="flex-1 h-9 px-3 rounded-xl bg-emerald-400 text-black font-semibold text-xs flex items-center justify-center gap-1.5 hover:bg-emerald-300 disabled:opacity-50"
                      >
                        {syncingProvider === 'spotify' ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="w-3.5 h-3.5" />
                        )}
                        Sync Playlists
                      </button>
                      <button
                        type="button"
                        onClick={() => void disconnectAccount('spotify')}
                        className="h-9 px-2.5 rounded-xl bg-white/[0.08] hover:bg-red-500/20 text-white/70 hover:text-red-200 transition"
                        title="Disconnect Spotify"
                      >
                        <Unlink className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void startOAuthFlow('spotify')}
                      disabled={connectingProvider === 'spotify'}
                      className="w-full h-9 px-3.5 rounded-xl bg-emerald-400 text-black font-semibold text-xs flex items-center justify-center gap-2 hover:bg-emerald-300 transition disabled:opacity-50"
                    >
                      {connectingProvider === 'spotify' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Music2 className="w-3.5 h-3.5" />
                      )}
                      {integrationsStatus.spotifyOAuth ? 'Sign in with Spotify' : 'Sign in with Spotify (Setup Required)'}
                    </button>
                  )}
                </div>
              </div>

              {/* Rescue helper for Chrome multi-account (/u/N/) applet-auth-bridge 403 in AI Studio preview */}
              {lastStartedProvider && !connectedAccounts[lastStartedProvider] && (
                <form
                  onSubmit={handleCompleteFromPopupUrl}
                  className="rounded-2xl bg-cyan-500/10 border border-cyan-300/30 p-4 space-y-2.5"
                >
                  <div className="space-y-0.5">
                    <p className="text-xs font-semibold text-cyan-100">
                      Popup showed a Google 403 (&ldquo;applet-auth-bridge&rdquo;)?
                    </p>
                    <p className="text-[11px] text-white/65 leading-relaxed">
                      That happens in AI Studio preview when Chrome has multiple Google accounts signed in. Copy the full link from the 403 popup&rsquo;s address bar and paste it below to finish signing into{' '}
                      <span className="text-white font-medium">
                        {lastStartedProvider === 'google' ? 'Google / YouTube' : 'Spotify'}
                      </span>
                      :
                    </p>
                  </div>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="url"
                      value={pastedCallbackUrl}
                      onChange={(e) => setPastedCallbackUrl(e.target.value)}
                      placeholder="https://aistudio.google.com/applet-auth-bridge?..."
                      className="flex-1 h-9 px-3 rounded-xl bg-black/45 border border-cyan-300/25 text-xs text-white placeholder:text-white/35 focus:outline-none focus:border-cyan-300/60"
                    />
                    <button
                      type="submit"
                      disabled={completingCallback || !pastedCallbackUrl.trim()}
                      className="h-9 px-4 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-xs font-semibold text-black flex items-center justify-center gap-1.5 transition disabled:opacity-40 whitespace-nowrap shrink-0"
                    >
                      {completingCallback ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Finish Sign-In'}
                    </button>
                  </div>
                </form>
              )}

              {/* Instant Public Playlist Link Importer (Works with zero login!) */}
              <form
                onSubmit={handleImportUrl}
                className="rounded-2xl bg-white/[0.03] border border-white/10 p-4 space-y-2.5"
              >
                <div className="flex items-center gap-2 text-xs font-medium text-white">
                  <Link2 className="w-3.5 h-3.5 text-cyan-300" />
                  <span>Quick Import Any Public YouTube or Spotify Playlist Link</span>
                </div>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="url"
                    value={playlistUrl}
                    onChange={(e) => setPlaylistUrl(e.target.value)}
                    placeholder="https://open.spotify.com/playlist/... or https://youtube.com/playlist?list=..."
                    className="flex-1 h-9 px-3 rounded-xl bg-black/35 border border-white/12 text-xs text-white placeholder:text-white/35 focus:outline-none focus:border-cyan-300/45"
                  />
                  <button
                    type="submit"
                    disabled={importingUrl || !playlistUrl.trim()}
                    className="h-9 px-4 rounded-xl bg-white/[0.14] hover:bg-white/[0.22] text-xs font-semibold text-white flex items-center justify-center gap-1.5 transition disabled:opacity-40 whitespace-nowrap shrink-0"
                  >
                    {importingUrl ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Import Link'}
                  </button>
                </div>
                {urlResult && (
                  <p className={`text-xs ${urlResult.ok ? 'text-emerald-300' : 'text-amber-300'}`}>
                    {urlResult.text}
                  </p>
                )}
              </form>
            </div>
          )}

          {step === 2 && (
            <div className="py-4 text-center space-y-4">
              <div className="w-14 h-14 rounded-2xl bg-cyan-400/15 border border-cyan-300/30 flex items-center justify-center mx-auto">
                <Sparkles className="w-7 h-7 text-cyan-300" />
              </div>
              <div className="space-y-1.5 max-w-md mx-auto">
                <h3 className="font-display text-xl font-bold text-white">Cyanide is tuned to your setup</h3>
                <p className="text-xs text-white/60 leading-relaxed">
                  {syncedPlaylistsCount > 0
                    ? `${syncedPlaylistsCount} personal playlist${syncedPlaylistsCount === 1 ? '' : 's'} synced and ready on your Home screen.`
                    : 'Global Popular Top Charts are loaded first, and you can connect Google or Spotify anytime from Settings or Setup.'}
                </p>
              </div>
              <div className="grid grid-cols-3 gap-2.5 max-w-md mx-auto pt-2 text-left">
                <div className="rounded-xl bg-white/[0.04] border border-white/10 p-3">
                  <p className="text-[11px] text-white/45">Google</p>
                  <p className="text-xs font-semibold text-white mt-0.5 truncate">
                    {connectedAccounts.google ? (connectedAccounts.google.displayName || 'Connected') : 'Not linked'}
                  </p>
                </div>
                <div className="rounded-xl bg-white/[0.04] border border-white/10 p-3">
                  <p className="text-[11px] text-white/45">Spotify</p>
                  <p className="text-xs font-semibold text-white mt-0.5 truncate">
                    {connectedAccounts.spotify ? (connectedAccounts.spotify.displayName || 'Connected') : 'Not linked'}
                  </p>
                </div>
                <div className="rounded-xl bg-white/[0.04] border border-white/10 p-3">
                  <p className="text-[11px] text-white/45">Discord Auto</p>
                  <p className="text-xs font-semibold text-white mt-0.5">
                    {appearance.discordPresenceEnabled ? 'Enabled' : 'Off'}
                  </p>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer Navigation */}
        <div className="px-6 py-4 border-t border-white/[0.08] flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => (step === 0 ? setSetupWizardOpen(false) : setStep((s) => (s - 1) as 0 | 1 | 2))}
            className="h-9 px-3.5 rounded-xl bg-white/[0.07] hover:bg-white/[0.14] text-xs font-medium text-white/80 flex items-center gap-1.5 transition"
          >
            {step > 0 && <ChevronLeft className="w-3.5 h-3.5" />}
            {step === 0 ? 'Close' : 'Back'}
          </button>

          {step < 2 ? (
            <button
              type="button"
              onClick={() => setStep((s) => (s + 1) as 0 | 1 | 2)}
              className="h-9 px-5 rounded-xl bg-white text-black font-semibold text-xs flex items-center gap-1.5 hover:bg-white/90 transition"
            >
              Continue
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                markSetupCompleted();
                showToast('Cyanide setup saved');
              }}
              className="h-9 px-5 rounded-xl bg-cyan-400 text-black font-semibold text-xs flex items-center gap-1.5 hover:bg-cyan-300 transition"
            >
              <Check className="w-3.5 h-3.5 stroke-[2.5]" />
              Finish &amp; Start Listening
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
