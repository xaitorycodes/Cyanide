const net = require('net');
const path = require('path');
const crypto = require('crypto');

const OP_HANDSHAKE = 0;
const OP_FRAME = 1;
const OP_CLOSE = 2;
const OP_PING = 3;
const OP_PONG = 4;
const DEFAULT_DISCORD_CLIENT_ID = '1582597471744426047';
const RECONNECT_BACKOFF_MS = [5_000, 10_000, 20_000, 30_000, 60_000];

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
  constructor(onStatusChange, options = {}) {
    this.onStatusChange = onStatusChange;
    this.ipcPathForIndex = typeof options.ipcPathForIndex === 'function' ? options.ipcPathForIndex : getIpcPath;
    this.socket = null;
    this.connected = false;
    this.connecting = false;
    this.username = null;
    this.lastActivity = null;
    this.pendingActivity = null;
    this.reconnectTimer = null;
    this.reconnectAttempt = 0;
    this.recvBuffer = Buffer.alloc(0);
    this.overrideClientId = '';
    this.enabled = false;
    this.pendingSetActivity = new Map();
    this.lastActivityAckAt = null;
    this.lastError = null;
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
      if (this.enabled && !this.connected && !this.connecting) {
        this.tryConnect();
      }
    }
  }

  getClientId() {
    const envId = (process.env.DISCORD_CLIENT_ID || '').trim();
    if (/^\d{15,22}$/.test(envId)) return envId;
    if (/^\d{15,22}$/.test(this.overrideClientId)) return this.overrideClientId;
    return DEFAULT_DISCORD_CLIENT_ID;
  }

  getStatus() {
    return { ...this.status };
  }

  getDiagnostics() {
    return {
      enabled: this.enabled,
      connected: this.connected,
      connecting: this.connecting,
      clientIdConfigured: Boolean(this.getClientId()),
      username: this.username,
      hasQueuedActivity: Boolean(this.lastActivity || this.pendingActivity),
      lastActivityAckAt: this.lastActivityAckAt,
      lastError: this.lastError,
      reconnectAttempt: this.reconnectAttempt,
    };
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

  clearReconnectTimer() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  scheduleReconnect() {
    this.clearReconnectTimer();
    if (!this.enabled || this.connected || this.connecting) return;
    const delay = RECONNECT_BACKOFF_MS[Math.min(this.reconnectAttempt, RECONNECT_BACKOFF_MS.length - 1)];
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.enabled && !this.connected && !this.connecting) {
        this.tryConnect();
      }
    }, delay);
  }

  setEnabled(enabled) {
    const next = Boolean(enabled);
    if (this.enabled === next) {
      if (next && !this.connected && !this.connecting && !this.reconnectTimer) {
        this.start();
      }
      return this.getStatus();
    }
    this.enabled = next;
    if (!next) {
      this.lastActivity = null;
      this.pendingActivity = null;
      this.stop('Discord Desktop integration disabled in Settings');
    } else {
      this.reconnectAttempt = 0;
      if (!this.lastActivity && this.pendingActivity) {
        this.lastActivity = this.pendingActivity;
      }
      this.start();
    }
    return this.getStatus();
  }

  connect() {
    this.enabled = true;
    this.reconnectAttempt = 0;
    if (!this.lastActivity && this.pendingActivity) {
      this.lastActivity = this.pendingActivity;
    }
    this.start();
    this.tryConnect();
    return this.getStatus();
  }

  disconnect() {
    this.enabled = false;
    this.lastActivity = null;
    this.pendingActivity = null;
    this.stop('Disconnected from Discord Desktop');
    return this.getStatus();
  }

  start() {
    if (!this.enabled) return;
    if (!this.connected && !this.connecting) {
      this.tryConnect();
    }
  }

  stop(reason) {
    this.clearReconnectTimer();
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
    this.pendingSetActivity.clear();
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
    this.clearReconnectTimer();
    this.connecting = true;

    const tryIndex = (idx) => {
      if (!this.enabled) {
        this.connecting = false;
        return;
      }
      if (idx > 9) {
        this.connecting = false;
        this.emitStatus({
          connected: false,
          running: false,
          reason: 'Discord Desktop not detected in background',
        });
        this.scheduleReconnect();
        return;
      }

      const ipcPath = this.ipcPathForIndex(idx);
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
        if (!this.enabled) {
          try {
            sock.destroy();
          } catch {
            // ignore
          }
          this.connecting = false;
          return;
        }
        this.socket = sock;
        this.recvBuffer = Buffer.alloc(0);

        sock.on('data', (chunk) => this.handleData(chunk));
        sock.on('close', () => {
          console.log('[DiscordIPC] socket closed');
          this.destroySocket();
          if (this.enabled) {
            this.emitStatus({
              connected: false,
              running: false,
              reason: 'Discord closed, reconnecting with backoff',
            });
            this.scheduleReconnect();
          }
        });
        sock.on('error', (err) => {
          console.warn('[DiscordIPC] socket error:', err?.message || err);
          this.destroySocket();
        });

        try {
          sock.write(encodeFrame(OP_HANDSHAKE, { v: 1, client_id: clientId }));
        } catch {
          this.destroySocket();
          if (this.enabled) this.scheduleReconnect();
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
        console.warn('[DiscordIPC] close frame:', closeMsg);
        this.destroySocket();
        this.emitStatus({
          connected: false,
          running: false,
          reason: closeMsg,
        });
        if (this.enabled) this.scheduleReconnect();
        return;
      } else if (op === OP_FRAME && parsed?.evt === 'ERROR') {
        const errCode = parsed?.data?.code;
        const errMsg = parsed?.data?.message || 'Discord rejected Rich Presence payload';
        this.lastError = errMsg;
        console.warn('[DiscordIPC] RPC error', errCode, errMsg);
        const nonce = parsed?.nonce;
        const pending = nonce ? this.pendingSetActivity.get(nonce) : null;
        if (nonce) this.pendingSetActivity.delete(nonce);
        if (pending && pending.fallbackLevel < 2) {
          console.log('[DiscordIPC] retrying SET_ACTIVITY with fallback level', pending.fallbackLevel + 1);
          this.pushActivityFrame(pending.payload, pending.fallbackLevel + 1);
        } else {
          this.emitStatus({
            connected: this.connected,
            running: true,
            username: this.username || undefined,
            reason: `Discord error: ${errMsg}`,
          });
        }
      } else if (op === OP_FRAME && parsed?.cmd === 'DISPATCH' && parsed?.evt === 'READY') {
        this.connected = true;
        this.connecting = false;
        this.reconnectAttempt = 0;
        this.lastError = null;
        this.clearReconnectTimer();
        this.username = parsed?.data?.user?.global_name || parsed?.data?.user?.username || 'Discord';
        console.log('[DiscordIPC] READY connected user =', this.username);
        this.emitStatus({
          connected: true,
          running: true,
          username: this.username,
          reason: `Connected to Discord (${this.username})`,
        });
        const queued = this.lastActivity || this.pendingActivity;
        if (queued) {
          this.lastActivity = queued;
          this.pendingActivity = null;
          this.pushActivityFrame(queued, 0);
        }
      } else if (op === OP_FRAME && parsed?.cmd === 'SET_ACTIVITY' && !parsed?.evt) {
        if (parsed?.nonce) this.pendingSetActivity.delete(parsed.nonce);
        this.lastActivityAckAt = Date.now();
        this.lastError = null;
        if (this.connected) {
          this.emitStatus({
            connected: true,
            running: true,
            username: this.username || undefined,
            reason: `Connected to Discord (${this.username || 'Discord'})`,
          });
        }
      }
    }
  }

  setActivity(payload) {
    if (!this.enabled) {
      this.pendingActivity = payload && payload.title ? payload : null;
      return { ok: false, disabled: true };
    }
    this.pendingActivity = null;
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
    this.pushActivityFrame(this.lastActivity, 0);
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

  buildActivityPayload(payload, fallbackLevel = 0) {
    const nowSec = Math.floor(Date.now() / 1000);
    const pos = Math.max(0, Math.floor(payload.positionSec || 0));
    const dur = Math.max(0, Math.floor(payload.durationSec || 0));

    const statusDisplay =
      payload.statusDisplay === 'song' || payload.statusDisplay === 'app' ? payload.statusDisplay : 'artist';
    const activityLayout = payload.activityLayout === 'song_first' ? 'song_first' : 'artist_first';
    const showAlbum = payload.showAlbum !== false;
    const showTimestamps = payload.showTimestamps !== false;
    const showButton = payload.showButton !== false;

    const songText = clampDiscordText(payload.isPlaying ? payload.title : `${payload.title} (paused)`, 'Cyanide');
    const artistText = clampDiscordText(payload.artist || 'Unknown Artist', 'Unknown Artist');
    const details = activityLayout === 'artist_first' ? artistText : songText;
    const state = activityLayout === 'artist_first' ? songText : artistText;
    const statusDisplayType =
      statusDisplay === 'app'
        ? 0
        : statusDisplay === 'artist'
          ? activityLayout === 'artist_first'
            ? 2
            : 1
          : activityLayout === 'artist_first'
            ? 1
            : 2;

    const activity = {
      type: 2, // Listening
      details,
      state,
      instance: false,
    };

    if (fallbackLevel < 2) {
      // status_display_type: 0 = Name ("Cyanide"), 1 = State, 2 = Details
      activity.status_display_type = statusDisplayType;

      // Never truncate an artwork URL > 256 chars; fall back to crisp YouTube thumbnail if available
      let artUrl = null;
      if (typeof payload.artworkUrl === 'string' && payload.artworkUrl.startsWith('https://') && payload.artworkUrl.length <= 256) {
        artUrl = payload.artworkUrl;
      } else if (typeof payload.videoId === 'string' && /^[A-Za-z0-9_-]{11}$/.test(payload.videoId)) {
        artUrl = `https://i.ytimg.com/vi/${payload.videoId}/hqdefault.jpg`;
      }
      if (artUrl) {
        const cleanAlbum = String(payload.album || '').trim();
        const isGenericAlbum = /^(liked music|liked songs|youtube playlist|youtube music|youtube|cyanide|single|unknown album|unknown)$/i.test(cleanAlbum);
        activity.assets = {
          large_image: artUrl,
          ...(showAlbum && cleanAlbum && !isGenericAlbum ? { large_text: clampDiscordText(cleanAlbum, '') } : {}),
        };
      }
    }

    if (fallbackLevel === 0 && showButton) {
      activity.buttons = [
        { label: 'Open Cyanide', url: 'https://f00lish.xyz/cyanide/' },
      ];
    }

    if (showTimestamps && payload.isPlaying && dur > 0) {
      const start = nowSec - pos;
      activity.timestamps = {
        start,
        end: start + dur,
      };
    }

    return activity;
  }

  pushActivityFrame(payload, fallbackLevel = 0) {
    if (!this.connected || !this.socket) return;
    if (!payload) {
      this.clearActivity();
      return;
    }

    const activity = this.buildActivityPayload(payload, fallbackLevel);
    const nonce = crypto.randomUUID();
    this.pendingSetActivity.set(nonce, { payload, fallbackLevel });
    if (this.pendingSetActivity.size > 20) {
      this.pendingSetActivity.delete(this.pendingSetActivity.keys().next().value);
    }

    try {
      this.socket.write(
        encodeFrame(OP_FRAME, {
          cmd: 'SET_ACTIVITY',
          args: {
            pid: process.pid,
            activity,
          },
          nonce,
        }),
      );
    } catch {
      this.pendingSetActivity.delete(nonce);
      this.destroySocket();
    }
  }
}

module.exports = { DiscordIpcManager };
