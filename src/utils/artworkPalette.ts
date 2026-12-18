/**
 * Global dynamic artwork palette extractor (primary + secondary colors)
 * for Cyanide's dark UI surface theme. Includes LRU cache and CORS-safe fallbacks.
 */

export interface ArtworkPalette {
  primary: string;
  secondary: string;
}

const FALLBACK_PAIRS: ArtworkPalette[] = [
  { primary: '#22d3ee', secondary: '#38bdf8' },
  { primary: '#6c8cff', secondary: '#c084fc' },
  { primary: '#38bdf8', secondary: '#818cf8' },
  { primary: '#f472b6', secondary: '#fb923c' },
  { primary: '#10b981', secondary: '#22d3ee' },
  { primary: '#a855f7', secondary: '#ec4899' },
  { primary: '#0ea5e9', secondary: '#2dd4bf' },
];

const MAX_CACHE = 120;
const paletteCache = new Map<string, ArtworkPalette>();
const inflightMap = new Map<string, Promise<ArtworkPalette>>();

export function fallbackArtworkPalette(seed = ''): ArtworkPalette {
  let h = 0;
  for (let i = 0; i < seed.length; i++) {
    h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return FALLBACK_PAIRS[h % FALLBACK_PAIRS.length];
}

function rgbToHex(r: number, g: number, b: number): string {
  const clampByte = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return `#${[r, g, b].map((v) => clampByte(v).toString(16).padStart(2, '0')).join('')}`;
}

function clampRgbForDarkUi(r: number, g: number, b: number): [number, number, number] {
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  // Ensure glowing accent visibility against #0c0c11 while never blowing out white text
  const scale = lum > 175 ? 175 / lum : lum < 68 ? Math.min(2.6, 82 / Math.max(lum, 1)) : 1;
  return [
    Math.min(245, r * scale),
    Math.min(245, g * scale),
    Math.min(245, b * scale),
  ];
}

function rgbToHue(r: number, g: number, b: number): { h: number; s: number; v: number } {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  const s = max === 0 ? 0 : d / max;
  let h = 0;
  if (d !== 0) {
    if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
    else if (max === gn) h = ((bn - rn) / d + 2) * 60;
    else h = ((rn - gn) / d + 4) * 60;
  }
  return { h, s, v: max };
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hn = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hn / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hn < 60) [r, g, b] = [c, x, 0];
  else if (hn < 120) [r, g, b] = [x, c, 0];
  else if (hn < 180) [r, g, b] = [0, c, x];
  else if (hn < 240) [r, g, b] = [0, x, c];
  else if (hn < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}

function rememberPalette(url: string, palette: ArtworkPalette): ArtworkPalette {
  if (paletteCache.has(url)) paletteCache.delete(url);
  paletteCache.set(url, palette);
  if (paletteCache.size > MAX_CACHE) {
    const oldest = paletteCache.keys().next().value;
    if (oldest) paletteCache.delete(oldest);
  }
  return palette;
}

export function getCachedArtworkPalette(url: string | undefined): ArtworkPalette | null {
  if (!url) return null;
  return paletteCache.get(url) ?? null;
}

export async function extractArtworkPalette(
  url: string | undefined,
  seed = '',
): Promise<ArtworkPalette> {
  const fallback = fallbackArtworkPalette(seed || url || 'cyanide');
  if (!url || typeof document === 'undefined' || typeof Image === 'undefined') {
    return fallback;
  }

  const cached = paletteCache.get(url);
  if (cached) return cached;

  const existing = inflightMap.get(url);
  if (existing) return existing;

  const promise = new Promise<ArtworkPalette>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.referrerPolicy = 'no-referrer';

    img.onload = () => {
      try {
        const size = 32;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(fallback);
          return;
        }
        ctx.drawImage(img, 0, 0, size, size);
        const px = ctx.getImageData(0, 0, size, size).data;

        // 12 hue buckets (30 deg each) weighted by saturation & brightness
        const buckets = Array.from({ length: 12 }, () => ({ r: 0, g: 0, b: 0, w: 0 }));
        let totalR = 0;
        let totalG = 0;
        let totalB = 0;
        let totalW = 0;

        for (let i = 0; i < px.length; i += 4) {
          const r = px[i];
          const g = px[i + 1];
          const b = px[i + 2];
          const a = px[i + 3];
          if (a < 100) continue;

          const { h, s, v } = rgbToHue(r, g, b);
          // De-emphasize near-black and washed-out pixels
          if (v < 0.08) continue;
          const chromaWeight = 0.4 + s * 4.2 + (v > 0.25 && v < 0.92 ? 1.0 : 0.2);

          totalR += r * chromaWeight;
          totalG += g * chromaWeight;
          totalB += b * chromaWeight;
          totalW += chromaWeight;

          if (s >= 0.16) {
            const bin = Math.floor(h / 30) % 12;
            buckets[bin].r += r * chromaWeight;
            buckets[bin].g += g * chromaWeight;
            buckets[bin].b += b * chromaWeight;
            buckets[bin].w += chromaWeight;
          }
        }

        const sortedBuckets = buckets
          .map((bk, idx) => ({ ...bk, idx }))
          .filter((bk) => bk.w > 0)
          .sort((a, b) => b.w - a.w);

        let pr: number;
        let pg: number;
        let pb: number;
        if (sortedBuckets.length > 0) {
          const top = sortedBuckets[0];
          pr = top.r / top.w;
          pg = top.g / top.w;
          pb = top.b / top.w;
        } else if (totalW > 0) {
          pr = totalR / totalW;
          pg = totalG / totalW;
          pb = totalB / totalW;
        } else {
          resolve(fallback);
          return;
        }

        const [cpR, cpG, cpB] = clampRgbForDarkUi(pr, pg, pb);
        const primary = rgbToHex(cpR, cpG, cpB);

        // Pick a secondary cluster at least ~45deg separated if available
        let secondary: string | null = null;
        if (sortedBuckets.length > 1) {
          const primaryBin = sortedBuckets[0].idx;
          const distinct = sortedBuckets.find((bk) => {
            const diff = Math.abs(bk.idx - primaryBin);
            const dist = Math.min(diff, 12 - diff);
            return dist >= 2 && bk.w >= sortedBuckets[0].w * 0.18;
          });
          if (distinct) {
            const [sr, sg, sb] = clampRgbForDarkUi(
              distinct.r / distinct.w,
              distinct.g / distinct.w,
              distinct.b / distinct.w,
            );
            secondary = rgbToHex(sr, sg, sb);
          }
        }

        if (!secondary) {
          const { h, s } = rgbToHue(cpR, cpG, cpB);
          const [sr, sg, sb] = hslToRgb(h + 28, Math.max(0.45, s), 0.58);
          secondary = rgbToHex(sr, sg, sb);
        }

        resolve(rememberPalette(url, { primary, secondary }));
      } catch {
        resolve(fallback);
      }
    };

    img.onerror = () => resolve(fallback);
    img.src = url;
  }).finally(() => {
    inflightMap.delete(url);
  });

  inflightMap.set(url, promise);
  return promise;
}
