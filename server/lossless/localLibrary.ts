import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Request, Response } from 'express';
import { getAudioMimeType, isSupportedAudioFile, parseAudioMetadata } from '../../src/audio/audioMetadata';
import type { LocalFolderEntry, Track } from '../../src/types/music';

interface StoredLocalTrackRecord {
  id: string;
  folderId: string;
  filePath: string;
  mtimeMs: number;
  fileSizeBytes: number;
  contentHash: string;
  artworkFile?: string;
  track: Track;
}

interface LocalLibraryPersisted {
  folders: LocalFolderEntry[];
  records: StoredLocalTrackRecord[];
}

const HEAD_SLICE_BYTES = 512 * 1024;
const TAIL_SLICE_BYTES = 64 * 1024;

function extFromMime(mime: string | undefined): string {
  if (!mime) return 'jpg';
  if (mime.includes('png')) return 'png';
  if (mime.includes('webp')) return 'webp';
  return 'jpg';
}

async function readHeadTailAndHash(filePath: string, size: number): Promise<{ slice: Uint8Array; hash: string }> {
  const fh = await fsp.open(filePath, 'r');
  try {
    const headLen = Math.min(size, HEAD_SLICE_BYTES);
    const headBuf = Buffer.alloc(headLen);
    if (headLen > 0) await fh.read(headBuf, 0, headLen, 0);

    const hash = crypto.createHash('sha1');
    hash.update(String(size));
    hash.update(':');
    hash.update(headBuf.subarray(0, Math.min(headLen, 65536)));

    if (size > HEAD_SLICE_BYTES) {
      const tailLen = Math.min(TAIL_SLICE_BYTES, size - headLen);
      const tailOffset = Math.max(0, size - tailLen);
      const tailBuf = Buffer.alloc(tailLen);
      await fh.read(tailBuf, 0, tailLen, tailOffset);
      hash.update(tailBuf);
      return { slice: new Uint8Array(Buffer.concat([headBuf, tailBuf])), hash: hash.digest('hex') };
    }

    return { slice: new Uint8Array(headBuf), hash: hash.digest('hex') };
  } finally {
    await fh.close();
  }
}

function stableFolderId(folderPath: string): string {
  return `fld-${crypto.createHash('sha1').update(path.resolve(folderPath)).digest('hex').slice(0, 12)}`;
}

function stableTrackId(contentHash: string, filePath: string): string {
  const suffix = crypto.createHash('sha1').update(filePath).digest('hex').slice(0, 6);
  return `local-${contentHash.slice(0, 14)}-${suffix}`;
}

export class LocalMusicLibraryManager {
  private readonly indexPath: string;
  private readonly artworkDir: string;
  private folders: LocalFolderEntry[] = [];
  private records: StoredLocalTrackRecord[] = [];
  private scanning = false;

  constructor(private readonly dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.indexPath = path.join(dataDir, 'local-library.json');
    this.artworkDir = path.join(dataDir, 'local-artwork');
    fs.mkdirSync(this.artworkDir, { recursive: true });
    this.load();
  }

  private load(): void {
    if (!fs.existsSync(this.indexPath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.indexPath, 'utf8')) as Partial<LocalLibraryPersisted>;
      if (Array.isArray(raw.folders)) this.folders = raw.folders;
      if (Array.isArray(raw.records)) this.records = raw.records;
    } catch {
      this.folders = [];
      this.records = [];
    }
  }

  private persist(): void {
    try {
      const payload: LocalLibraryPersisted = { folders: this.folders, records: this.records };
      fs.writeFileSync(this.indexPath, JSON.stringify(payload, null, 2), 'utf8');
    } catch {
      // ignore disk write errors cleanly
    }
  }

  public getState(): { folders: LocalFolderEntry[]; tracks: Track[]; scanning: boolean } {
    return {
      folders: this.folders,
      tracks: this.records.map((r) => ({
        ...r.track,
        artworkUrl: r.artworkFile ? `/api/local/artwork/${encodeURIComponent(r.artworkFile)}` : r.track.artworkUrl,
        localObjectUrl: r.track.unavailable ? undefined : `/api/local/stream/${encodeURIComponent(r.id)}`,
      })),
      scanning: this.scanning,
    };
  }

  public async addFolder(rawPath: string): Promise<{ folder: LocalFolderEntry; added: number; updated: number; removed: number }> {
    const resolved = path.resolve(rawPath);
    const stat = await fsp.stat(resolved).catch(() => null);
    if (!stat || !stat.isDirectory()) {
      throw new Error('Selected path is not an accessible directory.');
    }

    const id = stableFolderId(resolved);
    let folder = this.folders.find((f) => f.id === id);
    if (!folder) {
      folder = {
        id,
        path: resolved,
        name: path.basename(resolved) || resolved,
        platform: 'desktop',
        trackCount: 0,
        addedAt: Date.now(),
        lastScannedAt: 0,
        available: true,
      };
      this.folders = [folder, ...this.folders];
    }

    const stats = await this.scanFolderInternal(folder);
    this.persist();
    return { folder, ...stats };
  }

  public async addFiles(filePaths: string[]): Promise<{ added: number; skippedDuplicates: number }> {
    const existingHashes = new Set(this.records.map((r) => r.contentHash));
    const existingPaths = new Set(this.records.map((r) => path.resolve(r.filePath)));
    let added = 0;
    let skippedDuplicates = 0;

    for (const raw of filePaths) {
      const resolved = path.resolve(raw);
      if (existingPaths.has(resolved) || !isSupportedAudioFile(resolved)) {
        skippedDuplicates += 1;
        continue;
      }
      const stat = await fsp.stat(resolved).catch(() => null);
      if (!stat || !stat.isFile()) continue;

      const rec = await this.indexSingleFile(resolved, 'manual-files', stat.mtimeMs, stat.size);
      if (existingHashes.has(rec.contentHash)) {
        skippedDuplicates += 1;
        continue;
      }
      existingHashes.add(rec.contentHash);
      existingPaths.add(resolved);
      this.records.unshift(rec);
      added += 1;
    }

    this.persist();
    return { added, skippedDuplicates };
  }

  public removeFolder(folderId: string): boolean {
    const before = this.folders.length;
    this.folders = this.folders.filter((f) => f.id !== folderId);
    this.records = this.records.filter((r) => r.folderId !== folderId);
    if (this.folders.length !== before) {
      this.persist();
      return true;
    }
    return false;
  }

  public async rescanAll(): Promise<{ added: number; updated: number; removed: number }> {
    if (this.scanning) return { added: 0, updated: 0, removed: 0 };
    this.scanning = true;
    let totalAdded = 0;
    let totalUpdated = 0;
    let totalRemoved = 0;
    try {
      // Remove orphaned manual files that no longer exist
      const nextManualRemoved: StoredLocalTrackRecord[] = [];
      for (const rec of this.records) {
        if (rec.folderId === 'manual-files' && !fs.existsSync(rec.filePath)) {
          totalRemoved += 1;
        } else {
          nextManualRemoved.push(rec);
        }
      }
      this.records = nextManualRemoved;

      for (const folder of this.folders) {
        const res = await this.scanFolderInternal(folder);
        totalAdded += res.added;
        totalUpdated += res.updated;
        totalRemoved += res.removed;
      }
      this.persist();
    } finally {
      this.scanning = false;
    }
    return { added: totalAdded, updated: totalUpdated, removed: totalRemoved };
  }

  private async walkAudioFiles(dir: string): Promise<string[]> {
    const results: string[] = [];
    const stack: string[] = [dir];
    let processedDirs = 0;

    while (stack.length > 0) {
      const current = stack.pop()!;
      const entries = await fsp.readdir(current, { withFileTypes: true }).catch(() => []);
      for (const ent of entries) {
        if (ent.name.startsWith('.')) continue;
        const full = path.join(current, ent.name);
        if (ent.isDirectory()) {
          stack.push(full);
        } else if (ent.isFile() && isSupportedAudioFile(ent.name)) {
          results.push(full);
        }
      }
      processedDirs += 1;
      if (processedDirs % 16 === 0) {
        await new Promise((r) => setImmediate(r));
      }
    }
    return results;
  }

  private async indexSingleFile(
    filePath: string,
    folderId: string,
    mtimeMs: number,
    size: number,
  ): Promise<StoredLocalTrackRecord> {
    const { slice, hash } = await readHeadTailAndHash(filePath, size);
    const meta = parseAudioMetadata(slice, path.basename(filePath), size);
    const id = stableTrackId(hash, filePath);

    let artworkFile: string | undefined;
    if (meta.artworkBytes && meta.artworkBytes.length > 0) {
      const ext = extFromMime(meta.artworkMime);
      const artName = `${hash.slice(0, 16)}.${ext}`;
      const artPath = path.join(this.artworkDir, artName);
      if (!fs.existsSync(artPath)) {
        await fsp.writeFile(artPath, meta.artworkBytes).catch(() => {});
      }
      artworkFile = artName;
    }

    const track: Track = {
      id,
      title: meta.title || path.basename(filePath).replace(/\.[^.]+$/, ''),
      artist: meta.artist || 'Local Library',
      album: meta.album || path.basename(path.dirname(filePath)) || 'Local Audio',
      year: meta.year || new Date(mtimeMs).getFullYear(),
      durationSec: Math.max(1, meta.durationSec || 180),
      bpm: 120,
      musicalKey: meta.isLossless ? 'Lossless' : 'Local',
      genre: meta.genre || 'Local Audio',
      moods: ['All'],
      source: 'local',
      codecLabel: meta.codecLabel,
      sampleRateHz: meta.sampleRateHz,
      bitDepth: meta.bitDepth,
      bitrateKbps: meta.bitrateKbps,
      channels: meta.channels,
      isLossless: meta.isLossless,
      isrc: meta.isrc,
      trackNumber: meta.trackNumber,
      discNumber: meta.discNumber,
      accentColor: meta.isLossless ? '#22d3ee' : '#818cf8',
      secondaryColor: meta.isLossless ? '#10b981' : '#38bdf8',
      artworkStyle: meta.isLossless ? 'prism' : 'aurora',
      artworkUrl: artworkFile ? `/api/local/artwork/${encodeURIComponent(artworkFile)}` : undefined,
      localObjectUrl: `/api/local/stream/${encodeURIComponent(id)}`,
      localFilePath: filePath,
      folderId,
      contentHash: hash,
      fileSizeBytes: size,
      unavailable: false,
      lyrics: [],
      lrcLyrics: meta.lyrics,
    };

    return {
      id,
      folderId,
      filePath,
      mtimeMs,
      fileSizeBytes: size,
      contentHash: hash,
      artworkFile,
      track,
    };
  }

  private async scanFolderInternal(
    folder: LocalFolderEntry,
  ): Promise<{ added: number; updated: number; removed: number }> {
    const dirStat = await fsp.stat(folder.path).catch(() => null);
    if (!dirStat || !dirStat.isDirectory()) {
      // Preserve records if an external/removable drive is temporarily unplugged
      folder.available = false;
      folder.error = 'Folder offline or disconnected.';
      for (const rec of this.records) {
        if (rec.folderId === folder.id) {
          rec.track.unavailable = true;
        }
      }
      return { added: 0, updated: 0, removed: 0 };
    }

    folder.available = true;
    folder.error = undefined;

    const filesOnDisk = await this.walkAudioFiles(folder.path);
    const seenPaths = new Set(filesOnDisk.map((p) => path.resolve(p)));

    const otherRecords = this.records.filter((r) => r.folderId !== folder.id);
    const existingInFolder = this.records.filter((r) => r.folderId === folder.id);
    const byPath = new Map(existingInFolder.map((r) => [path.resolve(r.filePath), r]));
    const globalHashes = new Set(otherRecords.map((r) => r.contentHash));

    const nextFolderRecords: StoredLocalTrackRecord[] = [];
    let added = 0;
    let updated = 0;
    let processed = 0;

    for (const filePath of filesOnDisk) {
      const resolved = path.resolve(filePath);
      const stat = await fsp.stat(resolved).catch(() => null);
      if (!stat || !stat.isFile()) continue;

      const prev = byPath.get(resolved);
      if (prev && Math.abs(prev.mtimeMs - stat.mtimeMs) < 1 && prev.fileSizeBytes === stat.size) {
        if (!globalHashes.has(prev.contentHash)) {
          prev.track.unavailable = false;
          globalHashes.add(prev.contentHash);
          nextFolderRecords.push(prev);
        }
      } else {
        const indexed = await this.indexSingleFile(resolved, folder.id, stat.mtimeMs, stat.size);
        if (globalHashes.has(indexed.contentHash)) {
          continue; // Duplicate file across folders: skip duplicate
        }
        globalHashes.add(indexed.contentHash);
        nextFolderRecords.push(indexed);
        if (prev) updated += 1;
        else added += 1;
      }

      processed += 1;
      if (processed % 12 === 0) {
        await new Promise((r) => setImmediate(r));
      }
    }

    const removed = existingInFolder.filter((r) => !seenPaths.has(path.resolve(r.filePath))).length;
    this.records = [...otherRecords, ...nextFolderRecords];
    folder.trackCount = nextFolderRecords.length;
    folder.lastScannedAt = Date.now();
    return { added, updated, removed };
  }

  public getTrackRecord(trackId: string): StoredLocalTrackRecord | undefined {
    return this.records.find((r) => r.id === trackId);
  }

  public streamArtwork(req: Request, res: Response, fileName: string): void {
    const safeName = path.basename(fileName);
    const full = path.join(this.artworkDir, safeName);
    if (!fs.existsSync(full)) {
      res.status(404).end();
      return;
    }
    const mime = safeName.endsWith('.png')
      ? 'image/png'
      : safeName.endsWith('.webp')
        ? 'image/webp'
        : 'image/jpeg';
    res.setHeader('Content-Type', mime);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    fs.createReadStream(full).pipe(res);
  }

  public streamLocalAudio(req: Request, res: Response, trackId: string): void {
    const rec = this.getTrackRecord(trackId);
    if (!rec || !fs.existsSync(rec.filePath)) {
      res.status(404).json({ error: 'Local file not found or drive disconnected.' });
      return;
    }
    const stat = fs.statSync(rec.filePath);
    const total = stat.size;
    const mime = getAudioMimeType(rec.filePath);
    const range = req.headers.range;

    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', mime);
    res.setHeader('Cache-Control', 'no-store');

    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (m) {
        const start = m[1] ? Number(m[1]) : 0;
        const end = m[2] ? Math.min(total - 1, Number(m[2])) : total - 1;
        if (Number.isFinite(start) && Number.isFinite(end) && start <= end && start < total) {
          res.status(206);
          res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
          res.setHeader('Content-Length', String(end - start + 1));
          fs.createReadStream(rec.filePath, { start, end }).pipe(res);
          return;
        }
        res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
        return;
      }
    }

    res.status(200);
    res.setHeader('Content-Length', String(total));
    fs.createReadStream(rec.filePath).pipe(res);
  }
}
