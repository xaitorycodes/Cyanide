const net = require('net');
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

function clampDiscordText(raw, fallback) {
  const cleaned = String(raw || fallback || 'Cyanide').trim().slice(0, 128);
  if (cleaned.length < 2) return `${cleaned || 'C'} `;
  return cleaned;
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
    this.overrideClientId = '';
    this.enabled = false;
    this.status = {
      connected: false,
      running: false,
      reason: 'Discord integration paused (waiting for sign-in / settings)',
    };
  }

  setClientId(id) {
    const clean = String(id || '').trim();
    if (/^\d{15,22}$/.test(clean) && clean !== this.overrideClientId) {
      this.overrideClientId = clean;
      if (!this.connected && !this.connecting) {
        this.tryConnect();
      }
    }
  }

  getClientId() {
    const envId = (process.env.DISCORD_CLIENT_ID || '').trim();
    if (/^\d{15,22}$/.test(envId)) return envId;
    if (/^\d{15,22}$/.test(this.overrideClientId)) return this.overrideClientId;
    return '';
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

  setEnabled(enabled) {
    const next = Boolean(enabled);
    if (this.enabled === next) {
      if (next && !this.pollTimer) this.start();
      return this.getStatus();
    }
    this.enabled = next;
    if (!next) {
      this.lastActivity = null;
      this.stop('Discord Desktop integration disabled in Settings');
    } else {
      this.start();
    }
    return this.getStatus();
  }

  connect() {
    this.enabled = true;
    this.start();
    this.tryConnect();
    return this.getStatus();
  }

  disconnect() {
    this.enabled = false;
    this.lastActivity = null;
    this.stop('Disconnected from Discord Desktop');
    return this.getStatus();
  }

  start() {
    if (!this.enabled || this.pollTimer) return;
    this.tryConnect();
    this.pollTimer = setInterval(() => {
      if (this.enabled && !this.connected && !this.connecting) {
        this.tryConnect();
      }
    }, 5_000);
  }

  stop(reason) {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.clearActivity();
    this.destroySocket();
    if (reason) {
      this.emitStatus({
        connected: false,
        running: false,
        reason,
      });
    }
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
    if (!this.enabled) return;
    const clientId = this.getClientId();
    if (!clientId) {
      this.emitStatus({
        connected: false,
        running: false,
        reason: 'Waiting for Discord App ID (f00lish.xyz Worker or local .env)',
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
          reason: 'Discord Desktop not detected in background (auto-checking every 5s)',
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
          if (this.enabled) {
            this.emitStatus({
              connected: false,
              running: false,
              reason: 'Discord closed — waiting to reconnect automatically',
            });
          }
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
        const closeMsg = parsed?.message ? `Discord closed (${parsed.message})` : 'Discord closed connection';
        this.destroySocket();
        this.emitStatus({
          connected: false,
          running: false,
          reason: closeMsg,
        });
        return;
      } else if (op === OP_FRAME && parsed?.evt === 'ERROR') {
        const errMsg = parsed?.data?.message || 'Discord rejected Rich Presence payload';
        this.emitStatus({
          connected: this.connected,
          running: true,
          username: this.username || undefined,
          reason: `Discord error: ${errMsg}`,
        });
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
    if (!this.enabled) {
      return { ok: false, disabled: true };
    }
    if (!payload || !payload.title) {
      this.lastActivity = null;
      if (this.connected) this.clearActivity();
      return { ok: true };
    }
    this.lastActivity = payload;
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

    const artist = payload.artist || 'Unknown Artist';
    const activity = {
      type: 2, // Listening to
      // Show "Listening to <song name>" (details) with "by <artist>"
      status_display_type: 2, // 0 = app name, 1 = state, 2 = details
      details: clampDiscordText(payload.isPlaying ? payload.title : `${payload.title} (paused)`, 'Cyanide'),
      state: clampDiscordText(`by ${artist}`, 'by Unknown Artist'),
      buttons: [
        { label: 'Open Cyanide', url: 'https://f00lish.xyz/cyanide/' },
      ],
      instance: false,
    };

    // Only attach valid HTTPS artwork URLs so Discord never rejects missing developer asset keys
    if (typeof payload.artworkUrl === 'string' && payload.artworkUrl.startsWith('https://')) {
      activity.assets = {
        large_image: payload.artworkUrl.slice(0, 256),
        large_text: clampDiscordText(payload.album || 'Cyanide', 'Cyanide'),
      };
    }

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
