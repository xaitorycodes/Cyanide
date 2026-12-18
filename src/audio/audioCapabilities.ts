import type { AudioCapabilities, AudioSourceKind, PlaybackEngineKind } from '../types/music';

export interface CapabilityDetectionInput {
  platform: 'windows' | 'mac' | 'android' | 'web';
  engine: PlaybackEngineKind;
  source: AudioSourceKind | 'none';
  preservePitch: boolean;
  tabCaptureActive: boolean;
  hasTrackLoudnessMetadata: boolean;
}

export function detectAudioCapabilities(input: CapabilityDetectionInput): AudioCapabilities {
  const { platform, engine, source, preservePitch, tabCaptureActive, hasTrackLoudnessMetadata } = input;
  const loudnessMode: AudioCapabilities['loudnessMode'] = hasTrackLoudnessMetadata
    ? 'metadata_lufs'
    : 'dynamic_fallback';

  if (engine === 'web_audio_dual_deck') {
    return {
      platform,
      engine,
      source,
      gapless: true,
      crossfade: true,
      equalizer: true,
      loudnessNormalization: true,
      loudnessMode,
      playbackSpeed: true,
      speedRange: [0.5, 2.0],
      independentPitch: false,
      varispeedPitch: !preservePitch,
      reverbAndSpatial: true,
      reasons: {
        pitch: preservePitch
          ? 'Turn off Preserve Pitch to shift pitch with speed (varispeed). Browser HTMLAudio cannot shift pitch independently of speed.'
          : 'Varispeed pitch active (adjusts pitch together with playback rate).',
      },
    };
  }

  if (engine === 'android_native') {
    return {
      platform,
      engine,
      source,
      gapless: true,
      crossfade: true,
      equalizer: true,
      loudnessNormalization: true,
      loudnessMode,
      playbackSpeed: true,
      speedRange: [0.5, 2.0],
      independentPitch: true,
      varispeedPitch: false,
      reverbAndSpatial: false,
      reasons: {
        fx: 'Android background MediaPlayer runs hardware EQ, LoudnessEnhancer, and PlaybackParams speed/pitch; Web Audio 8D & convolution reverb are desktop/web only.',
      },
    };
  }

  if (engine === 'electron_iframe_dsp') {
    return {
      platform,
      engine,
      source,
      gapless: false,
      crossfade: false,
      equalizer: true,
      loudnessNormalization: true,
      loudnessMode: 'dynamic_fallback',
      playbackSpeed: true,
      speedRange: [0.5, 2.0],
      independentPitch: false,
      varispeedPitch: !preservePitch,
      reverbAndSpatial: true,
      reasons: {
        gapless: 'This track fell back to single YouTube IFrame playback; gapless & overlapping crossfade require direct stream playback.',
        crossfade: 'Overlapping crossfade is unavailable during single YouTube IFrame fallback.',
        loudness: 'YouTube IFrame manages its own loudness normalization; dynamic limiter protects output headroom.',
        pitch: preservePitch
          ? 'Turn off Preserve Pitch for varispeed pitch shift.'
          : 'Varispeed pitch active.',
      },
    };
  }

  if (engine === 'youtube_iframe') {
    return {
      platform,
      engine,
      source,
      gapless: false,
      crossfade: false,
      equalizer: tabCaptureActive,
      loudnessNormalization: tabCaptureActive,
      loudnessMode: tabCaptureActive ? 'dynamic_fallback' : 'unsupported',
      playbackSpeed: true,
      speedRange: [0.5, 2.0],
      independentPitch: false,
      varispeedPitch: false,
      reverbAndSpatial: tabCaptureActive,
      reasons: {
        gapless: 'Single YouTube IFrame fallback cannot overlap two streams.',
        crossfade: 'Single YouTube IFrame fallback cannot crossfade between two tracks.',
        equalizer: tabCaptureActive
          ? undefined
          : 'Cross-origin YouTube IFrame audio blocks Web Audio EQ unless direct audio proxy is used or Tab Audio Capture is connected.',
        loudness: tabCaptureActive
          ? 'Tab capture dynamic leveling active.'
          : 'Loudness processing is blocked on cross-origin YouTube IFrame without Tab Audio Capture.',
        pitch: 'Cross-origin YouTube IFrame restricts playback rate steps and does not support pitch shifting.',
        fx: tabCaptureActive
          ? undefined
          : 'Connect Tab Audio Capture or use a direct proxy stream for Reverb and Spatial FX.',
      },
    };
  }

  return {
    platform,
    engine: 'idle',
    source,
    gapless: true,
    crossfade: true,
    equalizer: true,
    loudnessNormalization: true,
    loudnessMode: 'dynamic_fallback',
    playbackSpeed: true,
    speedRange: [0.5, 2.0],
    independentPitch: platform === 'android',
    varispeedPitch: platform !== 'android' && !preservePitch,
    reverbAndSpatial: platform !== 'android',
    reasons: {},
  };
}
