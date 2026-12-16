import { STANDARD_EQ_FREQUENCIES } from '../data/catalog';
import { evaluateCrossmixCurve } from './crossmixStyles';
import type { AudioLabSettings, Track } from '../types/music';

function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/**
 * Web Audio DSP + Dual-Source Playback Engine for YumaPlayer Web.
 * Routes both local audio files (HTMLAudioElement) and built-in procedural studio tracks
 * through a live 5-band parametric EQ, preamp, convolution reverb, stereo 8D orbit panner,
 * loudness compressor, crossmix transition filter, and FFT spectrum analyser.
 */
export class YumaAudioEngine {
  private ctx: AudioContext | null = null;
  private inputBus: GainNode | null = null;
  private transitionFilter: BiquadFilterNode | null = null;
  private preampGain: GainNode | null = null;
  private eqFilters: BiquadFilterNode[] = [];
  private dryGain: GainNode | null = null;
  private wetGain: GainNode | null = null;
  private convolver: ConvolverNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private panner: StereoPannerNode | null = null;
  private masterGain: GainNode | null = null;
  private analyser: AnalyserNode | null = null;

  private audioEl: HTMLAudioElement | null = null;
  private mediaSource: MediaElementAudioSourceNode | null = null;
  private capturedStream: MediaStream | null = null;
  private capturedSource: MediaStreamAudioSourceNode | null = null;

  private activeTrack: Track | null = null;
  private isPlayingState = false;
  private positionSec = 0;
  private volume = 0.85;
  private settings: AudioLabSettings | null = null;

  private synthTimerId: number | null = null;
  private clockTimerId: number | null = null;
  private orbitRafId: number | null = null;
  private lastTickMs = 0;
  private synthStep = 0;
  private orbitPhase = 0;
  private isLocalMode = false;

  private onTimeUpdateCb: ((posSec: number) => void) | null = null;
  private onEndedCb: (() => void) | null = null;

  public setCallbacks(onTimeUpdate: (posSec: number) => void, onEnded: () => void): void {
    this.onTimeUpdateCb = onTimeUpdate;
    this.onEndedCb = onEnded;
  }

  private ensureContext(): AudioContext {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return this.ctx;
    }

    const ctx = new AudioContext();
    this.ctx = ctx;

    this.inputBus = ctx.createGain();
    this.inputBus.gain.value = 1;

    this.transitionFilter = ctx.createBiquadFilter();
    this.transitionFilter.type = 'lowpass';
    this.transitionFilter.frequency.value = 20_000;
    this.transitionFilter.Q.value = 0.707;

    this.preampGain = ctx.createGain();
    this.preampGain.gain.value = 1;

    this.eqFilters = STANDARD_EQ_FREQUENCIES.map((freq, idx) => {
      const f = ctx.createBiquadFilter();
      f.type = idx === 0 ? 'lowshelf' : idx === STANDARD_EQ_FREQUENCIES.length - 1 ? 'highshelf' : 'peaking';
      f.frequency.value = freq;
      f.Q.value = 1.1;
      f.gain.value = 0;
      return f;
    });

    this.dryGain = ctx.createGain();
    this.dryGain.gain.value = 1;

    this.wetGain = ctx.createGain();
    this.wetGain.gain.value = 0;

    this.convolver = ctx.createConvolver();
    this.convolver.buffer = this.createImpulseResponse(ctx, 2.1, 2.4);

    this.compressor = ctx.createDynamicsCompressor();
    this.compressor.threshold.value = -14;
    this.compressor.knee.value = 24;
    this.compressor.ratio.value = 3;

    this.panner = ctx.createStereoPanner();
    this.panner.pan.value = 0;

    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = this.volume;

    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 256;
    this.analyser.smoothingTimeConstant = 0.78;

    // Wire DSP chain
    this.inputBus.connect(this.transitionFilter);
    this.transitionFilter.connect(this.preampGain);

    let chainNode: AudioNode = this.preampGain;
    for (const eq of this.eqFilters) {
      chainNode.connect(eq);
      chainNode = eq;
    }

    // Dry + Wet Reverb parallel send
    chainNode.connect(this.dryGain);
    chainNode.connect(this.convolver);
    this.convolver.connect(this.wetGain);

    this.dryGain.connect(this.compressor);
    this.wetGain.connect(this.compressor);

    this.compressor.connect(this.panner);
    this.panner.connect(this.masterGain);
    this.masterGain.connect(this.analyser);
    this.analyser.connect(ctx.destination);

    // Prepare HTMLAudioElement for local files
    const el = new Audio();
    el.crossOrigin = 'anonymous';
    el.preload = 'auto';
    el.addEventListener('timeupdate', () => {
      if (this.isLocalMode && this.audioEl) {
        this.positionSec = this.audioEl.currentTime;
        this.onTimeUpdateCb?.(this.positionSec);
      }
    });
    el.addEventListener('ended', () => {
      if (this.isLocalMode && !this.activeTrack?.youtubeVideoId) {
        this.isPlayingState = false;
        this.onEndedCb?.();
      }
    });
    this.audioEl = el;
    this.mediaSource = ctx.createMediaElementSource(el);
    this.mediaSource.connect(this.inputBus);

    if (this.settings) {
      this.applySettings(this.settings);
    }

    this.startOrbitLoop();
    return ctx;
  }

  private createImpulseResponse(ctx: AudioContext, durationSec: number, decay: number): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * durationSec);
    const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = impulse.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, decay);
      }
    }
    return impulse;
  }

  public applySettings(settings: AudioLabSettings): void {
    this.settings = settings;
    if (!this.ctx || !this.preampGain || !this.dryGain || !this.wetGain || !this.panner || !this.compressor) {
      return;
    }

    const now = this.ctx.currentTime;
    const bypassed = settings.bypassed;

    // Preamp + Loudness boost
    const totalPreampDb = bypassed
      ? 0
      : (settings.eqEnabled ? settings.preampDb : 0) + (settings.loudnessEnabled ? settings.loudnessDb : 0);
    const linearPreamp = Math.pow(10, totalPreampDb / 20);
    this.preampGain.gain.setTargetAtTime(linearPreamp, now, 0.04);

    // 5-band Parametric EQ
    this.eqFilters.forEach((filter, idx) => {
      const gainDb = bypassed || !settings.eqEnabled ? 0 : (settings.bandGainsDb[idx] ?? 0);
      filter.gain.setTargetAtTime(gainDb, now, 0.04);
    });

    // Reverb dry/wet
    const wet = bypassed || !settings.reverbEnabled ? 0 : Math.max(0, Math.min(0.85, settings.reverbMix));
    this.wetGain.gain.setTargetAtTime(wet, now, 0.06);
    this.dryGain.gain.setTargetAtTime(1 - wet * 0.35, now, 0.06);

    // Loudness dynamics threshold
    this.compressor.threshold.setTargetAtTime(
      !bypassed && settings.loudnessEnabled ? -22 : -10,
      now,
      0.06,
    );

    if (bypassed) {
      this.panner.pan.setTargetAtTime(0, now, 0.08);
    } else if (!settings.eightDEnabled) {
      let stagePan = 0;
      if (settings.stageEnabled && settings.stageSources.length > 0) {
        const totalGain = settings.stageSources.reduce((acc, s) => acc + Math.max(0.05, s.gain), 0);
        const weightedX = settings.stageSources.reduce((acc, s) => acc + s.x * Math.max(0.05, s.gain), 0);
        stagePan = Math.max(-0.85, Math.min(0.85, (weightedX / totalGain) * settings.spatialWidth));
      }
      this.panner.pan.setTargetAtTime(stagePan, now, 0.08);
    }

    // Playback rate & true pitch shift for local audio
    if (this.audioEl) {
      const pitchFactor = Math.pow(2, settings.pitchSemitones / 12);
      const rate = Math.max(0.25, Math.min(2.0, settings.tempo * pitchFactor));
      const elAny = this.audioEl as HTMLAudioElement & {
        preservesPitch?: boolean;
        webkitPreservesPitch?: boolean;
        mozPreservesPitch?: boolean;
      };
      const preserve = settings.pitchSemitones === 0;
      if ('preservesPitch' in elAny) elAny.preservesPitch = preserve;
      if ('webkitPreservesPitch' in elAny) elAny.webkitPreservesPitch = preserve;
      if ('mozPreservesPitch' in elAny) elAny.mozPreservesPitch = preserve;
      this.audioEl.playbackRate = rate;
    }

    // Restart synth step interval if playing synth so BPM/tempo updates live
    if (this.isPlayingState && !this.isLocalMode && this.activeTrack) {
      this.restartSynthScheduler();
    }
  }

  public async attachCapturedStream(stream: MediaStream): Promise<boolean> {
    this.detachCapturedStream();
    const audioTracks = stream.getAudioTracks();
    if (audioTracks.length === 0) {
      stream.getTracks().forEach((t) => t.stop());
      return false;
    }
    // Drop video tracks immediately — we only route audio through Web Audio DSP
    stream.getVideoTracks().forEach((t) => {
      t.stop();
      stream.removeTrack(t);
    });

    const ctx = this.ensureContext();
    if (!this.inputBus) return false;
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    this.capturedStream = stream;
    this.capturedSource = ctx.createMediaStreamSource(stream);
    this.capturedSource.connect(this.inputBus);
    if (this.settings) {
      this.applySettings(this.settings);
    }

    audioTracks[0].addEventListener('ended', () => {
      this.detachCapturedStream();
    });
    return true;
  }

  public detachCapturedStream(): void {
    if (this.capturedSource) {
      try {
        this.capturedSource.disconnect();
      } catch {
        // ignore
      }
      this.capturedSource = null;
    }
    if (this.capturedStream) {
      this.capturedStream.getTracks().forEach((t) => t.stop());
      this.capturedStream = null;
    }
  }

  public isLiveStreamCaptured(): boolean {
    return Boolean(this.capturedStream && this.capturedStream.getAudioTracks().some((t) => t.readyState === 'live'));
  }

  public async setOutputDevice(deviceId: string): Promise<boolean> {
    try {
      const ctxWithSink = this.ctx as (AudioContext & { setSinkId?: (id: string) => Promise<void> }) | null;
      if (ctxWithSink && typeof ctxWithSink.setSinkId === 'function') {
        await ctxWithSink.setSinkId(deviceId);
        return true;
      }
      const elWithSink = this.audioEl as (HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }) | null;
      if (elWithSink && typeof elWithSink.setSinkId === 'function') {
        await elWithSink.setSinkId(deviceId);
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  public setVolume(vol: number): void {
    this.volume = Math.max(0, Math.min(1, vol));
    if (this.ctx && this.masterGain) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.03);
    }
  }

  public loadAndPlay(track: Track, useCrossmix = false, allowPreviewFallback = false): void {
    this.stopSchedulers();

    // When track is played via the YouTube IFrame deck, keep local/synth completely silent
    if (track.youtubeVideoId) {
      if (this.audioEl) {
        this.audioEl.pause();
      }
      this.activeTrack = track;
      this.positionSec = 0;
      this.isLocalMode = false;
      this.isPlayingState = false;
      this.onTimeUpdateCb?.(0);
      return;
    }

    const directAudioUrl = track.localObjectUrl || (allowPreviewFallback ? track.previewUrl : undefined) || undefined;

    // If a streaming track has no local audio and no YouTube ID yet, stay silent while full stream resolves
    if (!directAudioUrl && !track.synthSpec) {
      if (this.audioEl) {
        this.audioEl.pause();
      }
      this.activeTrack = track;
      this.positionSec = 0;
      this.isLocalMode = false;
      this.isPlayingState = false;
      this.onTimeUpdateCb?.(0);
      return;
    }

    const ctx = this.ensureContext();

    if (useCrossmix && this.settings && this.settings.transitionMode !== 'off') {
      this.triggerCrossmixTransition(this.settings.crossmixStyleId, Math.min(2.4, this.settings.crossfadeDurationSec * 0.45));
    }

    this.activeTrack = track;
    this.positionSec = 0;
    this.synthStep = 0;
    this.isLocalMode = Boolean(directAudioUrl);

    if (this.isLocalMode && this.audioEl && directAudioUrl) {
      this.audioEl.src = directAudioUrl;
      this.audioEl.currentTime = 0;
      if (this.settings) {
        const pitchFactor = Math.pow(2, this.settings.pitchSemitones / 12);
        const elAny = this.audioEl as HTMLAudioElement & {
          preservesPitch?: boolean;
          webkitPreservesPitch?: boolean;
          mozPreservesPitch?: boolean;
        };
        const preserve = this.settings.pitchSemitones === 0;
        if ('preservesPitch' in elAny) elAny.preservesPitch = preserve;
        if ('webkitPreservesPitch' in elAny) elAny.webkitPreservesPitch = preserve;
        if ('mozPreservesPitch' in elAny) elAny.mozPreservesPitch = preserve;
        this.audioEl.playbackRate = Math.max(0.25, Math.min(2.0, this.settings.tempo * pitchFactor));
      }
      void this.audioEl.play();
      this.isPlayingState = true;
    } else if (track.synthSpec) {
      if (this.audioEl) {
        this.audioEl.pause();
      }
      this.isPlayingState = true;
      this.lastTickMs = performance.now();
      this.startSynthClock();
      this.restartSynthScheduler();
      if (ctx.state === 'suspended') {
        void ctx.resume();
      }
    }
    this.onTimeUpdateCb?.(0);
  }

  public play(): void {
    if (!this.activeTrack || this.activeTrack.youtubeVideoId) return;
    if (!this.isLocalMode && !this.activeTrack.synthSpec) return;
    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }
    this.isPlayingState = true;
    if (this.isLocalMode && this.audioEl) {
      void this.audioEl.play();
    } else if (this.activeTrack.synthSpec) {
      this.lastTickMs = performance.now();
      this.startSynthClock();
      this.restartSynthScheduler();
    }
  }

  public pause(): void {
    this.isPlayingState = false;
    this.stopSchedulers();
    if (this.audioEl) {
      this.audioEl.pause();
    }
  }

  public seek(sec: number): void {
    if (!this.activeTrack) return;
    const clamped = Math.max(0, Math.min(this.activeTrack.durationSec, sec));
    this.positionSec = clamped;
    if (this.isLocalMode && this.audioEl) {
      this.audioEl.currentTime = clamped;
    }
    this.onTimeUpdateCb?.(clamped);
  }

  public getFrequencyData(target: Uint8Array<ArrayBuffer>): boolean {
    if (!this.analyser) return false;
    this.analyser.getByteFrequencyData(target);
    return true;
  }

  public getTimeDomainData(target: Uint8Array<ArrayBuffer>): boolean {
    if (!this.analyser) return false;
    this.analyser.getByteTimeDomainData(target);
    return true;
  }

  public triggerCrossmixTransition(styleId: string, durationSec = 1.6): void {
    if (!this.ctx || !this.transitionFilter || !this.inputBus) return;
    const now = this.ctx.currentTime;
    const steps = 16;
    for (let i = 0; i <= steps; i++) {
      const p = i / steps;
      const t = now + p * durationSec;
      const curve = evaluateCrossmixCurve(styleId, 'incoming', p);
      const cutHz = Math.max(240, Math.min(20_000, curve.highCutHz));
      this.transitionFilter.frequency.setValueAtTime(cutHz, t);
      this.inputBus.gain.setValueAtTime(Math.max(0.18, curve.gain), t);
    }
    this.transitionFilter.frequency.setTargetAtTime(20_000, now + durationSec, 0.08);
    this.inputBus.gain.setTargetAtTime(1, now + durationSec, 0.08);
  }

  private startSynthClock(): void {
    if (this.clockTimerId !== null) window.clearInterval(this.clockTimerId);
    this.clockTimerId = window.setInterval(() => {
      if (!this.isPlayingState || !this.activeTrack || this.isLocalMode) return;
      const now = performance.now();
      const dtSec = ((now - this.lastTickMs) / 1000) * (this.settings?.tempo ?? 1);
      this.lastTickMs = now;
      this.positionSec += dtSec;
      if (this.positionSec >= this.activeTrack.durationSec) {
        this.positionSec = this.activeTrack.durationSec;
        this.onTimeUpdateCb?.(this.positionSec);
        this.pause();
        this.onEndedCb?.();
      } else {
        this.onTimeUpdateCb?.(this.positionSec);
      }
    }, 100);
  }

  private restartSynthScheduler(): void {
    if (this.synthTimerId !== null) {
      window.clearInterval(this.synthTimerId);
      this.synthTimerId = null;
    }
    const spec = this.activeTrack?.synthSpec;
    if (!spec || !this.isPlayingState || this.isLocalMode) return;

    const tempo = this.settings?.tempo ?? 1;
    const sixteenthMs = (60 / (spec.bpm * tempo) / 4) * 1000;

    this.triggerSynthStep();
    this.synthTimerId = window.setInterval(() => {
      if (!this.isPlayingState || this.isLocalMode) return;
      this.triggerSynthStep();
    }, Math.max(55, sixteenthMs));
  }

  private triggerSynthStep(): void {
    const ctx = this.ctx;
    const bus = this.inputBus;
    const spec = this.activeTrack?.synthSpec;
    if (!ctx || !bus || !spec || ctx.state !== 'running') return;

    const now = ctx.currentTime;
    const step16 = this.synthStep % 16;
    const barIndex = Math.floor(this.synthStep / 16) % spec.chordProgression.length;
    const chord = spec.chordProgression[barIndex];
    const pitchShift = this.settings?.pitchSemitones ?? 0;

    // 1. Warm polyphonic pad chord at start of every bar
    if (step16 === 0) {
      const barDur = (60 / (spec.bpm * (this.settings?.tempo ?? 1))) * 4;
      chord.forEach((semi, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        const lpf = ctx.createBiquadFilter();
        osc.type = spec.waveform;
        osc.frequency.value = midiToFreq(spec.rootMidi + semi + pitchShift);
        osc.detune.value = (idx - 1.5) * spec.padDetune;

        lpf.type = 'lowpass';
        lpf.frequency.setValueAtTime(1400, now);
        lpf.frequency.exponentialRampToValueAtTime(2400, now + barDur * 0.5);
        lpf.frequency.exponentialRampToValueAtTime(1100, now + barDur);

        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.linearRampToValueAtTime(0.048, now + 0.22);
        gain.gain.exponentialRampToValueAtTime(0.0008, now + barDur);

        osc.connect(lpf);
        lpf.connect(gain);
        gain.connect(bus);
        osc.start(now);
        osc.stop(now + barDur + 0.05);
      });
    }

    // 2. Sub-bass pulse on steps 0, 6, 8, 12
    if (step16 === 0 || step16 === 6 || step16 === 8 || step16 === 12) {
      const bassOsc = ctx.createOscillator();
      const bassLpf = ctx.createBiquadFilter();
      const bassGain = ctx.createGain();
      bassOsc.type = spec.bassWaveform;
      const bassSemi = chord[0] - 12 + (step16 === 12 ? 7 : 0);
      bassOsc.frequency.value = midiToFreq(spec.rootMidi + bassSemi + pitchShift);

      bassLpf.type = 'lowpass';
      bassLpf.frequency.setValueAtTime(340, now);
      bassLpf.frequency.exponentialRampToValueAtTime(120, now + 0.28);

      bassGain.gain.setValueAtTime(0.0001, now);
      bassGain.gain.linearRampToValueAtTime(0.11, now + 0.015);
      bassGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.32);

      bassOsc.connect(bassLpf);
      bassLpf.connect(bassGain);
      bassGain.connect(bus);
      bassOsc.start(now);
      bassOsc.stop(now + 0.34);
    }

    // 3. Arpeggiated shimmer pluck on eighth notes
    if (step16 % 2 === 0) {
      const arpIdx = spec.arpPattern[(step16 / 2) % spec.arpPattern.length];
      const scaleNote = spec.scaleIntervals[arpIdx % spec.scaleIntervals.length];
      const octaveBoost = arpIdx >= spec.scaleIntervals.length ? 24 : 12;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.value = midiToFreq(spec.rootMidi + scaleNote + octaveBoost + pitchShift);

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.045, now + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0006, now + 0.26);

      osc.connect(gain);
      gain.connect(bus);
      osc.start(now);
      osc.stop(now + 0.28);
    }

    // 4. Kick drum synthesis
    if (spec.kickPattern[step16]) {
      const kickOsc = ctx.createOscillator();
      const kickGain = ctx.createGain();
      kickOsc.type = 'sine';
      kickOsc.frequency.setValueAtTime(135, now);
      kickOsc.frequency.exponentialRampToValueAtTime(42, now + 0.11);

      kickGain.gain.setValueAtTime(0.18, now);
      kickGain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);

      kickOsc.connect(kickGain);
      kickGain.connect(bus);
      kickOsc.start(now);
      kickOsc.stop(now + 0.17);
    }

    // 5. Soft hi-hat tick
    if (spec.hatPattern[step16]) {
      const hatOsc = ctx.createOscillator();
      const hpf = ctx.createBiquadFilter();
      const hatGain = ctx.createGain();
      hatOsc.type = 'square';
      hatOsc.frequency.value = 6800 + Math.random() * 1800;
      hpf.type = 'highpass';
      hpf.frequency.value = 7500;
      hatGain.gain.setValueAtTime(0.018, now);
      hatGain.gain.exponentialRampToValueAtTime(0.0005, now + 0.04);

      hatOsc.connect(hpf);
      hpf.connect(hatGain);
      hatGain.connect(bus);
      hatOsc.start(now);
      hatOsc.stop(now + 0.045);
    }

    this.synthStep += 1;
  }

  private startOrbitLoop(): void {
    const tick = () => {
      if (this.ctx && this.panner && this.settings && !this.settings.bypassed && this.settings.eightDEnabled && this.isPlayingState) {
        this.orbitPhase += 0.016 * this.settings.eightDSpeedHz * Math.PI * 2;
        const width = Math.min(1, 0.55 * this.settings.spatialWidth);
        this.panner.pan.setTargetAtTime(Math.sin(this.orbitPhase) * width, this.ctx.currentTime, 0.05);
      }
      this.orbitRafId = window.requestAnimationFrame(tick);
    };
    this.orbitRafId = window.requestAnimationFrame(tick);
  }

  private stopSchedulers(): void {
    if (this.synthTimerId !== null) {
      window.clearInterval(this.synthTimerId);
      this.synthTimerId = null;
    }
    if (this.clockTimerId !== null) {
      window.clearInterval(this.clockTimerId);
      this.clockTimerId = null;
    }
  }

  public dispose(): void {
    this.stopSchedulers();
    this.detachCapturedStream();
    if (this.orbitRafId !== null) {
      window.cancelAnimationFrame(this.orbitRafId);
    }
    if (this.audioEl) {
      this.audioEl.pause();
    }
    if (this.ctx) {
      void this.ctx.close();
    }
  }
}

export const audioEngine = new YumaAudioEngine();
