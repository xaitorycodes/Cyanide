/*
 * Cyanide (2026) | GPL-3.0-or-later
 * Shareable high-DPI PNG Lyric Card generator inspired by YumaPlayer (MuwMix, GPL-3.0)
 * LyricsImageCard.kt / LyricsShareDialog.kt.
 */

import React, { useEffect, useMemo, useState } from 'react';
import { Check, Copy, Download, Image as ImageIcon, Sparkles, X } from 'lucide-react';
import type { LyricsLine, Track } from '../types/music';
import { ArtworkTile } from './ArtworkTile';

export type LyricCardStyle = 'vibrant' | 'obsidian' | 'editorial';

interface LyricShareCardModalProps {
  track: Track;
  lines: LyricsLine[];
  initialLineText: string;
  accentColor: string;
  secondaryColor: string;
  onClose: () => void;
  onToast: (msg: string) => void;
}

const STYLE_LABELS: Record<LyricCardStyle, string> = {
  vibrant: 'Vibrant',
  obsidian: 'Obsidian',
  editorial: 'Editorial',
};

function loadCorsImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.referrerPolicy = 'no-referrer';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

function wrapLines(
  ctx: CanvasRenderingContext2D,
  paragraphs: string[],
  maxWidth: number,
): string[] {
  const out: string[] = [];
  for (const para of paragraphs) {
    const words = para.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) continue;
    let current = words[0];
    for (let i = 1; i < words.length; i++) {
      const candidate = `${current} ${words[i]}`;
      if (ctx.measureText(candidate).width <= maxWidth) {
        current = candidate;
      } else {
        out.push(current);
        current = words[i];
      }
    }
    out.push(current);
  }
  return out;
}

async function renderLyricCardToBlob(opts: {
  track: Track;
  selectedLines: string[];
  style: LyricCardStyle;
  accentColor: string;
  secondaryColor: string;
  includeArtwork: boolean;
}): Promise<Blob> {
  const W = 1080;
  const H = 1350;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');

  // 1. Background
  const bg = ctx.createLinearGradient(0, 0, W, H);
  if (opts.style === 'vibrant') {
    bg.addColorStop(0, opts.accentColor);
    bg.addColorStop(0.55, '#131624');
    bg.addColorStop(1, opts.secondaryColor);
  } else if (opts.style === 'obsidian') {
    bg.addColorStop(0, '#090b12');
    bg.addColorStop(0.5, '#111623');
    bg.addColorStop(1, '#07080d');
  } else {
    bg.addColorStop(0, '#141418');
    bg.addColorStop(1, '#0a0a0d');
  }
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Atmospheric accent glow
  const glow = ctx.createRadialGradient(W * 0.25, H * 0.2, 40, W * 0.25, H * 0.2, W * 0.8);
  glow.addColorStop(0, opts.style === 'editorial' ? 'rgba(255,255,255,0.08)' : `${opts.accentColor}55`);
  glow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  // 2. Inner glass card
  const pad = 76;
  const cardX = pad;
  const cardY = pad;
  const cardW = W - pad * 2;
  const cardH = H - pad * 2;

  ctx.save();
  drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 52);
  ctx.fillStyle = opts.style === 'vibrant' ? 'rgba(10, 12, 20, 0.56)' : 'rgba(255, 255, 255, 0.05)';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
  ctx.stroke();
  ctx.restore();

  // 3. Artwork + Header
  const innerPad = 68;
  const artSize = 148;
  const artX = cardX + innerPad;
  const artY = cardY + innerPad;

  const img = opts.includeArtwork && opts.track.artworkUrl ? await loadCorsImage(opts.track.artworkUrl) : null;

  ctx.save();
  drawRoundedRect(ctx, artX, artY, artSize, artSize, 28);
  ctx.clip();
  if (img) {
    ctx.drawImage(img, artX, artY, artSize, artSize);
  } else {
    const artGrad = ctx.createLinearGradient(artX, artY, artX + artSize, artY + artSize);
    artGrad.addColorStop(0, opts.accentColor);
    artGrad.addColorStop(1, opts.secondaryColor);
    ctx.fillStyle = artGrad;
    ctx.fillRect(artX, artY, artSize, artSize);
  }
  ctx.restore();

  const metaX = artX + artSize + 34;
  const metaMaxW = cardX + cardW - innerPad - metaX;

  ctx.fillStyle = '#ffffff';
  ctx.font = '800 38px Inter, "Segoe UI", system-ui, sans-serif';
  ctx.textBaseline = 'top';
  let titleText = opts.track.title;
  while (titleText.length > 3 && ctx.measureText(titleText).width > metaMaxW) {
    titleText = `${titleText.slice(0, -2)}…`;
  }
  ctx.fillText(titleText, metaX, artY + 26);

  ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
  ctx.font = '600 28px Inter, "Segoe UI", system-ui, sans-serif';
  let artistText = opts.track.artist;
  while (artistText.length > 3 && ctx.measureText(artistText).width > metaMaxW) {
    artistText = `${artistText.slice(0, -2)}…`;
  }
  ctx.fillText(artistText, metaX, artY + 80);

  // 4. Quote body
  const bodyMaxW = cardW - innerPad * 2;
  const quoteLinesCount = opts.selectedLines.length;
  const fontSize = quoteLinesCount <= 2 ? 56 : quoteLinesCount === 3 ? 48 : 42;
  const lineHeight = Math.round(fontSize * 1.28);
  ctx.font = `800 ${fontSize}px Inter, "Segoe UI", system-ui, sans-serif`;

  const wrapped = wrapLines(ctx, opts.selectedLines, bodyMaxW);
  const maxVisibleLines = 11;
  const displayLines = wrapped.slice(0, maxVisibleLines);
  const quoteBlockH = displayLines.length * lineHeight;
  const quoteAreaTop = artY + artSize + 72;
  const quoteAreaBottom = cardY + cardH - 130;
  const startY = Math.max(
    quoteAreaTop,
    quoteAreaTop + Math.round((quoteAreaBottom - quoteAreaTop - quoteBlockH) / 2),
  );

  // Opening quote mark accent
  ctx.fillStyle = opts.style === 'editorial' ? 'rgba(255,255,255,0.28)' : opts.accentColor;
  ctx.font = '800 92px Georgia, serif';
  ctx.fillText('“', cardX + innerPad - 6, startY - 76);

  ctx.fillStyle = '#ffffff';
  ctx.font = `800 ${fontSize}px Inter, "Segoe UI", system-ui, sans-serif`;
  displayLines.forEach((line, idx) => {
    ctx.fillText(line, cardX + innerPad, startY + idx * lineHeight);
  });

  // 5. Footer badge
  const footerY = cardY + cardH - innerPad - 12;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
  ctx.font = '700 24px Inter, "Segoe UI", system-ui, sans-serif';
  ctx.fillText('CYANIDE', cardX + innerPad, footerY - 24);

  if (opts.track.album) {
    ctx.fillStyle = 'rgba(255, 255, 255, 0.42)';
    ctx.font = '500 22px Inter, "Segoe UI", system-ui, sans-serif';
    const albumText = opts.track.album;
    const albumWidth = ctx.measureText(albumText).width;
    const rightX = Math.max(cardX + innerPad + 160, cardX + cardW - innerPad - albumWidth);
    ctx.fillText(albumText, rightX, footerY - 22, cardW - innerPad * 2 - 160);
  }

  return new Promise<Blob>((resolve, reject) => {
    try {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Failed to encode PNG'));
      }, 'image/png');
    } catch (err) {
      reject(err);
    }
  });
}

async function createSafeLyricCardBlob(opts: {
  track: Track;
  selectedLines: string[];
  style: LyricCardStyle;
  accentColor: string;
  secondaryColor: string;
}): Promise<Blob> {
  try {
    return await renderLyricCardToBlob({ ...opts, includeArtwork: true });
  } catch {
    // Re-render without external artwork in case the canvas became CORS-tainted
    return renderLyricCardToBlob({ ...opts, includeArtwork: false });
  }
}

export const LyricShareCardModal: React.FC<LyricShareCardModalProps> = ({
  track,
  lines,
  initialLineText,
  accentColor,
  secondaryColor,
  onClose,
  onToast,
}) => {
  const nonEmptyLines = useMemo(
    () => lines.map((l) => l.text.trim()).filter(Boolean),
    [lines],
  );
  const initialIdx = useMemo(() => {
    const found = nonEmptyLines.findIndex((t) => t === initialLineText.trim());
    return found >= 0 ? found : 0;
  }, [nonEmptyLines, initialLineText]);

  const [startIdx, setStartIdx] = useState(initialIdx);
  const [lineCount, setLineCount] = useState(1);
  const [style, setStyle] = useState<LyricCardStyle>('vibrant');
  const [busy, setBusy] = useState(false);
  const [copiedText, setCopiedText] = useState(false);

  useEffect(() => {
    setStartIdx(initialIdx);
    setLineCount(1);
  }, [initialIdx]);

  const selectedLines = useMemo(() => {
    if (nonEmptyLines.length === 0) return [initialLineText];
    return nonEmptyLines.slice(startIdx, startIdx + lineCount);
  }, [nonEmptyLines, startIdx, lineCount, initialLineText]);

  const cardBackground =
    style === 'vibrant'
      ? `linear-gradient(145deg, ${accentColor}dd 0%, #131624ee 55%, ${secondaryColor}bb 100%)`
      : style === 'obsidian'
        ? 'linear-gradient(145deg, #0b0e17 0%, #141a29 100%)'
        : 'linear-gradient(145deg, #16161b 0%, #0a0a0d 100%)';

  const handleSavePng = async () => {
    setBusy(true);
    try {
      const blob = await createSafeLyricCardBlob({
        track,
        selectedLines,
        style,
        accentColor,
        secondaryColor,
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const slug = `${track.artist}-${track.title}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 48);
      a.href = url;
      a.download = `${slug || 'cyanide'}-lyric.png`;
      a.click();
      URL.revokeObjectURL(url);
      onToast('Saved lyric card PNG');
    } catch {
      onToast('Could not export lyric card PNG');
    } finally {
      setBusy(false);
    }
  };

  const handleCopyImage = async () => {
    setBusy(true);
    try {
      const blob = await createSafeLyricCardBlob({
        track,
        selectedLines,
        style,
        accentColor,
        secondaryColor,
      });
      const ClipboardItemCtor = (window as unknown as { ClipboardItem?: typeof ClipboardItem }).ClipboardItem;
      if (navigator.clipboard?.write && ClipboardItemCtor) {
        await navigator.clipboard.write([new ClipboardItemCtor({ 'image/png': blob })]);
        onToast('Copied lyric card image to clipboard');
      } else {
        await navigator.clipboard.writeText(`"${selectedLines.join('\n')}" - ${track.title} (${track.artist})`);
        onToast('Image clipboard unsupported here, copied lyric text instead');
      }
    } catch {
      try {
        await navigator.clipboard.writeText(`"${selectedLines.join('\n')}" - ${track.title} (${track.artist})`);
        onToast('Copied lyric text');
      } catch {
        onToast('Clipboard permission denied');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleCopyText = async () => {
    const payload = `"${selectedLines.join('\n')}" - ${track.title} (${track.artist})`;
    try {
      await navigator.clipboard.writeText(payload);
      setCopiedText(true);
      onToast('Copied lyric quote');
      window.setTimeout(() => setCopiedText(false), 1800);
    } catch {
      onToast(payload);
    }
  };

  const maxExpand = Math.min(4, Math.max(1, nonEmptyLines.length - startIdx));

  return (
    <div
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4 animate-backdrop-enter"
      onClick={onClose}
    >
      <div
        className="animate-modal-enter max-w-lg w-full liquid-glass rounded-3xl p-5 sm:p-6 space-y-4 shadow-2xl border border-white/15 max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <Sparkles className="w-4 h-4 text-cyan-300" />
            <span>Share Lyric Card</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center text-white/75 hover:text-white transition"
            aria-label="Close lyric share modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Live Card Preview */}
        <div
          className="rounded-3xl p-6 space-y-5 shadow-2xl border border-white/20 transition-all duration-300"
          style={{ background: cardBackground }}
        >
          <div className="flex items-center gap-3">
            <ArtworkTile track={track} size="sm" />
            <div className="min-w-0">
              <p className="font-display font-semibold text-sm text-white truncate">{track.title}</p>
              <p className="text-xs text-white/80 truncate">{track.artist}</p>
            </div>
          </div>
          <blockquote className="font-display text-xl sm:text-2xl font-extrabold text-white leading-snug space-y-1.5">
            {selectedLines.map((ln, idx) => (
              <p key={idx}>{idx === 0 ? `“${ln}` : ln}{idx === selectedLines.length - 1 ? '”' : ''}</p>
            ))}
          </blockquote>
          <div className="flex items-center justify-between pt-1 text-[11px] font-mono-tech text-white/70">
            <span>CYANIDE</span>
            {track.album && <span className="truncate max-w-[60%]">{track.album}</span>}
          </div>
        </div>

        {/* Style & Line Range Controls */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1.5">
            {(['vibrant', 'obsidian', 'editorial'] as LyricCardStyle[]).map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setStyle(s)}
                className={`h-8 px-3 rounded-full text-xs font-semibold transition ${
                  style === s
                    ? 'bg-white text-black'
                    : 'bg-white/[0.08] text-white/75 hover:bg-white/[0.15] hover:text-white'
                }`}
              >
                {STYLE_LABELS[s]}
              </button>
            ))}
          </div>

          {maxExpand > 1 && (
            <div className="flex items-center gap-1.5 text-xs text-white/65">
              <span>Lines:</span>
              {[1, 2, 3, 4].map((count) => {
                if (count > maxExpand) return null;
                return (
                  <button
                    key={count}
                    type="button"
                    onClick={() => setLineCount(count)}
                    className={`w-7 h-7 rounded-full font-mono-tech text-xs font-bold transition ${
                      lineCount === count
                        ? 'bg-cyan-300 text-black'
                        : 'bg-white/[0.08] text-white/75 hover:bg-white/[0.15]'
                    }`}
                  >
                    {count}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Actions */}
        <div className="grid grid-cols-3 gap-2 pt-1">
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleSavePng()}
            className="btn-primary h-10 text-xs font-bold flex items-center justify-center gap-1.5 disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            Save PNG
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleCopyImage()}
            className="btn-ghost h-10 text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-50"
          >
            <ImageIcon className="w-3.5 h-3.5" />
            Copy Image
          </button>
          <button
            type="button"
            onClick={() => void handleCopyText()}
            className="btn-ghost h-10 text-xs font-semibold flex items-center justify-center gap-1.5"
          >
            {copiedText ? <Check className="w-3.5 h-3.5 text-emerald-300" /> : <Copy className="w-3.5 h-3.5" />}
            Copy Text
          </button>
        </div>
      </div>
    </div>
  );
};
