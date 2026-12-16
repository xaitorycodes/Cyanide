/**
 * Ported from re.muwmix.yuma.playback.crossmix.CrossmixStyles
 * Evaluates beat-synchronized outgoing/incoming DSP transition curves.
 */

export type CrossmixRole = 'outgoing' | 'incoming';
export type CrossmixUse = 'Everyday' | 'Lift' | 'Fall' | 'Flavour';

export interface CrossmixStyleDef {
  id: string;
  label: string;
  description: string;
  needsBeatMatch: boolean;
  entersAtEnd: boolean;
  defaultBeats: number;
  use: CrossmixUse;
}

export interface FxCurvePoint {
  gain: number;
  lowCutHz: number;
  highCutHz: number;
  bassCut: number;
  reverbSend: number;
  pan: number;
}

export const OPEN_HZ = 20_000;

export const CROSSMIX_STYLES: CrossmixStyleDef[] = [
  {
    id: 'silk_blend',
    label: 'Silk Blend',
    description: 'Smooth equal-power handoff with gentle high-frequency rolloff after the bass swap.',
    needsBeatMatch: false,
    entersAtEnd: false,
    defaultBeats: 16,
    use: 'Everyday',
  },
  {
    id: 'bass_swap',
    label: 'Bass Swap',
    description: 'Club DJ low-end handoff: both decks run hot until the swap bar, then lows trade cleanly.',
    needsBeatMatch: true,
    entersAtEnd: false,
    defaultBeats: 16,
    use: 'Everyday',
  },
  {
    id: 'filter_sweep',
    label: 'Filter Sweep',
    description: 'Front-loaded low-pass sweep down to 300 Hz while the incoming deck opens from a high-pass.',
    needsBeatMatch: false,
    entersAtEnd: false,
    defaultBeats: 16,
    use: 'Everyday',
  },
  {
    id: 'high_pass_lift',
    label: 'High-Pass Lift',
    description: 'Rising resonant high-pass tension sweep with reverb wash into a crisp drop cut.',
    needsBeatMatch: false,
    entersAtEnd: true,
    defaultBeats: 8,
    use: 'Lift',
  },
  {
    id: 'echo_out',
    label: 'Echo Out',
    description: 'Clean outgoing beat cut that trails into rhythmic delay echoes as the next song lands.',
    needsBeatMatch: false,
    entersAtEnd: true,
    defaultBeats: 8,
    use: 'Everyday',
  },
  {
    id: 'reverb_wash',
    label: 'Reverb Wash',
    description: 'Lush frozen reverb tail dissolves the outgoing track while the incoming track rises out of the room.',
    needsBeatMatch: false,
    entersAtEnd: false,
    defaultBeats: 16,
    use: 'Flavour',
  },
  {
    id: 'tape_stop',
    label: 'Tape Stop',
    description: 'Analog pitch-down brake over the final bars before dropping cleanly into the next track.',
    needsBeatMatch: false,
    entersAtEnd: true,
    defaultBeats: 8,
    use: 'Fall',
  },
  {
    id: 'spatial_orbit',
    label: 'Spatial Orbit',
    description: 'Outgoing stereo field orbits wide into ambient space while the incoming deck arrives front-center.',
    needsBeatMatch: false,
    entersAtEnd: false,
    defaultBeats: 16,
    use: 'Flavour',
  },
  {
    id: 'vocal_handoff',
    label: 'Vocal Hand-off',
    description: 'Leaves vocal presence intact into a soft room tail while carving space for the next intro.',
    needsBeatMatch: false,
    entersAtEnd: true,
    defaultBeats: 8,
    use: 'Everyday',
  },
  {
    id: 'drop_cut',
    label: 'Drop Cut',
    description: 'Tight 2-beat high-pass lift directly into a beat-matched full-impact drop.',
    needsBeatMatch: true,
    entersAtEnd: true,
    defaultBeats: 8,
    use: 'Everyday',
  },
  {
    id: 'harmonic_glide',
    label: 'Harmonic Glide',
    description: 'Gradual midrange weave tuned for harmonically compatible keys with clean bass handover.',
    needsBeatMatch: true,
    entersAtEnd: false,
    defaultBeats: 16,
    use: 'Everyday',
  },
  {
    id: 'dampen',
    label: 'Dampen',
    description: 'Outgoing song recedes softly behind a warm acoustic wall while the next song enters clear in front.',
    needsBeatMatch: false,
    entersAtEnd: false,
    defaultBeats: 12,
    use: 'Everyday',
  },
];

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function ramp(x: number, a: number, b: number): number {
  if (b <= a) return x >= b ? 1 : 0;
  return clamp((x - a) / (b - a), 0, 1);
}

function smooth(x: number): number {
  const c = clamp(x, 0, 1);
  return c * c * (3 - 2 * c);
}

function fadeOut(x: number): number {
  return Math.cos((clamp(x, 0, 1) * Math.PI) / 2);
}

function fadeIn(x: number): number {
  return Math.sin((clamp(x, 0, 1) * Math.PI) / 2);
}

function sweep(t: number, from: number, to: number): number {
  if (t <= 0) return from;
  if (t >= 1) return to;
  const a = Math.max(20, from);
  const b = Math.max(20, to);
  const val = a * Math.pow(b / a, t);
  return to <= 0 && t >= 0.98 ? 0 : val;
}

function entryHighPass(p: number, topHz: number, openBy: number): number {
  const remaining = 1 - ramp(p, 0, openBy);
  if (remaining <= 0) return 0;
  return 20 * Math.pow(topHz / 20, Math.pow(remaining, 0.35));
}

/**
 * Evaluates normalized transition progress p in [0, 1] for a given style and role.
 */
export function evaluateCrossmixCurve(
  styleId: string,
  role: CrossmixRole,
  pRaw: number,
): FxCurvePoint {
  const p = clamp(pRaw, 0, 1);
  const style = CROSSMIX_STYLES.find((s) => s.id === styleId) ?? CROSSMIX_STYLES[0];
  const swapShare = style.entersAtEnd ? 1 : 0.5;
  const outgoing = role === 'outgoing';

  let gain = 1;
  let lowCutHz = 0;
  let highCutHz = OPEN_HZ;
  let reverbSend = 0;
  let pan = 0;

  switch (style.id) {
    case 'silk_blend':
      if (outgoing) {
        gain = p <= swapShare ? 1 : fadeOut(ramp(p, swapShare, 1));
        highCutHz = sweep(Math.pow(ramp(p, swapShare, 1), 0.8), OPEN_HZ, 1_600);
      } else {
        gain = fadeIn(ramp(p, 0, swapShare));
        lowCutHz = entryHighPass(p, 900, 0.8 * swapShare);
      }
      break;
    case 'bass_swap':
      if (outgoing) {
        gain = p <= swapShare ? 1 : fadeOut(ramp(p, swapShare, 1));
        highCutHz = sweep(ramp(p, 0.3, 1), OPEN_HZ, 2_200);
      } else {
        gain = fadeIn(ramp(p, 0, swapShare));
        lowCutHz = entryHighPass(p, 520, 0.9 * swapShare);
      }
      break;
    case 'filter_sweep':
      if (outgoing) {
        highCutHz = sweep(Math.pow(p, 0.6), OPEN_HZ, 300);
        gain = fadeOut(ramp(p, 0.6, 1));
      } else {
        lowCutHz = entryHighPass(p, 1_200, 0.6);
        gain = fadeIn(ramp(p, 0, 0.5));
      }
      break;
    case 'high_pass_lift':
      if (outgoing) {
        lowCutHz = sweep(Math.pow(p, 1.4), 20, 1_900);
        reverbSend = 0.25 * p;
        gain = 1 - ramp(p, 0.92, 1);
      } else {
        gain = fadeIn(ramp(p, 0.9, 1));
      }
      break;
    case 'echo_out':
    case 'vocal_handoff':
      if (outgoing) {
        reverbSend = 0.65 * ramp(p, 0.55, 0.95);
        highCutHz = sweep(ramp(p, 0.6, 1), OPEN_HZ, 3_200);
        gain = 1 - ramp(p, 0.82, 1);
      } else {
        gain = fadeIn(ramp(p, 0.78, 1));
        lowCutHz = sweep(ramp(p, 0.78, 1), 400, 0);
      }
      break;
    case 'reverb_wash':
      if (outgoing) {
        reverbSend = 0.92 * smooth(p);
        highCutHz = sweep(ramp(p, 0.3, 1), OPEN_HZ, 2_200);
        gain = fadeOut(ramp(p, 0.15, 0.9));
      } else {
        gain = fadeIn(ramp(p, 0.35, 1));
        highCutHz = sweep(ramp(p, 0.35, 1), 1_200, OPEN_HZ);
        reverbSend = 0.3 * (1 - ramp(p, 0.6, 1));
      }
      break;
    case 'tape_stop':
      if (outgoing) {
        highCutHz = sweep(ramp(p, 0.5, 1), OPEN_HZ, 1_400);
        gain = 1 - ramp(p, 0.85, 1);
      } else {
        gain = fadeIn(ramp(p, 0.88, 1));
      }
      break;
    case 'spatial_orbit':
      if (outgoing) {
        pan = Math.sin(p * Math.PI * 2) * 0.85;
        reverbSend = 0.55 * ramp(p, 0.2, 1);
        gain = fadeOut(ramp(p, 0.3, 1));
      } else {
        pan = -0.75 * (1 - smooth(ramp(p, 0.2, 1)));
        gain = fadeIn(ramp(p, 0.15, 0.9));
      }
      break;
    case 'drop_cut':
      if (outgoing) {
        lowCutHz = sweep(ramp(p, 0.7, 1), 20, 650);
        gain = 1 - ramp(p, 0.94, 1);
      } else {
        gain = fadeIn(ramp(p, 0.93, 1));
      }
      break;
    case 'harmonic_glide':
      if (outgoing) {
        highCutHz = sweep(ramp(p, 0.4, 1), OPEN_HZ, 8_000);
        gain = p <= swapShare ? 1 : fadeOut(ramp(p, swapShare, 1));
      } else {
        gain = fadeIn(ramp(p, 0, swapShare));
        lowCutHz = entryHighPass(p, 320, 0.8 * swapShare);
      }
      break;
    case 'dampen':
      if (outgoing) {
        const d = 0.85 * smooth(ramp(p, 0, 0.4));
        highCutHz = sweep(Math.pow(d, 0.85), OPEN_HZ, 950);
        reverbSend = 0.3 * d;
        gain = Math.pow(10, (-10 * d) / 20) * fadeOut(ramp(p, 0.4, 1));
      } else {
        gain = fadeIn(ramp(p, 0, 0.35));
        lowCutHz = entryHighPass(p, 500, 0.45);
      }
      break;
  }

  const handed = style.entersAtEnd ? (p >= 0.95 ? 1 : 0) : ramp(p, swapShare - 0.08, swapShare);
  const bassCut = outgoing ? handed : 1 - handed;

  return { gain, lowCutHz, highCutHz, bassCut, reverbSend, pan };
}
