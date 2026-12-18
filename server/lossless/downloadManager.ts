import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Request, Response } from 'express';
import { getAudioMimeType } from '../../src/audio/audioMetadata';
import type { DownloadTaskState } from '../../src/types/music';

interface PersistedDownloads {
  downloadDir: string;
  tasks: DownloadTaskState[];
}

function sanitizeFileSegment(raw: string): string {
  return (raw || 'untitled')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

function extensionFromCodecAndUrl(codecLabel: string, sourceUrl: string, contentType: string | null): string {
  const c = (codecLabel || '').toUpperCase();
  const ct = (contentType || '').toLowerCase();
  if (ct.includes('flac') || c.includes('FLAC')) return '.flac';
  if (ct.includes('wav') || c.includes('WAV')) return '.wav';
  if (ct.includes('aiff') || c.includes('AIFF')) return '.aiff';
  if (c.includes('ALAC')) return '.m4a';
  if (ct.includes('OPUS') || ct.includes('opus')) return '.opus';
  if (ct.includes('ogg') || c.includes('OGG')) return '.ogg';
  if (ct.includes('mpeg') || c.includes('MP3')) return '.mp3';
  const match = /\.(flac|wav|aiff|m4a|mp3|opus|ogg|aac)(\?|$)/i.exec(sourceUrl);
  if (match) return `.${match[1].toLowerCase()}`;
  return '.m4a';
}

export class OfflineDownloadManager {
  private readonly indexPath: string;
  private downloadDir: string;
  private tasks = new Map<string, DownloadTaskState>();
  private controllers = new Map<string, AbortController>();

  constructor(private readonly dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.indexPath = path.join(dataDir, 'downloads-index.json');
    this.downloadDir = path.join(dataDir, 'downloads');
    this.load();
    fs.mkdirSync(this.downloadDir, { recursive: true });
  }

  private load(): void {
    if (!fs.existsSync(this.indexPath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.indexPath, 'utf8')) as Partial<PersistedDownloads>;
      if (typeof raw.downloadDir === 'string' && raw.downloadDir.trim()) {
        this.downloadDir = raw.downloadDir.trim();
      }
      if (Array.isArray(raw.tasks)) {
        for (const t of raw.tasks) {
          if (!t?.trackId) continue;
          // Any interrupted download from previous run is marked failed so user can retry cleanly
          const restored: DownloadTaskState =
            t.status === 'downloading' || t.status === 'queued'
              ? { ...t, status: 'failed', error: 'Interrupted before completion.' }
              : t;
          this.tasks.set(t.trackId, restored);
        }
      }
    } catch {
      this.tasks.clear();
    }
  }

  private persist(): void {
    try {
      const payload: PersistedDownloads = {
        downloadDir: this.downloadDir,
        tasks: Array.from(this.tasks.values()),
      };
      fs.writeFileSync(this.indexPath, JSON.stringify(payload, null, 2), 'utf8');
    } catch {
      // ignore write error
    }
  }

  public getState(): { downloadDir: string; tasks: DownloadTaskState[] } {
    const list = Array.from(this.tasks.values()).sort((a, b) => b.updatedAt - a.updatedAt);
    return { downloadDir: this.downloadDir, tasks: list };
  }

  public async setDownloadDir(nextDir: string): Promise<string> {
    const resolved = path.resolve(nextDir);
    await fsp.mkdir(resolved, { recursive: true });
    this.downloadDir = resolved;
    this.persist();
    return this.downloadDir;
  }

  public startDownload(input: {
    trackId: string;
    title: string;
    artist: string;
    album: string;
    artworkUrl?: string;
    sourceUrl: string;
    headers?: Record<string, string>;
    codecLabel: string;
    sampleRateHz: number;
    bitDepth: number;
    channels?: number;
    isLossless: boolean;
    qualityLabel: string;
    provider?: string;
  }): { started: boolean; duplicate?: boolean; task: DownloadTaskState } {
    const existing = this.tasks.get(input.trackId);
    if (existing && (existing.status === 'downloading' || existing.status === 'queued')) {
      return { started: false, duplicate: true, task: existing };
    }
    if (existing && existing.status === 'completed' && existing.filePath && fs.existsSync(existing.filePath)) {
      return { started: false, duplicate: true, task: existing };
    }

    const task: DownloadTaskState = {
      trackId: input.trackId,
      title: input.title,
      artist: input.artist,
      album: input.album || 'Downloads',
      artworkUrl: input.artworkUrl,
      status: 'downloading',
      progress: 0,
      bytesDownloaded: 0,
      totalBytes: 0,
      codecLabel: input.codecLabel,
      sampleRateHz: input.sampleRateHz,
      bitDepth: input.bitDepth,
      channels: input.channels || 2,
      isLossless: Boolean(input.isLossless),
      qualityLabel: input.qualityLabel,
      provider: input.provider,
      sourceUrl: input.sourceUrl,
      updatedAt: Date.now(),
    };
    this.tasks.set(input.trackId, task);
    this.persist();

    const controller = new AbortController();
    this.controllers.set(input.trackId, controller);
    void this.runDownload(task, input.headers, controller);

    return { started: true, task };
  }

  private async runDownload(
    task: DownloadTaskState,
    headers: Record<string, string> | undefined,
    controller: AbortController,
  ): Promise<void> {
    let partPath = '';
    try {
      const res = await fetch(task.sourceUrl!, {
        headers,
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        throw new Error(`HTTP ${res.status} downloading audio stream.`);
      }

      const ct = res.headers.get('content-type');
      const totalBytes = Number(res.headers.get('content-length') || 0);
      task.totalBytes = Number.isFinite(totalBytes) ? totalBytes : 0;

      // Determine true lossless/lossy state honestly from content-type if mismatch
      if (ct && /mpeg|aac|opus|mp4a|vorbis/i.test(ct) && !/flac|alac/i.test(task.codecLabel)) {
        task.isLossless = false;
      }

      const ext = extensionFromCodecAndUrl(task.codecLabel, task.sourceUrl!, ct);
      const safeName = `${sanitizeFileSegment(task.artist)} - ${sanitizeFileSegment(task.title)} [${sanitizeFileSegment(task.trackId).slice(-8)}]${ext}`;
      await fsp.mkdir(this.downloadDir, { recursive: true });
      const finalPath = path.join(this.downloadDir, safeName);
      partPath = `${finalPath}.part`;

      const writeStream = fs.createWriteStream(partPath);
      const reader = res.body.getReader();
      let received = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (controller.signal.aborted) {
          throw new Error('Cancelled');
        }
        if (value && value.length > 0) {
          writeStream.write(Buffer.from(value));
          received += value.length;
          task.bytesDownloaded = received;
          task.progress = task.totalBytes > 0 ? Math.min(0.99, received / task.totalBytes) : 0.5;
          task.updatedAt = Date.now();
        }
      }

      await new Promise<void>((resolve, reject) => {
        writeStream.on('finish', resolve);
        writeStream.on('error', reject);
        writeStream.end();
      });

      if (received < 256) {
        throw new Error('Downloaded file was empty.');
      }

      if (fs.existsSync(finalPath)) await fsp.unlink(finalPath).catch(() => {});
      await fsp.rename(partPath, finalPath);
      partPath = '';

      task.filePath = finalPath;
      task.totalBytes = received;
      task.bytesDownloaded = received;
      task.progress = 1;
      task.status = 'completed';
      task.error = undefined;
      task.updatedAt = Date.now();
      this.persist();
    } catch (err) {
      if (partPath && fs.existsSync(partPath)) {
        await fsp.unlink(partPath).catch(() => {});
      }
      if (controller.signal.aborted || task.status === 'cancelled') {
        task.status = 'cancelled';
        task.error = 'Cancelled by user.';
      } else {
        task.status = 'failed';
        task.error = err instanceof Error ? err.message : 'Download failed';
      }
      task.updatedAt = Date.now();
      this.persist();
    } finally {
      this.controllers.delete(task.trackId);
    }
  }

  public cancelDownload(trackId: string): boolean {
    const task = this.tasks.get(trackId);
    if (!task) return false;
    task.status = 'cancelled';
    task.error = 'Cancelled by user.';
    task.updatedAt = Date.now();
    this.controllers.get(trackId)?.abort();
    this.controllers.delete(trackId);
    this.persist();
    return true;
  }

  public retryDownload(trackId: string): { ok: boolean; task?: DownloadTaskState; error?: string } {
    const existing = this.tasks.get(trackId);
    if (!existing || !existing.sourceUrl) {
      return { ok: false, error: 'Download source unavailable for retry.' };
    }
    this.tasks.delete(trackId);
    const res = this.startDownload({
      trackId: existing.trackId,
      title: existing.title,
      artist: existing.artist,
      album: existing.album,
      artworkUrl: existing.artworkUrl,
      sourceUrl: existing.sourceUrl,
      codecLabel: existing.codecLabel,
      sampleRateHz: existing.sampleRateHz,
      bitDepth: existing.bitDepth,
      channels: existing.channels,
      isLossless: existing.isLossless,
      qualityLabel: existing.qualityLabel,
      provider: existing.provider,
    });
    return { ok: res.started, task: res.task };
  }

  public async deleteDownload(trackId: string): Promise<boolean> {
    this.controllers.get(trackId)?.abort();
    this.controllers.delete(trackId);
    const task = this.tasks.get(trackId);
    if (!task) return false;
    if (task.filePath && fs.existsSync(task.filePath)) {
      await fsp.unlink(task.filePath).catch(() => {});
    }
    const partPath = task.filePath ? `${task.filePath}.part` : null;
    if (partPath && fs.existsSync(partPath)) {
      await fsp.unlink(partPath).catch(() => {});
    }
    this.tasks.delete(trackId);
    this.persist();
    return true;
  }

  public streamDownload(req: Request, res: Response, trackId: string): void {
    const task = this.tasks.get(trackId);
    if (!task || task.status !== 'completed' || !task.filePath || !fs.existsSync(task.filePath)) {
      res.status(404).json({ error: 'Offline download not found.' });
      return;
    }
    const total = fs.statSync(task.filePath).size;
    const mime = getAudioMimeType(task.filePath);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', mime);
    res.setHeader('Cache-Control', 'no-store');

    const range = req.headers.range;
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (m) {
        const start = m[1] ? Number(m[1]) : 0;
        const end = m[2] ? Math.min(total - 1, Number(m[2])) : total - 1;
        if (Number.isFinite(start) && Number.isFinite(end) && start <= end && start < total) {
          res.status(206);
          res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
          res.setHeader('Content-Length', String(end - start + 1));
          fs.createReadStream(task.filePath, { start, end }).pipe(res);
          return;
        }
        res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
        return;
      }
    }

    res.status(200);
    res.setHeader('Content-Length', String(total));
    fs.createReadStream(task.filePath).pipe(res);
  }
}
