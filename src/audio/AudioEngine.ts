import { STANDARD_EQ_FREQUENCIES } from '../data/catalog';
import type { AudioLabSettings, RepeatMode, Track } from '../types/music';
import { evaluateCrossmixCurve } from './crossmixStyles';
import { computeNormalizationGainDb, youtubeLoudnessDbToLufs } from './loudness';
import {
  computeEffectiveCrossfadeSec,
  computeEqualPowerGains,
  createTransitionController,
  normalizeCrossfadeSec,
  shouldStartCrossfade,
} from './transitionScheduler';

function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

type DeckId = 'A' | 'B';

interface DeckSlot {
  id: DeckId;
  el: HTMLAudioElement;
  source: MediaElementAudioSourceNode;
  gain: GainNode;
  filter: BiquadFilterNode;
  track: Track | null;
  streamUrl: string | null;
  ready: boolean;
  loudnessDb: number | null;
}

export interface AudioEngineCallbacks {
  onTimeUpdate?: (posSec: number) => void;
  onDurationChange?: (durSec: number) => void;
  onPlayingChange?: (playing: boolean) => void;
  onEnded?: () => void;
  onError?: (failedTrack: Track, streamUrl: string | null) => void;
  onDeckTransitioned?: (nextTrack: Track, kind: 'gapless' | 'crossfade') => void;
}

/**
 * Unified Dual-Deck Web Audio DSP & Gapless/Crossfade Playback Engine.
 * Routes Deck A & Deck B through a single persistent DSP chain:
 *   Deck(A|B) -> TransitionFilter -> Preamp -> 5-Band EQ -> Dry/Wet Reverb
 *   -> Loudness Normalization Gain -> Dynamic Leveler -> Peak Limiter
 *   -> StereoPanner -> MasterGain -> Analyser -> Destination
 */
export class YumaAudioEngine {
  private ctx: AudioContext | null = null;
  private transitionBus: GainNode | null = null;
  private preampGain: GainNode | null = null;
  private eqFilters: BiquadFilterNode[] = [];
  private dryGain: GainNode | null = null;
  private wetGain: GainNode | null = null;
  private convolver: ConvolverNode | null = null;
  private normGain: GainNode | null = null;
  private dynamicsLeveler: DynamicsCompressorNode | null = null;
  private peakLimiter: DynamicsCompressorNode | null = null;
  private panner: StereoPannerNode | null = null;
  private masterGain: GainNode | null = null;
  private analyser: AnalyserNode | null = null;

  private decks: Record<DeckId, DeckSlot> | null = null;
  private activeDeckId: DeckId = 'A';

  private capturedStream: MediaStream | null = null;
  private capturedSource: MediaStreamAudioSourceNode | null = null;

  private activeTrack: Track | null = null;
  private directProxyMode = false;
  private isPlayingState = false;
  private positionSec = 0;
  private volume = 0.85;
  private settings: AudioLabSettings | null = null;
  private repeatMode: RepeatMode = 'off';
  private sleepEndOfTrack = false;

  private transition = createTransitionController();
  private deckToken = 0;
  private crossfadeStartMs = 0;
  private crossfadeDurationSec = 0;
  private crossfadeStartNormLinear = 1;
  private crossfadeTargetNormLinear = 1;
  private crossfadeTimerId: ReturnType<typeof setInterval> | null = null;

  private synthTimerId: ReturnType<typeof setInterval> | null = null;
  private clockTimerId: ReturnType<typeof setInterval> | null = null;
  private orbitRafId: number | null = null;
  private lastTickMs = 0;
  private synthStep = 0;
  private orbitPhase = 0;
  private isMediaElementMode = false;

  private callbacks: AudioEngineCallbacks = {};

  /** Backwards-compatible positional setter + object callback API. */
  public setCallbacks(
    onTimeUpdateOrAll: ((posSec: number) => void) | AudioEngineCallbacks,
    onEnded?: () => void,
  ): void {
    if (typeof onTimeUpdateOrAll === 'function') {
      this.callbacks = {
        ...this.callbacks,
        onTimeUpdate: onTimeUpdateOrAll,
        onEnded,
      };
    } else {
      this.callbacks = {
        ...this.callbacks,
        ...onTimeUpdateOrAll,
      };
    }
  }

  public setPlaybackPolicy(policy: { repeatMode: RepeatMode; sleepEndOfTrack: boolean }): void {
    this.repeatMode = policy.repeatMode;
    this.sleepEndOfTrack = policy.sleepEndOfTrack;
    if (this.repeatMode === 'one' || this.sleepEndOfTrack) {
      this.clearNextDeck();
    }
  }

  public isDirectProxyActive(): boolean {
    return this.directProxyMode && Boolean(this.activeTrack);
  }

  public hasContext(): boolean {
    return this.ctx !== null;
  }

  public getActiveDeckId(): DeckId {
    return this.activeDeckId;
  }

  public getPreparedNextTrackId(): string | null {
    return this.transition.snapshot().preparedNextId;
  }

  public isNextDeckReady(): boolean {
    return this.transition.snapshot().nextReady;
  }

  private createDeckSlot(ctx: AudioContext, id: DeckId): DeckSlot {
    const AudioCtor = globalThis.Audio;
    const el = new AudioCtor();
    el.crossOrigin = 'anonymous';
    el.preload = 'auto';

    const source = ctx.createMediaElementSource(el);
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 20_000;
    filter.Q.value = 0.707;

    const gain = ctx.createGain();
    gain.gain.value = id === 'A' ? 1 : 0;

    source.connect(filter);
    filter.connect(gain);
    gain.connect(this.transitionBus!);

    const slot: DeckSlot = {
      id,
      el,
      source,
      gain,
      filter,
      track: null,
      streamUrl: null,
      ready: false,
      loudnessDb: null,
    };

    el.addEventListener('loadedmetadata', () => {
      if (this.activeDeckId === slot.id && this.isMediaElementMode) {
        const dur = el.duration;
        if (Number.isFinite(dur) && dur > 5) {
          this.callbacks.onDurationChange?.(dur);
        }
      }
    });

    el.addEventListener('canplay', () => {
      if (this.activeDeckId !== slot.id && slot.track && slot.streamUrl) {
        slot.ready = true;
        this.transition.markNextReady(slot.track.id);
      }
    });

    el.addEventListener('playing', () => {
      if (this.activeDeckId === slot.id && this.isMediaElementMode) {
        this.isPlayingState = true;
        this.callbacks.onPlayingChange?.(true);
      }
    });

    el.addEventListener('pause', () => {
      if (this.activeDeckId === slot.id && this.isMediaElementMode && !el.ended) {
        this.callbacks.onPlayingChange?.(false);
      }
    });

    el.addEventListener('timeupdate', () => {
      if (this.activeDeckId !== slot.id || !this.isMediaElementMode) return;
      this.positionSec = el.currentTime || 0;
      this.callbacks.onTimeUpdate?.(this.positionSec);
      this.maybeTriggerCrossfade();
    });

    el.addEventListener('ended', () => {
      if (this.activeDeckId !== slot.id || !this.isMediaElementMode) return;
      this.handleActiveDeckEnded(slot);
    });

    el.addEventListener('error', () => {
      if (this.activeDeckId !== slot.id) {
        // Standby preload failed silently: keep active track completely uninterrupted
        if (slot.track) {
          this.transition.markNextFailed(slot.track.id);
        }
        this.resetDeckSlot(slot, 0);
        return;
      }
      if (!this.isMediaElementMode) return;
      this.isPlayingState = false;
      this.callbacks.onPlayingChange?.(false);
      if (slot.track) {
        this.callbacks.onError?.(slot.track, slot.streamUrl);
      }
    });

    return slot;
  }

  private ensureContext(): AudioContext {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return this.ctx;
    }

    const AudioCtxCtor =
      globalThis.AudioContext ||
      (globalThis as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtxCtor();
    this.ctx = ctx;

    this.transitionBus = ctx.createGain();
    this.transitionBus.gain.value = 1;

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
    this.convolver.buffer = this.createImpulseResponse(ctx, 2.0, 2.4);

    this.normGain = ctx.createGain();
    this.normGain.gain.value = 1;

    this.dynamicsLeveler = ctx.createDynamicsCompressor();
    this.dynamicsLeveler.threshold.value = -10;
    this.dynamicsLeveler.knee.value = 24;
    this.dynamicsLeveler.ratio.value = 1.5;

    this.peakLimiter = ctx.createDynamicsCompressor();
    this.peakLimiter.threshold.value = -1.2;
    this.peakLimiter.knee.value = 3;
    this.peakLimiter.ratio.value = 20;
    this.peakLimiter.attack.value = 0.003;
    this.peakLimiter.release.value = 0.12;

    this.panner = ctx.createStereoPanner();
    this.panner.pan.value = 0;

    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = this.volume;

    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 256;
    this.analyser.smoothingTimeConstant = 0.78;

    this.transitionBus.connect(this.preampGain);

    let chainNode: AudioNode = this.preampGain;
    for (const eq of this.eqFilters) {
      chainNode.connect(eq);
      chainNode = eq;
    }

    chainNode.connect(this.dryGain);
    chainNode.connect(this.convolver);
    this.convolver.connect(this.wetGain);

    this.dryGain.connect(this.normGain);
    this.wetGain.connect(this.normGain);
    this.normGain.connect(this.dynamicsLeveler);
    this.dynamicsLeveler.connect(this.peakLimiter);
    this.peakLimiter.connect(this.panner);
    this.panner.connect(this.masterGain);
    this.masterGain.connect(this.analyser);
    this.analyser.connect(ctx.destination);

    this.decks = {
      A: this.createDeckSlot(ctx, 'A'),
      B: this.createDeckSlot(ctx, 'B'),
    };
    this.activeDeckId = 'A';

    if (this.settings) {
      this.applySettings(this.settings);
    }

    this.startOrbitLoop();
    return ctx;
  }

  private getActiveDeck(): DeckSlot | null {
    return this.decks ? this.decks[this.activeDeckId] : null;
  }

  private getStandbyDeck(): DeckSlot | null {
    if (!this.decks) return null;
    return this.decks[this.activeDeckId === 'A' ? 'B' : 'A'];
  }

  private resetDeckSlot(slot: DeckSlot, initialGain: number): void {
    try {
      slot.el.pause();
      slot.el.removeAttribute('src');
      slot.el.load();
    } catch {
      // ignore
    }
    slot.track = null;
    slot.streamUrl = null;
    slot.ready = false;
    slot.loudnessDb = null;
    if (this.ctx) {
      slot.gain.gain.setValueAtTime(initialGain, this.ctx.currentTime);
      slot.filter.frequency.setValueAtTime(20_000, this.ctx.currentTime);
    }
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

  private computePlaybackRateForSettings(settings: AudioLabSettings): { rate: number; preservePitch: boolean } {
    const preserve = settings.preservePitch !== false;
    const tempo = Math.max(0.5, Math.min(2.0, settings.tempo || 1));
    if (preserve) {
      return { rate: tempo, preservePitch: true };
    }
    const pitchFactor = Math.pow(2, (settings.pitchSemitones || 0) / 12);
    return {
      rate: Math.max(0.5, Math.min(2.0, tempo * pitchFactor)),
      preservePitch: false,
    };
  }

  private applyRateToElement(el: HTMLAudioElement, settings: AudioLabSettings): void {
    const { rate, preservePitch } = this.computePlaybackRateForSettings(settings);
    const elAny = el as HTMLAudioElement & {
      preservesPitch?: boolean;
      webkitPreservesPitch?: boolean;
      mozPreservesPitch?: boolean;
    };
    if ('preservesPitch' in elAny) elAny.preservesPitch = preservePitch;
    if ('webkitPreservesPitch' in elAny) elAny.webkitPreservesPitch = preservePitch;
    if ('mozPreservesPitch' in elAny) elAny.mozPreservesPitch = preservePitch;
    el.playbackRate = rate;
  }

  private computeSlotNormalization(slot: DeckSlot | null): { linearGain: number; isFallback: boolean } {
    if (!this.settings || this.settings.bypassed || !this.settings.loudnessEnabled) {
      return { linearGain: 1, isFallback: false };
    }
    const measuredLufs = youtubeLoudnessDbToLufs(slot?.loudnessDb);
    const res = computeNormalizationGainDb({
      enabled: true,
      targetLufs: this.settings.loudnessTargetLufs,
      measuredLufs,
      sourceAlreadyNormalized: false,
    });
    return {
      linearGain: res.linearGain,
      isFallback: res.mode === 'dynamic_fallback',
    };
  }

  public applySettings(settings: AudioLabSettings): void {
    this.settings = settings;
    if (
      !this.ctx ||
      !this.preampGain ||
      !this.dryGain ||
      !this.wetGain ||
      !this.normGain ||
      !this.dynamicsLeveler ||
      !this.panner
    ) {
      return;
    }

    const now = this.ctx.currentTime;
    const bypassed = settings.bypassed;

    const totalPreampDb = bypassed || !settings.eqEnabled ? 0 : settings.preampDb;
    const linearPreamp = Math.pow(10, totalPreampDb / 20);
    this.preampGain.gain.setTargetAtTime(linearPreamp, now, 0.04);

    this.eqFilters.forEach((filter, idx) => {
      const gainDb = bypassed || !settings.eqEnabled ? 0 : (settings.bandGainsDb[idx] ?? 0);
      filter.gain.setTargetAtTime(gainDb, now, 0.04);
    });

    const wet = bypassed || !settings.reverbEnabled ? 0 : Math.max(0, Math.min(0.85, settings.reverbMix));
    this.wetGain.gain.setTargetAtTime(wet, now, 0.06);
    this.dryGain.gain.setTargetAtTime(1 - wet * 0.35, now, 0.06);

    const activeSlot = this.getActiveDeck();
    const norm = this.computeSlotNormalization(activeSlot);
    if (!this.transition.snapshot().crossfadeActive) {
      this.normGain.gain.setTargetAtTime(norm.linearGain, now, 0.06);
    }

    // Dynamic leveling acts as automatic boost/compress when Loudness Normalization has no LUFS metadata
    if (!bypassed && settings.loudnessEnabled) {
      const boostBoosted = norm.isFallback ? Math.min(6, Math.max(0, settings.loudnessDb)) : 0;
      const fallbackMakeup = boostBoosted > 0 ? Math.pow(10, boostBoosted / 28) : 1;
      if (norm.isFallback && !this.transition.snapshot().crossfadeActive) {
        this.normGain.gain.setTargetAtTime(fallbackMakeup, now, 0.06);
      }
      this.dynamicsLeveler.threshold.setTargetAtTime(norm.isFallback ? -22 : -14, now, 0.06);
      this.dynamicsLeveler.ratio.setTargetAtTime(norm.isFallback ? 3.5 : 2.2, now, 0.06);
    } else {
      this.dynamicsLeveler.threshold.setTargetAtTime(-6, now, 0.06);
      this.dynamicsLeveler.ratio.setTargetAtTime(1.2, now, 0.06);
    }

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

    if (this.decks) {
      this.applyRateToElement(this.decks.A.el, settings);
      this.applyRateToElement(this.decks.B.el, settings);
    }

    if (this.isPlayingState && !this.isMediaElementMode && this.activeTrack) {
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
    stream.getVideoTracks().forEach((t) => {
      t.stop();
      stream.removeTrack(t);
    });

    const ctx = this.ensureContext();
    if (!this.transitionBus) return false;
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    this.capturedStream = stream;
    this.capturedSource = ctx.createMediaStreamSource(stream);
    this.capturedSource.connect(this.transitionBus);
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
      const active = this.getActiveDeck();
      const elWithSink = active?.el as (HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }) | null;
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

  public setActiveTrackLoudnessDb(loudnessDb: number | null): void {
    const active = this.getActiveDeck();
    if (!active) return;
    active.loudnessDb = loudnessDb;
    if (this.settings) {
      this.applySettings(this.settings);
    }
  }

  /**
   * Loads a YouTube direct-proxy URL onto the active Web Audio deck so DSP,
   * loudness normalization, gapless playback, and overlapping crossfade all run natively.
   */
  public loadDirectStreamOnActiveDeck(
    track: Track,
    streamUrl: string,
    opts?: { autoPlay?: boolean; loudnessDb?: number | null },
  ): void {
    this.stopSchedulers();
    this.stopCrossfadeLoop();

    const ctx = this.ensureContext();
    const active = this.getActiveDeck()!;
    const standby = this.getStandbyDeck()!;

    this.deckToken += 1;
    this.transition.beginTrack(this.deckToken);
    this.resetDeckSlot(standby, 0);

    this.activeTrack = track;
    this.directProxyMode = true;
    this.isMediaElementMode = true;
    this.positionSec = 0;

    active.track = track;
    active.streamUrl = streamUrl;
    active.ready = false;
    active.loudnessDb = typeof opts?.loudnessDb === 'number' ? opts.loudnessDb : null;
    active.gain.gain.setValueAtTime(1, ctx.currentTime);
    active.filter.frequency.setValueAtTime(20_000, ctx.currentTime);
    active.el.src = streamUrl;
    active.el.currentTime = 0;

    if (this.settings) {
      this.applyRateToElement(active.el, this.settings);
      this.applySettings(this.settings);
    }

    const shouldPlay = opts?.autoPlay !== false;
    this.isPlayingState = shouldPlay;
    if (shouldPlay) {
      if (ctx.state === 'suspended') void ctx.resume();
      void active.el.play().catch(() => {
        this.callbacks.onPlayingChange?.(false);
      });
    } else {
      active.el.pause();
    }
    this.callbacks.onTimeUpdate?.(0);
  }

  /** Prepares the upcoming track silently on the standby deck without interrupting active playback. */
  public prepareNextDeck(track: Track, streamUrl: string, loudnessDb?: number | null): void {
    if (!this.ctx || !this.decks || !this.isMediaElementMode) return;
    if (this.repeatMode === 'one' || this.sleepEndOfTrack) return;

    const standby = this.getStandbyDeck();
    if (!standby) return;
    if (standby.track?.id === track.id && standby.streamUrl === streamUrl) return;

    this.transition.markNextPreparing(track.id);
    this.resetDeckSlot(standby, 0);
    standby.track = track;
    standby.streamUrl = streamUrl;
    standby.loudnessDb = typeof loudnessDb === 'number' ? loudnessDb : null;
    standby.ready = false;

    if (this.settings) {
      this.applyRateToElement(standby.el, this.settings);
    }
    standby.el.src = streamUrl;
    standby.el.currentTime = 0;
  }

  public clearNextDeck(): void {
    this.stopCrossfadeLoop();
    this.transition.cancelTransition();
    const active = this.getActiveDeck();
    const standby = this.getStandbyDeck();
    if (this.ctx && active) {
      active.gain.gain.setTargetAtTime(1, this.ctx.currentTime, 0.04);
      active.filter.frequency.setTargetAtTime(20_000, this.ctx.currentTime, 0.04);
    }
    if (standby) {
      this.resetDeckSlot(standby, 0);
    }
  }

  /** Releases direct-proxy playback cleanly when handing control back to YouTube IFrame fallback. */
  public stopDirectProxy(): void {
    if (!this.directProxyMode) return;
    this.clearNextDeck();
    this.pause();
    const active = this.getActiveDeck();
    if (active) {
      this.resetDeckSlot(active, 1);
    }
    this.directProxyMode = false;
    this.isMediaElementMode = false;
  }

  private getConfiguredCrossfadeSec(): number {
    if (!this.settings || this.settings.transitionMode === 'off') return 0;
    return normalizeCrossfadeSec(this.settings.crossfadeDurationSec);
  }

  private maybeTriggerCrossfade(): void {
    const active = this.getActiveDeck();
    const standby = this.getStandbyDeck();
    if (!active || !standby || !standby.track || !this.ctx) return;
    const snap = this.transition.snapshot();

    const activeDur =
      Number.isFinite(active.el.duration) && active.el.duration > 10
        ? active.el.duration
        : active.track?.durationSec || 0;
    const nextDur = standby.track.durationSec || activeDur;

    const effectiveSec = computeEffectiveCrossfadeSec(
      this.getConfiguredCrossfadeSec(),
      activeDur,
      nextDur,
    );

    if (
      !shouldStartCrossfade({
        positionSec: active.el.currentTime || 0,
        durationSec: activeDur,
        effectiveCrossfadeSec: effectiveSec,
        nextReady: snap.nextReady && standby.ready,
        crossfadeActive: snap.crossfadeActive,
        sleepTimerEndOfTrack: this.sleepEndOfTrack,
        repeatMode: this.repeatMode,
      })
    ) {
      return;
    }

    if (!this.transition.tryBeginCrossfade()) return;

    this.crossfadeDurationSec = effectiveSec;
    this.crossfadeStartMs = Date.now();
    this.crossfadeStartNormLinear = this.normGain?.gain.value ?? 1;
    this.crossfadeTargetNormLinear = this.computeSlotNormalization(standby).linearGain;

    try {
      standby.el.currentTime = 0;
      if (this.settings) this.applyRateToElement(standby.el, this.settings);
      standby.gain.gain.setValueAtTime(0.001, this.ctx.currentTime);
      void standby.el.play().catch(() => {
        this.clearNextDeck();
      });
    } catch {
      this.clearNextDeck();
      return;
    }

    this.startCrossfadeLoop();
  }

  private startCrossfadeLoop(): void {
    this.stopCrossfadeLoop();
    this.crossfadeTimerId = setInterval(() => {
      const active = this.getActiveDeck();
      const standby = this.getStandbyDeck();
      if (!active || !standby || !standby.track || !this.ctx || !this.transition.snapshot().crossfadeActive) {
        this.stopCrossfadeLoop();
        return;
      }
      const elapsedSec = (Date.now() - this.crossfadeStartMs) / 1000;
      const p = Math.max(0, Math.min(1, elapsedSec / Math.max(0.25, this.crossfadeDurationSec)));
      const now = this.ctx.currentTime;

      const eqP = computeEqualPowerGains(p);
      let outGain = eqP.outgoing;
      let inGain = eqP.incoming;
      let outCut = 20_000;
      let inCut = 20_000;

      if (this.settings?.transitionMode === 'crossmix') {
        const outCurve = evaluateCrossmixCurve(this.settings.crossmixStyleId, 'outgoing', p);
        const inCurve = evaluateCrossmixCurve(this.settings.crossmixStyleId, 'incoming', p);
        outGain = outCurve.gain;
        inGain = inCurve.gain;
        outCut = Math.max(220, Math.min(20_000, outCurve.highCutHz));
        inCut = Math.max(220, Math.min(20_000, inCurve.highCutHz));
      }

      active.gain.gain.setTargetAtTime(Math.max(0.0001, outGain), now, 0.03);
      active.filter.frequency.setTargetAtTime(outCut, now, 0.03);
      standby.gain.gain.setTargetAtTime(Math.max(0.0001, inGain), now, 0.03);
      standby.filter.frequency.setTargetAtTime(inCut, now, 0.03);

      if (this.normGain) {
        const blendedNorm =
          this.crossfadeStartNormLinear + (this.crossfadeTargetNormLinear - this.crossfadeStartNormLinear) * p;
        this.normGain.gain.setTargetAtTime(blendedNorm, now, 0.04);
      }

      if (p >= 1) {
        this.finishDeckTransition('crossfade');
      }
    }, 50);
  }

  private stopCrossfadeLoop(): void {
    if (this.crossfadeTimerId !== null) {
      clearInterval(this.crossfadeTimerId);
      this.crossfadeTimerId = null;
    }
  }

  private finishDeckTransition(kind: 'gapless' | 'crossfade'): boolean {
    const tokenSnapshot = this.deckToken;
    const standby = this.getStandbyDeck();
    const outgoing = this.getActiveDeck();
    if (!standby || !standby.track || !outgoing) return false;
    if (!this.transition.tryCompleteTransition(tokenSnapshot)) return false;

    this.stopCrossfadeLoop();
    const nextTrack = standby.track;
    this.activeDeckId = standby.id;
    this.deckToken += 1;
    this.transition.beginTrack(this.deckToken);

    if (this.ctx) {
      const now = this.ctx.currentTime;
      standby.gain.gain.setValueAtTime(1, now);
      standby.filter.frequency.setValueAtTime(20_000, now);
    }

    if (kind === 'gapless') {
      try {
        standby.el.currentTime = 0;
        if (this.settings) this.applyRateToElement(standby.el, this.settings);
        void standby.el.play().catch(() => {});
      } catch {
        // ignore
      }
    }

    this.resetDeckSlot(outgoing, 0);
    this.activeTrack = nextTrack;
    this.positionSec = standby.el.currentTime || 0;
    this.isPlayingState = true;

    if (this.settings) {
      this.applySettings(this.settings);
    }

    this.callbacks.onTimeUpdate?.(this.positionSec);
    this.callbacks.onDeckTransitioned?.(nextTrack, kind);
    return true;
  }

  private handleActiveDeckEnded(slot: DeckSlot): void {
    if (this.sleepEndOfTrack) {
      this.clearNextDeck();
      this.isPlayingState = false;
      this.callbacks.onPlayingChange?.(false);
      this.callbacks.onEnded?.();
      return;
    }

    const standby = this.getStandbyDeck();
    const snap = this.transition.snapshot();
    if (
      this.repeatMode !== 'one' &&
      standby &&
      standby.track &&
      (snap.crossfadeActive || (snap.nextReady && standby.ready))
    ) {
      const kind = snap.crossfadeActive ? 'crossfade' : 'gapless';
      if (this.finishDeckTransition(kind)) {
        return;
      }
    }

    if (snap.transitionCompleted) return;
    this.isPlayingState = false;
    this.callbacks.onPlayingChange?.(false);
    if (this.activeTrack && slot.track?.id === this.activeTrack.id) {
      this.callbacks.onEnded?.();
    }
  }

  /**
   * Standard loader for local files and synth tracks; pauses Web Audio when
   * external IFrame handles playback (directProxyMode === false).
   */
  public loadAndPlay(track: Track, useCrossmix = false, allowPreviewFallback = false): void {
    this.stopSchedulers();
    this.stopCrossfadeLoop();

    if (track.youtubeVideoId && !track.localObjectUrl && !track.safUri) {
      // YouTubeAudioDeck owns whether direct-proxy Web Audio or IFrame runs for YouTube tracks
      this.pause();
      this.activeTrack = track;
      this.directProxyMode = false;
      this.isMediaElementMode = false;
      this.positionSec = 0;
      this.isPlayingState = false;
      this.callbacks.onTimeUpdate?.(0);
      return;
    }

    const directAudioUrl = track.localObjectUrl || (allowPreviewFallback ? track.previewUrl : undefined) || undefined;
    this.directProxyMode = Boolean(
      directAudioUrl &&
        (directAudioUrl.startsWith('/api/lossless/') ||
          directAudioUrl.startsWith('/api/downloads/') ||
          directAudioUrl.startsWith('/api/local/')),
    );

    if (!directAudioUrl && !track.synthSpec) {
      this.pause();
      this.activeTrack = track;
      this.isMediaElementMode = false;
      this.positionSec = 0;
      this.isPlayingState = false;
      this.callbacks.onTimeUpdate?.(0);
      return;
    }

    const ctx = this.ensureContext();
    const active = this.getActiveDeck()!;
    const standby = this.getStandbyDeck()!;

    this.deckToken += 1;
    this.transition.beginTrack(this.deckToken);
    this.resetDeckSlot(standby, 0);

    if (useCrossmix && this.settings && this.settings.transitionMode !== 'off') {
      this.triggerCrossmixTransition(this.settings.crossmixStyleId, Math.min(2.4, this.settings.crossfadeDurationSec * 0.45));
    }

    this.activeTrack = track;
    this.positionSec = 0;
    this.synthStep = 0;
    this.isMediaElementMode = Boolean(directAudioUrl);

    if (this.isMediaElementMode && directAudioUrl) {
      active.track = track;
      active.streamUrl = directAudioUrl;
      active.ready = false;
      active.loudnessDb = null;
      active.gain.gain.setValueAtTime(1, ctx.currentTime);
      active.filter.frequency.setValueAtTime(20_000, ctx.currentTime);
      active.el.src = directAudioUrl;
      active.el.currentTime = 0;
      if (this.settings) {
        this.applyRateToElement(active.el, this.settings);
        this.applySettings(this.settings);
      }
      void active.el.play().catch(() => {});
      this.isPlayingState = true;
    } else if (track.synthSpec) {
      this.resetDeckSlot(active, 1);
      this.isPlayingState = true;
      this.lastTickMs = performance.now();
      this.startSynthClock();
      this.restartSynthScheduler();
      if (ctx.state === 'suspended') {
        void ctx.resume();
      }
    }
    this.callbacks.onTimeUpdate?.(0);
  }

  public play(): void {
    if (!this.activeTrack) return;
    if (this.activeTrack.youtubeVideoId && !this.directProxyMode) return;
    if (!this.isMediaElementMode && !this.activeTrack.synthSpec) return;

    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }
    this.isPlayingState = true;
    const active = this.getActiveDeck();
    if (this.isMediaElementMode && active) {
      void active.el.play().catch(() => {});
    } else if (this.activeTrack.synthSpec) {
      this.lastTickMs = performance.now();
      this.startSynthClock();
      this.restartSynthScheduler();
    }
  }

  public pause(): void {
    this.isPlayingState = false;
    this.stopSchedulers();
    this.stopCrossfadeLoop();
    if (this.transition.snapshot().crossfadeActive) {
      this.clearNextDeck();
    }
    if (this.decks) {
      try {
        this.decks.A.el.pause();
        this.decks.B.el.pause();
      } catch {
        // ignore
      }
    }
  }

  public seek(sec: number): void {
    if (!this.activeTrack) return;
    if (this.transition.snapshot().crossfadeActive) {
      this.clearNextDeck();
    }
    const active = this.getActiveDeck();
    const maxDur =
      active && Number.isFinite(active.el.duration) && active.el.duration > 1
        ? active.el.duration
        : this.activeTrack.durationSec || 3600;
    const clamped = Math.max(0, Math.min(maxDur, sec));
    this.positionSec = clamped;
    if (this.isMediaElementMode && active) {
      active.el.currentTime = clamped;
    }
    this.callbacks.onTimeUpdate?.(clamped);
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
    const active = this.getActiveDeck();
    if (!this.ctx || !active) return;
    const now = this.ctx.currentTime;
    const steps = 16;
    for (let i = 0; i <= steps; i++) {
      const p = i / steps;
      const t = now + p * durationSec;
      const curve = evaluateCrossmixCurve(styleId, 'incoming', p);
      const cutHz = Math.max(240, Math.min(20_000, curve.highCutHz));
      active.filter.frequency.setValueAtTime(cutHz, t);
      active.gain.gain.setValueAtTime(Math.max(0.18, curve.gain), t);
    }
    active.filter.frequency.setTargetAtTime(20_000, now + durationSec, 0.08);
    active.gain.gain.setTargetAtTime(1, now + durationSec, 0.08);
  }

  private startSynthClock(): void {
    if (this.clockTimerId !== null) clearInterval(this.clockTimerId);
    this.clockTimerId = setInterval(() => {
      if (!this.isPlayingState || !this.activeTrack || this.isMediaElementMode) return;
      const now = performance.now();
      const dtSec = ((now - this.lastTickMs) / 1000) * (this.settings?.tempo ?? 1);
      this.lastTickMs = now;
      this.positionSec += dtSec;
      if (this.positionSec >= this.activeTrack.durationSec) {
        this.positionSec = this.activeTrack.durationSec;
        this.callbacks.onTimeUpdate?.(this.positionSec);
        this.pause();
        this.callbacks.onEnded?.();
      } else {
        this.callbacks.onTimeUpdate?.(this.positionSec);
      }
    }, 100);
  }

  private restartSynthScheduler(): void {
    if (this.synthTimerId !== null) {
      clearInterval(this.synthTimerId);
      this.synthTimerId = null;
    }
    const spec = this.activeTrack?.synthSpec;
    if (!spec || !this.isPlayingState || this.isMediaElementMode) return;

    const tempo = this.settings?.tempo ?? 1;
    const sixteenthMs = (60 / (spec.bpm * tempo) / 4) * 1000;

    this.triggerSynthStep();
    this.synthTimerId = setInterval(() => {
      if (!this.isPlayingState || this.isMediaElementMode) return;
      this.triggerSynthStep();
    }, Math.max(55, sixteenthMs));
  }

  private triggerSynthStep(): void {
    const ctx = this.ctx;
    const bus = this.transitionBus;
    const spec = this.activeTrack?.synthSpec;
    if (!ctx || !bus || !spec || ctx.state !== 'running') return;

    const now = ctx.currentTime;
    const step16 = this.synthStep % 16;
    const barIndex = Math.floor(this.synthStep / 16) % spec.chordProgression.length;
    const chord = spec.chordProgression[barIndex];
    const pitchShift = this.settings?.pitchSemitones ?? 0;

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
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') return;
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
      clearInterval(this.synthTimerId);
      this.synthTimerId = null;
    }
    if (this.clockTimerId !== null) {
      clearInterval(this.clockTimerId);
      this.clockTimerId = null;
    }
  }

  public dispose(): void {
    this.stopSchedulers();
    this.stopCrossfadeLoop();
    this.detachCapturedStream();
    if (this.orbitRafId !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(this.orbitRafId);
      this.orbitRafId = null;
    }
    if (this.decks) {
      this.resetDeckSlot(this.decks.A, 0);
      this.resetDeckSlot(this.decks.B, 0);
      try {
        this.decks.A.source.disconnect();
        this.decks.B.source.disconnect();
        this.decks.A.gain.disconnect();
        this.decks.B.gain.disconnect();
      } catch {
        // ignore
      }
      this.decks = null;
    }
    this.directProxyMode = false;
    this.isMediaElementMode = false;
    this.isPlayingState = false;
    this.activeTrack = null;
    if (this.ctx) {
      try {
        void this.ctx.close();
      } catch {
        // ignore
      }
      this.ctx = null;
    }
  }
}

export const audioEngine = new YumaAudioEngine();
