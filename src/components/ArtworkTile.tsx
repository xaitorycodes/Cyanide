import React, { useEffect, useState } from 'react';
import { Disc3, Music2, Sparkles } from 'lucide-react';
import type { Track } from '../types/music';

const SIZE_MAP = {
  xs: 'w-10 h-10',
  sm: 'w-12 h-12',
  md: 'w-14 h-14',
  lg: 'w-20 h-20',
  xl: 'w-64 h-64',
} as const;

interface ArtworkTileProps {
  track?: Track;
  size?: keyof typeof SIZE_MAP;
  artworkUrl?: string;
  accentColor?: string;
  secondaryColor?: string;
  styleVariant?: Track['artworkStyle'];
  title?: string;
  className?: string;
  roundedClass?: string;
}

export const ArtworkTile: React.FC<ArtworkTileProps> = ({
  track,
  size,
  artworkUrl,
  accentColor,
  secondaryColor,
  styleVariant,
  title,
  className,
  roundedClass = 'rounded-xl',
}) => {
  const resolvedArtwork = artworkUrl ?? track?.artworkUrl;
  const resolvedAccent = accentColor ?? track?.accentColor ?? '#6c8cff';
  const resolvedSecondary = secondaryColor ?? track?.secondaryColor ?? '#38bdf8';
  const resolvedVariant = styleVariant ?? track?.artworkStyle ?? 'aurora';
  const resolvedSize = className ?? (size ? SIZE_MAP[size] : 'w-12 h-12');
  const resolvedAlt = title ?? track?.title ?? 'Album cover';

  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [resolvedArtwork]);

  const showImage = Boolean(resolvedArtwork && !imgFailed);

  return (
    <div
      className={`relative overflow-hidden shrink-0 select-none ${roundedClass} ${resolvedSize}`}
      style={{
        background: `linear-gradient(135deg, ${resolvedAccent} 0%, ${resolvedSecondary} 100%)`,
      }}
    >
      {showImage ? (
        <img
          src={resolvedArtwork}
          alt={resolvedAlt}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          className="w-full h-full object-cover block"
        />
      ) : (
        <>
          {resolvedVariant === 'aurora' && (
            <>
              <div
                className="absolute -top-1/3 -left-1/4 w-4/5 h-4/5 rounded-full blur-xl opacity-75"
                style={{ background: resolvedSecondary }}
              />
              <div className="absolute inset-0 bg-gradient-to-t from-black/45 via-transparent to-white/15" />
            </>
          )}

          {resolvedVariant === 'vinyl' && (
            <>
              <div className="absolute inset-0 bg-black/35" />
              <div className="absolute inset-[14%] rounded-full border-2 border-white/25 bg-black/50 flex items-center justify-center">
                <div
                  className="w-1/3 h-1/3 rounded-full border border-white/40"
                  style={{ background: resolvedAccent }}
                />
              </div>
            </>
          )}

          {resolvedVariant === 'prism' && (
            <>
              <div className="absolute inset-0 bg-gradient-to-tr from-black/50 via-transparent to-white/25" />
              <div className="absolute top-1/4 left-1/4 w-1/2 h-1/2 rotate-45 border border-white/35 bg-white/10 backdrop-blur-[1px]" />
            </>
          )}

          {resolvedVariant === 'horizon' && (
            <>
              <div className="absolute inset-x-0 bottom-0 h-1/2 bg-black/45" />
              <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-1/2 h-1/2 rounded-full bg-white/25 blur-md" />
            </>
          )}

          {resolvedVariant === 'neon' && (
            <>
              <div className="absolute inset-0 bg-black/30" />
              <div className="absolute inset-[18%] rounded-full border-2 border-white/50 shadow-[0_0_24px_rgba(255,255,255,0.45)]" />
            </>
          )}

          {resolvedVariant === 'mist' && (
            <>
              <div className="absolute inset-0 bg-gradient-to-b from-white/15 via-transparent to-black/55" />
              <div className="absolute bottom-2 right-2 opacity-40 text-white">
                <Sparkles className="w-4 h-4" />
              </div>
            </>
          )}

          {resolvedVariant === 'noir' && (
            <>
              <div className="absolute inset-0 bg-gradient-to-br from-black/65 via-black/25 to-transparent" />
              <div className="absolute inset-[22%] rounded-lg border border-white/20" />
            </>
          )}

          {resolvedVariant === 'ember' && (
            <>
              <div className="absolute inset-0 bg-gradient-to-t from-black/55 via-transparent to-white/20" />
              <div className="absolute -bottom-1/4 -right-1/4 w-3/4 h-3/4 rounded-full bg-amber-300/35 blur-lg" />
            </>
          )}
        </>
      )}

      {!showImage && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          {resolvedVariant === 'vinyl' ? (
            <Disc3 className="w-1/3 h-1/3 text-white/45" />
          ) : (
            <Music2 className="w-1/3 h-1/3 text-white/35" />
          )}
        </div>
      )}
    </div>
  );
};
