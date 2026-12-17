import React, { useEffect, useState } from 'react';
import { isNativeApp, waitForLocalServer } from '../platform/native';

interface StartupSplashProps {
  onReady?: () => void;
}

type BootPhase = 'engine' | 'services' | 'ready' | 'error';

/**
 * Real startup & initialization sequence for Cyanide.
 * Waits for actual backend readiness (on-device Node.js on Android, local
 * server on desktop/web) and transitions smoothly into the app with no blank flash.
 */
export const StartupSplash: React.FC<StartupSplashProps> = ({ onReady }) => {
  const [phase, setPhase] = useState<BootPhase>('engine');
  const [exiting, setExiting] = useState(false);
  const [done, setDone] = useState(false);
  const [retryTick, setRetryTick] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setPhase('engine');
    setErrorMsg(null);

    const run = async () => {
      const startedAt = performance.now();
      try {
        if (isNativeApp()) {
          await waitForLocalServer();
        }
        if (cancelled) return;
        setPhase('services');

        // Verify backend responds (bounded so offline launches still enter cleanly)
        const ctrl = new AbortController();
        const timeout = window.setTimeout(() => ctrl.abort(), 3500);
        try {
          await fetch('/api/integrations/status', { signal: ctrl.signal });
        } catch {
          // Offline or still warming — allow entering the app cleanly
        } finally {
          window.clearTimeout(timeout);
        }

        // Wait briefly for web fonts if still loading (capped at 450ms)
        if (document.fonts?.ready) {
          await Promise.race([document.fonts.ready, new Promise((r) => window.setTimeout(r, 450))]);
        }

        if (cancelled) return;
        setPhase('ready');

        // Ensure at least a brief visual settle (~420ms) so the logo doesn't flicker
        const elapsed = performance.now() - startedAt;
        const settleMs = Math.max(0, 420 - elapsed);
        window.setTimeout(() => {
          if (cancelled) return;
          setExiting(true);
          onReady?.();
          window.setTimeout(() => {
            if (!cancelled) setDone(true);
          }, 420);
        }, settleMs);
      } catch (err) {
        if (cancelled) return;
        setPhase('error');
        setErrorMsg(err instanceof Error ? err.message : 'Unable to start audio engine');
      }
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [retryTick, onReady]);

  if (done) return null;

  const progress = phase === 'engine' ? 38 : phase === 'services' ? 78 : phase === 'ready' ? 100 : 18;
  const statusText =
    phase === 'engine'
      ? isNativeApp()
        ? 'Starting on-device audio engine'
        : 'Initializing Cyanide'
      : phase === 'services'
        ? 'Syncing library & playback'
        : phase === 'ready'
          ? 'Ready'
          : errorMsg || 'Startup interrupted';

  return (
    <div
      className={`fixed inset-0 z-[100] flex flex-col items-center justify-center bg-[#06070a] text-white select-none transition-all duration-400 ease-out ${
        exiting ? 'opacity-0 scale-[1.03] pointer-events-none' : 'opacity-100 scale-100'
      }`}
      style={{
        paddingTop: 'env(safe-area-inset-top)',
        paddingBottom: 'env(safe-area-inset-bottom)',
      }}
      role="status"
      aria-live="polite"
    >
      {/* Restrained atmospheric glow */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
        <div
          className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-[520px] h-[520px] rounded-full blur-[140px] opacity-25"
          style={{
            background: 'radial-gradient(circle, rgba(56,232,255,0.55) 0%, rgba(99,102,241,0.35) 48%, transparent 72%)',
          }}
        />
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_25%,rgba(6,7,10,0.92)_100%)]" />
      </div>

      {/* Brand centerpiece */}
      <div className="relative z-10 flex flex-col items-center gap-6 px-6">
        <div className="relative flex items-center justify-center">
          <div
            className="cy-splash-ring absolute -inset-3 rounded-[28px] opacity-60"
            aria-hidden="true"
          />
          <div className="relative w-[76px] h-[76px] rounded-[22px] bg-[#0e1018] border border-white/[0.12] shadow-[0_24px_60px_-14px_rgba(0,0,0,0.95),0_0_40px_-10px_rgba(56,232,255,0.35)] overflow-hidden flex items-center justify-center">
            <img
              src={`${import.meta.env.BASE_URL}cyanide-icon.png`}
              alt="Cyanide"
              className="w-full h-full object-cover"
              draggable={false}
            />
          </div>
        </div>

        <div className="text-center space-y-1">
          <h1 className="font-display text-2xl font-extrabold tracking-[-0.03em] text-white">
            Cyanide
          </h1>
          <p className="text-[12px] font-medium tracking-wide text-white/45">
            {statusText}
          </p>
        </div>

        {/* Real progress track */}
        {phase !== 'error' ? (
          <div className="w-44 h-[3px] rounded-full bg-white/[0.08] overflow-hidden">
            <div
              className="h-full rounded-full transition-[width] duration-300 ease-out"
              style={{
                width: `${progress}%`,
                background: 'linear-gradient(90deg, #38e8ff 0%, #6366f1 100%)',
              }}
            />
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setRetryTick((t) => t + 1)}
            className="h-9 px-5 rounded-full bg-white text-black text-xs font-bold hover:scale-105 active:scale-95 transition"
          >
            Retry launch
          </button>
        )}
      </div>
    </div>
  );
};
