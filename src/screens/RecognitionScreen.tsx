import React, { useEffect, useRef, useState } from 'react';
import { AudioWaveform, Check, Info, ListPlus, Mic, MicOff, Play, Search, Trash2 } from 'lucide-react';
import { useYuma } from '../context/YumaContext';
import type { Track } from '../types/music';
import { ArtworkTile } from '../components/ArtworkTile';
import { formatRelativeTime } from '../utils/format';
import { catalogSongToTrack, type CatalogItem } from '../hooks/useCatalog';

interface RecognitionRecord {
  id: string;
  track: Track;
  matchedAt: number;
  releaseDate?: string;
}

const HISTORY_KEY = 'yuma_win_recognition_history_v2';

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      resolve(result.includes(',') ? result.split(',')[1] || '' : result);
    };
    reader.onerror = () => reject(new Error('Failed to encode audio clip'));
    reader.readAsDataURL(blob);
  });
}

export const RecognitionScreen: React.FC = () => {
  const {
    integrationsStatus,
    playTrack,
    addToQueueEnd,
    registerLiveTracks,
    setActiveTab,
    showToast,
    activeAccentColor,
    activeSecondaryColor,
  } = useYuma();

  const [listening, setListening] = useState(false);
  const [matching, setMatching] = useState(false);
  const [statusText, setStatusText] = useState('Tap the mic to sample nearby audio.');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [unconfiguredNotice, setUnconfiguredNotice] = useState<boolean>(false);
  const [liveDb, setLiveDb] = useState<number>(-60);
  const [livePeakHz, setLivePeakHz] = useState<number>(0);
  const [matchedTrack, setMatchedTrack] = useState<Track | null>(null);
  const [history, setHistory] = useState<RecognitionRecord[]>(() => {
    try {
      const raw = window.localStorage.getItem(HISTORY_KEY);
      return raw ? (JSON.parse(raw) as RecognitionRecord[]) : [];
    } catch {
      return [];
    }
  });

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const timeoutRef = useRef<number | null>(null);

  useEffect(() => {
    try {
      window.localStorage.setItem(HISTORY_KEY, JSON.stringify(history.slice(0, 20)));
    } catch {
      // ignore storage errors
    }
  }, [history]);

  const stopCapture = () => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (timeoutRef.current !== null) {
      window.clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      try {
        recorderRef.current.stop();
      } catch {
        // ignore
      }
    }
    recorderRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (ctxRef.current) {
      void ctxRef.current.close();
      ctxRef.current = null;
    }
    setListening(false);
  };

  useEffect(() => () => stopCapture(), []);

  const resolveMatchedCatalogTrack = async (match: {
    title: string;
    artist: string;
    album?: string;
    artworkUrl?: string;
  }): Promise<Track> => {
    const query = `${match.title} ${match.artist}`.trim();
    try {
      const res = await fetch(`/api/catalog/search?q=${encodeURIComponent(query)}&type=songs`);
      if (res.ok) {
        const data = (await res.json()) as { items?: CatalogItem[] };
        const first = data.items?.[0];
        if (first && first.id) {
          const track = catalogSongToTrack(first, {
            album: match.album,
            artworkUrl: match.artworkUrl,
          });
          registerLiveTracks([track]);
          return track;
        }
      }
    } catch {
      // fall back to metadata-only track
    }
    return {
      id: `audd-${Date.now()}`,
      title: match.title,
      artist: match.artist,
      album: match.album || 'Single',
      year: new Date().getFullYear(),
      durationSec: 0,
      bpm: 120,
      musicalKey: 'C',
      genre: 'Music',
      moods: ['All'],
      source: 'yt_music',
      codecLabel: 'YT Music',
      sampleRateHz: 48000,
      bitDepth: 16,
      bitrateKbps: 160,
      accentColor: '#22d3ee',
      secondaryColor: '#6c8cff',
      artworkStyle: 'aurora',
      artworkUrl: match.artworkUrl || undefined,
    };
  };

  const submitClip = async (clip: Blob) => {
    setMatching(true);
    setStatusText('Checking acoustic fingerprint…');
    try {
      const audioBase64 = await blobToBase64(clip);
      const res = await fetch('/api/recognize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ audioBase64 }),
      });

      const data = (await res.json().catch(() => ({}))) as {
        configured?: boolean;
        found?: boolean;
        title?: string;
        artist?: string;
        album?: string;
        releaseDate?: string;
        artworkUrl?: string;
        error?: string;
      };

      if (res.status === 501 || data.configured === false) {
        setUnconfiguredNotice(true);
        setStatusText('Acoustic fingerprinting is not configured on this server.');
        return;
      }

      if (!res.ok) {
        setErrorMsg(data.error || 'Could not identify the audio clip.');
        setStatusText('Recognition failed.');
        return;
      }

      if (!data.found || !data.title) {
        setStatusText('No matching song detected. Try holding your device closer to the music.');
        return;
      }

      const resolved = await resolveMatchedCatalogTrack({
        title: data.title,
        artist: data.artist || 'Unknown Artist',
        album: data.album,
        artworkUrl: data.artworkUrl,
      });

      setMatchedTrack(resolved);
      setStatusText(`${resolved.title} · ${resolved.artist}`);
      setHistory((prev) => [
        {
          id: `rec-${Date.now()}`,
          track: resolved,
          matchedAt: Date.now(),
          releaseDate: data.releaseDate,
        },
        ...prev.slice(0, 19),
      ]);
      showToast(`Identified "${resolved.title}"`);
    } catch {
      setErrorMsg('Unable to reach recognition service.');
      setStatusText('Recognition failed.');
    } finally {
      setMatching(false);
    }
  };

  const startListening = async () => {
    if (matching) return;
    setErrorMsg(null);
    setUnconfiguredNotice(false);
    setMatchedTrack(null);

    if (!navigator.mediaDevices?.getUserMedia) {
      setErrorMsg('Microphone input is unavailable in this browser context.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;

      const audioCtx = new AudioContext();
      ctxRef.current = audioCtx;
      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.82;
      source.connect(analyser);

      const chunks: BlobPart[] = [];
      let recorder: MediaRecorder | null = null;
      if (typeof MediaRecorder !== 'undefined') {
        const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
          ? 'audio/webm;codecs=opus'
          : MediaRecorder.isTypeSupported('audio/mp4')
            ? 'audio/mp4'
            : '';
        recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
        recorder.ondataavailable = (ev) => {
          if (ev.data.size > 0) chunks.push(ev.data);
        };
        recorder.start(500);
        recorderRef.current = recorder;
      }

      const freqData = new Uint8Array(analyser.frequencyBinCount);
      setListening(true);
      setStatusText('Listening for 5 seconds…');

      const draw = () => {
        analyser.getByteFrequencyData(freqData);
        let energy = 0;
        let maxVal = 0;
        let maxBin = 1;
        for (let i = 1; i < freqData.length; i++) {
          energy += freqData[i];
          if (freqData[i] > maxVal) {
            maxVal = freqData[i];
            maxBin = i;
          }
        }
        const avg = energy / freqData.length;
        const db = Math.round(20 * Math.log10(Math.max(0.001, avg / 255)));
        const hz = Math.round((maxBin * audioCtx.sampleRate) / analyser.fftSize);
        setLiveDb(db);
        setLivePeakHz(hz);

        const canvas = canvasRef.current;
        if (canvas) {
          const g = canvas.getContext('2d');
          if (g) {
            const w = canvas.width;
            const h = canvas.height;
            g.clearRect(0, 0, w, h);
            const bars = 48;
            const barW = w / bars;
            for (let b = 0; b < bars; b++) {
              const val = freqData[b * 2] / 255;
              const bh = Math.max(4, val * (h * 0.85));
              g.fillStyle = activeAccentColor;
              g.globalAlpha = 0.35 + val * 0.65;
              g.fillRect(b * barW + 2, (h - bh) / 2, Math.max(2, barW - 4), bh);
            }
            g.globalAlpha = 1;
          }
        }

        rafRef.current = window.requestAnimationFrame(draw);
      };

      draw();

      timeoutRef.current = window.setTimeout(() => {
        const activeRecorder = recorderRef.current;
        if (activeRecorder && activeRecorder.state !== 'inactive') {
          activeRecorder.onstop = () => {
            const clip = new Blob(chunks, { type: activeRecorder.mimeType || 'audio/webm' });
            stopCapture();
            if (clip.size > 0) {
              void submitClip(clip);
            } else {
              setStatusText('No microphone audio captured.');
            }
          };
          stopCapture();
        } else {
          stopCapture();
          setErrorMsg('Audio recording is unavailable in this browser.');
        }
      }, 5000);
    } catch {
      stopCapture();
      setErrorMsg('Microphone access was denied. Allow it in settings and try again.');
    }
  };

  const auddReady = Boolean(integrationsStatus.audd);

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
      <header className="animate-fade-up pt-4" style={{ ['--i' as string]: 0 } as React.CSSProperties}>
        <h1 className="font-display text-4xl sm:text-5xl font-extrabold tracking-tight text-white">
          Recognize
        </h1>
        <p className="text-sm text-white/60 mt-2">
          Sample nearby audio with your microphone
          {!auddReady && ' · Acoustic matching requires server AUDD_API_KEY'}
        </p>
      </header>

      {(unconfiguredNotice || !auddReady) && (
        <div className="liquid-glass-subtle rounded-2xl px-4 py-3.5 border border-white/15 flex flex-wrap items-center justify-between gap-3 text-xs sm:text-sm text-white/80 animate-fade-up">
          <div className="flex items-start gap-2.5 min-w-0 flex-1">
            <Info className="w-4 h-4 text-cyan-300 shrink-0 mt-0.5" />
            <p>
              Real acoustic fingerprinting is disabled because no <code className="text-cyan-200">AUDD_API_KEY</code> is
              configured on the server. Cyanide will never guess or fabricate fake song matches.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setActiveTab('search')}
            className="btn-ghost h-8 px-3.5 text-xs flex items-center gap-1.5 shrink-0"
          >
            <Search className="w-3.5 h-3.5" />
            Search by lyrics or title
          </button>
        </div>
      )}

      {errorMsg && (
        <div className="liquid-glass-subtle rounded-2xl px-4 py-3 border border-amber-400/30 text-sm text-amber-200 animate-fade-up">
          {errorMsg}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div
          className="lg:col-span-7 liquid-glass rounded-3xl p-6 sm:p-8 flex flex-col items-center text-center gap-6"
          style={{ ['--i' as string]: 1 } as React.CSSProperties}
        >
          <button
            type="button"
            onClick={listening ? stopCapture : startListening}
            disabled={matching}
            className="relative w-40 h-40 rounded-full flex items-center justify-center transition-transform duration-300 hover:scale-105 active:scale-95 disabled:opacity-60"
            style={{
              background: listening
                ? `radial-gradient(circle, ${activeAccentColor} 0%, ${activeAccentColor}55 68%, rgba(255,255,255,0.08) 100%)`
                : 'linear-gradient(145deg, rgba(255,255,255,0.14), rgba(255,255,255,0.04))',
              border: '1px solid rgba(255,255,255,0.22)',
              boxShadow: listening ? `0 0 60px ${activeAccentColor}66` : 'inset 0 1px 0 rgba(255,255,255,0.2)',
            }}
            aria-label={listening ? 'Stop listening' : 'Start listening'}
          >
            {listening ? (
              <MicOff className="w-11 h-11 text-white" />
            ) : (
              <Mic className="w-11 h-11 text-white" />
            )}
          </button>

          <div className="space-y-1.5 max-w-md">
            <h2 className="font-display text-2xl font-bold tracking-tight text-white">
              {listening ? 'Listening…' : matching ? 'Analyzing…' : 'What’s playing?'}
            </h2>
            <p className="text-sm text-white/60">{statusText}</p>
          </div>

          <div className="w-full max-w-md rounded-2xl bg-black/30 border border-white/[0.08] p-3 space-y-2">
            <canvas ref={canvasRef} width={420} height={68} className="w-full h-16 block" />
            <div className="flex items-center justify-between text-[11px] font-mono-tech text-white/45 px-1">
              <span>Level {listening ? `${liveDb} dB` : 'idle'}</span>
              <span>Peak {listening ? `${livePeakHz} Hz` : '-- Hz'}</span>
            </div>
          </div>

          {matchedTrack && (
            <div className="w-full max-w-md liquid-glass-subtle rounded-2xl p-4 flex items-center gap-4 text-left animate-card-enter">
              <ArtworkTile track={matchedTrack} size="md" />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 text-xs text-sky-300 font-medium">
                  <Check className="w-3.5 h-3.5" />
                  <span>Found it</span>
                </div>
                <p className="font-display font-semibold text-base text-white truncate mt-0.5">
                  {matchedTrack.title}
                </p>
                <p className="text-xs text-white/55 truncate">{matchedTrack.artist}</p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => playTrack(matchedTrack)}
                  className="btn-primary w-9 h-9 !p-0 rounded-full flex items-center justify-center"
                  title="Play"
                >
                  <Play className="w-4 h-4 fill-current ml-0.5" />
                </button>
                <button
                  type="button"
                  onClick={() => addToQueueEnd(matchedTrack)}
                  className="btn-ghost w-9 h-9 !p-0 rounded-full flex items-center justify-center"
                  title="Add to queue"
                >
                  <ListPlus className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}
        </div>

        <div
          className="lg:col-span-5 liquid-glass rounded-3xl p-5 flex flex-col"
          style={{ ['--i' as string]: 2 } as React.CSSProperties}
        >
          <div className="flex items-center justify-between pb-3 border-b border-white/[0.08]">
            <div className="flex items-center gap-2">
              <AudioWaveform className="w-4 h-4 text-white/60" />
              <h3 className="font-display font-bold text-base text-white">History</h3>
            </div>
            {history.length > 0 && (
              <button
                type="button"
                onClick={() => setHistory([])}
                className="chip flex items-center gap-1"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Clear
              </button>
            )}
          </div>

          {history.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center py-14 text-center text-sm text-white/45">
              Nothing recognized yet.
            </div>
          ) : (
            <div className="divide-y divide-white/[0.06] mt-2 overflow-y-auto max-h-[420px]">
              {history.map((rec) => {
                if (!rec.track?.title) return null;
                return (
                  <div key={rec.id} className="py-3 flex items-center gap-3">
                    <ArtworkTile track={rec.track} size="xs" />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium text-white truncate">{rec.track.title}</p>
                      <p className="text-xs text-white/50 truncate font-mono-tech">
                        {rec.track.artist} · {formatRelativeTime(rec.matchedAt)}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        registerLiveTracks([rec.track]);
                        playTrack(rec.track);
                      }}
                      className="w-8 h-8 rounded-lg hover:bg-white/10 flex items-center justify-center text-white/70 hover:text-white shrink-0"
                      aria-label={`Play ${rec.track.title}`}
                    >
                      <Play className="w-3.5 h-3.5 fill-current" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
