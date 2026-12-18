import React, { useState } from 'react';
import { AlertCircle, ArrowRight, CheckCircle2, ExternalLink, Lock, Minus, ShieldCheck, Square, X } from 'lucide-react';
import { useSocial } from '../context/SocialContext';
import { DiscordLogo } from './BrandIcons';

export const DiscordAuthGate: React.FC = () => {
  const { signInWithDiscord, signingIn, authError, authNotice } = useSocial();
  const [confirming, setConfirming] = useState(false);
  const isDesktop = Boolean(window.yumaDesktop);
  const isMac = window.yumaDesktop?.platform === 'mac';

  return (
    <div className="relative min-h-screen w-full overflow-x-hidden bg-[#06070a] text-white flex flex-col">
      {/* Subtle atmospheric lighting */}
      <div aria-hidden className="pointer-events-none fixed inset-0 overflow-hidden">
        <div
          className="absolute -top-36 left-1/2 -translate-x-1/2 w-[560px] h-[380px] rounded-full opacity-25 blur-3xl"
          style={{ background: 'radial-gradient(circle, rgba(92,225,230,0.55) 0%, rgba(88,101,242,0.22) 55%, transparent 75%)' }}
        />
        <div
          className="absolute -bottom-32 right-[-80px] w-[420px] h-[340px] rounded-full opacity-20 blur-3xl"
          style={{ background: 'radial-gradient(circle, rgba(88,101,242,0.45) 0%, transparent 70%)' }}
        />
      </div>

      {/* Desktop frameless window drag bar so window remains movable/closable before sign-in */}
      {isDesktop && (
        <header
          className={`win-drag relative z-20 h-11 shrink-0 flex items-center justify-between px-3 select-none ${
            isMac ? 'pl-[84px]' : ''
          }`}
        >
          <div className="flex items-center gap-2 text-xs font-semibold text-white/55">
            <img src={`${import.meta.env.BASE_URL}cyanide-icon.png`} alt="" className="w-4 h-4 rounded object-cover" />
            <span>Cyanide</span>
          </div>
          {!isMac && (
            <div className="win-no-drag flex items-center gap-0.5">
              <button
                type="button"
                onClick={() => window.yumaDesktop?.minimize()}
                className="w-8 h-8 rounded-full flex items-center justify-center text-white/55 hover:text-white hover:bg-white/[0.08] transition"
                aria-label="Minimize"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => window.yumaDesktop?.toggleMaximize()}
                className="w-8 h-8 rounded-full flex items-center justify-center text-white/55 hover:text-white hover:bg-white/[0.08] transition"
                aria-label="Maximize"
              >
                <Square className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={() => window.yumaDesktop?.close()}
                className="w-8 h-8 rounded-full flex items-center justify-center text-white/55 hover:text-white hover:bg-red-500/80 transition"
                aria-label="Close"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </header>
      )}

      <main className="relative z-10 flex-1 flex items-center justify-center px-5 py-8 cy-safe-top cy-safe-bottom">
        <div className="w-full max-w-[440px] surface-card rounded-3xl border border-white/[0.08] p-7 sm:p-8 shadow-2xl space-y-6">
          <div className="flex flex-col items-center text-center space-y-3.5">
            <div className="relative">
              <img
                src={`${import.meta.env.BASE_URL}cyanide-icon.png`}
                alt="Cyanide"
                className="w-16 h-16 rounded-2xl object-cover shadow-xl shadow-cyan-500/20 ring-1 ring-white/15"
              />
            </div>
            <div>
              <h1 className="font-display text-2xl sm:text-3xl font-extrabold tracking-tight text-white">
                {confirming ? 'Before you continue' : 'Sign in to Cyanide'}
              </h1>
              <p className="mt-1.5 text-sm text-white/60 leading-relaxed">
                {confirming
                  ? 'Review what connecting Discord is used for before opening your browser.'
                  : 'Connect your Discord account to access Cyanide and keep your library, playlists, and listening history in sync across devices.'}
              </p>
            </div>
          </div>

          {authNotice && (
            <div
              role="status"
              className="flex items-start gap-2.5 rounded-2xl border border-amber-400/25 bg-amber-500/10 px-4 py-3 text-xs text-amber-100 leading-relaxed"
            >
              <AlertCircle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
              <span>{authNotice}</span>
            </div>
          )}

          {authError && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-2xl border border-red-400/30 bg-red-500/12 px-4 py-3 text-xs text-red-100 leading-relaxed"
            >
              <AlertCircle className="w-4 h-4 text-red-300 shrink-0 mt-0.5" />
              <span>{authError}</span>
            </div>
          )}

          {!confirming ? (
            <>
              <button
                type="button"
                disabled={signingIn}
                onClick={() => setConfirming(true)}
                className="w-full h-12 rounded-2xl bg-[#5865f2] hover:bg-[#4752c4] disabled:opacity-60 disabled:cursor-not-allowed text-white font-semibold text-sm flex items-center justify-center gap-2.5 shadow-lg shadow-[#5865f2]/25 transition active:scale-[0.98]"
              >
                <DiscordLogo className="w-5 h-5" />
                <span>Sign in with Discord</span>
                <ArrowRight className="w-4 h-4 opacity-80" />
              </button>

              <div className="pt-2 border-t border-white/[0.06] space-y-2.5 text-xs text-white/50">
                <div className="flex items-start gap-2.5">
                  <ShieldCheck className="w-4 h-4 text-cyan-300/80 shrink-0 mt-0.5" />
                  <span>
                    Sign-in opens in your device&apos;s default browser so you never enter your Discord password inside an embedded window.
                  </span>
                </div>
                <div className="flex items-start gap-2.5">
                  <Lock className="w-4 h-4 text-white/45 shrink-0 mt-0.5" />
                  <span>
                    Session tokens are encrypted locally on your device. Sharing your Listening Status is optional and can be disabled anytime in Settings.
                  </span>
                </div>
              </div>
            </>
          ) : (
            <div className="space-y-4">
              <div className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-4 space-y-3 text-xs text-white/75 leading-relaxed">
                <p className="font-semibold text-white">What Discord is used for:</p>
                <ul className="space-y-2">
                  <li className="flex items-start gap-2">
                    <CheckCircle2 className="w-3.5 h-3.5 text-cyan-300 shrink-0 mt-0.5" />
                    <span>Your Discord username and avatar to identify your Cyanide profile.</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <CheckCircle2 className="w-3.5 h-3.5 text-cyan-300 shrink-0 mt-0.5" />
                    <span>Syncing your playlists, liked tracks, listening stats, and active devices across PC and Android.</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <CheckCircle2 className="w-3.5 h-3.5 text-cyan-300 shrink-0 mt-0.5" />
                    <span>Optional &ldquo;Listening to...&rdquo; status on your Discord profile (can be toggled off anytime in Settings).</span>
                  </li>
                </ul>
                <div className="pt-2 border-t border-white/[0.06] text-[11px] text-white/55">
                  Cyanide never reads your Discord messages, DMs, friend list messages, or private server content. Sign-in opens in your default browser and returns here once approved.
                </div>
              </div>

              <div className="flex flex-col gap-2">
                <button
                  type="button"
                  disabled={signingIn}
                  onClick={() => void signInWithDiscord()}
                  className="w-full h-12 rounded-2xl bg-[#5865f2] hover:bg-[#4752c4] disabled:opacity-60 disabled:cursor-not-allowed text-white font-semibold text-sm flex items-center justify-center gap-2 shadow-lg shadow-[#5865f2]/25 transition active:scale-[0.98]"
                >
                  {signingIn ? (
                    <>
                      <span className="w-4 h-4 rounded-full border-2 border-white/30 border-t-white animate-spin" />
                      <span>Waiting for browser...</span>
                    </>
                  ) : (
                    <>
                      <span>Continue to Discord</span>
                      <ExternalLink className="w-4 h-4" />
                    </>
                  )}
                </button>
                <button
                  type="button"
                  disabled={signingIn}
                  onClick={() => setConfirming(false)}
                  className="w-full h-10 rounded-xl bg-white/[0.05] hover:bg-white/[0.09] disabled:opacity-50 text-xs font-semibold text-white/75 transition"
                >
                  Back
                </button>
              </div>
            </div>
          )}
        </div>
      </main>
    </div>
  );
};
