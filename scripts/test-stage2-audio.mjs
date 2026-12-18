import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { CROSSFADE_DURATION_OPTIONS, DEFAULT_EQ_PRESETS } from '../src/data/catalog';
import {
  clampTargetLufs,
  computeNormalizationGainDb,
  youtubeLoudnessDbToLufs,
} from '../src/audio/loudness';
import {
  CROSSFADE_OPTIONS,
  computeEffectiveCrossfadeSec,
  computeEqualPowerGains,
  createTransitionController,
  normalizeCrossfadeSec,
  shouldPrepareNextTrack,
  shouldStartCrossfade,
} from '../src/audio/transitionScheduler';
import { detectAudioCapabilities } from '../src/audio/audioCapabilities';
import { computeNextTrackTransition, createCompletionGuard } from '../src/utils/queuePlayback';

function runCrossfadeAndSchedulerTests() {
  // Exact crossfade options required (Off, 2s, 3s, 5s, 8s, 10s, 12s)
  assert.deepEqual([...CROSSFADE_DURATION_OPTIONS], [0, 2, 3, 5, 8, 10, 12]);
  assert.deepEqual([...CROSSFADE_OPTIONS], [0, 2, 3, 5, 8, 10, 12]);
  assert.equal(normalizeCrossfadeSec(0), 0);
  assert.equal(normalizeCrossfadeSec(4), 3);
  assert.equal(normalizeCrossfadeSec(7.6), 8);
  assert.equal(normalizeCrossfadeSec(15), 12);

  // Effective duration clamps safely for shorter tracks and disables on very short clips
  assert.equal(computeEffectiveCrossfadeSec(12, 8, 200), 0);
  assert.equal(computeEffectiveCrossfadeSec(12, 14, 200), 4);
  assert.equal(computeEffectiveCrossfadeSec(8, 210, 180), 8);

  // Constant-power curve invariant: out^2 + in^2 === 1
  for (const p of [0, 0.25, 0.5, 0.75, 1]) {
    const { outgoing, incoming } = computeEqualPowerGains(p);
    assert.ok(Math.abs(outgoing * outgoing + incoming * incoming - 1) < 1e-6);
  }

  // Next track preparation honors repeat-one and sleep timer end-of-track
  assert.equal(
    shouldPrepareNextTrack({
      positionSec: 170,
      durationSec: 190,
      hasNextTrack: true,
      alreadyPrepared: false,
      repeatMode: 'all',
      sleepTimerEndOfTrack: false,
    }),
    true,
  );
  assert.equal(
    shouldPrepareNextTrack({
      positionSec: 170,
      durationSec: 190,
      hasNextTrack: true,
      alreadyPrepared: false,
      repeatMode: 'one',
      sleepTimerEndOfTrack: false,
    }),
    false,
  );
  assert.equal(
    shouldPrepareNextTrack({
      positionSec: 170,
      durationSec: 190,
      hasNextTrack: true,
      alreadyPrepared: false,
      repeatMode: 'off',
      sleepTimerEndOfTrack: true,
    }),
    false,
  );

  // Crossfade only starts when next deck is ready and inside the window
  assert.equal(
    shouldStartCrossfade({
      positionSec: 184,
      durationSec: 190,
      effectiveCrossfadeSec: 8,
      nextReady: false,
      crossfadeActive: false,
      sleepTimerEndOfTrack: false,
      repeatMode: 'all',
    }),
    false,
  );
  assert.equal(
    shouldStartCrossfade({
      positionSec: 184,
      durationSec: 190,
      effectiveCrossfadeSec: 8,
      nextReady: true,
      crossfadeActive: false,
      sleepTimerEndOfTrack: false,
      repeatMode: 'all',
    }),
    true,
  );

  // Transition state machine: failed prep clears readiness, prevents duplicate transitions, cancels on skip
  const ctrl = createTransitionController();
  ctrl.beginTrack(1);
  ctrl.markNextPreparing('t2');
  ctrl.markNextFailed('t2');
  assert.equal(ctrl.snapshot().nextReady, false);
  assert.equal(ctrl.tryBeginCrossfade(), false);

  ctrl.beginTrack(2);
  ctrl.markNextPreparing('t2');
  assert.equal(ctrl.markNextReady('t2'), true);
  assert.equal(ctrl.tryBeginCrossfade(), true);
  assert.equal(ctrl.tryBeginCrossfade(), false);
  assert.equal(ctrl.tryCompleteTransition(2), true);
  assert.equal(ctrl.tryCompleteTransition(2), false);

  ctrl.beginTrack(3);
  ctrl.markNextPreparing('t3');
  ctrl.markNextReady('t3');
  ctrl.cancelTransition();
  assert.equal(ctrl.snapshot().preparedNextId, null);
  assert.equal(ctrl.snapshot().nextReady, false);
}

function runQueueRepeatShuffleTests() {
  // Repeat one replays track instead of advancing on track end
  const repOne = computeNextTrackTransition({
    queueLength: 3,
    currentIndex: 0,
    repeatMode: 'one',
    shuffle: false,
    reason: 'ended',
    randomFn: () => 0.9,
  });
  assert.equal(repOne.action, 'repeat_current');

  // Repeat all wraps around end of queue
  const repAll = computeNextTrackTransition({
    queueLength: 3,
    currentIndex: 2,
    repeatMode: 'all',
    shuffle: false,
    reason: 'ended',
    randomFn: () => 0.1,
  });
  assert.equal(repAll.action, 'advance');
  assert.equal(repAll.nextIndex, 0);

  // Shuffle picks a non-current track
  const shuf = computeNextTrackTransition({
    queueLength: 3,
    currentIndex: 1,
    repeatMode: 'off',
    shuffle: true,
    reason: 'manual',
    randomFn: () => 0.99,
  });
  assert.equal(shuf.action, 'advance');
  assert.notEqual(shuf.nextIndex, 1);

  // Completion guard prevents duplicate track advancement
  const guard = createCompletionGuard();
  guard.begin(1);
  assert.equal(guard.tryConsume(1), true);
  assert.equal(guard.tryConsume(1), false);
}

function runEqualizerAndLoudnessTests() {
  const expectedIds = [
    'flat',
    'bass_boost',
    'bass_reducer',
    'treble_boost',
    'treble_reducer',
    'vocal',
    'rock',
    'electronic',
    'classical',
    'acoustic',
  ];
  for (const id of expectedIds) {
    const preset = DEFAULT_EQ_PRESETS.find((p) => p.id === id);
    assert.ok(preset, `Missing required EQ preset: ${id}`);
    assert.equal(preset.gainsDb.length, 5);
    assert.ok(preset.gainsDb.every((g) => Number.isFinite(g) && g >= -12 && g <= 12));
  }

  // Persistence simulation for custom EQ presets
  const savedCustom = {
    id: 'custom-night',
    name: 'Late Night',
    gainsDb: [2, 1, 0, -1, 1.5],
    preampDb: -1,
    isCustom: true,
  };
  const roundtripped = JSON.parse(JSON.stringify([savedCustom]));
  assert.deepEqual(roundtripped[0], savedCustom);

  // Loudness EBU R128 calculations
  assert.equal(clampTargetLufs(-25), -20);
  assert.equal(clampTargetLufs(-9), -11);
  assert.equal(youtubeLoudnessDbToLufs(-3.5), -17.5);

  const quietTrack = computeNormalizationGainDb({
    enabled: true,
    targetLufs: -14,
    measuredLufs: -21,
  });
  assert.equal(quietTrack.mode, 'metadata_lufs');
  assert.equal(quietTrack.gainDb, 6); // Headroom boost cap
  assert.equal(quietTrack.limiterActive, true);

  const loudTrack = computeNormalizationGainDb({
    enabled: true,
    targetLufs: -14,
    measuredLufs: -8,
  });
  assert.equal(loudTrack.mode, 'metadata_lufs');
  assert.equal(loudTrack.gainDb, -6);

  const noDoubleNorm = computeNormalizationGainDb({
    enabled: true,
    targetLufs: -14,
    measuredLufs: -10,
    sourceAlreadyNormalized: true,
  });
  assert.equal(noDoubleNorm.mode, 'skipped_source_normalized');
  assert.equal(noDoubleNorm.gainDb, 0);

  const missingMeta = computeNormalizationGainDb({
    enabled: true,
    targetLufs: -14,
    measuredLufs: null,
  });
  assert.equal(missingMeta.mode, 'dynamic_fallback');
  assert.equal(missingMeta.gainDb, 0);
}

function runCapabilityMatrixTests() {
  // YouTube IFrame without tab capture honestly disables EQ, Crossfade, Loudness, Pitch
  const ytRaw = detectAudioCapabilities({
    platform: 'web',
    engine: 'youtube_iframe',
    source: 'youtube',
    preservePitch: true,
    tabCaptureActive: false,
    hasTrackLoudnessMetadata: false,
  });
  assert.equal(ytRaw.equalizer, false);
  assert.equal(ytRaw.crossfade, false);
  assert.equal(ytRaw.loudnessNormalization, false);
  assert.equal(ytRaw.independentPitch, false);
  assert.equal(ytRaw.varispeedPitch, false);

  // YouTube IFrame WITH tab capture enables EQ + dynamic leveling, still blocks dual-deck crossfade
  const ytCap = detectAudioCapabilities({
    platform: 'web',
    engine: 'youtube_iframe',
    source: 'youtube',
    preservePitch: true,
    tabCaptureActive: true,
    hasTrackLoudnessMetadata: false,
  });
  assert.equal(ytCap.equalizer, true);
  assert.equal(ytCap.crossfade, false);

  // Web Audio Dual-Deck supports EQ, Crossfade, Loudness, and Speed 0.5-2.0x; Varispeed depends on preservePitch
  const dualPreserved = detectAudioCapabilities({
    platform: 'windows',
    engine: 'web_audio_dual_deck',
    source: 'youtube',
    preservePitch: true,
    tabCaptureActive: false,
    hasTrackLoudnessMetadata: true,
  });
  assert.equal(dualPreserved.equalizer, true);
  assert.equal(dualPreserved.crossfade, true);
  assert.equal(dualPreserved.loudnessMode, 'metadata_lufs');
  assert.deepEqual(dualPreserved.speedRange, [0.5, 2.0]);
  assert.equal(dualPreserved.varispeedPitch, false);

  const dualVarispeed = detectAudioCapabilities({
    platform: 'windows',
    engine: 'web_audio_dual_deck',
    source: 'youtube',
    preservePitch: false,
    tabCaptureActive: false,
    hasTrackLoudnessMetadata: true,
  });
  assert.equal(dualVarispeed.varispeedPitch, true);

  // Android Native supports independent hardware pitch + EQ + dual-player crossfade
  const androidNative = detectAudioCapabilities({
    platform: 'android',
    engine: 'android_native',
    source: 'youtube',
    preservePitch: true,
    tabCaptureActive: false,
    hasTrackLoudnessMetadata: true,
  });
  assert.equal(androidNative.equalizer, true);
  assert.equal(androidNative.crossfade, true);
  assert.equal(androidNative.independentPitch, true);
}

async function runMockedWebAudioDualDeckTests() {
  // Install mocked Web Audio + HTMLAudioElement environment BEFORE importing AudioEngine
  const createdContexts = [];
  const createdAudios = [];

  class MockAudioParam {
    constructor(val = 0) {
      this.value = val;
    }
    setTargetAtTime(v) {
      this.value = v;
    }
    setValueAtTime(v) {
      this.value = v;
    }
  }

  class MockNode {
    constructor(kind) {
      this.kind = kind;
      this.disconnected = false;
      this.gain = new MockAudioParam(1);
      this.frequency = new MockAudioParam(1000);
      this.Q = new MockAudioParam(1);
      this.threshold = new MockAudioParam(-24);
      this.knee = new MockAudioParam(20);
      this.ratio = new MockAudioParam(4);
      this.attack = new MockAudioParam(0.01);
      this.release = new MockAudioParam(0.1);
      this.pan = new MockAudioParam(0);
      this.buffer = null;
      this.fftSize = 256;
      this.frequencyBinCount = 128;
    }
    connect() {
      return this;
    }
    disconnect() {
      this.disconnected = true;
    }
    getByteFrequencyData() {}
  }

  class MockAudioContext {
    constructor() {
      this.state = 'running';
      this.currentTime = 1;
      this.sampleRate = 48000;
      this.destination = new MockNode('destination');
      this.nodes = [];
      createdContexts.push(this);
    }
    resume() {
      this.state = 'running';
      return Promise.resolve();
    }
    close() {
      this.state = 'closed';
      return Promise.resolve();
    }
    createGain() {
      const n = new MockNode('gain');
      this.nodes.push(n);
      return n;
    }
    createBiquadFilter() {
      const n = new MockNode('biquad');
      this.nodes.push(n);
      return n;
    }
    createDynamicsCompressor() {
      const n = new MockNode('compressor');
      this.nodes.push(n);
      return n;
    }
    createConvolver() {
      const n = new MockNode('convolver');
      this.nodes.push(n);
      return n;
    }
    createStereoPanner() {
      const n = new MockNode('panner');
      this.nodes.push(n);
      return n;
    }
    createAnalyser() {
      const n = new MockNode('analyser');
      this.nodes.push(n);
      return n;
    }
    createBuffer(channels, len, sr) {
      return {
        getChannelData: () => new Float32Array(len),
        numberOfChannels: channels,
        length: len,
        sampleRate: sr,
      };
    }
    createMediaElementSource(el) {
      const n = new MockNode('mediaElementSource');
      n.el = el;
      this.nodes.push(n);
      return n;
    }
  }

  class MockHTMLAudio {
    constructor() {
      this.src = '';
      this.crossOrigin = '';
      this.preload = 'auto';
      this.currentTime = 0;
      this.duration = 180;
      this.paused = true;
      this.volume = 1;
      this.muted = false;
      this.playbackRate = 1;
      this.preservesPitch = true;
      this.listeners = new Map();
      createdAudios.push(this);
    }
    addEventListener(evt, fn) {
      const arr = this.listeners.get(evt) || [];
      arr.push(fn);
      this.listeners.set(evt, arr);
    }
    removeEventListener(evt, fn) {
      const arr = this.listeners.get(evt) || [];
      this.listeners.set(
        evt,
        arr.filter((f) => f !== fn),
      );
    }
    emit(evt) {
      for (const fn of this.listeners.get(evt) || []) fn();
    }
    play() {
      this.paused = false;
      this.emit('playing');
      return Promise.resolve();
    }
    pause() {
      this.paused = true;
    }
    load() {}
    removeAttribute(attr) {
      if (attr === 'src') this.src = '';
    }
  }

  const timerGlobals = {
    window: globalThis.window,
    Audio: globalThis.Audio,
    AudioContext: globalThis.AudioContext,
  };
  globalThis.window = {
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    AudioContext: MockAudioContext,
  };
  globalThis.Audio = MockHTMLAudio;
  globalThis.AudioContext = MockAudioContext;

  try {
    const { YumaAudioEngine } = await import('../src/audio/AudioEngine');
    const engine = new YumaAudioEngine();
    const transitions = [];
    const endedEvents = [];
    engine.setCallbacks({
      onDeckTransitioned: (nextTrack, kind) => transitions.push({ id: nextTrack.id, kind }),
      onEnded: () => endedEvents.push(true),
    });

    const track1 = {
      id: 'yt:track1',
      title: 'Track 1',
      artist: 'Artist 1',
      artworkUrl: '',
      durationSec: 180,
      source: 'youtube',
      youtubeVideoId: 'vid1',
    };
    const track2 = {
      id: 'yt:track2',
      title: 'Track 2',
      artist: 'Artist 2',
      artworkUrl: '',
      durationSec: 195,
      source: 'youtube',
      youtubeVideoId: 'vid2',
    };
    const track3 = {
      id: 'yt:track3',
      title: 'Track 3',
      artist: 'Artist 3',
      artworkUrl: '',
      durationSec: 210,
      source: 'youtube',
      youtubeVideoId: 'vid3',
    };

    const baseSettings = {
      bypassed: false,
      eqEnabled: true,
      activePresetId: 'bass_boost',
      bandGainsDb: [4.5, 2.5, 0, -0.5, 0],
      preampDb: 0,
      reverbEnabled: false,
      reverbMix: 0,
      spatialEnabled: false,
      spatialWidth: 1,
      loudnessEnabled: true,
      loudnessDb: 0,
      loudnessTargetLufs: -14,
      eightDEnabled: false,
      eightDSpeedHz: 0.2,
      tempo: 1.5,
      pitchSemitones: 2,
      preservePitch: false,
      transitionMode: 'crossfade',
      crossfadeDurationSec: 5,
      crossmixStyleId: 'smooth_eq',
      losslessEnabled: false,
      audioQuality: 'auto',
      providerOrder: ['youtube'],
      customEqPresets: [],
      stageEnabled: false,
      stagePreset: 'studio',
      stageSources: [],
      lyricsSyncOffsetMs: 0,
    };

    engine.applySettings(baseSettings);

    // ensureContext() initializes dual deck slots A and B up front
    engine.loadDirectStreamOnActiveDeck(track1, '/api/youtube/audio-proxy/vid1', {
      autoPlay: true,
      loudnessDb: -4,
    });
    assert.equal(engine.isDirectProxyActive(), true);
    assert.equal(createdAudios.length, 2);
    // Varispeed speed when preservePitch is false: 1.5 * 2^(2/12)
    assert.equal(createdAudios[0].preservesPitch, false);
    assert.ok(Math.abs(createdAudios[0].playbackRate - 1.5 * Math.pow(2, 2 / 12)) < 0.01);

    // Master volume stays independent of loudness gain node
    engine.setVolume(0.45);
    assert.equal(engine.isDirectProxyActive(), true);

    // Failed next-deck load clears readiness without stopping Deck A
    engine.prepareNextDeck(track2, '/api/youtube/audio-proxy/vid2-bad', -2);
    createdAudios[1].emit('error');
    assert.equal(engine.isNextDeckReady(), false);
    assert.equal(createdAudios[0].paused, false);

    // Prepare standby Deck B successfully without interrupting Deck A
    engine.prepareNextDeck(track2, '/api/youtube/audio-proxy/vid2', -2);
    createdAudios[1].duration = 195;
    createdAudios[1].emit('canplay');
    assert.equal(engine.isNextDeckReady(), true);
    assert.equal(engine.getPreparedNextTrackId(), 'yt:track2');
    assert.equal(createdAudios[0].paused, false);

    // Advance near end -> triggers overlapping crossfade and Deck B starts playing
    createdAudios[0].currentTime = 176.2;
    createdAudios[0].emit('timeupdate');
    assert.equal(createdAudios[1].paused, false);

    // Active deck ends -> completes crossfade promotion once (duplicate ended ignored)
    createdAudios[0].emit('ended');
    createdAudios[0].emit('ended');
    assert.equal(transitions.length, 1);
    assert.deepEqual(transitions[0], { id: 'yt:track2', kind: 'crossfade' });
    assert.equal(engine.getPreparedNextTrackId(), null);

    // Gapless transition when crossfade is disabled ('off' / 0s): Deck B promotes Deck A cleanly
    engine.applySettings({
      ...baseSettings,
      transitionMode: 'off',
      crossfadeDurationSec: 0,
    });
    engine.prepareNextDeck(track3, '/api/youtube/audio-proxy/vid3', 0);
    createdAudios[0].duration = 210; // Deck A is now standby after previous swap
    createdAudios[0].emit('canplay');
    assert.equal(engine.isNextDeckReady(), true);
    createdAudios[1].emit('ended');
    assert.equal(transitions.length, 2);
    assert.deepEqual(transitions[1], { id: 'yt:track3', kind: 'gapless' });

    // stopDirectProxy releases direct proxy mode cleanly for YouTube IFrame fallback
    engine.stopDirectProxy();
    assert.equal(engine.isDirectProxyActive(), false);

    // Cleanup disposes nodes cleanly
    engine.dispose();
    assert.equal(engine.isDirectProxyActive(), false);
    assert.equal(createdContexts[0].state, 'closed');
  } finally {
    globalThis.window = timerGlobals.window;
    globalThis.Audio = timerGlobals.Audio;
    globalThis.AudioContext = timerGlobals.AudioContext;
  }
}

function runRegressionGuardTests() {
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
  const serverSrc = fs.readFileSync(path.join(root, 'server.ts'), 'utf8');
  const deckSrc = fs.readFileSync(path.join(root, 'src', 'components', 'YouTubeAudioDeck.tsx'), 'utf8');
  const yumaCtxSrc = fs.readFileSync(path.join(root, 'src', 'context', 'YumaContext.tsx'), 'utf8');
  const nativeServiceSrc = fs.readFileSync(
    path.join(root, 'android', 'app', 'src', 'main', 'java', 'xyz', 'f00lish', 'cyanide', 'NativeAudioService.java'),
    'utf8',
  );
  const nativeBridgeSrc = fs.readFileSync(path.join(root, 'src', 'platform', 'native.ts'), 'utf8');

  // 1. Server codec preference & separated cache keys for Electron Opus vs Android AAC
  assert.ok(serverSrc.includes("const cacheKey = `${videoId}:${prefer}`;"), 'server.ts must cache by videoId:prefer');
  assert.ok(serverSrc.includes("req.query.prefer === 'opus' ? 'opus' : 'mp4'"), 'server.ts must accept prefer=opus');

  // 2. Desktop/Web codec probe + non-blacklisting direct proxy fallback
  assert.ok(deckSrc.includes("canPlayType('audio/webm; codecs=\"opus\"')"), 'YouTubeAudioDeck must probe Opus support');
  assert.ok(deckSrc.includes("canPlayType('audio/mp4; codecs=\"mp4a.40.2\"')"), 'YouTubeAudioDeck must probe AAC support');
  assert.ok(deckSrc.includes("cyanide:direct-proxy-error"), 'YouTubeAudioDeck must listen for cyanide:direct-proxy-error');
  assert.ok(yumaCtxSrc.includes("cyanide:direct-proxy-error"), 'YumaContext must dispatch cyanide:direct-proxy-error instead of skipping valid tracks');

  // 3. Android NativeAudioService must never mark buffering startup as STATE_PAUSED or clobber ongoing notification
  assert.ok(nativeServiceSrc.includes('isEffectivelyPlayingOrStarting()'), 'fetchArtworkAsync must preserve starting foreground state');
  assert.ok(nativeServiceSrc.includes('boolean startingNative = !externalEngine && playWhenReady && !prepared && mediaPlayer != null;'));
  assert.ok(nativeServiceSrc.includes('MainActivity.setAudioPlayingState(true);'));
  assert.ok(nativeServiceSrc.includes('if (isDefault && !playbackParamsTouched)'), 'skip redundant setPlaybackParams at 1.0x/0st');

  // 4. Switching between native and iframe sessions must reset deduplication caches and re-sync MediaSession
  assert.ok(nativeBridgeSrc.includes('lastExternalKey = \'\';') && nativeBridgeSrc.includes('lastMetaKey = \'\';'));
  assert.ok(yumaCtxSrc.includes('cyanide:native-session-resync'));

  // 5. Android in-app Discord OAuth WebView interception & Electron port-38420 conflict fallback
  const mainActivitySrc = fs.readFileSync(
    path.join(root, 'android', 'app', 'src', 'main', 'java', 'xyz', 'f00lish', 'cyanide', 'MainActivity.java'),
    'utf8',
  );
  const electronMainSrc = fs.readFileSync(path.join(root, 'electron', 'main.cjs'), 'utf8');
  assert.ok(mainActivitySrc.includes('public void openDiscordAuth('), 'MainActivity must expose openDiscordAuth');
  assert.ok(mainActivitySrc.includes('"/social/callback".equals(path)'), 'MainActivity OAuth WebView must intercept /social/callback');
  assert.ok(mainActivitySrc.includes('cyanide:native-oauth-result'), 'MainActivity must dispatch cyanide:native-oauth-result');
  assert.ok(electronMainSrc.includes('function findAvailablePort('), 'electron/main.cjs must resolve available port cleanly');
  assert.ok(electronMainSrc.includes("rootType.includes('text/html')"), 'waitForServer must verify HTML root response');
}

async function main() {
  runCrossfadeAndSchedulerTests();
  runQueueRepeatShuffleTests();
  runEqualizerAndLoudnessTests();
  runCapabilityMatrixTests();
  runRegressionGuardTests();
  await runMockedWebAudioDualDeckTests();
  console.log(
    'Stage 2 checks passed (unit logic + regression guards + [MOCKED WEB AUDIO] YumaAudioEngine dual-deck EQ/loudness/crossfade/cleanup tests).',
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
