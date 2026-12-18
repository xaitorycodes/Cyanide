import assert from 'node:assert/strict';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { computeNextTrackTransition, createCompletionGuard } from '../src/utils/queuePlayback';
import { NOW_PLAYING_STALE_MS, resolveEffectiveDiscordPresence, shouldPushLocalNowPlaying } from '../src/utils/discordPresence';
import {
  computeLiveRemotePositionSec,
  remoteDeviceToTrack,
  resolveControlledRemoteDevice,
  shouldAutoAdoptRemoteDevice,
} from '../src/utils/connectDevices';
import { isOfficialMusicVideoTitle, isTopicAudioTrack, pickBestMatch } from '../server/trackMatcher';
import { selectDirectAudioFormat } from '../server/streamQuality';
import { toLowDataArtworkUrl } from '../src/utils/lowData';
import {
  extractInnerTubeLibraryPlaylists,
  mergeDiscoveredPlaylists,
  shouldKeepPlaylistVideo,
} from '../server/playlistSync';
import {
  compactTrackForCloud,
  mergeCloudPlaylists,
  shouldPushReconciledCloudState,
  shouldRestoreLinkedAccount,
  shouldUploadLinkedAccount,
} from '../src/utils/cloudSync';
import {
  md5Hex,
  sanitizeLastFmAlbum,
  sanitizeLastFmArtist,
  sanitizeLastFmTrack,
  shouldAutoScrobbleLastFm,
  signLastFmParams,
} from '../server/lastfm';

const require = createRequire(import.meta.url);
const { DiscordIpcManager } = require('../electron/discordIpc.cjs');

function encodeFrame(opcode, payload) {
  const json = Buffer.from(JSON.stringify(payload), 'utf8');
  const buf = Buffer.alloc(8 + json.length);
  buf.writeInt32LE(opcode, 0);
  buf.writeInt32LE(json.length, 4);
  json.copy(buf, 8);
  return buf;
}

function createMockDiscordIpcServer(pipePath) {
  const frames = [];
  const sockets = new Set();
  let errorNextSetActivity = false;

  const server = net.createServer((sock) => {
    sockets.add(sock);
    let recv = Buffer.alloc(0);

    sock.on('close', () => sockets.delete(sock));
    sock.on('data', (chunk) => {
      recv = Buffer.concat([recv, chunk]);
      while (recv.length >= 8) {
        const op = recv.readInt32LE(0);
        const len = recv.readInt32LE(4);
        if (recv.length < 8 + len) break;
        const body = JSON.parse(recv.subarray(8, 8 + len).toString('utf8'));
        recv = recv.subarray(8 + len);
        frames.push({ op, body });

        if (op === 0) {
          sock.write(
            encodeFrame(1, {
              cmd: 'DISPATCH',
              evt: 'READY',
              data: { user: { username: 'f00li0', global_name: 'f00L' } },
              nonce: null,
            }),
          );
        } else if (op === 1 && body.cmd === 'SET_ACTIVITY') {
          if (errorNextSetActivity) {
            errorNextSetActivity = false;
            sock.write(
              encodeFrame(1, {
                cmd: 'SET_ACTIVITY',
                evt: 'ERROR',
                data: { code: 4000, message: 'Invalid buttons payload' },
                nonce: body.nonce,
              }),
            );
          } else {
            sock.write(
              encodeFrame(1, {
                cmd: 'SET_ACTIVITY',
                evt: null,
                data: body.args?.activity ?? null,
                nonce: body.nonce,
              }),
            );
          }
        }
      }
    });
  });

  return {
    server,
    frames,
    setErrorNextSetActivity(v) {
      errorNextSetActivity = v;
    },
    listen: () => new Promise((resolve) => server.listen(pipePath, resolve)),
    close: () =>
      new Promise((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      }),
  };
}

async function waitFor(predicate, timeoutMs = 4000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
}

function runQueueAndCompletionTests() {
  // 1. Sequential multi-track advance (0 -> 1 -> 2)
  assert.deepEqual(
    computeNextTrackTransition({ queueLength: 3, currentIndex: 0, repeatMode: 'off', shuffle: false, reason: 'ended' }),
    { action: 'advance', nextIndex: 1 },
  );
  assert.deepEqual(
    computeNextTrackTransition({ queueLength: 3, currentIndex: 1, repeatMode: 'off', shuffle: false, reason: 'ended' }),
    { action: 'advance', nextIndex: 2 },
  );

  // 2. End of queue with repeat: off requests radio continuation
  assert.deepEqual(
    computeNextTrackTransition({ queueLength: 3, currentIndex: 2, repeatMode: 'off', shuffle: false, reason: 'ended' }),
    { action: 'need_radio' },
  );

  // 3. Repeat All wraps around (2 -> 0)
  assert.deepEqual(
    computeNextTrackTransition({ queueLength: 3, currentIndex: 2, repeatMode: 'all', shuffle: false, reason: 'ended' }),
    { action: 'advance', nextIndex: 0 },
  );

  // 4. Repeat One loops current track on natural end, but advances on manual skip when queueLength > 1
  assert.deepEqual(
    computeNextTrackTransition({ queueLength: 3, currentIndex: 1, repeatMode: 'one', shuffle: false, reason: 'ended' }),
    { action: 'repeat_current' },
  );
  assert.deepEqual(
    computeNextTrackTransition({ queueLength: 3, currentIndex: 1, repeatMode: 'one', shuffle: false, reason: 'manual' }),
    { action: 'advance', nextIndex: 2 },
  );
  assert.deepEqual(
    computeNextTrackTransition({ queueLength: 1, currentIndex: 0, repeatMode: 'one', shuffle: false, reason: 'manual' }),
    { action: 'repeat_current' },
  );

  // 5. Shuffle never repeats currentIndex
  for (let i = 0; i < 40; i += 1) {
    const res = computeNextTrackTransition({
      queueLength: 4,
      currentIndex: 2,
      repeatMode: 'off',
      shuffle: true,
      reason: 'ended',
    });
    assert.equal(res.action, 'advance');
    assert.notEqual(res.nextIndex, 2);
  }
  // Empty queue stops safely
  assert.deepEqual(
    computeNextTrackTransition({ queueLength: 0, currentIndex: 0, repeatMode: 'all', shuffle: false, reason: 'ended' }),
    { action: 'stop' },
  );

  // 6. Monotonic completion guard suppresses duplicates and stale tokens
  const guard = createCompletionGuard();
  guard.begin(1);
  assert.equal(guard.tryConsume(0), false, 'stale token 0 must be ignored');
  assert.equal(guard.tryConsume(1), true, 'active token 1 should consume once');
  assert.equal(guard.tryConsume(1), false, 'duplicate completion for token 1 must be ignored');
  guard.begin(2);
  assert.equal(guard.tryConsume(1), false, 'old token 1 rejected after token 2 started');
  assert.equal(guard.tryConsume(2), true, 'new token 2 consumes cleanly');

  console.log('PASS: queuePlayback transition & completion guard tests (11 assertions)');
}

async function runDiscordIpcPipeTests() {
  const pipeName = `cyanide-ipc-test-${process.pid}`;
  const pipePath =
    process.platform === 'win32'
      ? `\\\\?\\pipe\\${pipeName}`
      : path.join(os.tmpdir(), `${pipeName}.sock`);

  // Ensure a closed-pipe manager schedules exponential backoff cleanly and stops when disabled
  const noServerMgr = new DiscordIpcManager(null, {
    ipcPathForIndex: () => `${pipePath}-missing`,
  });
  assert.equal(noServerMgr.enabled, false);
  assert.equal(noServerMgr.reconnectTimer, null);
  const resDisabled = noServerMgr.setActivity({ isPlaying: true, title: 'Queued Track', artist: 'Queued Artist' });
  assert.deepEqual(resDisabled, { ok: false, disabled: true });
  assert.equal(noServerMgr.reconnectTimer, null);
  assert.ok(noServerMgr.getDiagnostics().hasQueuedActivity);

  noServerMgr.setEnabled(true);
  await waitFor(() => noServerMgr.reconnectAttempt >= 1);
  assert.ok(noServerMgr.reconnectTimer !== null);
  noServerMgr.disconnect();
  assert.equal(noServerMgr.enabled, false);
  assert.equal(noServerMgr.reconnectTimer, null);
  assert.equal(noServerMgr.getDiagnostics().hasQueuedActivity, false);

  // Now test real local IPC named-pipe handshake, Listening SET_ACTIVITY, artwork fallback, pause, error retry, clear
  const mockServer = createMockDiscordIpcServer(pipePath);
  await mockServer.listen();

  const statuses = [];
  const mgr = new DiscordIpcManager((st) => statuses.push(st), {
    ipcPathForIndex: (idx) => (idx === 0 ? pipePath : `${pipePath}-unused-${idx}`),
  });

  try {
    // Queued while disabled before Discord auth finishes
    mgr.setActivity({
      isPlaying: true,
      title: 'Track One',
      artist: 'Artist One',
      album: 'Album One',
      videoId: 'dQw4w9WgXcQ',
      artworkUrl: 'https://lh3.googleusercontent.com/' + 'a'.repeat(260), // >256 -> fallback to ytimg
      positionSec: 15,
      durationSec: 210,
    });

    mgr.setEnabled(true);
    await waitFor(() => mgr.getDiagnostics().lastActivityAckAt !== null);

    const setFrames = mockServer.frames.filter((f) => f.op === 1 && f.body.cmd === 'SET_ACTIVITY');
    assert.ok(setFrames.length >= 1);
    const firstAct = setFrames[0].body.args.activity;
    assert.equal(firstAct.type, 2);
    // Default display: statusDisplay='artist' + activityLayout='artist_first' -> artist in details, song in state, status_display_type=2
    assert.equal(firstAct.status_display_type, 2);
    assert.equal(firstAct.details, 'Artist One');
    assert.equal(firstAct.state, 'Track One');
    assert.equal(firstAct.assets.large_image, 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg');
    assert.deepEqual(firstAct.buttons[0], { label: 'Open Cyanide', url: 'https://f00lish.xyz/cyanide/' });
    assert.ok(typeof firstAct.timestamps.start === 'number' && firstAct.timestamps.end - firstAct.timestamps.start === 210);
    assert.equal(mgr.getStatus().connected, true);
    assert.equal(mgr.getStatus().username, 'f00L');

    // Track change update (default artist_first)
    const beforeTrack2 = setFrames.length;
    mgr.setActivity({
      isPlaying: true,
      title: 'Track Two',
      artist: 'Artist Two',
      artworkUrl: 'https://i.ytimg.com/vi/9bZkp7q19f0/hqdefault.jpg',
      positionSec: 0,
      durationSec: 252,
    });
    await waitFor(() => mockServer.frames.filter((f) => f.op === 1 && f.body.cmd === 'SET_ACTIVITY').length > beforeTrack2);
    const act2 = mockServer.frames.filter((f) => f.op === 1 && f.body.cmd === 'SET_ACTIVITY').at(-1).body.args.activity;
    assert.equal(act2.details, 'Artist Two');
    assert.equal(act2.state, 'Track Two');
    assert.equal(act2.status_display_type, 2);

    // Custom display permutations: song_first + statusDisplay='artist' -> details='Track Two', state='Artist Two', status_display_type=1
    const songFirstArtistAct = mgr.buildActivityPayload({
      isPlaying: true,
      title: 'Track Two',
      artist: 'Artist Two',
      album: 'Album Two',
      artworkUrl: 'https://i.ytimg.com/vi/9bZkp7q19f0/hqdefault.jpg',
      positionSec: 12,
      durationSec: 252,
      statusDisplay: 'artist',
      activityLayout: 'song_first',
      showAlbum: false,
      showTimestamps: false,
      showButton: false,
    });
    assert.equal(songFirstArtistAct.details, 'Track Two');
    assert.equal(songFirstArtistAct.state, 'Artist Two');
    assert.equal(songFirstArtistAct.status_display_type, 1);
    assert.equal(songFirstArtistAct.assets?.large_text, undefined);
    assert.equal(songFirstArtistAct.timestamps, undefined);
    assert.equal(songFirstArtistAct.buttons, undefined);

    const songFirstSongAct = mgr.buildActivityPayload({
      isPlaying: true,
      title: 'Track Two',
      artist: 'Artist Two',
      statusDisplay: 'song',
      activityLayout: 'song_first',
    });
    assert.equal(songFirstSongAct.details, 'Track Two');
    assert.equal(songFirstSongAct.state, 'Artist Two');
    assert.equal(songFirstSongAct.status_display_type, 2);

    const appNameAct = mgr.buildActivityPayload({
      isPlaying: true,
      title: 'Track Two',
      artist: 'Artist Two',
      statusDisplay: 'app',
    });
    assert.equal(appNameAct.status_display_type, 0);

    // Pause clears timestamps and shows (paused) on song line
    mgr.setActivity({ isPlaying: false, title: 'Track Two', artist: 'Artist Two', durationSec: 252, positionSec: 40 });
    await waitFor(() => {
      const f = mockServer.frames.filter((x) => x.op === 1 && x.body.cmd === 'SET_ACTIVITY').at(-1);
      return f?.body?.args?.activity?.state === 'Track Two (paused)';
    });
    const pausedAct = mockServer.frames.filter((f) => f.op === 1 && f.body.cmd === 'SET_ACTIVITY').at(-1).body.args.activity;
    assert.equal(pausedAct.details, 'Artist Two');
    assert.equal(pausedAct.timestamps, undefined);

    // RPC ERROR fallback retry (strips buttons when Discord rejects them)
    mockServer.setErrorNextSetActivity(true);
    const ackBefore = mgr.getDiagnostics().lastActivityAckAt;
    const countBeforeRetry = mockServer.frames.filter((f) => f.op === 1 && f.body.cmd === 'SET_ACTIVITY').length;
    mgr.setActivity({ isPlaying: true, title: 'Track Three', artist: 'Artist Three', durationSec: 180, positionSec: 5 });
    await waitFor(
      () => mockServer.frames.filter((f) => f.op === 1 && f.body.cmd === 'SET_ACTIVITY').length >= countBeforeRetry + 2,
    );
    await waitFor(() => mgr.getDiagnostics().lastActivityAckAt !== ackBefore);
    const fallbackAct = mockServer.frames.filter((f) => f.op === 1 && f.body.cmd === 'SET_ACTIVITY').at(-1).body.args.activity;
    assert.equal(fallbackAct.details, 'Artist Three');
    assert.equal(fallbackAct.state, 'Track Three');
    assert.equal(fallbackAct.buttons, undefined);

    // Relay Android playback to Desktop Discord RPC when PC is idle/paused -> clears on stop
    const beforeRelay = mockServer.frames.filter((f) => f.op === 1 && f.body.cmd === 'SET_ACTIVITY').length;
    const relayed = resolveEffectiveDiscordPresence({
      rpcEnabled: true,
      presenceEnabled: true,
      localTrack: { title: "God's Plan", artist: 'Drake', durationSec: 316, youtubeVideoId: 'xpVfcZ0ZcFM' },
      localIsPlaying: false,
      localPositionSec: 0,
      localHasPlayedThisSession: false,
      remoteNowPlaying: {
        videoId: 'dQw4w9WgXcQ',
        title: 'happy ending',
        artist: 'ketchum',
        album: 'Single',
        artworkUrl: null,
        durationSec: 185,
        positionSec: 42,
        isPlaying: true,
        updatedAt: Date.now(),
      },
    });
    assert.equal(relayed.source, 'remote');
    mgr.setEnabled(true);
    await waitFor(() => mgr.getStatus().connected === true);
    mgr.setActivity(relayed.payload);
    await waitFor(() => mockServer.frames.filter((f) => f.op === 1 && f.body.cmd === 'SET_ACTIVITY').length > beforeRelay);
    const relayedAct = mockServer.frames.filter((f) => f.op === 1 && f.body.cmd === 'SET_ACTIVITY').at(-1).body.args.activity;
    assert.equal(relayedAct.type, 2);
    assert.equal(relayedAct.status_display_type, 2);
    assert.equal(relayedAct.details, 'ketchum');
    assert.equal(relayedAct.state, 'happy ending');
    assert.ok(typeof relayedAct.timestamps.start === 'number' && relayedAct.timestamps.end - relayedAct.timestamps.start === 185);

    // Clear on stop & verify disconnect stops polling cleanly
    mgr.setActivity(null);
    await waitFor(() => mockServer.frames.filter((f) => f.op === 1 && f.body.cmd === 'SET_ACTIVITY').at(-1).body.args.activity === null);

    mgr.disconnect();
    assert.equal(mgr.enabled, false);
    assert.equal(mgr.reconnectTimer, null);
    assert.deepEqual(mgr.setActivity({ isPlaying: true, title: 'Ignored', artist: 'None' }), { ok: false, disabled: true });
    assert.equal(mgr.reconnectTimer, null);

    console.log('PASS: DiscordIpcManager real named-pipe IPC tests');
  } finally {
    mgr.disconnect();
    await mockServer.close();
  }
}

function runCrossDevicePresenceTests() {
  const now = 1_700_000_000_000;
  const localPaused = {
    title: "God's Plan",
    artist: 'Drake',
    album: 'Scorpion',
    youtubeVideoId: 'xpVfcZ0ZcFM',
    durationSec: 316,
  };
  const androidActive = {
    videoId: 'abc12345678',
    title: 'happy ending',
    artist: 'ketchum',
    album: 'Cyanide',
    artworkUrl: 'https://i.ytimg.com/vi/abc12345678/hqdefault.jpg',
    durationSec: 185,
    positionSec: 34,
    isPlaying: true,
    updatedAt: now - 5_000,
  };

  // 1. Cold-opened PC (paused restored track) + active Android -> relays Android to Discord RPC
  const coldRelay = resolveEffectiveDiscordPresence({
    rpcEnabled: true,
    presenceEnabled: true,
    localTrack: localPaused,
    localIsPlaying: false,
    localPositionSec: 0,
    localHasPlayedThisSession: false,
    remoteNowPlaying: androidActive,
    nowMs: now,
  });
  assert.equal(coldRelay.source, 'remote');
  assert.equal(coldRelay.payload?.title, 'happy ending');
  assert.equal(coldRelay.payload?.artist, 'ketchum');
  assert.equal(coldRelay.payload?.isPlaying, true);
  assert.equal(coldRelay.payload?.positionSec, 34);

  // 2. Local PC playing overrides remote Android track
  const localOverride = resolveEffectiveDiscordPresence({
    rpcEnabled: true,
    presenceEnabled: true,
    localTrack: localPaused,
    localIsPlaying: true,
    localPositionSec: 12,
    localHasPlayedThisSession: true,
    remoteNowPlaying: androidActive,
    nowMs: now,
  });
  assert.equal(localOverride.source, 'local');
  assert.equal(localOverride.payload?.title, "God's Plan");

  // 3. Stale remote (>3 min) or paused remote with idle PC clears RPC
  assert.equal(
    resolveEffectiveDiscordPresence({
      rpcEnabled: true,
      presenceEnabled: true,
      localTrack: localPaused,
      localIsPlaying: false,
      localPositionSec: 0,
      localHasPlayedThisSession: false,
      remoteNowPlaying: { ...androidActive, updatedAt: now - NOW_PLAYING_STALE_MS - 1 },
      nowMs: now,
    }).source,
    'none',
  );
  assert.equal(
    resolveEffectiveDiscordPresence({
      rpcEnabled: true,
      presenceEnabled: true,
      localTrack: localPaused,
      localIsPlaying: false,
      localPositionSec: 0,
      localHasPlayedThisSession: false,
      remoteNowPlaying: { ...androidActive, isPlaying: false },
      nowMs: now,
    }).source,
    'none',
  );

  // 4. Local paused after playing in this session shows (paused) only once remote is inactive
  const pausedAfterPlay = resolveEffectiveDiscordPresence({
    rpcEnabled: true,
    presenceEnabled: true,
    localTrack: localPaused,
    localIsPlaying: false,
    localPositionSec: 55,
    localHasPlayedThisSession: true,
    remoteNowPlaying: null,
    nowMs: now,
  });
  assert.equal(pausedAfterPlay.source, 'local');
  assert.equal(pausedAfterPlay.payload?.isPlaying, false);

  // 5. Disabled RPC or disabled Listening Status always clears
  assert.equal(
    resolveEffectiveDiscordPresence({
      rpcEnabled: false,
      presenceEnabled: true,
      localTrack: localPaused,
      localIsPlaying: true,
      localPositionSec: 5,
      localHasPlayedThisSession: true,
      remoteNowPlaying: androidActive,
      nowMs: now,
    }).source,
    'none',
  );
  assert.equal(
    resolveEffectiveDiscordPresence({
      rpcEnabled: true,
      presenceEnabled: false,
      localTrack: null,
      localIsPlaying: false,
      localPositionSec: 0,
      localHasPlayedThisSession: false,
      remoteNowPlaying: androidActive,
      nowMs: now,
    }).source,
    'none',
  );

  // 6. Idle cold-opened PC NEVER overwrites or deletes cloud /me/now-playing
  assert.equal(
    shouldPushLocalNowPlaying({
      signedIn: true,
      listeningAllowed: true,
      prevListeningAllowed: true,
      localIsPlaying: false,
      wasLocalPlaying: false,
      hasVideoId: true,
    }),
    'noop',
  );
  // Playing device pushes PUT; transitioning playing -> paused sends PUT pause update
  assert.equal(
    shouldPushLocalNowPlaying({
      signedIn: true,
      listeningAllowed: true,
      prevListeningAllowed: true,
      localIsPlaying: true,
      wasLocalPlaying: false,
      hasVideoId: true,
    }),
    'put',
  );
  assert.equal(
    shouldPushLocalNowPlaying({
      signedIn: true,
      listeningAllowed: true,
      prevListeningAllowed: true,
      localIsPlaying: false,
      wasLocalPlaying: true,
      hasVideoId: true,
    }),
    'put',
  );
  // Disabling Listening Status triggers DELETE
  assert.equal(
    shouldPushLocalNowPlaying({
      signedIn: true,
      listeningAllowed: false,
      prevListeningAllowed: true,
      localIsPlaying: true,
      wasLocalPlaying: true,
      hasVideoId: true,
    }),
    'delete',
  );
  console.log('PASS: Cross-device Android -> PC presence relay & protection tests');
}

function runConnectDevicesTests() {
  const now = 1_700_000_000_000;
  const pcDev = {
    deviceId: 'cy_pc_1',
    name: 'Shadow-PC',
    deviceType: 'desktop',
    isActive: false,
    isPlaying: false,
    volume: 0.8,
    videoId: null,
    trackId: null,
    title: null,
    artist: null,
    album: null,
    artworkUrl: null,
    durationSec: 0,
    positionSec: 0,
    shuffle: false,
    repeatMode: 'off',
    lastSeen: now,
  };
  const phonePlaying = {
    deviceId: 'cy_phone_1',
    name: 'Galaxy S26 FE',
    deviceType: 'mobile',
    isActive: true,
    isPlaying: true,
    volume: 0.9,
    videoId: 'abc12345678',
    trackId: 'ytm-abc12345678',
    title: 'Brazy Brazy Ho',
    artist: 'Sk8star',
    album: 'Single',
    artworkUrl: 'https://i.ytimg.com/vi/abc12345678/hqdefault.jpg',
    durationSec: 180,
    positionSec: 40,
    shuffle: true,
    repeatMode: 'all',
    lastSeen: now - 5_000,
  };
  const devices = [pcDev, phonePlaying];

  // 1. Auto-selects playing remote device when PC is idle
  const auto = resolveControlledRemoteDevice({
    localDeviceId: 'cy_pc_1',
    localIsPlaying: false,
    selectedDeviceId: null,
    remoteDeselected: false,
    devices,
  });
  assert.equal(auto?.deviceId, 'cy_phone_1');
  assert.equal(auto?.name, 'Galaxy S26 FE');

  // 2. Deselect returns control to local PC without pausing Android
  const deselected = resolveControlledRemoteDevice({
    localDeviceId: 'cy_pc_1',
    localIsPlaying: false,
    selectedDeviceId: null,
    remoteDeselected: true,
    devices,
  });
  assert.equal(deselected, null);

  // 3. Explicit selection targets paused remote device too
  const explicitPaused = resolveControlledRemoteDevice({
    localDeviceId: 'cy_pc_1',
    localIsPlaying: false,
    selectedDeviceId: 'cy_phone_1',
    remoteDeselected: false,
    devices: [pcDev, { ...phonePlaying, isPlaying: false }],
  });
  assert.equal(explicitPaused?.deviceId, 'cy_phone_1');

  // 4. Local playback wins when no explicit remote override
  assert.equal(
    resolveControlledRemoteDevice({
      localDeviceId: 'cy_pc_1',
      localIsPlaying: true,
      selectedDeviceId: null,
      remoteDeselected: false,
      devices,
    }),
    null,
  );

  // 5. Going offline clears selected remote gracefully
  assert.equal(
    resolveControlledRemoteDevice({
      localDeviceId: 'cy_pc_1',
      localIsPlaying: false,
      selectedDeviceId: 'cy_phone_1',
      remoteDeselected: false,
      devices: [pcDev],
    }),
    null,
  );

  // 6. Position extrapolation & remoteDeviceToTrack conversion
  assert.equal(computeLiveRemotePositionSec(phonePlaying, now), 45);
  assert.equal(computeLiveRemotePositionSec({ ...phonePlaying, isPlaying: false }, now), 40);
  const track = remoteDeviceToTrack(phonePlaying);
  assert.equal(track?.title, 'Brazy Brazy Ho');
  assert.equal(track?.youtubeVideoId, 'abc12345678');

  // 7. Auto-adopt when a remote device starts a new playback session while local is idle
  const firstSeen = shouldAutoAdoptRemoteDevice({
    localDeviceId: 'cy_pc_1',
    localIsPlaying: false,
    prevPlayingRemoteIds: new Set(),
    devices,
  });
  assert.equal(firstSeen.autoAdoptDeviceId, 'cy_phone_1');
  assert.ok(firstSeen.nextPlayingRemoteIds.has('cy_phone_1'));

  // Ongoing playback on the already-seen remote device does not re-trigger auto-adopt
  const ongoing = shouldAutoAdoptRemoteDevice({
    localDeviceId: 'cy_pc_1',
    localIsPlaying: false,
    prevPlayingRemoteIds: firstSeen.nextPlayingRemoteIds,
    devices,
  });
  assert.equal(ongoing.autoAdoptDeviceId, null);

  // Starting playback locally does not auto-adopt remote devices
  const whilePlayingLocal = shouldAutoAdoptRemoteDevice({
    localDeviceId: 'cy_pc_1',
    localIsPlaying: true,
    prevPlayingRemoteIds: new Set(),
    devices,
  });
  assert.equal(whilePlayingLocal.autoAdoptDeviceId, null);

  console.log('PASS: Cyanide Connect device selection, auto-adopt, deselect & position tests');
}

function runTrackMatcherTests() {
  assert.equal(isOfficialMusicVideoTitle('Blinding Lights (Official Music Video)'), true);
  assert.equal(isOfficialMusicVideoTitle('goodgrief! [Official Video]'), true);
  assert.equal(isOfficialMusicVideoTitle('Track Name (Music Video)'), true);
  assert.equal(isOfficialMusicVideoTitle('Track Name [M/V]'), true);
  assert.equal(isOfficialMusicVideoTitle('goodgrief!'), false);

  assert.equal(isTopicAudioTrack({ musicVideoType: 'MUSIC_VIDEO_TYPE_ATV', artist: 'daikarii' }), true);
  assert.equal(isTopicAudioTrack({ channelName: 'daikarii - Topic', artist: 'daikarii' }), true);
  assert.equal(isTopicAudioTrack({ musicVideoType: 'MUSIC_VIDEO_TYPE_OMV', artist: 'daikarii' }), false);

  const omvFirstPool = [
    {
      youtubeVideoId: 'vidOmv11111',
      title: 'Blinding Lights (Official Music Video)',
      artist: 'The Weeknd',
      durationSec: 200,
      musicVideoType: 'MUSIC_VIDEO_TYPE_OMV',
      isVideoResult: true,
    },
    {
      youtubeVideoId: 'vidTopic222',
      title: 'Blinding Lights',
      artist: 'The Weeknd',
      album: 'After Hours',
      durationSec: 200,
      channelName: 'The Weeknd - Topic',
      isTopic: true,
      musicVideoType: 'MUSIC_VIDEO_TYPE_ATV',
    },
  ];
  const best = pickBestMatch({ title: 'Blinding Lights', artist: 'The Weeknd', durationSec: 200 }, omvFirstPool);
  assert.equal(best?.candidate.youtubeVideoId, 'vidTopic222');

  const exactDurOmvVsCloseTopic = [
    {
      youtubeVideoId: 'vidOmvExact',
      title: 'goodgrief! (Official Video)',
      artist: 'daikarii',
      durationSec: 138,
      musicVideoType: 'MUSIC_VIDEO_TYPE_OMV',
      isVideoResult: true,
    },
    {
      youtubeVideoId: 'vidTopicAlt',
      title: 'goodgrief!',
      artist: 'daikarii',
      durationSec: 139,
      channelName: 'daikarii - Topic',
      isTopic: true,
      musicVideoType: 'MUSIC_VIDEO_TYPE_ATV',
    },
  ];
  const bestClean = pickBestMatch({ title: 'goodgrief!', artist: 'daikarii', durationSec: 138 }, exactDurOmvVsCloseTopic);
  assert.equal(bestClean?.candidate.youtubeVideoId, 'vidTopicAlt');

  console.log('PASS: Track matcher Topic preference & Official Music Video avoidance tests');
}

function runLowDataModeTests() {
  const sampleFormats = [
    { url: 'https://example.com/mp4-ultra-low', mimeType: 'audio/mp4; codecs="mp4a.40.5"', bitrate: 24_000 },
    { url: 'https://example.com/mp4-low', mimeType: 'audio/mp4; codecs="mp4a.40.5"', bitrate: 48_000 },
    { url: 'https://example.com/mp4-high', mimeType: 'audio/mp4; codecs="mp4a.40.2"', bitrate: 132_000 },
    { url: 'https://example.com/opus-low', mimeType: 'audio/webm; codecs="opus"', bitrate: 52_000 },
    { url: 'https://example.com/opus-high', mimeType: 'audio/webm; codecs="opus"', bitrate: 145_000 },
  ];

  assert.equal(selectDirectAudioFormat(sampleFormats, 'mp4', 'standard')?.url, 'https://example.com/mp4-high');
  assert.equal(selectDirectAudioFormat(sampleFormats, 'opus', 'standard')?.url, 'https://example.com/opus-high');
  assert.equal(selectDirectAudioFormat(sampleFormats, 'mp4', 'low')?.url, 'https://example.com/mp4-low');
  assert.equal(selectDirectAudioFormat(sampleFormats, 'opus', 'low')?.url, 'https://example.com/opus-low');

  assert.equal(
    toLowDataArtworkUrl('https://lh3.googleusercontent.com/abc123=w544-h544-l90-rj'),
    'https://lh3.googleusercontent.com/abc123=w180-h180-l70-rj',
  );
  assert.equal(
    toLowDataArtworkUrl('https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg'),
    'https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg',
  );
  assert.equal(toLowDataArtworkUrl(null), '');

  console.log('PASS: Low Data Mode stream bitrate selector & artwork downsizing tests');
}

function runPlaylistSyncTests() {
  const sampleBrowse = {
    contents: {
      gridRenderer: {
        items: [
          {
            musicTwoRowItemRenderer: {
              title: { runs: [{ text: 'New playlist' }] },
              navigationEndpoint: { browseEndpoint: { browseId: 'VLLM' } },
            },
          },
          {
            musicTwoRowItemRenderer: {
              title: { runs: [{ text: 'Episodes for Later' }] },
              navigationEndpoint: { browseEndpoint: { browseId: 'VLSE' } },
            },
          },
          {
            musicTwoRowItemRenderer: {
              title: { runs: [{ text: 'Late Night Plug' }] },
              navigationEndpoint: {
                browseEndpoint: {
                  browseId: 'VLPLabc123saved',
                  browseEndpointContextSupportedConfigs: {
                    browseEndpointContextMusicConfig: { pageType: 'MUSIC_PAGE_TYPE_PLAYLIST' },
                  },
                },
              },
              thumbnailRenderer: {
                musicThumbnailRenderer: {
                  thumbnail: { thumbnails: [{ url: 'https://lh3.googleusercontent.com/cover=w120-h120', width: 120 }] },
                },
              },
            },
          },
          {
            musicTwoRowItemRenderer: {
              title: { runs: [{ text: 'Podcasts' }] },
              navigationEndpoint: {
                browseEndpoint: {
                  browseId: 'VLSExyz',
                  browseEndpointContextSupportedConfigs: {
                    browseEndpointContextMusicConfig: { pageType: 'MUSIC_PAGE_TYPE_PODCAST_SHOW_DETAIL_PAGE' },
                  },
                },
              },
            },
          },
        ],
        continuations: [{ nextContinuationData: { continuation: 'CONT_TOKEN_PAGE_2' } }],
      },
    },
  };

  const extracted = extractInnerTubeLibraryPlaylists(sampleBrowse);
  assert.equal(extracted.continuation, 'CONT_TOKEN_PAGE_2');
  assert.equal(extracted.playlists.length, 1);
  assert.equal(extracted.playlists[0].id, 'PLabc123saved');
  assert.equal(extracted.playlists[0].artworkUrl, 'https://lh3.googleusercontent.com/cover=w544-h544-l90-rj');

  // Verify >12 owned + library playlists are all retained without any 12-playlist cap
  const ownedMany = Array.from({ length: 18 }, (_, i) => ({
    id: `PL_OWN_${i}`,
    title: `Owned ${i}`,
    sourceKind: 'owned',
  }));
  const merged = mergeDiscoveredPlaylists(
    { id: 'LL', title: 'Liked Music', sourceKind: 'liked' },
    ownedMany,
    [
      { id: 'PL_OWN_0', title: 'Owned 0', artworkUrl: 'https://example.com/art.jpg', sourceKind: 'library' },
      { id: 'PLabc123saved', title: 'Late Night Plug', sourceKind: 'library' },
    ],
  );
  assert.equal(merged.length, 20);
  assert.equal(merged[1].artworkUrl, 'https://example.com/art.jpg');

  // Strict LL vs non-strict music playlist video filter
  assert.equal(shouldKeepPlaylistVideo({ strict: true, categoryId: '22', channelTitle: 'Vlog', durationSec: 180 }), false);
  assert.equal(shouldKeepPlaylistVideo({ strict: false, categoryId: '22', channelTitle: 'Indie', durationSec: 180 }), true);
  assert.equal(shouldKeepPlaylistVideo({ strict: false, categoryId: '10', channelTitle: 'Artist', durationSec: 12 }), false);
  assert.equal(shouldKeepPlaylistVideo({ strict: false, categoryId: '10', channelTitle: 'Artist', durationSec: 150 }), true);

  console.log('PASS: Unlimited playlist discovery, merging, continuation & filter tests');
}

function runCloudSyncTests() {
  // 1. compactTrackForCloud strips lyrics & local paths while keeping essential track fields
  const heavyTrack = {
    id: 'yt-123',
    title: 'goodgrief!',
    artist: 'daikarii',
    album: 'Single',
    year: 2026,
    durationSec: 138,
    bpm: 118,
    musicalKey: 'C',
    genre: 'Hip-Hop',
    moods: [],
    source: 'yt_music',
    codecLabel: 'OPUS',
    sampleRateHz: 48000,
    bitDepth: 16,
    bitrateKbps: 160,
    accentColor: '#22d3ee',
    secondaryColor: '#3b82f6',
    artworkStyle: 'aurora',
    artworkUrl: 'https://i.ytimg.com/vi/123/hqdefault.jpg',
    youtubeVideoId: '123',
    lrcLyrics: '[00:01.00] Hello',
    lyrics: [{ timeMs: 1000, text: 'Hello' }],
    downloadedFilePath: '/tmp/foo.opus',
  };
  const compacted = compactTrackForCloud(heavyTrack);
  assert.equal(compacted.youtubeVideoId, '123');
  assert.equal(compacted.title, 'goodgrief!');
  assert.equal('lrcLyrics' in compacted, false);
  assert.equal('lyrics' in compacted, false);
  assert.equal('downloadedFilePath' in compacted, false);

  // 2. mergeCloudPlaylists updates existing playlists AND appends new ones cleanly
  const localPls = [
    {
      id: 'yt-LL',
      externalId: 'LL',
      name: 'Liked Music',
      description: '',
      source: 'yt_music',
      accentColor: '#22d3ee',
      secondaryColor: '#3b82f6',
      tags: ['YouTube'],
      trackIds: ['t-local-only', 't-1'],
      createdAt: 1000,
    },
  ];
  const cloudPls = [
    {
      id: 'yt-LL',
      externalId: 'LL',
      name: 'Liked Music',
      description: 'Updated desc',
      source: 'yt_music',
      artworkUrl: 'https://img/ll.jpg',
      accentColor: '#22d3ee',
      secondaryColor: '#3b82f6',
      tags: ['YouTube', 'Synced'],
      trackIds: ['t-1', 't-2', 't-3'],
      createdAt: 2000,
    },
    {
      id: 'yt-PLnew',
      externalId: 'PLnew',
      name: 'Fake Ass Playlist',
      description: '',
      source: 'yt_music',
      accentColor: '#10b981',
      secondaryColor: '#06b6d4',
      tags: ['YouTube', 'Synced'],
      trackIds: ['t-10', 't-11'],
      createdAt: 1999,
    },
  ];
  const merged = mergeCloudPlaylists(localPls, cloudPls);
  assert.equal(merged.length, 2);
  assert.deepEqual(merged[0].trackIds, ['t-1', 't-2', 't-3', 't-local-only']);
  assert.equal(merged[0].artworkUrl, 'https://img/ll.jpg');
  assert.equal(merged[1].name, 'Fake Ass Playlist');

  // 3. shouldPushReconciledCloudState detects local playlists missing from cloud
  assert.equal(
    shouldPushReconciledCloudState({ playlists: localPls, likedTrackIds: [] }, { playlists: cloudPls, likedTrackIds: [], history: [] }),
    true,
  );
  assert.equal(
    shouldPushReconciledCloudState({ playlists: cloudPls, likedTrackIds: [] }, { playlists: cloudPls, likedTrackIds: [], history: [] }),
    false,
  );

  // 4. Linked account upload / restore decisions
  assert.equal(shouldUploadLinkedAccount({ accessToken: 'pc-tok', tokenExpiresAt: 2000 }, null), true);
  assert.equal(shouldUploadLinkedAccount({ accessToken: 'old', tokenExpiresAt: 1000 }, { accessToken: 'new', tokenExpiresAt: 2000 }), false);
  assert.equal(shouldRestoreLinkedAccount(null, { accessToken: 'cloud-tok', tokenExpiresAt: 2000 }), true);
  assert.equal(shouldRestoreLinkedAccount({ accessToken: 'local-tok', tokenExpiresAt: 3000 }, { accessToken: 'cloud-tok', tokenExpiresAt: 2000 }), false);

  console.log('PASS: Cloud sync playlist merging, compaction & linked-account reconciliation tests');
}

function runLastFmTests() {
  // RFC 1321 MD5 test vectors (also cross-verifies UTF-8 handling & pure JS bit ops)
  assert.equal(md5Hex(''), 'd41d8cd98f00b204e9800998ecf8427e');
  assert.equal(md5Hex('abc'), '900150983cd24fb0d6963f7d28e17f72');
  assert.equal(md5Hex('message digest'), 'f96b697d7cb7938d525a2f31aaf161d0');

  // Last.fm alphabetical signature construction: sorted k+v pairs + secret
  const sig = signLastFmParams({ token: 'TOK1', method: 'auth.getSession', api_key: 'KEY1' }, 'SEC9');
  assert.equal(sig, md5Hex('api_keyKEY1methodauth.getSessiontokenTOK1SEC9'));

  // Artist / track / album sanitization for clean .fmbot matching
  assert.equal(sanitizeLastFmArtist('Drake - Topic'), 'Drake');
  assert.equal(sanitizeLastFmArtist('PlayboiCartiVEVO'), 'PlayboiCarti');
  assert.equal(sanitizeLastFmTrack('goodgrief! (Official Audio)'), 'goodgrief!');
  assert.equal(sanitizeLastFmTrack('Skyline [Official Music Video]'), 'Skyline');
  assert.equal(sanitizeLastFmAlbum('Liked Music'), '');
  assert.equal(sanitizeLastFmAlbum('Scorpion'), 'Scorpion');

  // Official Last.fm auto-scrobble threshold checks
  assert.equal(shouldAutoScrobbleLastFm({ elapsedSec: 20, durationSec: 25, alreadyScrobbled: false }), false);
  assert.equal(shouldAutoScrobbleLastFm({ elapsedSec: 40, durationSec: 160, alreadyScrobbled: false }), false);
  assert.equal(shouldAutoScrobbleLastFm({ elapsedSec: 80, durationSec: 160, alreadyScrobbled: false }), true);
  assert.equal(shouldAutoScrobbleLastFm({ elapsedSec: 240, durationSec: 600, alreadyScrobbled: false }), true);
  assert.equal(shouldAutoScrobbleLastFm({ elapsedSec: 90, durationSec: 160, alreadyScrobbled: true }), false);

  console.log('PASS: Last.fm MD5 signing, metadata sanitization & scrobble threshold tests');
}

runQueueAndCompletionTests();
runCrossDevicePresenceTests();
runConnectDevicesTests();
runTrackMatcherTests();
runLowDataModeTests();
runPlaylistSyncTests();
runCloudSyncTests();
runLastFmTests();
await runDiscordIpcPipeTests();
