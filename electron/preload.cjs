const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('yumaDesktop', {
  platform: process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'windows' : 'linux',
  minimize: () => ipcRenderer.send('yuma:window-control', 'minimize'),
  toggleMaximize: () => ipcRenderer.send('yuma:window-control', 'maximize'),
  close: () => ipcRenderer.send('yuma:window-control', 'close'),
  onMediaKey: (callback) => {
    const handler = (_event, key) => callback(key);
    ipcRenderer.on('yuma:media-key', handler);
    return () => ipcRenderer.removeListener('yuma:media-key', handler);
  },
  updateDiscordPresence: (payload) => ipcRenderer.invoke('yuma:discord-presence', payload),
  getDiscordStatus: () => ipcRenderer.invoke('yuma:discord-status'),
  onDiscordStatus: (callback) => {
    const handler = (_event, status) => callback(status);
    ipcRenderer.on('yuma:discord-status', handler);
    return () => ipcRenderer.removeListener('yuma:discord-status', handler);
  },
  setDiscordEnabled: (enabled) => ipcRenderer.invoke('yuma:discord-set-enabled', Boolean(enabled)),
  connectDiscord: () => ipcRenderer.invoke('yuma:discord-connect'),
  disconnectDiscord: () => ipcRenderer.invoke('yuma:discord-disconnect'),
  getDiscordDiagnostics: () => ipcRenderer.invoke('yuma:discord-diagnostics'),
  getDeviceInfo: () => ipcRenderer.invoke('yuma:device-info'),
  getAudioOutputInfo: () => ipcRenderer.invoke('yuma:audio-output-info'),
  openBluetoothSettings: () => ipcRenderer.invoke('yuma:open-bluetooth-settings'),
  getSecureAuth: () => ipcRenderer.invoke('yuma:auth-get'),
  setSecureAuth: (json) => ipcRenderer.invoke('yuma:auth-set', String(json || '')),
  clearSecureAuth: () => ipcRenderer.invoke('yuma:auth-clear'),
  getSecureAuthBackend: () => ipcRenderer.invoke('yuma:auth-backend'),
  updateThumbar: (state) => ipcRenderer.send('yuma:thumbar-update', state),
  applyDesktopDsp: (settings) => ipcRenderer.send('yuma:dsp-update', settings),
  setMiniMode: (enabled) => ipcRenderer.send('yuma:mini-mode', Boolean(enabled)),
  onMiniModeChanged: (callback) => {
    const handler = (_event, enabled) => callback(Boolean(enabled));
    ipcRenderer.on('yuma:mini-mode-changed', handler);
    return () => ipcRenderer.removeListener('yuma:mini-mode-changed', handler);
  },
  startOAuth: (provider, url) => ipcRenderer.invoke('yuma:oauth-start', { provider, url }),
  checkForUpdates: () => ipcRenderer.invoke('yuma:update-check'),
  getUpdateState: () => ipcRenderer.invoke('yuma:update-state'),
  installUpdate: () => ipcRenderer.invoke('yuma:update-install'),
  onUpdateStatus: (callback) => {
    const handler = (_event, status) => callback(status);
    ipcRenderer.on('yuma:update-status', handler);
    return () => ipcRenderer.removeListener('yuma:update-status', handler);
  },
  onDesktopFft: (callback) => {
    const handler = (_event, bins) => callback(bins);
    ipcRenderer.on('yuma:fft-data', handler);
    ipcRenderer.send('yuma:fft-watch', true);
    return () => {
      ipcRenderer.removeListener('yuma:fft-data', handler);
      if (!ipcRenderer.listenerCount('yuma:fft-data')) ipcRenderer.send('yuma:fft-watch', false);
    };
  },
  pickMusicFolders: () => ipcRenderer.invoke('yuma:pick-music-folders'),
  pickMusicFiles: () => ipcRenderer.invoke('yuma:pick-music-files'),
  pickDownloadDir: () => ipcRenderer.invoke('yuma:pick-download-dir'),
});
