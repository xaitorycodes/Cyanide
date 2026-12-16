import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  LogOut,
  Play,
  Radio,
  RefreshCw,
  Send,
  Users,
} from 'lucide-react';
import { useYuma } from '../context/YumaContext';
import { formatDuration, formatRelativeTime } from '../utils/format';
import { ArtworkTile } from '../components/ArtworkTile';

interface TogetherMessage {
  id: string;
  sender: string;
  text: string;
  sentAt: number;
}

interface TogetherRoom {
  code: string;
  name: string;
  host: string;
  participants: string[];
  trackId: string;
  trackTitle: string;
  trackArtist: string;
  isPlaying: boolean;
  positionSec: number;
  updatedAt: number;
  messages: TogetherMessage[];
}

export const TogetherScreen: React.FC = () => {
  const {
    tracks,
    currentTrack,
    isPlaying,
    positionSec,
    playTrack,
    seekTo,
    togglePlayPause,
    showToast,
    activeAccentColor,
    activeSecondaryColor,
  } = useYuma();

  const [displayName, setDisplayName] = useState(() => {
    try {
      return window.localStorage.getItem('yuma_together_name') || 'Listener';
    } catch {
      return 'Listener';
    }
  });
  const [roomName, setRoomName] = useState('Late night');
  const [joinCode, setJoinCode] = useState('');
  const [room, setRoom] = useState<TogetherRoom | null>(null);
  const [isHost, setIsHost] = useState(false);
  const [chatText, setChatText] = useState('');
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    try {
      window.localStorage.setItem('yuma_together_name', displayName);
    } catch {
      // ignore storage errors
    }
  }, [displayName]);

  // Poll room state every 2.2s when joined
  useEffect(() => {
    if (!room?.code) return;
    const code = room.code;
    const id = window.setInterval(async () => {
      try {
        const res = await fetch(`/api/together/rooms/${encodeURIComponent(code)}`);
        if (!res.ok) return;
        const latest = (await res.json()) as TogetherRoom;
        setRoom(latest);
      } catch {
        // transient network pause
      }
    }, 2200);
    return () => window.clearInterval(id);
  }, [room?.code]);

  // Host automatically broadcasts track & play-state changes
  useEffect(() => {
    if (!room || !isHost || !currentTrack) return;
    const controller = new AbortController();
    void fetch(`/api/together/rooms/${encodeURIComponent(room.code)}/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        trackId: currentTrack.id,
        trackTitle: currentTrack.title,
        trackArtist: currentTrack.artist,
        isPlaying,
        positionSec,
      }),
    }).catch(() => {});
    return () => controller.abort();
  }, [room?.code, isHost, currentTrack?.id, isPlaying]);

  const handleCreateRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/together/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: roomName.trim() || 'Listening room',
          host: displayName.trim() || 'Host',
          trackId: currentTrack?.id ?? tracks[0]?.id,
          trackTitle: currentTrack?.title ?? tracks[0]?.title,
          trackArtist: currentTrack?.artist ?? tracks[0]?.artist,
          isPlaying,
          positionSec,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || 'Could not create room');
        return;
      }
      setRoom(data as TogetherRoom);
      setIsHost(true);
      showToast(`Room ${(data as TogetherRoom).code} created`);
    } catch {
      setErrorMsg('Couldn’t reach the server.');
    } finally {
      setBusy(false);
    }
  };

  const handleJoinRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanCode = joinCode.trim().toUpperCase();
    if (!cleanCode) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/together/rooms/${encodeURIComponent(cleanCode)}/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ guest: displayName.trim() || 'Listener' }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || 'Room code not found');
        return;
      }
      const joined = data as TogetherRoom;
      setRoom(joined);
      setIsHost(false);
      showToast(`Joined room ${joined.code}`);
      syncLocalToRoom(joined);
    } catch {
      setErrorMsg('Couldn’t reach the server.');
    } finally {
      setBusy(false);
    }
  };

  const syncLocalToRoom = (targetRoom: TogetherRoom) => {
    const matched = tracks.find((t) => t.id === targetRoom.trackId);
    if (matched) {
      if (currentTrack?.id !== matched.id) {
        playTrack(matched, tracks);
      }
      if (Math.abs(positionSec - targetRoom.positionSec) > 2.5) {
        seekTo(targetRoom.positionSec);
      }
      if (!targetRoom.isPlaying && isPlaying) {
        togglePlayPause();
      }
      showToast(`Synced to "${matched.title}"`);
    } else {
      showToast(`Host is playing "${targetRoom.trackTitle}"`);
    }
  };

  const pushManualSync = async () => {
    if (!room || !currentTrack) return;
    try {
      const res = await fetch(`/api/together/rooms/${encodeURIComponent(room.code)}/sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          trackId: currentTrack.id,
          trackTitle: currentTrack.title,
          trackArtist: currentTrack.artist,
          isPlaying,
          positionSec,
        }),
      });
      if (res.ok) {
        setRoom((await res.json()) as TogetherRoom);
        showToast('Synced with the room');
      }
    } catch {
      showToast('Sync failed');
    }
  };

  const handleSendChat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!room || !chatText.trim()) return;
    const text = chatText.trim();
    setChatText('');
    try {
      const res = await fetch(`/api/together/rooms/${encodeURIComponent(room.code)}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sender: displayName.trim() || 'Listener', text }),
      });
      if (res.ok) {
        setRoom((await res.json()) as TogetherRoom);
      }
    } catch {
      showToast('Could not send message');
    }
  };

  const copyCode = async () => {
    if (!room) return;
    try {
      await navigator.clipboard.writeText(room.code);
      setCopied(true);
      showToast(`Copied ${room.code}`);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      showToast(`Room code: ${room.code}`);
    }
  };

  const roomTrackObj = room ? tracks.find((t) => t.id === room.trackId) ?? currentTrack : null;

  return (
    <div className="relative isolate space-y-7 pb-10 stagger">
      <div
        aria-hidden
        className="pointer-events-none absolute -top-10 -left-8 -right-8 h-72 -z-10 opacity-60"
        style={{
          background: `radial-gradient(120% 90% at 15% 0%, ${activeAccentColor}55 0%, transparent 60%), radial-gradient(90% 80% at 85% 0%, ${activeSecondaryColor}40 0%, transparent 65%)`,
          maskImage: 'linear-gradient(to bottom, black 30%, transparent 100%)',
          WebkitMaskImage: 'linear-gradient(to bottom, black 30%, transparent 100%)',
        }}
      />
      <header
        className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pt-4 animate-fade-up"
        style={{ ['--i' as string]: 0 } as React.CSSProperties}
      >
        <div>
          <h1 className="font-display text-4xl sm:text-5xl font-extrabold tracking-tight text-white">
            Together
          </h1>
          <p className="text-sm text-white/60 mt-2">Listen with friends</p>
        </div>
        <div className="flex items-center gap-2.5">
          <label className="text-xs text-white/50">Your name</label>
          <input
            type="text"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            maxLength={32}
            className="h-9 px-3.5 rounded-full bg-white/[0.06] border border-white/[0.1] text-sm text-white focus:outline-none focus:border-white/30 w-44"
          />
        </div>
      </header>

      {errorMsg && (
        <div className="liquid-glass-subtle rounded-2xl px-4 py-3 border border-red-400/30 text-sm text-red-200 animate-fade-up">
          {errorMsg}
        </div>
      )}

      {!room ? (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <form
            onSubmit={handleCreateRoom}
            className="liquid-glass rounded-3xl p-6 space-y-5 animate-panel-enter"
            style={{ ['--i' as string]: 1 } as React.CSSProperties}
          >
            <div className="flex items-center gap-3">
              <div
                className="w-10 h-10 rounded-xl flex items-center justify-center text-white"
                style={{ backgroundColor: `${activeAccentColor}33` }}
              >
                <Radio className="w-5 h-5" style={{ color: activeAccentColor }} />
              </div>
              <div>
                <h2 className="font-display text-xl font-bold tracking-tight text-white">Start a room</h2>
                <p className="text-xs text-white/55">Others follow what you play.</p>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs text-white/60">Room name</label>
              <input
                type="text"
                value={roomName}
                onChange={(e) => setRoomName(e.target.value)}
                maxLength={60}
                placeholder="Late night"
                className="w-full h-10 px-3.5 rounded-xl bg-white/[0.06] border border-white/[0.1] text-sm text-white placeholder:text-white/35 focus:outline-none focus:border-white/30"
              />
            </div>

            {currentTrack && (
              <div className="surface-card flex items-center gap-3 p-3">
                <ArtworkTile track={currentTrack} size="sm" />
                <div className="min-w-0">
                  <p className="text-xs text-white/45">Starting with</p>
                  <p className="text-sm font-medium text-white truncate">{currentTrack.title}</p>
                  <p className="text-xs text-white/55 truncate">{currentTrack.artist}</p>
                </div>
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="btn-primary w-full h-10 justify-center disabled:opacity-50"
            >
              {busy ? 'Starting…' : 'Start room'}
            </button>
          </form>

          <form
            onSubmit={handleJoinRoom}
            className="liquid-glass rounded-3xl p-6 space-y-5 flex flex-col justify-between animate-panel-enter"
            style={{ ['--i' as string]: 2 } as React.CSSProperties}
          >
            <div className="space-y-5">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-white/[0.08] flex items-center justify-center text-sky-300">
                  <Users className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="font-display text-xl font-bold tracking-tight text-white">Join a room</h2>
                  <p className="text-xs text-white/55">Enter the code a friend shared.</p>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs text-white/60">Room code</label>
                <input
                  type="text"
                  value={joinCode}
                  onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                  maxLength={8}
                  placeholder="e.g. K7M4QX"
                  className="w-full h-11 px-4 rounded-xl bg-white/[0.06] border border-white/[0.1] font-mono-tech tracking-[0.22em] text-base uppercase text-white placeholder:tracking-normal placeholder:font-sans placeholder:text-white/30 focus:outline-none focus:border-white/30"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={busy || joinCode.trim().length < 4}
              className="btn-ghost w-full h-10 justify-center disabled:opacity-40"
            >
              Join
            </button>
          </form>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-7 space-y-5 animate-panel-enter" style={{ ['--i' as string]: 1 } as React.CSSProperties}>
            <div className="liquid-glass rounded-3xl p-6 space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <p className="text-xs text-white/50">
                    {isHost ? 'You’re hosting' : `Hosted by ${room.host}`}
                  </p>
                  <h2 className="font-display text-3xl font-extrabold tracking-tight text-white mt-0.5">{room.name}</h2>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={copyCode}
                    className="btn-ghost h-9 flex items-center gap-2 font-mono-tech text-sm"
                    title="Copy room code"
                  >
                    <span>{room.code}</span>
                    {copied ? <Check className="w-3.5 h-3.5 text-emerald-300" /> : <Copy className="w-3.5 h-3.5 text-white/60" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setRoom(null);
                      setIsHost(false);
                      showToast('Left the room');
                    }}
                    className="btn-ghost h-9 text-xs flex items-center gap-1.5 hover:!bg-red-500/25"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    Leave
                  </button>
                </div>
              </div>

              <div className="surface-card flex items-center gap-4 p-4">
                {roomTrackObj && <ArtworkTile track={roomTrackObj} size="md" />}
                <div className="min-w-0 flex-1">
                  <p className="text-xs text-white/45">
                    {room.isPlaying ? 'Playing' : 'Paused'} · {formatDuration(room.positionSec)}
                  </p>
                  <p className="font-display font-semibold text-lg text-white truncate mt-0.5">
                    {room.trackTitle}
                  </p>
                  <p className="text-sm text-white/60 truncate">{room.trackArtist}</p>
                </div>
                {isHost ? (
                  <button
                    type="button"
                    onClick={pushManualSync}
                    className="btn-primary h-9 text-xs flex items-center gap-1.5 shrink-0 whitespace-nowrap"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Sync
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => syncLocalToRoom(room)}
                    className="btn-primary h-9 text-xs flex items-center gap-1.5 shrink-0 whitespace-nowrap"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    Sync Now
                  </button>
                )}
              </div>

              <div className="space-y-2">
                <p className="text-xs uppercase tracking-wider text-white/45 font-medium">
                  Listeners ({room.participants.length})
                </p>
                <div className="flex flex-wrap gap-2 text-sm text-white/80">
                  {room.participants.map((p) => (
                    <span key={p} className="chip flex items-center gap-1.5">
                      <span className="w-1.5 h-1.5 rounded-full bg-sky-400" />
                      {p}
                      {p === room.host && <span className="text-xs text-white/40">(Host)</span>}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          </div>

          <div
            className="lg:col-span-5 liquid-glass rounded-3xl p-5 flex flex-col h-[420px] animate-panel-enter"
            style={{ ['--i' as string]: 2 } as React.CSSProperties}
          >
            <div className="pb-3 border-b border-white/[0.08] flex items-center justify-between">
              <h3 className="font-display font-bold text-base text-white">Chat</h3>
              <span className="text-xs text-white/40 font-mono-tech">{room.messages.length}</span>
            </div>

            <div className="flex-1 overflow-y-auto py-3 space-y-2.5 pr-1">
              {room.messages.map((m) => (
                <div key={m.id} className="text-sm">
                  {m.sender === 'System' ? (
                    <p className="text-xs text-white/40 italic">{m.text}</p>
                  ) : (
                    <div className="space-y-0.5">
                      <div className="flex items-baseline gap-2">
                        <span className="font-medium text-white/90 text-xs">{m.sender}</span>
                        <span className="text-[10px] text-white/35">{formatRelativeTime(m.sentAt)}</span>
                      </div>
                      <p className="text-white/75 text-sm leading-snug">{m.text}</p>
                    </div>
                  )}
                </div>
              ))}
            </div>

            <form onSubmit={handleSendChat} className="pt-3 border-t border-white/[0.08] flex gap-2">
              <input
                type="text"
                value={chatText}
                onChange={(e) => setChatText(e.target.value)}
                maxLength={240}
                placeholder="Message"
                className="flex-1 h-9 px-3.5 rounded-full bg-white/[0.06] border border-white/[0.1] text-sm text-white placeholder:text-white/35 focus:outline-none focus:border-white/30"
              />
              <button
                type="submit"
                className="btn-primary h-9 w-9 !p-0 flex items-center justify-center shrink-0"
                aria-label="Send message"
              >
                <Send className="w-4 h-4" />
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
