import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Download,
  Headphones,
  Orbit,
  Play,
  Power,
  Radio,
  RotateCcw,
  Save,
  Speaker,
  Trash2,
  Upload,
} from 'lucide-react';
import { audioEngine } from '../audio/AudioEngine';
import { CROSSMIX_STYLES, evaluateCrossmixCurve } from '../audio/crossmixStyles';
import { DEFAULT_EQ_PRESETS, SOUND_PROFILES, STANDARD_EQ_FREQUENCIES } from '../data/catalog';
import { DEFAULT_STAGE_SOURCES, useYuma } from '../context/YumaContext';
import type { StageSource } from '../types/music';

const STAGE_PRESETS: Record<
  'studio' | 'wide_hall' | 'intimate' | 'surround',
  { label: string; sources: StageSource[]; reverbMix: number; spatialWidth: number }
> = {
  studio: {
    label: 'Studio',
    reverbMix: 0.14,
    spatialWidth: 1.2,
    sources: DEFAULT_STAGE_SOURCES,
  },
  wide_hall: {
    label: 'Wide Hall',
    reverbMix: 0.42,
    spatialWidth: 1.75,
    sources: [
      { id: 'vocals', label: 'Vocals', x: 0, y: -0.78, gain: 0.92, color: '#60a5fa' },
      { id: 'bass', label: 'Sub Bass', x: 0, y: -0.42, gain: 0.95, color: '#34d399' },
      { id: 'synths-l', label: 'Left Stage', x: -0.88, y: -0.1, gain: 0.9, color: '#c084fc' },
      { id: 'synths-r', label: 'Right Stage', x: 0.88, y: -0.1, gain: 0.9, color: '#f472b6' },
    ],
  },
  intimate: {
    label: 'Intimate',
    reverbMix: 0.08,
    spatialWidth: 0.85,
    sources: [
      { id: 'vocals', label: 'Vocals', x: 0, y: -0.34, gain: 1, color: '#60a5fa' },
      { id: 'bass', label: 'Sub Bass', x: 0, y: -0.15, gain: 0.85, color: '#34d399' },
      { id: 'synths-l', label: 'Left Stage', x: -0.42, y: -0.25, gain: 0.78, color: '#c084fc' },
      { id: 'synths-r', label: 'Right Stage', x: 0.42, y: -0.25, gain: 0.78, color: '#f472b6' },
    ],
  },
  surround: {
    label: '360° Surround',
    reverbMix: 0.28,
    spatialWidth: 1.65,
    sources: [
      { id: 'vocals', label: 'Vocals', x: 0, y: -0.68, gain: 0.95, color: '#60a5fa' },
      { id: 'bass', label: 'Sub Bass', x: 0, y: 0.55, gain: 0.92, color: '#34d399' },
      { id: 'synths-l', label: 'Left Stage', x: -0.8, y: 0.28, gain: 0.88, color: '#c084fc' },
      { id: 'synths-r', label: 'Right Stage', x: 0.8, y: 0.28, gain: 0.88, color: '#f472b6' },
    ],
  },
};

export const AudioLabScreen: React.FC = () => {
  const {
    audioLab,
    updateAudioLab,
    applyEqPreset,
    saveCustomEqPreset,
    deleteCustomEqPreset,
    applySoundProfile,
    resetAudioLab,
    currentTrack,
    isPlaying,
    isActuallyPlaying,
    activeAccentColor,
    activeSecondaryColor,
    showToast,
  } = useYuma();

  const [labTab, setLabTab] = useState<'eq' | 'stage' | 'fx' | 'crossmix' | 'output'>('eq');
  const [presetName, setPresetName] = useState('');
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [audioOutputs, setAudioOutputs] = useState<MediaDeviceInfo[]>([]);
  const [selectedOutputId, setSelectedOutputId] = useState<string>('default');
  const [tabDspActive, setTabDspActive] = useState<boolean>(() => audioEngine.isLiveStreamCaptured());

  const spectrumCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const eqImportRef = useRef<HTMLInputElement | null>(null);
  const desktopFftRef = useRef<number[] | null>(null);
  const audioLabRef = useRef(audioLab);
  audioLabRef.current = audioLab;

  const isElectronDesktop = Boolean(window.yumaDesktop?.applyDesktopDsp);

  // Subscribe to real live FFT bins from Windows Electron YouTube subframe DSP
  useEffect(() => {
    const unsub = window.yumaDesktop?.onDesktopFft?.((bins) => {
      desktopFftRef.current = bins;
    });
    return () => unsub?.();
  }, []);

  const handleToggleBrowserTabDsp = async () => {
    if (audioEngine.isLiveStreamCaptured()) {
      audioEngine.detachCapturedStream();
      setTabDspActive(false);
      showToast('Disconnected Browser Live DSP');
      return;
    }
    if (!navigator.mediaDevices?.getDisplayMedia) {
      showToast('Live tab audio routing requires Chrome/Edge desktop or the Windows .exe app');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          suppressLocalAudioPlayback: true,
        } as MediaTrackConstraints,
        preferCurrentTab: true,
      } as DisplayMediaStreamOptions);
      const ok = await audioEngine.attachCapturedStream(stream);
      if (ok) {
        setTabDspActive(true);
        audioEngine.applySettings(audioLabRef.current);
        showToast('Live EQ, Reverb, 8D & FFT connected to this tab audio!');
      } else {
        showToast('Make sure to enable "Share tab audio" in the Chrome prompt');
      }
    } catch {
      showToast('Tab DSP cancelled — select this tab and check "Share tab audio"');
    }
  };

  // Live FFT Spectrum + Oscilloscope Waveform Renderer
  useEffect(() => {
    let rafId = 0;
    const freqBins = new Uint8Array(128);
    const waveBins = new Uint8Array(128);
    let phase = 0;
    const smoothed = new Float32Array(48);

    const render = () => {
      const canvas = spectrumCanvasRef.current;
      if (canvas) {
        const g = canvas.getContext('2d');
        if (g) {
          const w = canvas.width;
          const h = canvas.height;
          g.clearRect(0, 0, w, h);

          const hasWebAudio = audioEngine.getFrequencyData(freqBins);
          let webAudioEnergy = 0;
          if (hasWebAudio) {
            for (let i = 0; i < 48; i++) webAudioEnergy += freqBins[i];
          }
          const desktopBins = desktopFftRef.current;
          let desktopEnergy = 0;
          if (desktopBins && desktopBins.length > 0) {
            for (let i = 0; i < Math.min(48, desktopBins.length); i++) desktopEnergy += desktopBins[i];
          }

          const lab = audioLabRef.current;
          const speed = Math.max(0.4, Math.min(2.2, lab.tempo * Math.pow(2, lab.pitchSemitones / 12)));
          phase += (isActuallyPlaying ? 0.065 : 0.015) * speed;

          const barCount = 48;
          const barW = w / barCount;

          const grad = g.createLinearGradient(0, h, 0, 0);
          grad.addColorStop(0, activeAccentColor);
          grad.addColorStop(1, activeSecondaryColor);
          g.fillStyle = grad;

          // Compute EQ curve gain multiplier per bar so EQ adjustments visibly sculpt the spectrum
          const eqBands = lab.bypassed || !lab.eqEnabled ? [0, 0, 0, 0, 0] : lab.bandGainsDb;
          const preampMul = lab.bypassed ? 1 : Math.pow(10, (lab.preampDb + (lab.loudnessEnabled ? lab.loudnessDb : 0)) / 36);

          for (let i = 0; i < barCount; i++) {
            let target = 0.06;
            if (webAudioEnergy > 40) {
              target = Math.max(0.05, freqBins[Math.min(freqBins.length - 1, Math.floor(i * 1.5))] / 255);
            } else if (desktopEnergy > 40 && desktopBins) {
              target = Math.max(0.05, (desktopBins[Math.min(desktopBins.length - 1, i)] ?? 0) / 255);
            } else if (isActuallyPlaying || isPlaying) {
              // Reactive BPM-coupled + EQ-shaped spectrum while YouTube iframe plays in browser
              const bandPos = (i / (barCount - 1)) * 4;
              const lo = Math.floor(bandPos);
              const hi = Math.min(4, lo + 1);
              const frac = bandPos - lo;
              const bandDb = (eqBands[lo] ?? 0) * (1 - frac) + (eqBands[hi] ?? 0) * frac;
              const eqMul = Math.max(0.35, Math.min(1.85, Math.pow(10, bandDb / 22) * preampMul));
              const bassRoll = 1 - (i / barCount) * 0.45;
              const beat = 0.55 + 0.45 * Math.pow(Math.abs(Math.sin(phase * 1.35 + i * 0.14)), 1.6);
              const harmonic = 0.5 + 0.5 * Math.sin(phase * 2.1 - i * 0.37) * Math.cos(phase * 0.9 + i * 0.21);
              target = Math.max(0.08, Math.min(0.96, (0.2 + 0.52 * beat * bassRoll + 0.22 * harmonic) * eqMul));
            } else {
              target = 0.06 + Math.sin(phase + i * 0.25) * 0.025;
            }

            smoothed[i] = smoothed[i] * 0.72 + target * 0.28;
            const bh = smoothed[i] * (h - 14);
            const x = i * barW + 2;
            const y = h - bh;
            g.globalAlpha = isPlaying ? 0.72 : 0.28;
            g.beginPath();
            g.roundRect(x, y, Math.max(3, barW - 4), bh, 3);
            g.fill();
          }

          // Overlay crisp oscilloscope waveform ribbon across the spectrum
          const hasWave = webAudioEnergy > 40 && audioEngine.getTimeDomainData(waveBins);
          g.globalAlpha = isPlaying ? 0.95 : 0.35;
          g.lineWidth = 2;
          g.strokeStyle = '#e0f2fe';
          g.beginPath();
          const pts = 96;
          for (let i = 0; i < pts; i++) {
            const x = (i / (pts - 1)) * w;
            let yNorm = 0;
            if (hasWave) {
              const sample = waveBins[Math.min(waveBins.length - 1, Math.floor((i / pts) * waveBins.length))];
              yNorm = (sample - 128) / 128;
            } else if (isActuallyPlaying || isPlaying) {
              const env = Math.sin((i / (pts - 1)) * Math.PI);
              const eqBass = Math.pow(10, (eqBands[0] ?? 0) / 28);
              const eqTreble = Math.pow(10, (eqBands[4] ?? 0) / 28);
              yNorm =
                env *
                (0.42 * eqBass * Math.sin(phase * 2.6 + i * 0.22) +
                  0.24 * Math.sin(phase * 4.4 - i * 0.41) +
                  0.16 * eqTreble * Math.cos(phase * 6.8 + i * 0.65));
            } else {
              yNorm = 0.04 * Math.sin(phase + i * 0.16);
            }
            const y = h * 0.5 + Math.max(-0.44, Math.min(0.44, yNorm)) * (h * 0.84);
            if (i === 0) g.moveTo(x, y);
            else g.lineTo(x, y);
          }
          g.stroke();
          g.globalAlpha = 1;
        }
      }
      rafId = window.requestAnimationFrame(render);
    };
    rafId = window.requestAnimationFrame(render);
    return () => window.cancelAnimationFrame(rafId);
  }, [isPlaying, isActuallyPlaying, activeAccentColor, activeSecondaryColor, currentTrack?.id]);

  // Enumerate Audio Output Devices for Audio Pass tab
  useEffect(() => {
    if (labTab !== 'output' || !navigator.mediaDevices?.enumerateDevices) return;
    navigator.mediaDevices
      .enumerateDevices()
      .then((devices) => {
        setAudioOutputs(devices.filter((d) => d.kind === 'audiooutput'));
      })
      .catch(() => {});
  }, [labTab]);

  // Interactive 3D Stage Pointer Drag
  const updateStagePosition = (clientX: number, clientY: number, sourceId: string) => {
    const box = stageRef.current?.getBoundingClientRect();
    if (!box) return;
    const nx = Math.max(-0.92, Math.min(0.92, ((clientX - box.left) / box.width) * 2 - 1));
    const ny = Math.max(-0.92, Math.min(0.92, ((clientY - box.top) / box.height) * 2 - 1));
    const next = audioLab.stageSources.map((s) =>
      s.id === sourceId ? { ...s, x: Number(nx.toFixed(2)), y: Number(ny.toFixed(2)) } : s,
    );
    updateAudioLab({ stageSources: next, stageEnabled: true });
  };

  const activeCrossmix = useMemo(
    () => CROSSMIX_STYLES.find((s) => s.id === audioLab.crossmixStyleId) ?? CROSSMIX_STYLES[0],
    [audioLab.crossmixStyleId],
  );

  const crossmixPaths = useMemo(() => {
    const steps = 40;
    const outPts: string[] = [];
    const inPts: string[] = [];
    for (let i = 0; i <= steps; i++) {
      const p = i / steps;
      const x = p * 320;
      const outC = evaluateCrossmixCurve(activeCrossmix.id, 'outgoing', p);
      const inC = evaluateCrossmixCurve(activeCrossmix.id, 'incoming', p);
      outPts.push(`${x.toFixed(1)},${(100 - outC.gain * 84).toFixed(1)}`);
      inPts.push(`${x.toFixed(1)},${(100 - inC.gain * 84).toFixed(1)}`);
    }
    return { out: outPts.join(' '), in: inPts.join(' ') };
  }, [activeCrossmix.id]);

  const handleExportEqJson = () => {
    const payload = JSON.stringify(
      {
        name: 'Cyanide EQ Profile',
        frequenciesHz: STANDARD_EQ_FREQUENCIES,
        gainsDb: audioLab.bandGainsDb,
        preampDb: audioLab.preampDb,
      },
      null,
      2,
    );
    const blob = new Blob([payload], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'cyanide-eq-profile.json';
    a.click();
    URL.revokeObjectURL(url);
    showToast('Exported EQ profile JSON');
  };

  const handleImportEqJson = async (file: File) => {
    try {
      const parsed = JSON.parse(await file.text()) as { gainsDb?: number[]; preampDb?: number };
      if (Array.isArray(parsed.gainsDb) && parsed.gainsDb.length === 5) {
        const clamped = parsed.gainsDb.map((v) => Math.max(-12, Math.min(12, Number(v) || 0))) as [
          number,
          number,
          number,
          number,
          number,
        ];
        updateAudioLab({
          eqEnabled: true,
          bypassed: false,
          activePresetId: 'imported',
          bandGainsDb: clamped,
          preampDb: typeof parsed.preampDb === 'number' ? Math.max(-12, Math.min(12, parsed.preampDb)) : 0,
        });
        showToast('Imported EQ curve from JSON');
      } else {
        showToast('JSON must contain 5 EQ band gains');
      }
    } catch {
      showToast('Invalid EQ JSON file');
    }
  };

  const handleSelectOutput = async (deviceId: string) => {
    setSelectedOutputId(deviceId);
    const ok = await audioEngine.setOutputDevice(deviceId);
    showToast(ok ? 'Routed Web Audio pass to selected output device' : 'Output selected (system default active)');
  };

  const moveProvider = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= audioLab.providerOrder.length) return;
    const copy = [...audioLab.providerOrder];
    const [item] = copy.splice(index, 1);
    copy.splice(target, 0, item);
    updateAudioLab({ providerOrder: copy });
  };

  const allPresets = [...DEFAULT_EQ_PRESETS, ...audioLab.customEqPresets];

  return (
    <div className="space-y-6 pb-10">
      {/* Header + Master Bypass */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs uppercase tracking-widest text-white/45 font-medium">
            Web Audio DSP Engine
          </p>
          <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-white mt-1">
            Audio Lab
          </h1>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => updateAudioLab({ bypassed: !audioLab.bypassed })}
            className={`h-9 px-3.5 rounded-xl border text-xs font-semibold flex items-center gap-2 transition whitespace-nowrap ${
              audioLab.bypassed
                ? 'bg-amber-500/20 border-amber-400/35 text-amber-200'
                : 'bg-white text-black border-white hover:bg-white/90'
            }`}
          >
            <Power className="w-3.5 h-3.5" />
            {audioLab.bypassed ? 'DSP Bypassed' : 'DSP Active'}
          </button>
          <button
            type="button"
            onClick={resetAudioLab}
            className="h-9 px-3 rounded-xl liquid-glass-subtle text-xs text-white/75 hover:text-white flex items-center gap-1.5 transition whitespace-nowrap"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Reset
          </button>
        </div>
      </div>

      {/* Live Spectrum + Waveform + Sound Profiles */}
      <div className="liquid-glass rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="text-xs font-mono-tech text-white/60">
              Live Waveform &amp; FFT Spectrum · {audioLab.bypassed ? 'Clean Pass-Through' : 'EQ + Reverb + Spatial Stage'}
            </span>
            {!isElectronDesktop && (
              <button
                type="button"
                onClick={() => void handleToggleBrowserTabDsp()}
                className={`h-7 px-2.5 rounded-lg border text-[11px] font-semibold flex items-center gap-1.5 transition whitespace-nowrap ${
                  tabDspActive
                    ? 'bg-emerald-400/20 border-emerald-300/40 text-emerald-200'
                    : 'bg-cyan-400/15 hover:bg-cyan-400/25 border-cyan-300/35 text-cyan-100'
                }`}
              >
                <Radio className="w-3 h-3" />
                {tabDspActive ? 'Browser Live EQ Active' : 'Enable Browser Live EQ'}
              </button>
            )}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {SOUND_PROFILES.map((profile) => (
              <button
                key={profile.id}
                type="button"
                onClick={() => applySoundProfile(profile.id)}
                className="px-2.5 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.14] border border-white/10 text-xs text-white/80 hover:text-white transition whitespace-nowrap"
              >
                {profile.name}
              </button>
            ))}
          </div>
        </div>
        <canvas ref={spectrumCanvasRef} width={760} height={108} className="w-full h-28 block rounded-xl bg-black/30" />
      </div>

      {/* Section Tabs */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
        {(
          [
            { id: 'eq', label: '5-Band EQ' },
            { id: 'stage', label: '3D Spatial Stage' },
            { id: 'fx', label: 'Reverb, 8D & Pitch' },
            { id: 'crossmix', label: '12 Crossmix Styles' },
            { id: 'output', label: 'Audio Pass & Quality' },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setLabTab(tab.id)}
            className={`h-9 px-4 rounded-xl text-xs font-medium transition whitespace-nowrap shrink-0 ${
              labTab === tab.id
                ? 'bg-white text-black font-semibold'
                : 'liquid-glass-subtle text-white/70 hover:text-white'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Tab 1: 5-Band Parametric EQ */}
      {labTab === 'eq' && (
        <div className="liquid-glass rounded-2xl p-6 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-lg font-semibold text-white">Parametric Equalizer</h2>
              <p className="text-xs text-white/50">60 Hz low-shelf · 230 Hz / 910 Hz / 3.6 kHz peaking · 14 kHz high-shelf</p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleExportEqJson}
                className="h-8 px-3 rounded-lg bg-white/[0.07] hover:bg-white/[0.14] border border-white/10 text-xs text-white/80 flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                Export JSON
              </button>
              <button
                type="button"
                onClick={() => eqImportRef.current?.click()}
                className="h-8 px-3 rounded-lg bg-white/[0.07] hover:bg-white/[0.14] border border-white/10 text-xs text-white/80 flex items-center gap-1.5"
              >
                <Upload className="w-3.5 h-3.5" />
                Import JSON
              </button>
              <input
                ref={eqImportRef}
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void handleImportEqJson(file);
                  e.target.value = '';
                }}
              />
            </div>
          </div>

          {/* Sliders */}
          <div className="grid grid-cols-2 sm:grid-cols-6 gap-4 items-end">
            {/* Preamp */}
            <div className="p-4 rounded-xl bg-white/[0.04] border border-white/[0.08] flex flex-col items-center gap-3">
              <span className="text-[11px] uppercase tracking-wider text-white/45">Preamp</span>
              <input
                type="range"
                min={-12}
                max={12}
                step={0.5}
                value={audioLab.preampDb}
                onChange={(e) => updateAudioLab({ preampDb: Number(e.target.value), activePresetId: 'custom' })}
                className="yuma-slider w-full"
              />
              <span className="text-xs font-mono-tech text-white">
                {audioLab.preampDb >= 0 ? `+${audioLab.preampDb.toFixed(1)}` : audioLab.preampDb.toFixed(1)} dB
              </span>
            </div>

            {STANDARD_EQ_FREQUENCIES.map((freq, idx) => {
              const gain = audioLab.bandGainsDb[idx] ?? 0;
              return (
                <div
                  key={freq}
                  className="p-4 rounded-xl bg-white/[0.04] border border-white/[0.08] flex flex-col items-center gap-3"
                >
                  <span className="text-xs font-mono-tech text-white/75">
                    {freq >= 1000 ? `${(freq / 1000).toFixed(1)}k` : `${freq}`} Hz
                  </span>
                  <input
                    type="range"
                    min={-12}
                    max={12}
                    step={0.5}
                    value={gain}
                    onChange={(e) => {
                      const next = [...audioLab.bandGainsDb] as [number, number, number, number, number];
                      next[idx] = Number(e.target.value);
                      updateAudioLab({ bandGainsDb: next, activePresetId: 'custom', eqEnabled: true });
                    }}
                    className="yuma-slider w-full"
                  />
                  <span className="text-xs font-mono-tech text-sky-300">
                    {gain >= 0 ? `+${gain.toFixed(1)}` : gain.toFixed(1)} dB
                  </span>
                </div>
              );
            })}
          </div>

          {/* Presets + Save Custom */}
          <div className="space-y-3 pt-2 border-t border-white/[0.08]">
            <div className="flex flex-wrap gap-2">
              {allPresets.map((preset) => (
                <div key={preset.id} className="flex items-center">
                  <button
                    type="button"
                    onClick={() => applyEqPreset(preset)}
                    className={`h-8 px-3 rounded-lg text-xs transition ${
                      audioLab.activePresetId === preset.id
                        ? 'bg-white text-black font-semibold'
                        : 'bg-white/[0.06] hover:bg-white/[0.12] text-white/80'
                    }`}
                  >
                    {preset.name}
                  </button>
                  {preset.isCustom && (
                    <button
                      type="button"
                      onClick={() => deleteCustomEqPreset(preset.id)}
                      className="ml-1 w-6 h-6 rounded-md hover:bg-red-500/20 text-white/40 hover:text-red-300 flex items-center justify-center"
                      aria-label={`Delete ${preset.name}`}
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  )}
                </div>
              ))}
            </div>

            <div className="flex gap-2 max-w-sm">
              <input
                type="text"
                value={presetName}
                onChange={(e) => setPresetName(e.target.value)}
                placeholder="Save current curve as preset..."
                className="flex-1 h-9 px-3 rounded-xl bg-white/[0.06] border border-white/12 text-xs text-white placeholder:text-white/35 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => {
                  if (!presetName.trim()) return;
                  saveCustomEqPreset(presetName);
                  setPresetName('');
                }}
                className="h-9 px-3.5 rounded-xl bg-white/[0.12] hover:bg-white/[0.2] text-xs font-medium text-white flex items-center gap-1.5"
              >
                <Save className="w-3.5 h-3.5" />
                Save
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Tab 2: Interactive 3D Spatial Stage */}
      {labTab === 'stage' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-7 liquid-glass rounded-2xl p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-display text-lg font-semibold text-white">Interactive 3D Soundstage</h2>
                <p className="text-xs text-white/55">
                  Drag acoustic sources around your listening position to shape stereo field balance live.
                </p>
              </div>
              <button
                type="button"
                onClick={() => updateAudioLab({ stageEnabled: !audioLab.stageEnabled })}
                className={`h-8 px-3 rounded-lg text-xs font-semibold transition ${
                  audioLab.stageEnabled ? 'bg-white text-black' : 'bg-white/10 text-white/60'
                }`}
              >
                {audioLab.stageEnabled ? 'Stage Active' : 'Stage Off'}
              </button>
            </div>

            <div
              ref={stageRef}
              onPointerMove={(e) => {
                if (draggingId) updateStagePosition(e.clientX, e.clientY, draggingId);
              }}
              onPointerUp={() => setDraggingId(null)}
              onPointerLeave={() => setDraggingId(null)}
              className="relative w-full aspect-[16/11] rounded-2xl bg-[#070a12]/80 border border-white/12 overflow-hidden select-none touch-none"
            >
              {/* Concentric Acoustic Rings */}
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div className="w-[82%] h-[82%] rounded-full border border-white/[0.06]" />
                <div className="absolute w-[54%] h-[54%] rounded-full border border-white/[0.08]" />
                <div className="absolute w-[26%] h-[26%] rounded-full border border-white/[0.1]" />
                <div className="absolute inset-x-0 h-px bg-white/[0.05]" />
                <div className="absolute inset-y-0 w-px bg-white/[0.05]" />
              </div>

              {/* Center Listener Head */}
              <div className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 flex flex-col items-center">
                <div className="w-11 h-11 rounded-full liquid-glass flex items-center justify-center text-white/90">
                  <Headphones className="w-5 h-5" />
                </div>
                <span className="text-[10px] font-mono-tech text-white/45 mt-1">Listener</span>
              </div>

              {/* Draggable Sound Sources */}
              {audioLab.stageSources.map((src) => {
                const leftPct = ((src.x + 1) / 2) * 100;
                const topPct = ((src.y + 1) / 2) * 100;
                return (
                  <button
                    key={src.id}
                    type="button"
                    onPointerDown={(e) => {
                      e.currentTarget.setPointerCapture(e.pointerId);
                      setDraggingId(src.id);
                    }}
                    style={{
                      left: `${leftPct}%`,
                      top: `${topPct}%`,
                      borderColor: src.color,
                      boxShadow: `0 0 24px ${src.color}55`,
                    }}
                    className="absolute -translate-x-1/2 -translate-y-1/2 px-3 py-1.5 rounded-xl bg-[#101524]/90 border text-xs font-medium text-white cursor-grab active:cursor-grabbing whitespace-nowrap"
                  >
                    {src.label}
                  </button>
                );
              })}

              <span className="pointer-events-none absolute top-2 left-1/2 -translate-x-1/2 text-[10px] font-mono-tech uppercase tracking-widest text-white/30">
                Front Stage
              </span>
              <span className="pointer-events-none absolute bottom-2 left-1/2 -translate-x-1/2 text-[10px] font-mono-tech uppercase tracking-widest text-white/30">
                Rear Ambience
              </span>
            </div>
          </div>

          {/* Stage Presets & Per-Source Gain */}
          <div className="lg:col-span-5 liquid-glass rounded-2xl p-6 space-y-5">
            <div className="space-y-2.5">
              <h3 className="font-display text-base font-semibold text-white">Room Presets</h3>
              <div className="grid grid-cols-2 gap-2">
                {(Object.keys(STAGE_PRESETS) as Array<keyof typeof STAGE_PRESETS>).map((key) => {
                  const preset = STAGE_PRESETS[key];
                  const active = audioLab.stagePreset === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => {
                        updateAudioLab({
                          stagePreset: key,
                          stageEnabled: true,
                          stageSources: preset.sources,
                          reverbEnabled: true,
                          reverbMix: preset.reverbMix,
                          spatialWidth: preset.spatialWidth,
                        });
                        showToast(`Stage preset: ${preset.label}`);
                      }}
                      className={`h-9 rounded-xl text-xs font-medium transition ${
                        active ? 'bg-white text-black font-semibold' : 'bg-white/[0.06] hover:bg-white/[0.12] text-white/80'
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-3 pt-2 border-t border-white/[0.08]">
              <h3 className="font-display text-sm font-semibold text-white">Source Mix Levels</h3>
              {audioLab.stageSources.map((src) => (
                <div key={src.id} className="space-y-1">
                  <div className="flex justify-between text-xs">
                    <span className="text-white/85">{src.label}</span>
                    <span className="font-mono-tech text-white/50">
                      X {src.x.toFixed(2)} · {Math.round(src.gain * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.1}
                    max={1}
                    step={0.05}
                    value={src.gain}
                    onChange={(e) => {
                      const next = audioLab.stageSources.map((item) =>
                        item.id === src.id ? { ...item, gain: Number(e.target.value) } : item,
                      );
                      updateAudioLab({ stageSources: next });
                    }}
                    className="yuma-slider w-full"
                  />
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Tab 3: Reverb, 8D Orbit, Tempo & Pitch */}
      {labTab === 'fx' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          <div className="liquid-glass rounded-2xl p-6 space-y-5">
            <h2 className="font-display text-lg font-semibold text-white">Spatial &amp; Reverb FX</h2>

            <div className="space-y-2">
              <div className="flex items-center justify-between text-sm">
                <span className="text-white/85">Convolution Reverb</span>
                <button
                  type="button"
                  onClick={() => updateAudioLab({ reverbEnabled: !audioLab.reverbEnabled })}
                  className={`px-2.5 py-1 rounded-lg text-xs font-medium ${
                    audioLab.reverbEnabled ? 'bg-white text-black' : 'bg-white/10 text-white/55'
                  }`}
                >
                  {audioLab.reverbEnabled ? 'On' : 'Off'}
                </button>
              </div>
              <input
                type="range"
                min={0}
                max={0.75}
                step={0.02}
                value={audioLab.reverbMix}
                onChange={(e) => updateAudioLab({ reverbMix: Number(e.target.value), reverbEnabled: true })}
                className="yuma-slider w-full"
              />
              <p className="text-xs font-mono-tech text-white/45">Wet Mix {Math.round(audioLab.reverbMix * 100)}%</p>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between text-sm">
                <span className="text-white/85 flex items-center gap-2">
                  <Orbit className="w-4 h-4 text-sky-300" />
                  8D Auto-Orbit Panner
                </span>
                <button
                  type="button"
                  onClick={() => updateAudioLab({ eightDEnabled: !audioLab.eightDEnabled })}
                  className={`px-2.5 py-1 rounded-lg text-xs font-medium ${
                    audioLab.eightDEnabled ? 'bg-white text-black' : 'bg-white/10 text-white/55'
                  }`}
                >
                  {audioLab.eightDEnabled ? 'Orbiting' : 'Off'}
                </button>
              </div>
              <input
                type="range"
                min={0.05}
                max={0.6}
                step={0.02}
                value={audioLab.eightDSpeedHz}
                onChange={(e) => updateAudioLab({ eightDSpeedHz: Number(e.target.value) })}
                className="yuma-slider w-full"
              />
              <p className="text-xs font-mono-tech text-white/45">Rotation Speed {audioLab.eightDSpeedHz.toFixed(2)} Hz</p>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between text-sm">
                <span className="text-white/85">Dynamic Loudness Enhancer</span>
                <button
                  type="button"
                  onClick={() => updateAudioLab({ loudnessEnabled: !audioLab.loudnessEnabled })}
                  className={`px-2.5 py-1 rounded-lg text-xs font-medium ${
                    audioLab.loudnessEnabled ? 'bg-white text-black' : 'bg-white/10 text-white/55'
                  }`}
                >
                  {audioLab.loudnessEnabled ? 'On' : 'Off'}
                </button>
              </div>
              <input
                type="range"
                min={0}
                max={6}
                step={0.2}
                value={audioLab.loudnessDb}
                onChange={(e) => updateAudioLab({ loudnessDb: Number(e.target.value), loudnessEnabled: true })}
                className="yuma-slider w-full"
              />
              <p className="text-xs font-mono-tech text-white/45">Boost +{audioLab.loudnessDb.toFixed(1)} dB</p>
            </div>
          </div>

          <div className="liquid-glass rounded-2xl p-6 space-y-5">
            <h2 className="font-display text-lg font-semibold text-white">Tempo &amp; Pitch Engine</h2>

            <div className="space-y-2">
              <div className="flex justify-between text-sm">
                <span className="text-white/85">Playback Tempo</span>
                <span className="font-mono-tech text-sky-300">{audioLab.tempo.toFixed(2)}x</span>
              </div>
              <input
                type="range"
                min={0.5}
                max={1.75}
                step={0.05}
                value={audioLab.tempo}
                onChange={(e) => updateAudioLab({ tempo: Number(e.target.value) })}
                className="yuma-slider w-full"
              />
            </div>

            <div className="space-y-2">
              <div className="flex justify-between text-sm">
                <span className="text-white/85">Pitch Shift</span>
                <span className="font-mono-tech text-sky-300">
                  {audioLab.pitchSemitones >= 0 ? `+${audioLab.pitchSemitones}` : audioLab.pitchSemitones} semitones
                </span>
              </div>
              <input
                type="range"
                min={-6}
                max={6}
                step={1}
                value={audioLab.pitchSemitones}
                onChange={(e) => updateAudioLab({ pitchSemitones: Number(e.target.value) })}
                className="yuma-slider w-full"
              />
            </div>

            <div className="flex gap-2 pt-2">
              <button
                type="button"
                onClick={() => updateAudioLab({ tempo: 0.85, pitchSemitones: -2, reverbEnabled: true, reverbMix: 0.34 })}
                className="flex-1 h-9 rounded-xl bg-white/[0.08] hover:bg-white/[0.15] text-xs font-medium text-white"
              >
                Slowed + Reverb
              </button>
              <button
                type="button"
                onClick={() => updateAudioLab({ tempo: 1.2, pitchSemitones: 2, reverbEnabled: false })}
                className="flex-1 h-9 rounded-xl bg-white/[0.08] hover:bg-white/[0.15] text-xs font-medium text-white"
              >
                Nightcore Lift
              </button>
              <button
                type="button"
                onClick={() => updateAudioLab({ tempo: 1.0, pitchSemitones: 0 })}
                className="h-9 px-3 rounded-xl bg-white/[0.05] hover:bg-white/[0.12] text-xs text-white/75"
              >
                Normal
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Tab 4: Crossmix Transitions */}
      {labTab === 'crossmix' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-5 liquid-glass rounded-2xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold text-white">{activeCrossmix.label}</h2>
              <button
                type="button"
                onClick={() => {
                  audioEngine.triggerCrossmixTransition(activeCrossmix.id, 1.8);
                  showToast(`Auditioned ${activeCrossmix.label} DSP curve`);
                }}
                className="h-8 px-3 rounded-lg bg-white text-black font-semibold text-xs flex items-center gap-1.5"
              >
                <Play className="w-3 h-3 fill-current" />
                Audition
              </button>
            </div>
            <p className="text-xs text-white/60 leading-relaxed">{activeCrossmix.description}</p>

            <svg viewBox="0 0 320 110" className="w-full h-32 rounded-xl bg-black/35 border border-white/[0.08]">
              <polyline
                fill="none"
                stroke="#f472b6"
                strokeWidth="2.5"
                strokeLinecap="round"
                points={crossmixPaths.out}
              />
              <polyline
                fill="none"
                stroke="#38bdf8"
                strokeWidth="2.5"
                strokeLinecap="round"
                points={crossmixPaths.in}
              />
            </svg>

            <div className="flex items-center justify-between text-xs text-white/50">
              <span>Pink: Outgoing Deck · Blue: Incoming Deck</span>
              <span className="font-mono-tech">{activeCrossmix.defaultBeats} beats</span>
            </div>

            <div className="space-y-1.5 pt-2 border-t border-white/[0.08]">
              <div className="flex justify-between text-xs">
                <span className="text-white/70">Crossfade Window</span>
                <span className="font-mono-tech text-white">{audioLab.crossfadeDurationSec}s</span>
              </div>
              <input
                type="range"
                min={1}
                max={12}
                step={1}
                value={audioLab.crossfadeDurationSec}
                onChange={(e) => updateAudioLab({ crossfadeDurationSec: Number(e.target.value) })}
                className="yuma-slider w-full"
              />
            </div>
          </div>

          <div className="lg:col-span-7 liquid-glass rounded-2xl p-5 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {CROSSMIX_STYLES.map((style) => {
              const selected = style.id === audioLab.crossmixStyleId;
              return (
                <button
                  key={style.id}
                  type="button"
                  onClick={() => updateAudioLab({ crossmixStyleId: style.id, transitionMode: 'crossmix' })}
                  className={`p-3.5 rounded-xl text-left transition border ${
                    selected
                      ? 'bg-white/[0.13] border-white/30'
                      : 'bg-white/[0.03] border-white/[0.06] hover:bg-white/[0.08]'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-semibold text-white">{style.label}</span>
                    <span className="text-[11px] font-mono-tech text-white/45">{style.use}</span>
                  </div>
                  <p className="text-xs text-white/55 mt-1 line-clamp-2">{style.description}</p>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Tab 5: Audio Pass Output & Provider Priority */}
      {labTab === 'output' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className="liquid-glass rounded-2xl p-6 space-y-5">
            <div className="flex items-center gap-2.5">
              <Speaker className="w-5 h-5 text-sky-300" />
              <div>
                <h2 className="font-display text-lg font-semibold text-white">Audio Pass &amp; Output Device</h2>
                <p className="text-xs text-white/55">Route Windows playback to headphones, USB DAC, or speakers.</p>
              </div>
            </div>

            <div className="space-y-2">
              <label className="text-xs text-white/60">Hardware Output Sink</label>
              <select
                value={selectedOutputId}
                onChange={(e) => void handleSelectOutput(e.target.value)}
                className="w-full h-10 px-3 rounded-xl bg-[#111625] border border-white/15 text-sm text-white focus:outline-none"
              >
                <option value="default">Windows System Default Audio Device</option>
                {audioOutputs.map((dev, idx) => (
                  <option key={dev.deviceId || idx} value={dev.deviceId}>
                    {dev.label || `Audio Output Device ${idx + 1}`}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-2 pt-2 border-t border-white/[0.08]">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-medium text-white">24-Bit Lossless Priority</p>
                  <p className="text-xs text-white/50">Prefer FLAC streams over lossy transcodes</p>
                </div>
                <button
                  type="button"
                  onClick={() => updateAudioLab({ losslessEnabled: !audioLab.losslessEnabled })}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
                    audioLab.losslessEnabled ? 'bg-white text-black' : 'bg-white/10 text-white/60'
                  }`}
                >
                  {audioLab.losslessEnabled ? 'Enabled' : 'Off'}
                </button>
              </div>
            </div>
          </div>

          <div className="liquid-glass rounded-2xl p-6 space-y-4">
            <div>
              <h2 className="font-display text-lg font-semibold text-white">Lossless Provider Priority</h2>
              <p className="text-xs text-white/55">Fallback order for resolving hi-res FLAC and streaming sources.</p>
            </div>
            <div className="space-y-2">
              {audioLab.providerOrder.map((provider, idx) => (
                <div
                  key={provider}
                  className="flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-white/[0.04] border border-white/[0.08]"
                >
                  <div className="flex items-center gap-3">
                    <span className="text-xs font-mono-tech text-white/40">{idx + 1}</span>
                    <span className="text-sm font-medium text-white">{provider}</span>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => moveProvider(idx, -1)}
                      disabled={idx === 0}
                      className="w-7 h-7 rounded-lg hover:bg-white/10 flex items-center justify-center text-white/60 disabled:opacity-25"
                      aria-label={`Move ${provider} up`}
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => moveProvider(idx, 1)}
                      disabled={idx === audioLab.providerOrder.length - 1}
                      className="w-7 h-7 rounded-lg hover:bg-white/10 flex items-center justify-center text-white/60 disabled:opacity-25"
                      aria-label={`Move ${provider} down`}
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
