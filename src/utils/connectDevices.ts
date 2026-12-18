import { getAndroidConnectedAudioOutput, isNativeApp } from '../platform/native';
import type { RepeatMode, Track } from '../types/music';
import { livePayloadToTrack } from './liveTrack';

export type ConnectDeviceType = 'desktop' | 'mobile' | 'web';

export interface ConnectDevice {
  deviceId: string;
  name: string;
  deviceType: ConnectDeviceType;
  isActive: boolean;
  isPlaying: boolean;
  volume: number;
  videoId: string | null;
  trackId: string | null;
  title: string | null;
  artist: string | null;
  album: string | null;
  artworkUrl: string | null;
  durationSec: number;
  positionSec: number;
  shuffle: boolean;
  repeatMode: RepeatMode;
  audioOutputName?: string | null;
  audioOutputType?: 'bluetooth' | 'wired' | null;
  lastSeen: number;
}

export type ConnectCommandName =
  | 'play'
  | 'pause'
  | 'toggle'
  | 'next'
  | 'prev'
  | 'seek'
  | 'volume'
  | 'shuffle'
  | 'repeat'
  | 'play_track';

export interface ConnectCommand {
  id: string;
  senderDeviceId: string;
  command: ConnectCommandName;
  payload: Record<string, unknown> | null;
  createdAt: number;
}

export interface LocalDeviceIdentity {
  deviceId: string;
  name: string;
  deviceType: ConnectDeviceType;
  audioOutputName?: string | null;
  audioOutputType?: 'bluetooth' | 'wired' | null;
}

const DEVICE_ID_STORAGE_KEY = 'cyanide_device_id_v1';

export function getOrCreateLocalDeviceId(): string {
  try {
    const existing = window.localStorage.getItem(DEVICE_ID_STORAGE_KEY);
    if (existing && /^[A-Za-z0-9_-]{6,64}$/.test(existing)) return existing;
    const rand =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID().replace(/-/g, '').slice(0, 20)
        : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    const id = `cy_${rand}`;
    window.localStorage.setItem(DEVICE_ID_STORAGE_KEY, id);
    return id;
  } catch {
    return `cy_${Math.random().toString(36).slice(2, 14)}`;
  }
}

export async function resolveLocalDeviceIdentity(): Promise<LocalDeviceIdentity> {
  const deviceId = getOrCreateLocalDeviceId();
  try {
    if (typeof window !== 'undefined' && window.yumaDesktop?.getDeviceInfo) {
      const [info, audioOut] = await Promise.all([
        window.yumaDesktop.getDeviceInfo(),
        window.yumaDesktop.getAudioOutputInfo?.().catch(() => null) ?? Promise.resolve(null),
      ]);
      if (info?.name) {
        return {
          deviceId,
          name: info.name,
          deviceType: 'desktop',
          audioOutputName: audioOut?.name ?? null,
          audioOutputType: audioOut?.type ?? null,
        };
      }
    }
  } catch {
    // ignore desktop bridge fallback
  }

  try {
    if (isNativeApp()) {
      const bridge = (window as unknown as { CyanideAndroid?: { getDeviceName?: () => string } }).CyanideAndroid;
      const androidName = bridge?.getDeviceName?.();
      const bt = getAndroidConnectedAudioOutput();
      return {
        deviceId,
        name: androidName && androidName.trim() ? androidName.trim() : 'Android Phone',
        deviceType: 'mobile',
        audioOutputName: bt?.name ?? null,
        audioOutputType: bt?.type ?? null,
      };
    }
  } catch {
    // ignore Android bridge fallback
  }

  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const platform =
    /Windows/i.test(ua)
      ? 'Windows'
      : /Macintosh|Mac OS/i.test(ua)
        ? 'Mac'
        : /Android/i.test(ua)
          ? 'Android'
          : /Linux/i.test(ua)
            ? 'Linux'
            : 'Browser';
  const browser = /Edg\//i.test(ua) ? 'Edge' : /Firefox\//i.test(ua) ? 'Firefox' : /Chrome\//i.test(ua) ? 'Chrome' : /Safari\//i.test(ua) ? 'Safari' : 'Web';
  return { deviceId, name: `${platform} (${browser})`, deviceType: 'web' };
}

/**
 * Resolves which remote Cyanide Connect device (if any) the media player should display & control:
 * - Explicit deselect always returns control to the local device without pausing the remote device.
 * - Explicit selection targets that remote device (if still online).
 * - When local playback is active, local controls take precedence.
 * - When local playback is idle/paused and another device is actively playing, auto-select it
 *   (Spotify Connect style: "Playing on Galaxy S26 FE").
 */
export function resolveControlledRemoteDevice(opts: {
  localDeviceId: string;
  localIsPlaying: boolean;
  selectedDeviceId: string | null;
  remoteDeselected: boolean;
  devices: ConnectDevice[];
}): ConnectDevice | null {
  if (opts.remoteDeselected) return null;

  if (opts.selectedDeviceId && opts.selectedDeviceId !== opts.localDeviceId) {
    return opts.devices.find((d) => d.deviceId === opts.selectedDeviceId) ?? null;
  }

  if (opts.localIsPlaying) return null;

  return (
    opts.devices.find((d) => d.deviceId !== opts.localDeviceId && d.isPlaying) ??
    opts.devices.find((d) => d.deviceId !== opts.localDeviceId && d.isActive && Boolean(d.title)) ??
    null
  );
}

/**
 * Detects when a remote Connect device newly starts playing while the local device is idle or paused,
 * allowing automatic handoff to remote-control mode even if the user had previously deselected an older session.
 */
export function shouldAutoAdoptRemoteDevice(opts: {
  localDeviceId: string;
  localIsPlaying: boolean;
  prevPlayingRemoteIds: ReadonlySet<string>;
  devices: ConnectDevice[];
}): { autoAdoptDeviceId: string | null; nextPlayingRemoteIds: Set<string> } {
  const nextPlayingRemoteIds = new Set<string>();
  let newlyPlayingId: string | null = null;
  for (const d of opts.devices) {
    if (d.deviceId === opts.localDeviceId || !d.isPlaying) continue;
    nextPlayingRemoteIds.add(d.deviceId);
    if (!newlyPlayingId && !opts.prevPlayingRemoteIds.has(d.deviceId)) {
      newlyPlayingId = d.deviceId;
    }
  }
  return {
    autoAdoptDeviceId: !opts.localIsPlaying ? newlyPlayingId : null,
    nextPlayingRemoteIds,
  };
}

/** Extrapolates smooth playback position for a remote Connect device based on its last heartbeat timestamp. */
export function computeLiveRemotePositionSec(device: ConnectDevice | null, nowMs: number = Date.now()): number {
  if (!device) return 0;
  if (!device.isPlaying) return Math.max(0, device.positionSec || 0);
  const elapsed = Math.max(0, (nowMs - (device.lastSeen || nowMs)) / 1000);
  const raw = Math.max(0, device.positionSec || 0) + elapsed;
  return device.durationSec > 0 ? Math.min(device.durationSec, raw) : raw;
}

/** Converts an active remote Connect device state into a Track object for shared player UI rendering. */
export function remoteDeviceToTrack(device: ConnectDevice | null): Track | null {
  if (!device || !device.title) return null;
  const id = device.trackId || (device.videoId ? `ytm-${device.videoId}` : `remote-${device.deviceId}`);
  return livePayloadToTrack({
    id,
    title: device.title,
    artist: device.artist || '',
    album: device.album || 'Cyanide',
    durationSec: device.durationSec || 200,
    artworkUrl: device.artworkUrl ?? undefined,
    youtubeVideoId: device.videoId ?? undefined,
    source: 'yt_music',
  });
}
