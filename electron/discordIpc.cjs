const net = require('net');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const OP_HANDSHAKE = 0;
const OP_FRAME = 1;
const OP_CLOSE = 2;
const OP_PING = 3;
const OP_PONG = 4;

function encodeFrame(opcode, payload) {
  const json = Buffer.from(JSON.stringify(payload), 'utf8');
  const buf = Buffer.alloc(8 + json.length);
  buf.writeInt32LE(opcode, 0);
  buf.writeInt32LE(json.length, 4);
  json.copy(buf, 8);
  return buf;
}

function getIpcPath(index) {
  if (process.platform === 'win32') {
    return `\\\\?\\pipe\\discord-ipc-${index}`;
  }
  const base =
    process.env.XDG_RUNTIME_DIR ||
    process.env.TMPDIR ||
    process.env.TMP ||
    process.env.TEMP ||
    '/tmp';
  return path.join(base, `discord-ipc-${index}`);
}

/**
 * Zero-dependency Discord Desktop Local IPC client for Cyanide.
 * Automatically detects when Discord is running in the background on Windows/macOS/Linux
 * and broadcasts "Listening to <song>" Rich Presence with album art and live timestamps.
 */
class DiscordIpcManager {
  constructor(onStatusChange) {
    this.onStatusChange = onStatusChange;
    this.socket = null;
    this.connected = false;
    this.connecting = false;
    this.username = null;
    this.lastActivity = null;
    this.pollTimer = null;
    this.recvBuffer = Buffer.alloc(0);
    this.status = {
      connected: false,
      running: false,
      reason: 'Waiting for Discord Desktop in the background',
    };
  }

  getClientId() {
    const id = (process.env.DISCORD_CLIENT_ID || '').trim();
    return /^\d{15,22}$/.test(id) ? id : '';
  }

  getStatus() {
    return { ...this.status };
  }

  emitStatus(next) {
    const changed =
      this.status.connected !== next.connected ||
      this.status.running !== next.running ||
      this.status.username !== next.username ||
      this.status.reason !== next.reason;
    this.status = next;
    if (changed && typeof this.onStatusChange === 'function') {
      this.onStatusChange({ ...this.status });
    }
  }

  start() {
    if (this.pollTimer) return;
    this.tryConnect();
    this.pollTimer = setInterval(() => {
      if (!this.connected && !this.connecting) {
        this.tryConnect();
      }
    }, 10_000);
  }

  stop() {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.clearActivity();
    this.destroySocket();
  }

  destroySocket() {
    if (this.socket) {
      try {
        this.socket.removeAllListeners();
        this.socket.destroy();
      } catch {
        // ignore
      }
      this.socket = null;
    }
    this.connected = false;
    this.connecting = false;
    this.username = null;
    this.recvBuffer = Buffer.alloc(0);
  }

  tryConnect() {
    const clientId = this.getClientId();
    if (!clientId) {
      this.emitStatus({
        connected: false,
        running: false,
        reason: 'Add DISCORD_CLIENT_ID to .env to broadcast to Discord automatically',
      });
      return;
    }
    if (this.connected || this.connecting) return;
    this.connecting = true;

    const tryIndex = (idx) => {
      if (idx > 9) {
        this.connecting = false;
        this.emitStatus({
          connected: false,
          running: false,
          reason: 'Discord Desktop not detected in background (auto-checking every 10s)',
        });
        return;
      }

      const ipcPath = getIpcPath(idx);
      const sock = net.createConnection(ipcPath);
      let settled = false;

      sock.once('error', () => {
        if (settled) return;
        settled = true;
        try {
          sock.destroy();
        } catch {
          // ignore
        }
        tryIndex(idx + 1);
      });

      sock.once('connect', () => {
        settled = true;
        this.socket = sock;
        this.recvBuffer = Buffer.alloc(0);

        sock.on('data', (chunk) => this.handleData(chunk));
        sock.on('close', () => {
          this.destroySocket();
          this.emitStatus({
            connected: false,
            running: false,
            reason: 'Discord closed — waiting to reconnect automatically',
          });
        });
        sock.on('error', () => {
          this.destroySocket();
        });

        try {
          sock.write(encodeFrame(OP_HANDSHAKE, { v: 1, client_id: clientId }));
        } catch {
          this.destroySocket();
        }
      });
    };

    tryIndex(0);
  }

  handleData(chunk) {
    this.recvBuffer = Buffer.concat([this.recvBuffer, chunk]);
    while (this.recvBuffer.length >= 8) {
      const op = this.recvBuffer.readInt32LE(0);
      const len = this.recvBuffer.readInt32LE(4);
      if (len < 0 || len > 1024 * 1024) {
        this.destroySocket();
        return;
      }
      if (this.recvBuffer.length < 8 + len) break;

      const body = this.recvBuffer.subarray(8, 8 + len).toString('utf8');
      this.recvBuffer = this.recvBuffer.subarray(8 + len);

      let parsed = null;
      try {
        parsed = JSON.parse(body);
      } catch {
        continue;
      }

      if (op === OP_PING && this.socket) {
        this.socket.write(encodeFrame(OP_PONG, parsed));
      } else if (op === OP_CLOSE) {
        this.destroySocket();
        return;
      } else if (op === OP_FRAME && parsed?.cmd === 'DISPATCH' && parsed?.evt === 'READY') {
        this.connected = true;
        this.connecting = false;
        this.username = parsed?.data?.user?.global_name || parsed?.data?.user?.username || 'Discord';
        this.emitStatus({
          connected: true,
          running: true,
          username: this.username,
          reason: `Connected to Discord (${this.username})`,
        });
        if (this.lastActivity) {
          this.pushActivityFrame(this.lastActivity);
        }
      }
    }
  }

  setActivity(payload) {
    this.lastActivity = payload || null;
    if (!this.connected) {
      if (!this.connecting) this.tryConnect();
      return { ok: false, queued: true };
    }
    this.pushActivityFrame(this.lastActivity);
    return { ok: true };
  }

  clearActivity() {
    this.lastActivity = null;
    if (this.connected && this.socket) {
      try {
        this.socket.write(
          encodeFrame(OP_FRAME, {
            cmd: 'SET_ACTIVITY',
            args: { pid: process.pid, activity: null },
            nonce: crypto.randomUUID(),
          }),
        );
      } catch {
        // ignore
      }
    }
  }

  pushActivityFrame(payload) {
    if (!this.connected || !this.socket) return;
    if (!payload) {
      this.clearActivity();
      return;
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const pos = Math.max(0, Math.floor(payload.positionSec || 0));
    const dur = Math.max(0, Math.floor(payload.durationSec || 0));

    const activity = {
      type: 2, // Listening to
      details: String(payload.title || 'Cyanide').slice(0, 128),
      state: `by ${String(payload.artist || 'Unknown Artist')}`.slice(0, 128),
      assets: {
        large_image:
          typeof payload.artworkUrl === 'string' && payload.artworkUrl.startsWith('https://')
            ? payload.artworkUrl.slice(0, 256)
            : 'cyanide_logo',
        large_text: String(payload.album || 'Cyanide Desktop').slice(0, 128),
        small_text: payload.isPlaying ? 'Playing on Cyanide' : 'Paused on Cyanide',
      },
      instance: false,
    };

    if (payload.isPlaying && dur > 0) {
      const start = nowSec - pos;
      activity.timestamps = {
        start,
        end: start + dur,
      };
    }

    try {
      this.socket.write(
        encodeFrame(OP_FRAME, {
          cmd: 'SET_ACTIVITY',
          args: {
            pid: process.pid,
            activity,
          },
          nonce: crypto.randomUUID(),
        }),
      );
    } catch {
      this.destroySocket();
    }
  }
}

module.exports = { DiscordIpcManager };
