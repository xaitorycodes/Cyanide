import React, { useEffect, useState } from 'react';
import { Download, Loader2, Sparkles, X } from 'lucide-react';
import type { AppUpdateState } from '../types/music';

/** Shows a sleek one-click update pill whenever a newer GitHub Release exists on xaitorycode/cyanide. */
export const UpdateBanner: React.FC = () => {
  const [status, setStatus] = useState<AppUpdateState | null>(null);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    const bridge = window.yumaDesktop;
    if (!bridge?.getUpdateState || !bridge?.onUpdateStatus) return;
    void bridge.getUpdateState().then(setStatus).catch(() => {});
    return bridge.onUpdateStatus((next) => {
      setStatus(next);
      if (next.state === 'available' || next.state === 'downloading') setDismissed(false);
    });
  }, []);

  if (dismissed || !status) return null;
  if (status.state !== 'available' && status.state !== 'downloading' && status.state !== 'ready') return null;

  return (
    <div className="animate-toast-enter fixed top-14 right-4 z-50 max-w-sm liquid-glass rounded-2xl px-4 py-3 shadow-2xl border border-cyan-300/30 flex items-center gap-3">
      <div className="w-9 h-9 rounded-xl bg-signature text-black flex items-center justify-center shrink-0">
        {status.state === 'downloading' ? (
          <Loader2 className="w-4 h-4 animate-spin" />
        ) : (
          <Sparkles className="w-4 h-4" />
        )}
      </div>

      <div className="min-w-0 flex-1">
        <p className="text-xs font-bold text-white">
          {status.state === 'downloading'
            ? `Downloading v${status.latestVersion}… ${status.progress ?? 0}%`
            : status.state === 'ready'
              ? 'Launching installer…'
              : `Cyanide v${status.latestVersion} is ready`}
        </p>
        {status.state === 'downloading' ? (
          <div className="w-full h-1.5 rounded-full bg-white/15 overflow-hidden mt-1.5">
            <div
              className="h-full bg-signature transition-all duration-200"
              style={{ width: `${status.progress ?? 0}%` }}
            />
          </div>
        ) : (
          <p className="text-[11px] text-white/60 truncate">
            You&apos;re on v{status.currentVersion}
          </p>
        )}
      </div>

      {status.state === 'available' && (
        <>
          <button
            type="button"
            onClick={() => void window.yumaDesktop?.installUpdate?.()}
            className="h-8 px-3 rounded-full bg-white text-black text-xs font-bold flex items-center gap-1.5 hover:scale-105 active:scale-95 transition shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            Update now
          </button>
          <button
            type="button"
            onClick={() => setDismissed(true)}
            className="w-7 h-7 rounded-full hover:bg-white/10 flex items-center justify-center text-white/50 hover:text-white shrink-0"
            aria-label="Dismiss update"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </>
      )}
    </div>
  );
};
