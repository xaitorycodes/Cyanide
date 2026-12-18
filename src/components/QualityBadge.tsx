import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Info, ShieldAlert, Sliders, X } from 'lucide-react';
import { formatQualityBadge } from '../audio/audioMetadata';
import { useYuma } from '../context/YumaContext';
import type { Track } from '../types/music';
import { formatBytes } from '../utils/format';

interface QualityBadgeProps {
  track: Track | null;
  compact?: boolean;
}

export const QualityBadge: React.FC<QualityBadgeProps> = ({ track, compact = false }) => {
  const { audioLab, updateAudioLab, audioCapabilities } = useYuma();
  const [open, setOpen] = useState(false);
  const popRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (popRef.current && !popRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [open]);

  if (!track) return null;
  const info = formatQualityBadge(track);
  const isLossless =
    track.isLossless === true ||
    track.downloadedIsLossless === true ||
    info.tone === 'hires' ||
    info.tone === 'lossless';

  const toneClass =
    info.tone === 'hires'
      ? 'bg-amber-400/15 text-amber-300 border-amber-400/35 hover:bg-amber-400/25'
      : info.tone === 'lossless'
        ? 'bg-cyan-400/15 text-cyan-300 border-cyan-400/35 hover:bg-cyan-400/25'
        : info.tone === 'local'
          ? 'bg-emerald-400/15 text-emerald-300 border-emerald-400/30 hover:bg-emerald-400/25'
          : 'bg-white/[0.08] text-white/70 border-white/15 hover:bg-white/[0.14]';

  const rateStr = `${((track.sampleRateHz || 44100) / 1000).toFixed((track.sampleRateHz || 44100) % 1000 === 0 ? 0 : 1)} kHz`;
  const chLabel = track.channels === 1 ? 'Mono' : track.channels ? `${track.channels} ch` : 'Stereo';

  return (
    <div ref={popRef} className="relative inline-flex items-center">
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        className={`inline-flex items-center gap-1 rounded-full border font-mono-tech font-bold tracking-wider transition ${
          compact ? 'px-2 py-0.5 text-[10px]' : 'px-2.5 py-1 text-[11px]'
        } ${toneClass}`}
        title={info.summary}
        aria-label={`Audio quality: ${info.badge}`}
      >
        <span>{info.badge}</span>
        {!compact && <span className="opacity-75 font-normal">· {rateStr}</span>}
      </button>

      {open && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="animate-modal-enter absolute right-0 bottom-10 z-50 w-80 liquid-glass rounded-2xl p-4 space-y-3 shadow-2xl border border-white/[0.12] text-left"
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <span className={`px-2 py-0.5 rounded-full text-[10px] font-mono-tech font-bold border ${toneClass}`}>
                  {info.badge}
                </span>
                <span className="text-xs font-semibold text-white">
                  {isLossless ? 'Lossless PCM Path' : 'Lossy Stream / File'}
                </span>
              </div>
              <p className="text-[11px] text-white/55 mt-1 truncate max-w-[240px]">{track.title}</p>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="w-6 h-6 rounded-full hover:bg-white/10 flex items-center justify-center text-white/50 hover:text-white"
              aria-label="Close quality details"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2 text-[11px] bg-black/25 rounded-xl p-2.5 border border-white/[0.06]">
            <div>
              <span className="text-white/40 block">Codec</span>
              <span className="font-mono-tech text-white">{track.codecLabel || info.badge}</span>
            </div>
            <div>
              <span className="text-white/40 block">Format</span>
              <span className="font-mono-tech text-white">
                {track.bitDepth || 16}-bit / {rateStr} · {chLabel}
              </span>
            </div>
            <div>
              <span className="text-white/40 block">Bitrate</span>
              <span className="font-mono-tech text-white">
                {track.bitrateKbps ? `${track.bitrateKbps} kbps` : 'N/A'}
              </span>
            </div>
            <div>
              <span className="text-white/40 block">File size / Origin</span>
              <span className="font-mono-tech text-white truncate block">
                {track.fileSizeBytes
                  ? formatBytes(track.fileSizeBytes)
                  : track.losslessProvider || (track.source === 'local' ? 'Local File' : 'YouTube Audio')}
              </span>
            </div>
          </div>

          {typeof track.losslessMatchScore === 'number' && track.losslessMatchScore > 0 && (
            <div className="flex items-center gap-1.5 text-[11px] text-emerald-300">
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              <span>
                Verified match via {track.losslessProvider} ({Math.round(track.losslessMatchScore * 100)}% confidence)
              </span>
            </div>
          )}

          {track.fallbackReason && (
            <div className="flex items-start gap-1.5 text-[11px] text-amber-200/85 bg-amber-500/10 rounded-xl p-2 border border-amber-400/20">
              <ShieldAlert className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{track.fallbackReason}</span>
            </div>
          )}

          <div className="pt-2 border-t border-white/[0.08] space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs text-white/85">
                <Sliders className="w-3.5 h-3.5 text-cyan-300" />
                <span>Bypass DSP (Direct Path)</span>
              </div>
              <button
                type="button"
                onClick={() => updateAudioLab({ bypassed: !audioLab.bypassed })}
                className={`px-2.5 py-1 rounded-full text-[11px] font-semibold transition ${
                  audioLab.bypassed ? 'bg-cyan-400 text-black' : 'bg-white/15 text-white/80 hover:bg-white/25'
                }`}
              >
                {audioLab.bypassed ? 'Bypassed' : 'DSP Active'}
              </button>
            </div>
            <p className="text-[10px] text-white/45 leading-relaxed flex items-start gap-1">
              <Info className="w-3 h-3 shrink-0 mt-0.5" />
              <span>
                Engine: {audioCapabilities.engine}.{' '}
                {audioLab.bypassed
                  ? 'EQ, reverb & normalization are bypassed; OS/browser audio mixers may still resample output.'
                  : 'Stage 2 EQ/normalization active; enable Bypass DSP to skip effects processing.'}
              </span>
            </p>
          </div>
        </div>
      )}
    </div>
  );
};
