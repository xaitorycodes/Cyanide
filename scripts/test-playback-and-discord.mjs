import assert from 'node:assert/strict';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { computeNextTrackTransition, createCompletionGuard } from '../src/utils/queuePlayback';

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
    assert.equal(firstAct.status_display_type, 2);
    assert.equal(firstAct.details, 'Track One');
    assert.equal(firstAct.state, 'by Artist One');
    assert.equal(firstAct.assets.large_image, 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg');
    assert.deepEqual(firstAct.buttons[0], { label: 'Open Cyanide', url: 'https://f00lish.xyz/cyanide/' });
    assert.ok(typeof firstAct.timestamps.start === 'number' && firstAct.timestamps.end - firstAct.timestamps.start === 210);
    assert.equal(mgr.getStatus().connected, true);
    assert.equal(mgr.getStatus().username, 'f00L');

    // Track change update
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
    assert.equal(act2.details, 'Track Two');
    assert.equal(act2.state, 'by Artist Two');

    // Pause clears timestamps and shows (paused)
    mgr.setActivity({ isPlaying: false, title: 'Track Two', artist: 'Artist Two', durationSec: 252, positionSec: 40 });
    await waitFor(() => {
      const f = mockServer.frames.filter((x) => x.op === 1 && x.body.cmd === 'SET_ACTIVITY').at(-1);
      return f?.body?.args?.activity?.details === 'Track Two (paused)';
    });
    const pausedAct = mockServer.frames.filter((f) => f.op === 1 && f.body.cmd === 'SET_ACTIVITY').at(-1).body.args.activity;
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
    assert.equal(fallbackAct.details, 'Track Three');
    assert.equal(fallbackAct.buttons, undefined);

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

runQueueAndCompletionTests();
await runDiscordIpcPipeTests();
