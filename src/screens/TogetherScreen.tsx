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
  } = useYuma();

  const [displayName, setDisplayName] = useState(() => {
    try {
      return window.localStorage.getItem('yuma_together_name') || 'Windows Listener';
    } catch {
      return 'Windows Listener';
    }
  });
  const [roomName, setRoomName] = useState('Late Night Lossless Session');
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
          name: roomName.trim() || 'Cyanide Listening Room',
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
      showToast(`Created Music Together room ${(data as TogetherRoom).code}`);
    } catch {
      setErrorMsg('Unable to connect to Music Together server.');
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
      setErrorMsg('Unable to reach Music Together server.');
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
        showToast('Broadcasted playback timestamp to room');
      }
    } catch {
      showToast('Failed to broadcast sync');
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
      showToast(`Copied invite code ${room.code}`);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      showToast(`Room code: ${room.code}`);
    }
  };

  const roomTrackObj = room ? tracks.find((t) => t.id === room.trackId) ?? currentTrack : null;

  return (
    <div className="space-y-7 pb-10">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs uppercase tracking-widest text-white/45 font-medium">
            Synchronized Listening
          </p>
          <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-white mt-1">
            Music Together
          </h1>
        </div>
        <div className="flex items-center gap-2.5">
          <label className="text-xs text-white/50">Display Name</label>
          <input
            type="text"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            maxLength={32}
            className="h-9 px-3 rounded-xl bg-white/[0.06] border border-white/12 text-sm text-white focus:outline-none focus:border-white/30 w-44"
          />
        </div>
      </div>

      {errorMsg && (
        <div className="liquid-glass-subtle rounded-xl px-4 py-3 border-red-400/30 text-sm text-red-200">
          {errorMsg}
        </div>
      )}

      {!room ? (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {/* Create Room */}
          <form onSubmit={handleCreateRoom} className="liquid-glass rounded-2xl p-6 space-y-5">
            <div className="flex items-center gap-3">
              <div
                className="w-10 h-10 rounded-xl flex items-center justify-center text-white"
                style={{ backgroundColor: `${activeAccentColor}33` }}
              >
                <Radio className="w-5 h-5" style={{ color: activeAccentColor }} />
              </div>
              <div>
                <h2 className="font-display text-lg font-semibold text-white">Host a Session</h2>
                <p className="text-xs text-white/55">
                  Broadcast your deck, timestamp, and queue to listeners on the network.
                </p>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs text-white/60">Session Title</label>
              <input
                type="text"
                value={roomName}
                onChange={(e) => setRoomName(e.target.value)}
                maxLength={60}
                placeholder="Late Night Lossless Session"
                className="w-full h-10 px-3.5 rounded-xl bg-white/[0.06] border border-white/12 text-sm text-white placeholder:text-white/35 focus:outline-none focus:border-white/30"
              />
            </div>

            {currentTrack && (
              <div className="flex items-center gap-3 p-3 rounded-xl bg-white/[0.04] border border-white/[0.07]">
                <ArtworkTile track={currentTrack} size="sm" />
                <div className="min-w-0">
                  <p className="text-xs text-white/45">Starting Track</p>
                  <p className="text-sm font-medium text-white truncate">{currentTrack.title}</p>
                  <p className="text-xs text-white/55 truncate">{currentTrack.artist}</p>
                </div>
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="w-full h-10 rounded-xl bg-white text-black font-semibold text-sm hover:bg-white/90 transition disabled:opacity-50"
            >
              {busy ? 'Creating Room...' : 'Start Listening Room'}
            </button>
          </form>

          {/* Join Room */}
          <form onSubmit={handleJoinRoom} className="liquid-glass rounded-2xl p-6 space-y-5 flex flex-col justify-between">
            <div className="space-y-5">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-white/[0.08] flex items-center justify-center text-sky-300">
                  <Users className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="font-display text-lg font-semibold text-white">Join by Code</h2>
                  <p className="text-xs text-white/55">
                    Enter a 6-character invite code from another Cyanide session.
                  </p>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs text-white/60">Invite Code</label>
                <input
                  type="text"
                  value={joinCode}
                  onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                  maxLength={8}
                  placeholder="e.g. K7M4QX"
                  className="w-full h-11 px-4 rounded-xl bg-white/[0.06] border border-white/12 font-mono-tech tracking-[0.22em] text-base uppercase text-white placeholder:tracking-normal placeholder:font-sans placeholder:text-white/30 focus:outline-none focus:border-white/30"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={busy || joinCode.trim().length < 4}
              className="w-full h-10 rounded-xl bg-white/[0.12] hover:bg-white/[0.18] border border-white/15 text-white font-semibold text-sm transition disabled:opacity-40"
            >
              Join Listening Room
            </button>
          </form>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Active Room Deck */}
          <div className="lg:col-span-7 space-y-5">
            <div className="liquid-glass rounded-2xl p-6 space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <p className="text-xs text-white/50">
                    {isHost ? 'Hosting Live Room' : `Hosted by ${room.host}`}
                  </p>
                  <h2 className="font-display text-2xl font-bold text-white mt-0.5">{room.name}</h2>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={copyCode}
                    className="h-9 px-3.5 rounded-xl bg-white/[0.09] hover:bg-white/[0.15] border border-white/15 flex items-center gap-2 font-mono-tech text-sm text-white transition"
                  >
                    <span>{room.code}</span>
                    {copied ? <Check className="w-3.5 h-3.5 text-emerald-300" /> : <Copy className="w-3.5 h-3.5 text-white/60" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setRoom(null);
                      setIsHost(false);
                      showToast('Left listening room');
                    }}
                    className="h-9 px-3 rounded-xl bg-white/[0.06] hover:bg-red-500/25 border border-white/10 text-xs text-white/75 hover:text-white flex items-center gap-1.5 transition"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    Leave
                  </button>
                </div>
              </div>

              {/* Room Track State */}
              <div className="flex items-center gap-4 p-4 rounded-xl bg-white/[0.04] border border-white/[0.08]">
                {roomTrackObj && <ArtworkTile track={roomTrackObj} size="md" />}
                <div className="min-w-0 flex-1">
                  <p className="text-xs text-white/45">
                    Room Deck · {room.isPlaying ? 'Playing' : 'Paused'} · {formatDuration(room.positionSec)}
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
                    className="h-9 px-3.5 rounded-xl bg-white text-black font-semibold text-xs flex items-center gap-1.5 hover:bg-white/90 transition shrink-0 whitespace-nowrap"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Push Sync
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => syncLocalToRoom(room)}
                    className="h-9 px-3.5 rounded-xl bg-white text-black font-semibold text-xs flex items-center gap-1.5 hover:bg-white/90 transition shrink-0 whitespace-nowrap"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    Sync Now
                  </button>
                )}
              </div>

              {/* Participants */}
              <div className="space-y-2">
                <p className="text-xs uppercase tracking-wider text-white/45 font-medium">
                  Listeners ({room.participants.length})
                </p>
                <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-sm text-white/80">
                  {room.participants.map((p) => (
                    <span key={p} className="flex items-center gap-1.5">
                      <span className="w-1.5 h-1.5 rounded-full bg-sky-400" />
                      {p}
                      {p === room.host && <span className="text-xs text-white/40">(Host)</span>}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Room Chat */}
          <div className="lg:col-span-5 liquid-glass rounded-2xl p-5 flex flex-col h-[420px]">
            <div className="pb-3 border-b border-white/[0.08] flex items-center justify-between">
              <h3 className="font-display font-semibold text-sm text-white">Session Chat</h3>
              <span className="text-xs text-white/40 font-mono-tech">{room.messages.length} msgs</span>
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
                placeholder="Send a message to the room..."
                className="flex-1 h-9 px-3 rounded-xl bg-white/[0.06] border border-white/12 text-sm text-white placeholder:text-white/35 focus:outline-none focus:border-white/30"
              />
              <button
                type="submit"
                className="h-9 px-3.5 rounded-xl bg-white text-black hover:bg-white/90 flex items-center justify-center transition shrink-0"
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
