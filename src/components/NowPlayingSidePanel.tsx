import React, { useEffect, useState } from 'react';
import { Headphones, Heart, User, Users, X } from 'lucide-react';
import { useYuma } from '../context/YumaContext';
import { useCatalogNav } from '../context/CatalogNavContext';
import { useSocial } from '../context/SocialContext';
import { catalogPaths, fetchCatalog, type CatalogArtist, type CatalogItem } from '../hooks/useCatalog';
import { ArtworkTile } from './ArtworkTile';
import { FollowButton } from './CatalogViews';

interface NowPlayingSidePanelProps {
  open: boolean;
  onClose: () => void;
}

export const NowPlayingSidePanel: React.FC<NowPlayingSidePanelProps> = ({ open, onClose }) => {
  const { currentTrack, queue, currentIndex, likedTrackIds, toggleLike, playQueue } = useYuma();
  const { openArtist, openProfile } = useCatalogNav();
  const { friends, listenAlongTarget, startListenAlong, stopListenAlong } = useSocial();

  const [artistInfo, setArtistInfo] = useState<CatalogArtist | null>(null);

  const primaryArtist = currentTrack?.artist?.split(/,|&|feat\.?|ft\.?/i)[0]?.trim() || '';

  useEffect(() => {
    if (!open || !primaryArtist) {
      setArtistInfo(null);
      return;
    }
    const ctrl = new AbortController();
    let cancelled = false;
    void fetchCatalog<{ items: CatalogItem[] }>(catalogPaths.searchType(primaryArtist, 'artists'), ctrl.signal)
      .then((res) => {
        if (cancelled) return null;
        const lower = primaryArtist.toLowerCase();
        const match =
          res.items.find((a) => a.title.toLowerCase() === lower) ||
          res.items.find((a) => a.title.toLowerCase().includes(lower));
        if (!match) return null;
        return fetchCatalog<CatalogArtist>(catalogPaths.artist(match.id), ctrl.signal);
      })
      .then((detail) => {
        if (!cancelled) setArtistInfo(detail ?? null);
      })
      .catch(() => {
        if (!cancelled) setArtistInfo(null);
      });
    return () => {
      cancelled = true;
      ctrl.abort();
    };
  }, [open, primaryArtist]);

  if (!open) return null;

  const isLiked = currentTrack ? likedTrackIds.includes(currentTrack.id) : false;
  const nextUp = queue[currentIndex + 1] ?? null;
  const activeFriends = friends.filter((f) => f.nowPlaying);

  return (
    <aside className="hidden xl:flex w-[320px] shrink-0 flex-col rounded-2xl bg-[#0c0c11]/90 border border-white/[0.08] overflow-hidden">
      <div className="h-12 px-4 flex items-center justify-between border-b border-white/[0.06] shrink-0">
        <span className="text-xs font-bold text-white/85 truncate">
          {currentTrack ? currentTrack.album || 'Now playing' : 'Activity'}
        </span>
        <button
          type="button"
          onClick={onClose}
          className="w-7 h-7 rounded-full hover:bg-white/10 flex items-center justify-center text-white/55 hover:text-white transition"
          aria-label="Close side panel"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-5">
        {currentTrack && (
          <>
            <ArtworkTile track={currentTrack} className="w-full aspect-square shadow-2xl" roundedClass="rounded-2xl" />

            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="font-display text-lg font-extrabold text-white truncate leading-tight">
                  {currentTrack.title}
                </p>
                {artistInfo ? (
                  <button
                    type="button"
                    onClick={() => openArtist(artistInfo.id)}
                    className="text-sm text-white/60 hover:text-white hover:underline truncate block mt-0.5"
                  >
                    {currentTrack.artist}
                  </button>
                ) : (
                  <p className="text-sm text-white/60 truncate mt-0.5">{currentTrack.artist}</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => toggleLike(currentTrack.id)}
                className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 transition active:scale-90 ${
                  isLiked ? 'text-cyan-300' : 'text-white/50 hover:text-white hover:bg-white/10'
                }`}
                aria-label={isLiked ? 'Unlike' : 'Like'}
              >
                <Heart className={`w-4 h-4 ${isLiked ? 'fill-current' : ''}`} />
              </button>
            </div>

            {/* About the artist */}
            {artistInfo && (
              <div className="surface-card rounded-2xl overflow-hidden">
                <div className="relative h-36 bg-white/5">
                  {artistInfo.artworkUrl && (
                    <img
                      src={artistInfo.artworkUrl}
                      alt={artistInfo.name}
                      className="w-full h-full object-cover"
                    />
                  )}
                  <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/25 to-transparent" />
                  <span className="absolute top-3 left-3 text-[11px] font-bold text-white/90 drop-shadow">
                    About the artist
                  </span>
                </div>
                <div className="p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => openArtist(artistInfo.id)}
                      className="font-display text-sm font-bold text-white hover:underline truncate"
                    >
                      {artistInfo.name}
                    </button>
                    <FollowButton
                      artist={{ id: artistInfo.id, name: artistInfo.name, artworkUrl: artistInfo.artworkUrl }}
                      compact
                    />
                  </div>
                  {artistInfo.subtitle && <p className="text-xs text-white/55">{artistInfo.subtitle}</p>}
                  {artistInfo.description && (
                    <p className="text-xs text-white/65 leading-relaxed line-clamp-3">{artistInfo.description}</p>
                  )}
                </div>
              </div>
            )}

            {/* Next in queue */}
            {nextUp && (
              <div className="surface-card rounded-2xl p-3.5 space-y-2.5">
                <p className="text-xs font-bold text-white/80">Next in queue</p>
                <button
                  type="button"
                  onClick={() => playQueue(queue, currentIndex + 1)}
                  className="w-full flex items-center gap-3 p-1.5 -m-1.5 rounded-xl hover:bg-white/[0.06] transition text-left"
                >
                  <ArtworkTile track={nextUp} size="xs" />
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-semibold text-white truncate">{nextUp.title}</p>
                    <p className="text-[11px] text-white/55 truncate">{nextUp.artist}</p>
                  </div>
                </button>
              </div>
            )}
          </>
        )}

        {/* Friend Activity */}
        {activeFriends.length > 0 && (
          <div className="surface-card rounded-2xl p-3.5 space-y-3">
            <div className="flex items-center gap-2 text-xs font-bold text-white/85">
              <Users className="w-3.5 h-3.5 text-cyan-300" />
              <span>Friend activity</span>
            </div>
            <div className="space-y-2.5">
              {activeFriends.slice(0, 6).map((f) => {
                const active = listenAlongTarget?.username === f.username;
                return (
                  <div key={f.id} className="flex items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => openProfile(f.username)}
                      className="w-8 h-8 rounded-full overflow-hidden bg-white/10 shrink-0 flex items-center justify-center"
                    >
                      {f.avatarUrl ? (
                        <img src={f.avatarUrl} alt={f.displayName} className="w-full h-full object-cover" />
                      ) : (
                        <User className="w-4 h-4 text-white/40" />
                      )}
                    </button>
                    <div className="min-w-0 flex-1">
                      <button
                        type="button"
                        onClick={() => openProfile(f.username)}
                        className="text-xs font-semibold text-white hover:underline truncate block"
                      >
                        {f.displayName}
                      </button>
                      <p className="text-[11px] text-white/55 truncate">
                        {f.nowPlaying?.title} · {f.nowPlaying?.artist}
                      </p>
                    </div>
                    {f.allowListenAlong && (
                      <button
                        type="button"
                        onClick={() =>
                          active
                            ? stopListenAlong()
                            : startListenAlong({
                                username: f.username,
                                displayName: f.displayName,
                                avatarUrl: f.avatarUrl,
                              })
                        }
                        className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 transition ${
                          active ? 'bg-rose-500/25 text-rose-200' : 'bg-white/10 hover:bg-white/20 text-white/80'
                        }`}
                        title={active ? 'Leave Listen Along' : `Listen along with ${f.displayName}`}
                      >
                        <Headphones className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
};
