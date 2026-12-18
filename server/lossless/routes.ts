import type { Express, Request, Response } from 'express';
import type { AudioQualityTier, LosslessProviderId } from '../../src/types/music';
import { OfflineDownloadManager } from './downloadManager';
import { LocalMusicLibraryManager } from './localLibrary';
import { LosslessProviderRegistry } from './registry';

function isLoopback(req: Request): boolean {
  const raw = req.socket?.remoteAddress || '';
  const ip = req.ip || '';
  const ok = (v: string) => v === '127.0.0.1' || v === '::1' || v === '::ffff:127.0.0.1' || v === '';
  return ok(raw) && ok(ip);
}

export interface LosslessServices {
  localLibrary: LocalMusicLibraryManager;
  registry: LosslessProviderRegistry;
  downloads: OfflineDownloadManager;
}

export function attachLosslessRoutes(
  app: Express,
  dataDir: string,
  opts?: { allowRemoteDiskAccess?: boolean },
): LosslessServices {
  const localLibrary = new LocalMusicLibraryManager(dataDir);
  const registry = new LosslessProviderRegistry(dataDir);
  const downloads = new OfflineDownloadManager(dataDir);

  const checkDiskGuard = (req: Request, res: Response): boolean => {
    if (opts?.allowRemoteDiskAccess || isLoopback(req)) return true;
    res.status(403).json({ error: 'Local filesystem access is restricted to the local device host.' });
    return false;
  };

  // --- Local Music Library & Folders ---
  app.get('/api/local/library', (req: Request, res: Response) => {
    if (!checkDiskGuard(req, res)) return;
    res.json(localLibrary.getState());
  });

  app.post('/api/local/folders', async (req: Request, res: Response) => {
    if (!checkDiskGuard(req, res)) return;
    const rawList = Array.isArray(req.body?.paths)
      ? req.body.paths
      : typeof req.body?.path === 'string'
        ? [req.body.path]
        : [];
    const paths = rawList.filter((p: unknown): p is string => typeof p === 'string' && p.trim().length > 0);
    if (paths.length === 0) {
      res.status(400).json({ error: 'Missing folder path(s).' });
      return;
    }
    try {
      const results = [];
      for (const p of paths) {
        results.push(await localLibrary.addFolder(p));
      }
      res.json({ ok: true, results, ...localLibrary.getState() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to import folder.' });
    }
  });

  app.post('/api/local/files', async (req: Request, res: Response) => {
    if (!checkDiskGuard(req, res)) return;
    const paths = Array.isArray(req.body?.paths)
      ? req.body.paths.filter((p: unknown): p is string => typeof p === 'string' && p.trim().length > 0)
      : [];
    if (paths.length === 0) {
      res.status(400).json({ error: 'Missing file path(s).' });
      return;
    }
    const summary = await localLibrary.addFiles(paths);
    res.json({ ok: true, summary, ...localLibrary.getState() });
  });

  app.delete('/api/local/folders/:id', (req: Request, res: Response) => {
    if (!checkDiskGuard(req, res)) return;
    const removed = localLibrary.removeFolder(String(req.params.id));
    res.json({ ok: removed, ...localLibrary.getState() });
  });

  app.post('/api/local/rescan', async (req: Request, res: Response) => {
    if (!checkDiskGuard(req, res)) return;
    const summary = await localLibrary.rescanAll();
    res.json({ ok: true, summary, ...localLibrary.getState() });
  });

  app.get('/api/local/stream/:id', (req: Request, res: Response) => {
    if (!checkDiskGuard(req, res)) return;
    localLibrary.streamLocalAudio(req, res, String(req.params.id));
  });

  app.get('/api/local/artwork/:hash', (req: Request, res: Response) => {
    if (!checkDiskGuard(req, res)) return;
    localLibrary.streamArtwork(req, res, String(req.params.hash));
  });

  // --- Authorized Lossless Streaming Providers ---
  app.get('/api/lossless/providers', (req: Request, res: Response) => {
    if (!checkDiskGuard(req, res)) return;
    res.json({ providers: registry.listProviders() });
  });

  app.post('/api/lossless/providers/order', (req: Request, res: Response) => {
    if (!checkDiskGuard(req, res)) return;
    const order = Array.isArray(req.body?.order) ? (req.body.order as LosslessProviderId[]) : [];
    res.json({ ok: true, providers: registry.setProviderOrder(order) });
  });

  app.post('/api/lossless/providers/:id', async (req: Request, res: Response) => {
    if (!checkDiskGuard(req, res)) return;
    const id = String(req.params.id) as LosslessProviderId;
    const result = await registry.configureProvider(id, req.body || {});
    if (!result.ok) {
      res.status(400).json({ ok: false, error: result.error, providers: registry.listProviders() });
      return;
    }
    res.json({ ok: true, provider: result.provider, providers: registry.listProviders() });
  });

  app.post('/api/lossless/providers/:id/test', async (req: Request, res: Response) => {
    if (!checkDiskGuard(req, res)) return;
    const id = String(req.params.id) as LosslessProviderId;
    const result = await registry.testProvider(id);
    res.status(result.ok ? 200 : 400).json({ ...result, providers: registry.listProviders() });
  });

  app.delete('/api/lossless/providers/:id/credentials', (req: Request, res: Response) => {
    if (!checkDiskGuard(req, res)) return;
    const id = String(req.params.id) as LosslessProviderId;
    registry.clearCredentials(id);
    res.json({ ok: true, providers: registry.listProviders() });
  });

  app.post('/api/lossless/resolve', async (req: Request, res: Response) => {
    if (!checkDiskGuard(req, res)) return;
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const artist = typeof req.body?.artist === 'string' ? req.body.artist.trim() : '';
    if (!title || !artist) {
      res.status(400).json({ matched: false, fallbackReason: 'Missing title or artist.' });
      return;
    }
    const requestedTier = (req.body?.qualityTier as AudioQualityTier) || 'cd_lossless';
    const resolved = await registry.resolveTrack(
      {
        title,
        artist,
        album: typeof req.body?.album === 'string' ? req.body.album : undefined,
        durationSec: Number(req.body?.durationSec) || undefined,
        isrc: typeof req.body?.isrc === 'string' ? req.body.isrc : undefined,
        explicit: typeof req.body?.explicit === 'boolean' ? req.body.explicit : undefined,
      },
      requestedTier,
    );
    res.json(resolved);
  });

  app.get('/api/lossless/proxy/:token', (req: Request, res: Response) => {
    if (!checkDiskGuard(req, res)) return;
    void registry.proxyStream(req, res, String(req.params.token));
  });

  // --- Lossless & Offline Downloads ---
  app.get('/api/downloads', (req: Request, res: Response) => {
    if (!checkDiskGuard(req, res)) return;
    res.json(downloads.getState());
  });

  app.post('/api/downloads/directory', async (req: Request, res: Response) => {
    if (!checkDiskGuard(req, res)) return;
    const dir = typeof req.body?.directory === 'string' ? req.body.directory.trim() : '';
    if (!dir) {
      res.status(400).json({ error: 'Missing download directory.' });
      return;
    }
    try {
      const saved = await downloads.setDownloadDir(dir);
      res.json({ ok: true, downloadDir: saved, ...downloads.getState() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid download directory.' });
    }
  });

  app.post('/api/downloads/start', (req: Request, res: Response) => {
    if (!checkDiskGuard(req, res)) return;
    const body = req.body || {};
    if (!body.trackId || !body.sourceUrl || !body.title || !body.artist) {
      res.status(400).json({ error: 'Missing trackId, title, artist, or sourceUrl.' });
      return;
    }

    let targetUrl = String(body.sourceUrl);
    let headers: Record<string, string> | undefined;

    // Resolve internal `/api/lossless/proxy/:token` directly so download manager can preserve headers
    const proxyPrefix = '/api/lossless/proxy/';
    if (targetUrl.startsWith(proxyPrefix)) {
      const token = targetUrl.slice(proxyPrefix.length);
      const entry = registry.getProxyEntry(token);
      if (!entry) {
        res.status(404).json({ error: 'Lossless download stream expired; re-resolve the track.' });
        return;
      }
      targetUrl = entry.url;
      headers = entry.headers;
    } else if (targetUrl.startsWith('/')) {
      const port = Number(process.env.PORT || req.socket.localPort || 3000);
      targetUrl = `http://127.0.0.1:${port}${targetUrl}`;
    }

    const result = downloads.startDownload({
      trackId: String(body.trackId),
      title: String(body.title),
      artist: String(body.artist),
      album: String(body.album || 'Downloads'),
      artworkUrl: typeof body.artworkUrl === 'string' ? body.artworkUrl : undefined,
      sourceUrl: targetUrl,
      headers,
      codecLabel: String(body.codecLabel || 'AAC'),
      sampleRateHz: Number(body.sampleRateHz) || 44100,
      bitDepth: Number(body.bitDepth) || 16,
      channels: Number(body.channels) || 2,
      isLossless: Boolean(body.isLossless),
      qualityLabel: String(body.qualityLabel || (body.isLossless ? 'Lossless FLAC' : 'Compressed Audio')),
      provider: typeof body.provider === 'string' ? body.provider : undefined,
    });
    res.json({ ok: true, ...result, ...downloads.getState() });
  });

  app.post('/api/downloads/:id/cancel', (req: Request, res: Response) => {
    if (!checkDiskGuard(req, res)) return;
    const ok = downloads.cancelDownload(String(req.params.id));
    res.json({ ok, ...downloads.getState() });
  });

  app.post('/api/downloads/:id/retry', (req: Request, res: Response) => {
    if (!checkDiskGuard(req, res)) return;
    const out = downloads.retryDownload(String(req.params.id));
    res.status(out.ok ? 200 : 400).json({ ...out, ...downloads.getState() });
  });

  app.delete('/api/downloads/:id', async (req: Request, res: Response) => {
    if (!checkDiskGuard(req, res)) return;
    const ok = await downloads.deleteDownload(String(req.params.id));
    res.json({ ok, ...downloads.getState() });
  });

  app.get('/api/downloads/stream/:id', (req: Request, res: Response) => {
    if (!checkDiskGuard(req, res)) return;
    downloads.streamDownload(req, res, String(req.params.id));
  });

  return { localLibrary, registry, downloads };
}
