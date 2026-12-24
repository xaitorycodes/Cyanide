const { app, BrowserWindow, dialog, globalShortcut, ipcMain, Menu, Tray, nativeImage, safeStorage, screen, shell, session } = require('electron');
const { execFile, spawn } = require('child_process');
const net = require('net');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { DiscordIpcManager } = require('./discordIpc.cjs');

let mainWindow = null;
let oauthWindow = null;
const IS_MAC = process.platform === 'darwin';
let isQuitting = false;
let tray = null;
let discordIpc = null;

const EMBEDDED_PORT = Number(process.env.YUMA_PORT || 38420);

// Music player: allow resuming playback without a fresh click (e.g. media keys, next track)
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

function loadWindowsEnv() {
  const candidates = [
    path.join(app.getPath('userData'), '.env'),
    path.join(path.dirname(process.execPath), '.env'),
    path.join(__dirname, '..', '.env'),
  ];
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    try {
      const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
      for (const raw of lines) {
        const line = raw.trim();
        if (!line || line.startsWith('#')) continue;
        const eq = line.indexOf('=');
        if (eq <= 0) continue;
        const key = line.slice(0, eq).trim();
        const val = line.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
        if (key && !(key in process.env)) {
          process.env[key] = val;
        }
      }
    } catch {
      // ignore unreadable .env
    }
  }
}

function findAvailablePort(preferredPort) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.unref();
    probe.once('error', () => {
      const ephemeral = net.createServer();
      ephemeral.unref();
      ephemeral.once('error', () => resolve(preferredPort));
      ephemeral.listen(0, '127.0.0.1', () => {
        const addr = ephemeral.address();
        const port = typeof addr === 'object' && addr ? addr.port : preferredPort;
        ephemeral.close(() => resolve(port));
      });
    });
    probe.listen(preferredPort, '127.0.0.1', () => {
      probe.close(() => resolve(preferredPort));
    });
  });
}

async function waitForServer(url, timeoutMs = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const [statusRes, rootRes] = await Promise.all([
        fetch(`${url}/api/integrations/status`),
        fetch(`${url}/`),
      ]);
      const rootType = rootRes.headers.get('content-type') || '';
      if (statusRes.ok && rootRes.ok && rootType.includes('text/html')) return true;
    } catch {
      // retry until ready
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

async function startEmbeddedBackend() {
  loadWindowsEnv();
  const bundledServer = path.join(__dirname, '..', 'dist-electron', 'server.mjs');
  if (!fs.existsSync(bundledServer)) return null;

  const activePort = await findAvailablePort(EMBEDDED_PORT);
  const localUrl = `http://127.0.0.1:${activePort}`;
  process.env.NODE_ENV = 'production';
  process.env.PORT = String(activePort);
  process.env.YUMA_HOST = '127.0.0.1';
  process.env.YUMA_DIST_DIR = path.join(__dirname, '..', 'dist');
  process.env.YUMA_DATA_DIR = app.getPath('userData');
  if (!process.env.APP_URL || process.env.APP_URL === `http://127.0.0.1:${EMBEDDED_PORT}`) {
    process.env.APP_URL = localUrl;
  }

  await import(pathToFileURL(bundledServer).href);
  const ready = await waitForServer(localUrl);
  return ready ? localUrl : null;
}

async function createWindow() {
  loadWindowsEnv();

  // YouTube rejects embeds without a valid https embedder identity (error 150/152/153).
  // The app is served from loopback, so identify it with its public https domain instead.
  const embedReferer = (process.env.CYANIDE_EMBED_REFERER || 'https://cyanide.f00lish.xyz/').trim();
  try {
    session.defaultSession.webRequest.onBeforeSendHeaders(
      {
        urls: [
          'https://www.youtube.com/*',
          'https://www.youtube-nocookie.com/*',
          'https://*.googlevideo.com/*',
        ],
      },
      (details, callback) => {
        const headers = { ...details.requestHeaders };
        const ref = headers.Referer || headers.referer || '';
        if (!ref || ref.startsWith('http://127.0.0.1') || ref.startsWith('http://localhost') || ref.startsWith('file://')) {
          delete headers.referer;
          headers.Referer = embedReferer;
        }
        callback({ requestHeaders: headers });
      },
    );
  } catch {
    // ignore if webRequest already attached
  }

  try {
    session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
      const originUrl = webContents?.getURL() || '';
      const isLoopback = originUrl.startsWith('http://127.0.0.1:') || originUrl.startsWith('http://localhost:');
      if (isLoopback && (permission === 'media' || permission === 'clipboard-read' || permission === 'clipboard-sanitized-write')) {
        callback(true);
        return;
      }
      callback(false);
    });
  } catch {
    // ignore if permission handler cannot be set
  }

  const iconIco = path.join(__dirname, '..', 'public', 'cyanide-icon.ico');
  const iconPng = path.join(__dirname, '..', 'public', 'cyanide-icon.png');
  const winIcon = IS_MAC ? iconPng : fs.existsSync(iconIco) ? iconIco : iconPng;

  // macOS keeps native traffic-light buttons over our custom title bar;
  // Windows uses a frameless acrylic window with our own caption buttons.
  const platformWindowOptions = IS_MAC
    ? {
        titleBarStyle: 'hiddenInset',
        trafficLightPosition: { x: 16, y: 20 },
        vibrancy: 'under-window',
        visualEffectState: 'active',
      }
    : {
        frame: false,
        titleBarStyle: 'hidden',
        backgroundMaterial: 'acrylic',
        autoHideMenuBar: true,
      };

  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 920,
    minHeight: 620,
    show: false,
    backgroundColor: '#06070a',
    icon: winIcon,
    ...platformWindowOptions,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.show();
  });

  // macOS convention: the red button hides the window (music keeps playing); Cmd+Q quits
  if (IS_MAC) {
    mainWindow.on('close', (e) => {
      if (!isQuitting) {
        e.preventDefault();
        mainWindow?.hide();
      }
    });
  }

  // Sign-in runs in a window managed by the main process (see yuma:oauth-start).
  // Any other https link opens in the default browser.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        void shell.openExternal(url);
      }
    } catch {
      // ignore invalid url
    }
    return { action: 'deny' };
  });

  // Real Web Audio DSP injection into YouTube embed frame for Windows .exe (5-Band EQ, Reverb, 8D, True Pitch, Tempo, Live FFT)
  let latestDspSettings = null;
  let fftPollTimer = null;

  const findYouTubeEmbedFrame = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return null;
    try {
      const frames = mainWindow.webContents.mainFrame?.framesInSubtree || [];
      return frames.find((f) => typeof f.url === 'string' && f.url.includes('youtube.com/embed')) || null;
    } catch {
      return null;
    }
  };

  const pushDspToYouTubeFrame = async (settings) => {
    latestDspSettings = settings;
    const ytFrame = findYouTubeEmbedFrame();
    if (!ytFrame || !settings) return;
    const safeJson = JSON.stringify(settings);
    const script = `(() => {
      try {
        const s = ${safeJson};
        const video = document.querySelector('video');
        if (!video) return;
        const preserve = s.preservePitch !== false;
        const pitchFactor = preserve ? 1 : Math.pow(2, (s.pitchSemitones || 0) / 12);
        const rate = Math.max(0.5, Math.min(2.0, (s.tempo || 1) * pitchFactor));
        if ('preservesPitch' in video) video.preservesPitch = preserve;
        if ('webkitPreservesPitch' in video) video.webkitPreservesPitch = preserve;
        video.playbackRate = rate;

        if (!window.__cyanideDsp) {
          const ctx = new (window.AudioContext || window.webkitAudioContext)();
          const src = ctx.createMediaElementSource(video);
          const preamp = ctx.createGain();
          const freqs = [60, 230, 910, 3600, 14000];
          const eq = freqs.map((f, i) => {
            const b = ctx.createBiquadFilter();
            b.type = i === 0 ? 'lowshelf' : i === freqs.length - 1 ? 'highshelf' : 'peaking';
            b.frequency.value = f;
            b.Q.value = 1.1;
            return b;
          });
          const dry = ctx.createGain();
          const wet = ctx.createGain();
          const conv = ctx.createConvolver();
          const len = Math.floor(ctx.sampleRate * 1.8);
          const ir = ctx.createBuffer(2, len, ctx.sampleRate);
          for (let c = 0; c < 2; c++) {
            const ch = ir.getChannelData(c);
            for (let i = 0; i < len; i++) ch[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.3);
          }
          conv.buffer = ir;
          const comp = ctx.createDynamicsCompressor();
          const panner = ctx.createStereoPanner();
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 256;
          analyser.smoothingTimeConstant = 0.78;
          src.connect(preamp);
          let node = preamp;
          for (const b of eq) { node.connect(b); node = b; }
          node.connect(dry);
          node.connect(conv);
          conv.connect(wet);
          dry.connect(comp);
          wet.connect(comp);
          comp.connect(panner);
          panner.connect(analyser);
          analyser.connect(ctx.destination);
          window.__cyanideDsp = { ctx, preamp, eq, dry, wet, comp, panner, analyser, orbitPhase: 0, s };
          const tick = () => {
            const d = window.__cyanideDsp;
            if (d && d.s && !d.s.bypassed && d.s.eightDEnabled) {
              d.orbitPhase += 0.016 * (d.s.eightDSpeedHz || 0.18) * Math.PI * 2;
              d.panner.pan.setTargetAtTime(Math.sin(d.orbitPhase) * Math.min(1, 0.55 * (d.s.spatialWidth || 1.2)), d.ctx.currentTime, 0.05);
            }
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        }
        const d = window.__cyanideDsp;
        d.s = s;
        if (d.ctx.state === 'suspended') d.ctx.resume();
        const now = d.ctx.currentTime;
        const bp = Boolean(s.bypassed);
        const totalPre = bp ? 0 : (s.eqEnabled ? (s.preampDb || 0) : 0) + (s.loudnessEnabled ? (s.loudnessDb || 0) : 0);
        d.preamp.gain.setTargetAtTime(Math.pow(10, totalPre / 20), now, 0.04);
        d.eq.forEach((b, idx) => {
          b.gain.setTargetAtTime(bp || !s.eqEnabled ? 0 : ((s.bandGainsDb && s.bandGainsDb[idx]) || 0), now, 0.04);
        });
        const wetMix = bp || !s.reverbEnabled ? 0 : Math.max(0, Math.min(0.85, s.reverbMix || 0));
        d.wet.gain.setTargetAtTime(wetMix, now, 0.06);
        d.dry.gain.setTargetAtTime(1 - wetMix * 0.35, now, 0.06);
        d.comp.threshold.setTargetAtTime(!bp && s.loudnessEnabled ? -22 : -10, now, 0.06);
        if (bp || !s.eightDEnabled) {
          d.panner.pan.setTargetAtTime(0, now, 0.08);
        }
      } catch {}
    })();`;
    try {
      await ytFrame.executeJavaScript(script, true);
    } catch {
      // frame navigating
    }
  };

  mainWindow.webContents.on('did-frame-finish-load', () => {
    if (latestDspSettings) {
      void pushDspToYouTubeFrame(latestDspSettings);
    }
  });

  ipcMain.removeAllListeners('yuma:dsp-update');
  ipcMain.on('yuma:dsp-update', (_evt, settings) => {
    void pushDspToYouTubeFrame(settings);
  });

  let fftBusy = false;
  const pollSpectrum = async () => {
    if (fftBusy || !fftPollTimer) return;
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const ytFrame = findYouTubeEmbedFrame();
    if (!ytFrame) return;
    try {
      fftBusy = true;
      const bins = await ytFrame.executeJavaScript(
        `(() => {
          const d = window.__cyanideDsp;
          if (!d || !d.analyser) return null;
          const arr = new Uint8Array(64);
          d.analyser.getByteFrequencyData(arr);
          return Array.from(arr);
        })()`,
        true,
      );
      if (Array.isArray(bins) && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('yuma:fft-data', bins);
      }
    } catch {
      // ignore transient frame transitions
    }
    finally {
      fftBusy = false;
    }
  };

  const owner = mainWindow;
  let spectrumRequested = false;
  const refreshSpectrum = () => {
    const enabled = spectrumRequested && owner.isVisible() && !owner.isMinimized();
    if (enabled && !fftPollTimer) fftPollTimer = setInterval(pollSpectrum, 60);
    if (!enabled && fftPollTimer) {
      clearInterval(fftPollTimer);
      fftPollTimer = null;
    }
  };
  owner.webContents.ipc.on('yuma:fft-watch', (_, active) => {
    spectrumRequested = active === true;
    refreshSpectrum();
  });
  owner.webContents.on('did-start-navigation', (_, _url, inPlace, mainFrame) => {
    if (mainFrame && !inPlace) {
      spectrumRequested = false;
      refreshSpectrum();
    }
  });
  for (const event of ['show', 'hide', 'minimize', 'restore']) owner.on(event, refreshSpectrum);

  const devUrl = process.env.YUMA_DEV_URL || 'http://127.0.0.1:3000';
  if (process.env.NODE_ENV === 'development') {
    await mainWindow.loadURL(devUrl);
  } else {
    const serverUrl = await startEmbeddedBackend();
    if (serverUrl) {
      await mainWindow.loadURL(serverUrl);
    } else {
      await mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
    }
  }

  mainWindow.on('closed', () => {
    if (fftPollTimer) {
      clearInterval(fftPollTimer);
      fftPollTimer = null;
    }
    mainWindow = null;
  });
}

function openOAuthWindow(provider, url) {
  return new Promise((resolve) => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      resolve({ type: 'error', provider, error: 'Main window is not available' });
      return;
    }
    if (oauthWindow && !oauthWindow.isDestroyed()) {
      oauthWindow.close();
    }

    let result = null;
    let settled = false;
    const settle = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    const win = new BrowserWindow({
      width: 520,
      height: 720,
      parent: mainWindow,
      modal: false,
      show: false,
      autoHideMenuBar: true,
      title:
        provider === 'discord'
          ? 'Sign in with Discord'
          : provider === 'google'
            ? 'Sign in with Google'
            : provider === 'lastfm'
              ? 'Sign in with Last.fm'
              : 'Sign in with Spotify',
      backgroundColor: '#0b0b0f',
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    win.setMenu(null);
    oauthWindow = win;

    const isCallback = (target) => {
      try {
        const u = new URL(target);
        return (
          (u.hostname === '127.0.0.1' || u.hostname === 'localhost') &&
          (/^\/auth\/(google|spotify|lastfm)\/callback\/?$/.test(u.pathname) || u.pathname === '/social/callback')
        );
      } catch {
        return false;
      }
    };

    win.webContents.on('did-navigate', (_e, target, httpResponseCode) => {
      if (!isCallback(target)) return;
      const u = new URL(target);
      const providerError = u.searchParams.get('error');
      const token = u.searchParams.get('token') || undefined;
      const refreshToken = u.searchParams.get('refresh') || undefined;
      if (u.pathname === '/social/callback') {
        result = token && !providerError
          ? { type: 'success', provider, token, ...(refreshToken ? { refreshToken } : {}) }
          : { type: 'error', provider, error: providerError || 'Discord sign-in was cancelled.' };
        return;
      }
      result =
        httpResponseCode >= 200 && httpResponseCode < 300 && !providerError
          ? { type: 'success', provider }
          : { type: 'error', provider, error: providerError ? `Sign-in was cancelled (${providerError})` : 'Sign-in failed. Please try again.' };
    });

    win.webContents.on('did-finish-load', () => {
      if (result && !win.isDestroyed()) {
        // Give the callback page a moment to store the session cookie, then close
        setTimeout(() => {
          if (!win.isDestroyed()) win.close();
        }, 250);
      }
    });

    // Links inside the sign-in page (help, privacy) open in the browser
    win.webContents.setWindowOpenHandler(({ url: link }) => {
      if (/^https?:/i.test(link)) void shell.openExternal(link);
      return { action: 'deny' };
    });

    win.once('ready-to-show', () => win.show());
    win.on('closed', () => {
      if (oauthWindow === win) oauthWindow = null;
      settle(result || { type: 'closed', provider });
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.focus();
    });

    win.loadURL(url).catch(() => {
      if (!result) result = { type: 'error', provider, error: 'Could not load the sign-in page. Check your connection.' };
      if (!win.isDestroyed()) win.close();
    });
  });
}

const MINI_SIZE = { width: 400, height: 128 };
let savedBounds = null;
let savedMaximized = false;

function setMiniMode(enabled) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (enabled) {
    if (savedBounds) return;
    savedMaximized = mainWindow.isMaximized();
    if (savedMaximized) mainWindow.unmaximize();
    savedBounds = mainWindow.getBounds();
    mainWindow.setMinimumSize(320, 110);
    const { workArea } = screen.getDisplayMatching(savedBounds);
    mainWindow.setBounds({
      x: workArea.x + workArea.width - MINI_SIZE.width - 24,
      y: workArea.y + workArea.height - MINI_SIZE.height - 24,
      ...MINI_SIZE,
    });
    mainWindow.setResizable(false);
    mainWindow.setMaximizable(false);
    mainWindow.setAlwaysOnTop(true, 'floating');
    if (IS_MAC) mainWindow.setWindowButtonVisibility(false);
    mainWindow.setSkipTaskbar(false);
  } else {
    if (!savedBounds) return;
    mainWindow.setAlwaysOnTop(false);
    if (IS_MAC) mainWindow.setWindowButtonVisibility(true);
    mainWindow.setResizable(true);
    mainWindow.setMaximizable(true);
    mainWindow.setMinimumSize(960, 640);
    mainWindow.setBounds(savedBounds);
    if (savedMaximized) mainWindow.maximize();
    savedBounds = null;
  }
  mainWindow.webContents.send('yuma:mini-mode-changed', enabled);
}

app.whenReady().then(async () => {
  if (IS_MAC) {
    // Standard macOS app menu so Cmd+Q, Cmd+W, Cmd+C/V and Cmd+M work
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        { role: 'appMenu' },
        { role: 'editMenu' },
        {
          label: 'Playback',
          submenu: [
            { label: 'Play / Pause', accelerator: 'Space', registerAccelerator: false, click: () => mainWindow?.webContents.send('yuma:media-key', 'play-pause') },
            { label: 'Next Track', accelerator: 'CmdOrCtrl+Right', click: () => mainWindow?.webContents.send('yuma:media-key', 'next') },
            { label: 'Previous Track', accelerator: 'CmdOrCtrl+Left', click: () => mainWindow?.webContents.send('yuma:media-key', 'prev') },
          ],
        },
        { role: 'windowMenu' },
      ]),
    );
  } else {
    Menu.setApplicationMenu(null);
  }
  // Drop service-worker caches left by older builds so every update actually shows up.
  // Bounded by a timeout: a locked storage database must never block startup.
  const withTimeout = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(r, ms))]);
  try {
    await withTimeout(
      Promise.all([
        session.defaultSession.clearStorageData({ storages: ['serviceworkers', 'cachestorage'] }),
        session.defaultSession.clearCache(),
      ]),
      2500,
    );
  } catch {
    // non-fatal
  }
  await createWindow();

  // Discord Desktop Rich Presence manager stays disabled until user signs in and setting allows it
  discordIpc = new DiscordIpcManager((status) => {
    console.log('[DiscordIPC] status:', { connected: status.connected, reason: status.reason });
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('yuma:discord-status', status);
    }
  });

  // If no local DISCORD_CLIENT_ID is set, fetch the public Discord Application ID from f00lish.xyz Worker
  if (!process.env.DISCORD_CLIENT_ID) {
    const cloudBase = (process.env.CYANIDE_CLOUD_API_URL || 'https://f00lish.xyz').trim().replace(/\/+$/, '');
    fetch(`${cloudBase}/api/cyanide/config`)
      .then((r) => (r.ok ? r.json() : null))
      .then((cfg) => {
        if (cfg && typeof cfg.discordClientId === 'string' && cfg.discordClientId.trim()) {
          discordIpc?.setClientId(cfg.discordClientId.trim());
        }
      })
      .catch(() => {
        // Optional cloud config fetch
      });
  }

  try {
    const iconPath = path.join(__dirname, '..', 'public', 'cyanide-icon.png');
    tray = new Tray(nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 }));
    tray.setToolTip('Cyanide');
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Show Cyanide', click: () => mainWindow?.show() },
        { label: 'Play / Pause', click: () => mainWindow?.webContents.send('yuma:media-key', 'play-pause') },
        { label: 'Next Track', click: () => mainWindow?.webContents.send('yuma:media-key', 'next') },
        { type: 'separator' },
        { label: 'Quit', click: () => { isQuitting = true; app.quit(); } },
      ]),
    );
    tray.on('click', () => mainWindow?.show());
  } catch {
    // Tray optional in headless contexts
  }

const UPDATE_REPO = 'xaitorycodes/cyanide';
let updateState = { state: 'idle', currentVersion: app.getVersion() };

function compareSemver(a, b) {
  const pa = String(a || '0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function broadcastUpdate(next) {
  updateState = { ...updateState, ...next, currentVersion: app.getVersion() };
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('yuma:update-status', updateState);
  }
}

async function checkForUpdates(manual = false) {
  if (updateState.state === 'downloading') return updateState;
  broadcastUpdate({ state: 'checking', error: undefined });
  try {
    const res = await fetch(`https://api.github.com/repos/${UPDATE_REPO}/releases/latest`, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `Cyanide/${app.getVersion()}`,
      },
      signal: AbortSignal.timeout(10000),
    });
    if (res.status === 404) {
      broadcastUpdate({ state: manual ? 'up-to-date' : 'idle', latestVersion: app.getVersion() });
      return updateState;
    }
    if (!res.ok) throw new Error(`GitHub returned ${res.status}`);
    const release = await res.json();
    const latestVersion = String(release.tag_name || release.name || '').replace(/^v/i, '').trim();
    const assets = Array.isArray(release.assets) ? release.assets : [];
    const named = (re) => assets.find((a) => typeof a.name === 'string' && re.test(a.name));
    const setupAsset = IS_MAC
      ? named(process.arch === 'arm64' ? /arm64.*\.dmg$/i : /x64.*\.dmg$/i) ||
        named(/universal.*\.dmg$/i) ||
        named(/\.dmg$/i)
      : named(/setup.*\.exe$/i) ||
        assets.find((a) => typeof a.name === 'string' && /\.exe$/i.test(a.name) && !/portable/i.test(a.name)) ||
        named(/\.exe$/i);

    if (latestVersion && compareSemver(latestVersion, app.getVersion()) > 0 && setupAsset?.browser_download_url) {
      broadcastUpdate({
        state: 'available',
        latestVersion,
        releaseNotes: typeof release.body === 'string' ? release.body.slice(0, 1200) : '',
        releaseUrl: release.html_url || `https://github.com/${UPDATE_REPO}/releases/latest`,
        downloadUrl: setupAsset.browser_download_url,
        assetName: setupAsset.name,
        progress: 0,
      });
    } else {
      broadcastUpdate({ state: manual ? 'up-to-date' : 'idle', latestVersion: latestVersion || app.getVersion() });
    }
  } catch (err) {
    broadcastUpdate({
      state: manual ? 'error' : 'idle',
      error: err instanceof Error ? err.message : 'Could not check for updates',
    });
  }
  return updateState;
}

async function downloadAndInstallUpdate() {
  if (!updateState.downloadUrl) return { ok: false, error: 'No update available' };
  const url = updateState.downloadUrl;
  const filename = (updateState.assetName || 'Cyanide-Setup-Update.exe').replace(/[^A-Za-z0-9._-]/g, '_');
  const destPath = path.join(app.getPath('temp'), filename);
  broadcastUpdate({ state: 'downloading', progress: 0, error: undefined });
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': `Cyanide/${app.getVersion()}` },
      redirect: 'follow',
    });
    if (!res.ok || !res.body) throw new Error(`Download failed (${res.status})`);
    const total = Number(res.headers.get('content-length') || 0);
    const writer = fs.createWriteStream(destPath);
    let downloaded = 0;
    let lastEmit = 0;
    const reader = res.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      writer.write(Buffer.from(value));
      downloaded += value.byteLength;
      const now = Date.now();
      if (total > 0 && now - lastEmit > 150) {
        lastEmit = now;
        broadcastUpdate({ state: 'downloading', progress: Math.min(99, Math.round((downloaded / total) * 100)) });
      }
    }
    await new Promise((resolve, reject) => {
      writer.on('finish', resolve);
      writer.on('error', reject);
      writer.end();
    });
    broadcastUpdate({ state: 'ready', progress: 100 });
    if (IS_MAC) {
      // Open the downloaded .dmg so the user can drag the new Cyanide into Applications
      const openErr = await shell.openPath(destPath);
      if (openErr) throw new Error(openErr);
      setTimeout(() => {
        isQuitting = true;
        app.quit();
      }, 1500);
      return { ok: true };
    }
    // Launch the installer detached and quit Cyanide immediately so files aren't locked
    const child = spawn(destPath, [], { detached: true, stdio: 'ignore' });
    child.unref();
    setTimeout(() => app.quit(), 400);
    return { ok: true };
  } catch (err) {
    broadcastUpdate({
      state: 'error',
      error: err instanceof Error ? err.message : 'Update download failed',
    });
    return { ok: false, error: updateState.error };
  }
}

  ipcMain.handle('yuma:oauth-start', (_evt, payload) => {
    const provider =
      payload?.provider === 'spotify'
        ? 'spotify'
        : payload?.provider === 'lastfm'
          ? 'lastfm'
          : payload?.provider === 'discord'
            ? 'discord'
            : 'google';
    const url = typeof payload?.url === 'string' ? payload.url : '';
    try {
      const host = new URL(url).hostname;
      if (
        host !== 'accounts.google.com' &&
        host !== 'accounts.spotify.com' &&
        host !== 'www.last.fm' &&
        host !== 'last.fm' &&
        host !== 'discord.com' &&
        host !== 'f00lish.xyz'
      ) {
        return { type: 'error', provider, error: 'Unexpected sign-in address' };
      }
    } catch {
      return { type: 'error', provider, error: 'Invalid sign-in address' };
    }
    return openOAuthWindow(provider, url);
  });

  ipcMain.handle('yuma:update-check', () => checkForUpdates(true));
  ipcMain.handle('yuma:update-state', () => updateState);
  ipcMain.handle('yuma:update-install', () => downloadAndInstallUpdate());

  // Check for updates shortly after launch and every 4 hours
  setTimeout(() => void checkForUpdates(false), 6000);
  setInterval(() => void checkForUpdates(false), 4 * 60 * 60 * 1000);

  ipcMain.on('yuma:mini-mode', (_evt, enabled) => setMiniMode(Boolean(enabled)));

  ipcMain.on('yuma:window-control', (_evt, action) => {
    if (!mainWindow) return;
    if (action === 'minimize') mainWindow.minimize();
    if (action === 'maximize') {
      if (mainWindow.isMaximized()) mainWindow.unmaximize();
      else mainWindow.maximize();
    }
    if (action === 'close') mainWindow.close();
  });

  ipcMain.handle('yuma:discord-presence', (_evt, payload) => {
    if (!discordIpc) return { ok: false };
    return discordIpc.setActivity(payload);
  });

  ipcMain.handle('yuma:discord-status', () => {
    if (!discordIpc) {
      return { connected: false, running: false, reason: 'Discord IPC not initialized' };
    }
    return discordIpc.getStatus();
  });

  ipcMain.handle('yuma:discord-set-enabled', (_evt, enabled) => {
    if (!discordIpc) return { connected: false, running: false, reason: 'Discord IPC not initialized' };
    return discordIpc.setEnabled(Boolean(enabled));
  });

  ipcMain.handle('yuma:discord-connect', () => {
    if (!discordIpc) return { connected: false, running: false, reason: 'Discord IPC not initialized' };
    return discordIpc.connect();
  });

  ipcMain.handle('yuma:discord-disconnect', () => {
    if (!discordIpc) return { connected: false, running: false, reason: 'Discord IPC not initialized' };
    return discordIpc.disconnect();
  });

  ipcMain.handle('yuma:discord-diagnostics', () => {
    if (!discordIpc) return null;
    return discordIpc.getDiagnostics();
  });

  const getVaultFilePath = () => path.join(app.getPath('userData'), 'discord-auth.vault');

  ipcMain.handle('yuma:auth-backend', () => (safeStorage.isEncryptionAvailable() ? 'safeStorage' : 'unavailable'));

  ipcMain.handle('yuma:auth-get', () => {
    try {
      const vaultFile = getVaultFilePath();
      if (!fs.existsSync(vaultFile) || !safeStorage.isEncryptionAvailable()) return null;
      const encryptedBuf = fs.readFileSync(vaultFile);
      return safeStorage.decryptString(encryptedBuf);
    } catch {
      return null;
    }
  });

  ipcMain.handle('yuma:auth-set', (_evt, jsonStr) => {
    try {
      if (!safeStorage.isEncryptionAvailable()) {
        return { ok: false, backend: 'unavailable' };
      }
      const vaultFile = getVaultFilePath();
      fs.mkdirSync(path.dirname(vaultFile), { recursive: true });
      const encryptedBuf = safeStorage.encryptString(String(jsonStr || ''));
      fs.writeFileSync(vaultFile, encryptedBuf, { mode: 0o600 });
      return { ok: true, backend: 'safeStorage' };
    } catch {
      return { ok: false, backend: 'unavailable' };
    }
  });

  ipcMain.handle('yuma:auth-clear', () => {
    try {
      const vaultFile = getVaultFilePath();
      if (fs.existsSync(vaultFile)) fs.unlinkSync(vaultFile);
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.handle('yuma:device-info', () => ({
    name: (os.hostname() || '').trim() || (IS_MAC ? 'Mac' : 'Windows PC'),
    type: 'desktop',
    platform: IS_MAC ? 'macos' : 'windows',
  }));

  let cachedAudioOutput = { checkedAt: 0, value: null };
  ipcMain.handle('yuma:audio-output-info', async () => {
    const now = Date.now();
    if (now - cachedAudioOutput.checkedAt < 12_000) {
      return cachedAudioOutput.value;
    }
    if (process.platform === 'win32') {
      const detected = await new Promise((resolve) => {
        execFile(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            "Get-PnpDevice -Class MEDIA -Status OK -ErrorAction SilentlyContinue | Where-Object { $_.InstanceId -match 'BTHENUM|BTHHFENUM|BTHLE' } | Select-Object -First 1 -ExpandProperty FriendlyName",
          ],
          { windowsHide: true, timeout: 3000 },
          (err, stdout) => {
            if (err || !stdout) return resolve(null);
            const cleaned = String(stdout)
              .trim()
              .replace(/\s+(Stereo|Hands-Free AG Audio|Hands-Free|Avrcp Transport)$/i, '')
              .trim();
            if (!cleaned) return resolve(null);
            resolve({ name: cleaned, type: 'bluetooth' });
          },
        );
      });
      cachedAudioOutput = { checkedAt: now, value: detected };
      return detected;
    }
    cachedAudioOutput = { checkedAt: now, value: null };
    return null;
  });

  ipcMain.handle('yuma:open-bluetooth-settings', async () => {
    try {
      if (process.platform === 'win32') {
        await shell.openExternal('ms-settings:bluetooth');
        return true;
      }
      if (IS_MAC) {
        await shell.openExternal('x-apple.systempreferences:com.apple.BluetoothSettings');
        return true;
      }
    } catch {
      return false;
    }
    return false;
  });

  ipcMain.handle('yuma:pick-music-folders', async () => {
    if (!mainWindow || mainWindow.isDestroyed()) return [];
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Select Music Folders',
      properties: ['openDirectory', 'multiSelections'],
    });
    return res.canceled ? [] : res.filePaths;
  });

  ipcMain.handle('yuma:pick-music-files', async () => {
    if (!mainWindow || mainWindow.isDestroyed()) return [];
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Import Audio Files',
      properties: ['openFile', 'multiSelections'],
      filters: [
        {
          name: 'Audio Files',
          extensions: ['flac', 'alac', 'm4a', 'wav', 'aif', 'aiff', 'mp3', 'aac', 'ogg', 'opus', 'oga', 'wma'],
        },
        { name: 'All Files', extensions: ['*'] },
      ],
    });
    return res.canceled ? [] : res.filePaths;
  });

  ipcMain.handle('yuma:pick-download-dir', async () => {
    if (!mainWindow || mainWindow.isDestroyed()) return null;
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Select Offline Downloads Folder',
      properties: ['openDirectory', 'createDirectory'],
    });
    return res.canceled || !res.filePaths?.length ? null : res.filePaths[0];
  });

  const makeThumbIcon = (kind) => {
    const size = 16;
    const buf = Buffer.alloc(size * size * 4, 0);
    const setPx = (x, y) => {
      if (x < 0 || x >= size || y < 0 || y >= size) return;
      const i = (y * size + x) * 4;
      buf[i] = 255; buf[i + 1] = 255; buf[i + 2] = 255; buf[i + 3] = 255; // BGRA white
    };
    if (kind === 'prev') {
      for (let y = 3; y <= 12; y++) { setPx(3, y); setPx(4, y); }
      for (let y = 3; y <= 12; y++) {
        const span = Math.round(6 * (1 - Math.abs(y - 7.5) / 5));
        for (let dx = 0; dx <= span; dx++) setPx(12 - dx, y);
      }
    } else if (kind === 'next') {
      for (let y = 3; y <= 12; y++) { setPx(11, y); setPx(12, y); }
      for (let y = 3; y <= 12; y++) {
        const span = Math.round(6 * (1 - Math.abs(y - 7.5) / 5));
        for (let dx = 0; dx <= span; dx++) setPx(3 + dx, y);
      }
    } else if (kind === 'play') {
      for (let y = 2; y <= 13; y++) {
        const span = Math.round(8 * (1 - Math.abs(y - 7.5) / 6));
        for (let dx = 0; dx <= span; dx++) setPx(4 + dx, y);
      }
    } else if (kind === 'pause') {
      for (let y = 3; y <= 12; y++) {
        setPx(4, y); setPx(5, y); setPx(6, y);
        setPx(9, y); setPx(10, y); setPx(11, y);
      }
    }
    return nativeImage.createFromBitmap(buf, { width: size, height: size });
  };
  const thumbIcons = process.platform === 'win32'
    ? {
        prev: makeThumbIcon('prev'),
        play: makeThumbIcon('play'),
        pause: makeThumbIcon('pause'),
        next: makeThumbIcon('next'),
      }
    : null;

  ipcMain.on('yuma:thumbar-update', (_evt, state) => {
    if (process.platform !== 'win32' || !mainWindow || mainWindow.isDestroyed() || !thumbIcons) return;
    try {
      if (!state || !state.hasTrack) {
        mainWindow.setThumbarButtons([]);
        return;
      }
      const isPlaying = Boolean(state.isPlaying);
      mainWindow.setThumbarButtons([
        {
          tooltip: 'Previous Track',
          icon: thumbIcons.prev,
          click: () => mainWindow?.webContents.send('yuma:media-key', 'prev'),
        },
        {
          tooltip: isPlaying ? 'Pause' : 'Play',
          icon: isPlaying ? thumbIcons.pause : thumbIcons.play,
          click: () => mainWindow?.webContents.send('yuma:media-key', 'play-pause'),
        },
        {
          tooltip: 'Next Track',
          icon: thumbIcons.next,
          click: () => mainWindow?.webContents.send('yuma:media-key', 'next'),
        },
      ]);
    } catch {
      // ignore thumbar error
    }
  });
});

app.on('before-quit', () => {
  isQuitting = true;
});

// Dock icon click on macOS brings the hidden window back
app.on('activate', () => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.show();
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  discordIpc?.stop();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
