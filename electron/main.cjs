const { app, BrowserWindow, globalShortcut, ipcMain, Menu, Tray, nativeImage, shell, session } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { DiscordIpcManager } = require('./discordIpc.cjs');

let mainWindow = null;
let tray = null;
let discordIpc = null;

const EMBEDDED_PORT = Number(process.env.YUMA_PORT || 38420);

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

async function waitForServer(url, timeoutMs = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${url}/api/integrations/status`);
      if (res.ok) return true;
    } catch {
      // retry until ready
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

async function startEmbeddedBackend() {
  loadWindowsEnv();
  process.env.NODE_ENV = 'production';
  process.env.PORT = String(EMBEDDED_PORT);
  process.env.YUMA_HOST = '127.0.0.1';
  process.env.YUMA_DIST_DIR = path.join(__dirname, '..', 'dist');
  if (!process.env.APP_URL) {
    process.env.APP_URL = `http://127.0.0.1:${EMBEDDED_PORT}`;
  }

  const bundledServer = path.join(__dirname, '..', 'dist-electron', 'server.mjs');
  if (fs.existsSync(bundledServer)) {
    await import(pathToFileURL(bundledServer).href);
    const localUrl = `http://127.0.0.1:${EMBEDDED_PORT}`;
    await waitForServer(localUrl);
    return localUrl;
  }
  return null;
}

async function createWindow() {
  loadWindowsEnv();

  // Fix YouTube Error 153 / 150 in Electron loopback windows by supplying a valid HTTPS Referer on YouTube embed & media requests
  try {
    session.defaultSession.webRequest.onBeforeSendHeaders(
      {
        urls: [
          'https://www.youtube.com/*',
          'https://www.youtube-nocookie.com/*',
          'https://music.youtube.com/*',
          'https://*.googlevideo.com/*',
        ],
      },
      (details, callback) => {
        const headers = { ...details.requestHeaders };
        const ref = headers.Referer || headers.referer || '';
        if (!ref || ref.startsWith('http://127.0.0.1') || ref.startsWith('http://localhost') || ref.startsWith('file://')) {
          headers.Referer = 'https://www.youtube.com/';
        }
        const orig = headers.Origin || headers.origin || '';
        if (orig && (orig.startsWith('http://127.0.0.1') || orig.startsWith('http://localhost'))) {
          headers.Origin = 'https://www.youtube.com';
        }
        callback({ requestHeaders: headers });
      },
    );
  } catch {
    // ignore if webRequest already attached
  }

  const iconIco = path.join(__dirname, '..', 'public', 'cyanide-icon.ico');
  const iconPng = path.join(__dirname, '..', 'public', 'cyanide-icon.png');
  const winIcon = fs.existsSync(iconIco) ? iconIco : iconPng;

  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    frame: false,
    titleBarStyle: 'hidden',
    backgroundColor: '#050a12',
    backgroundMaterial: 'acrylic',
    icon: winIcon,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  // Allow OAuth popups (Google, Spotify & f00lish.xyz relay) in child windows while opening external links in system browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if (
        parsed.hostname === 'accounts.google.com' ||
        parsed.hostname === 'accounts.spotify.com' ||
        parsed.hostname === 'f00lish.xyz' ||
        parsed.hostname === 'www.f00lish.xyz' ||
        parsed.hostname === 'cyanide.f00lish.xyz' ||
        parsed.hostname === '127.0.0.1' ||
        parsed.hostname === 'localhost'
      ) {
        return { action: 'allow' };
      }
      if (parsed.protocol === 'https:') {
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
        const pitchFactor = Math.pow(2, (s.pitchSemitones || 0) / 12);
        const rate = Math.max(0.25, Math.min(2.0, (s.tempo || 1) * pitchFactor));
        const preserve = (s.pitchSemitones || 0) === 0;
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

  fftPollTimer = setInterval(async () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const ytFrame = findYouTubeEmbedFrame();
    if (!ytFrame) return;
    try {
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
  }, 60);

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

function registerWindowsMediaShortcuts() {
  globalShortcut.register('MediaPlayPause', () => {
    mainWindow?.webContents.send('yuma:media-key', 'play-pause');
  });
  globalShortcut.register('MediaNextTrack', () => {
    mainWindow?.webContents.send('yuma:media-key', 'next');
  });
  globalShortcut.register('MediaPreviousTrack', () => {
    mainWindow?.webContents.send('yuma:media-key', 'prev');
  });
}

app.whenReady().then(async () => {
  await createWindow();
  registerWindowsMediaShortcuts();

  // Automatically detect Discord running in the background and broadcast Rich Presence
  discordIpc = new DiscordIpcManager((status) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('yuma:discord-status', status);
    }
  });
  discordIpc.start();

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
        { label: 'Quit', click: () => app.quit() },
      ]),
    );
    tray.on('click', () => mainWindow?.show());
  } catch {
    // Tray optional in headless contexts
  }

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
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  discordIpc?.stop();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
