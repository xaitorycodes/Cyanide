import type { Track } from '../types/music';

export const SUPPORTED_AUDIO_EXTENSIONS = [
  'flac',
  'alac',
  'm4a',
  'wav',
  'aif',
  'aiff',
  'mp3',
  'aac',
  'ogg',
  'opus',
  'oga',
  'wma',
] as const;

const BLOCKED_EXTENSIONS = new Set([
  'ape',
  'cue',
  'dsd',
  'dsf',
  'dff',
  'iso',
  'mid',
  'midi',
  'tta',
  'wv',
  'wvc',
]);

const SUPPORTED_EXT_SET = new Set<string>(SUPPORTED_AUDIO_EXTENSIONS);

const MIME_MAP: Record<string, string> = {
  flac: 'audio/flac',
  alac: 'audio/mp4',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  aif: 'audio/aiff',
  aiff: 'audio/aiff',
  mp3: 'audio/mpeg',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/opus',
  wma: 'audio/x-ms-wma',
};

export interface ParsedAudioMetadata {
  title?: string;
  artist?: string;
  album?: string;
  trackNumber?: number;
  discNumber?: number;
  year?: number;
  genre?: string;
  isrc?: string;
  lyrics?: string;
  codec: string;
  codecLabel: string;
  isLossless: boolean;
  sampleRateHz: number;
  bitDepth: number;
  channels: number;
  bitrateKbps: number;
  durationSec: number;
  artworkBytes?: Uint8Array;
  artworkMime?: string;
  artworkDataUrl?: string;
  decoderNote?: string;
}

export function getAudioExtension(fileName: string): string {
  const clean = fileName.split(/[\\/]/).pop() || fileName;
  const dot = clean.lastIndexOf('.');
  return dot >= 0 ? clean.slice(dot + 1).toLowerCase() : '';
}

export function getAudioMimeType(fileName: string): string {
  const ext = getAudioExtension(fileName);
  return MIME_MAP[ext] || 'application/octet-stream';
}

export function isSupportedAudioFile(fileName: string, mimeType?: string): boolean {
  const ext = getAudioExtension(fileName);
  if (ext && BLOCKED_EXTENSIONS.has(ext)) return false;
  if (ext && SUPPORTED_EXT_SET.has(ext)) return true;
  if (mimeType) {
    const cleanMime = mimeType.split(';')[0].trim().toLowerCase();
    if (cleanMime.startsWith('audio/')) return true;
  }
  return false;
}

function readAscii(bytes: Uint8Array, offset: number, len: number): string {
  if (offset < 0 || offset + len > bytes.length) return '';
  let out = '';
  for (let i = 0; i < len; i += 1) {
    out += String.fromCharCode(bytes[offset + i]);
  }
  return out;
}

function u16be(b: Uint8Array, o: number): number {
  return o + 2 <= b.length ? (b[o] << 8) | b[o + 1] : 0;
}

function u16le(b: Uint8Array, o: number): number {
  return o + 2 <= b.length ? b[o] | (b[o + 1] << 8) : 0;
}

function u24be(b: Uint8Array, o: number): number {
  return o + 3 <= b.length ? (b[o] << 16) | (b[o + 1] << 8) | b[o + 2] : 0;
}

function u32be(b: Uint8Array, o: number): number {
  return o + 4 <= b.length
    ? ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3]
    : 0;
}

function u32le(b: Uint8Array, o: number): number {
  return o + 4 <= b.length
    ? ((b[o + 3] << 24) >>> 0) + (b[o + 2] << 16) + (b[o + 1] << 8) + b[o]
    : 0;
}

function decodeUtf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  } catch {
    let out = '';
    for (let i = 0; i < bytes.length; i += 1) out += String.fromCharCode(bytes[i]);
    return out;
  }
}

function decodeUtf16(bytes: Uint8Array, littleEndian: boolean): string {
  try {
    return new TextDecoder(littleEndian ? 'utf-16le' : 'utf-16be', { fatal: false }).decode(bytes);
  } catch {
    return decodeUtf8(bytes);
  }
}

export function bytesToDataUrl(bytes: Uint8Array, mime: string): string {
  const safeMime = mime && mime.startsWith('image/') ? mime : 'image/jpeg';
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + chunk)));
  }
  return `data:${safeMime};base64,${btoa(bin)}`;
}

function parseIntPrefix(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const match = raw.trim().match(/\d+/);
  if (!match) return undefined;
  const n = Number(match[0]);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function parseYear(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const match = raw.match(/(19\d{2}|20\d{2})/);
  if (!match) return undefined;
  const y = Number(match[1]);
  return y >= 1900 && y <= 2100 ? y : undefined;
}

function applyVorbisCommentField(out: ParsedAudioMetadata, keyRaw: string, valueRaw: string): void {
  const key = keyRaw.trim().toUpperCase();
  const val = valueRaw.trim();
  if (!val) return;
  if (key === 'TITLE' && !out.title) out.title = val;
  else if ((key === 'ARTIST' || key === 'ALBUMARTIST') && !out.artist) out.artist = val;
  else if (key === 'ALBUM' && !out.album) out.album = val;
  else if (key === 'TRACKNUMBER' && !out.trackNumber) out.trackNumber = parseIntPrefix(val);
  else if (key === 'DISCNUMBER' && !out.discNumber) out.discNumber = parseIntPrefix(val);
  else if ((key === 'DATE' || key === 'YEAR') && !out.year) out.year = parseYear(val);
  else if (key === 'GENRE' && !out.genre) out.genre = val;
  else if (key === 'ISRC' && !out.isrc) out.isrc = val.toUpperCase();
  else if ((key === 'LYRICS' || key === 'UNSYNCEDLYRICS') && !out.lyrics) out.lyrics = val;
  else if (key === 'METADATA_BLOCK_PICTURE' && !out.artworkBytes) {
    try {
      const bin = atob(val);
      const picBytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) picBytes[i] = bin.charCodeAt(i);
      parseFlacPictureBlock(picBytes, out);
    } catch {
      // ignore invalid picture base64
    }
  }
}

function parseVorbisCommentBlock(block: Uint8Array, out: ParsedAudioMetadata): void {
  if (block.length < 8) return;
  let pos = 0;
  const vendorLen = u32le(block, pos);
  pos += 4 + Math.min(vendorLen, block.length - 4);
  if (pos + 4 > block.length) return;
  const count = u32le(block, pos);
  pos += 4;
  for (let i = 0; i < count && pos + 4 <= block.length; i += 1) {
    const len = u32le(block, pos);
    pos += 4;
    if (len > block.length - pos) break;
    const entry = decodeUtf8(block.subarray(pos, pos + len));
    pos += len;
    const eq = entry.indexOf('=');
    if (eq > 0) {
      applyVorbisCommentField(out, entry.slice(0, eq), entry.slice(eq + 1));
    }
  }
}

function parseFlacPictureBlock(block: Uint8Array, out: ParsedAudioMetadata): void {
  if (block.length < 32) return;
  let pos = 4; // skip picture type
  const mimeLen = u32be(block, pos);
  pos += 4;
  if (pos + mimeLen + 4 > block.length) return;
  const mime = readAscii(block, pos, mimeLen).toLowerCase() || 'image/jpeg';
  pos += mimeLen;
  const descLen = u32be(block, pos);
  pos += 4 + descLen;
  pos += 16; // width, height, depth, indexed colors
  if (pos + 4 > block.length) return;
  const dataLen = u32be(block, pos);
  pos += 4;
  if (dataLen <= 0 || pos + dataLen > block.length) return;
  const img = block.slice(pos, pos + dataLen);
  out.artworkBytes = img;
  out.artworkMime = mime.startsWith('image/') ? mime : 'image/jpeg';
}

function decodeId3Text(payload: Uint8Array): string {
  if (payload.length === 0) return '';
  const enc = payload[0];
  const body = payload.subarray(1);
  let text = '';
  if (enc === 0) {
    text = decodeUtf8(body);
  } else if (enc === 1 || enc === 2) {
    const hasBomLe = body.length >= 2 && body[0] === 0xff && body[1] === 0xfe;
    const hasBomBe = body.length >= 2 && body[0] === 0xfe && body[1] === 0xff;
    const slice = hasBomLe || hasBomBe ? body.subarray(2) : body;
    text = decodeUtf16(slice, enc === 2 ? false : hasBomLe || !hasBomBe);
  } else {
    text = decodeUtf8(body);
  }
  return text.replace(/\0+$/g, '').trim();
}

function parseId3v2Tag(bytes: Uint8Array, startOffset: number, out: ParsedAudioMetadata): number {
  if (startOffset + 10 > bytes.length || readAscii(bytes, startOffset, 3) !== 'ID3') return 0;
  const majorVer = bytes[startOffset + 3];
  const flags = bytes[startOffset + 5];
  const tagSize =
    ((bytes[startOffset + 6] & 0x7f) << 21) |
    ((bytes[startOffset + 7] & 0x7f) << 14) |
    ((bytes[startOffset + 8] & 0x7f) << 7) |
    (bytes[startOffset + 9] & 0x7f);
  const tagEnd = Math.min(bytes.length, startOffset + 10 + tagSize);
  let pos = startOffset + 10;
  if ((flags & 0x40) !== 0 && pos + 4 <= tagEnd) {
    // Skip extended header
    const extSize = majorVer >= 4
      ? ((bytes[pos] & 0x7f) << 21) | ((bytes[pos + 1] & 0x7f) << 14) | ((bytes[pos + 2] & 0x7f) << 7) | (bytes[pos + 3] & 0x7f)
      : u32be(bytes, pos);
    pos += Math.max(4, extSize);
  }

  const headerLen = majorVer === 2 ? 6 : 10;
  while (pos + headerLen <= tagEnd) {
    if (bytes[pos] === 0) break;
    const id = readAscii(bytes, pos, majorVer === 2 ? 3 : 4);
    const frameSize =
      majorVer === 2
        ? u24be(bytes, pos + 3)
        : majorVer === 4
          ? ((bytes[pos + 4] & 0x7f) << 21) |
            ((bytes[pos + 5] & 0x7f) << 14) |
            ((bytes[pos + 6] & 0x7f) << 7) |
            (bytes[pos + 7] & 0x7f)
          : u32be(bytes, pos + 4);
    pos += headerLen;
    if (frameSize <= 0 || pos + frameSize > tagEnd) break;
    const payload = bytes.subarray(pos, pos + frameSize);
    pos += frameSize;

    if (id === 'TIT2' || id === 'TT2') out.title = out.title || decodeId3Text(payload);
    else if (id === 'TPE1' || id === 'TPE2' || id === 'TP1') out.artist = out.artist || decodeId3Text(payload);
    else if (id === 'TALB' || id === 'TAL') out.album = out.album || decodeId3Text(payload);
    else if (id === 'TRCK' || id === 'TRK') out.trackNumber = out.trackNumber || parseIntPrefix(decodeId3Text(payload));
    else if (id === 'TPOS' || id === 'TPA') out.discNumber = out.discNumber || parseIntPrefix(decodeId3Text(payload));
    else if (id === 'TYER' || id === 'TDRC' || id === 'TYE') out.year = out.year || parseYear(decodeId3Text(payload));
    else if (id === 'TCON' || id === 'TCO') out.genre = out.genre || decodeId3Text(payload).replace(/^\(\d+\)/, '').trim();
    else if (id === 'TSRC') out.isrc = out.isrc || decodeId3Text(payload).toUpperCase();
    else if (id === 'USLT' && payload.length > 5 && !out.lyrics) {
      let textOff = 4;
      const enc = payload[0];
      if (enc === 1 || enc === 2) {
        while (textOff + 1 < payload.length && !(payload[textOff] === 0 && payload[textOff + 1] === 0)) textOff += 2;
        textOff += 2;
      } else {
        while (textOff < payload.length && payload[textOff] !== 0) textOff += 1;
        textOff += 1;
      }
      if (textOff < payload.length) {
        out.lyrics = decodeUtf8(payload.subarray(textOff)).replace(/\0+$/g, '').trim();
      }
    } else if ((id === 'APIC' || id === 'PIC') && !out.artworkBytes && payload.length > 8) {
      let p = 1;
      let mime = 'image/jpeg';
      if (id === 'PIC') {
        const fmt = readAscii(payload, p, 3).toLowerCase();
        mime = fmt === 'png' ? 'image/png' : 'image/jpeg';
        p += 3;
      } else {
        const endMime = payload.indexOf(0, p);
        if (endMime > p) {
          mime = readAscii(payload, p, endMime - p).toLowerCase();
          p = endMime + 1;
        }
      }
      p += 1; // picture type
      const enc = payload[0];
      if (enc === 1 || enc === 2) {
        while (p + 1 < payload.length && !(payload[p] === 0 && payload[p + 1] === 0)) p += 2;
        p += 2;
      } else {
        while (p < payload.length && payload[p] !== 0) p += 1;
        p += 1;
      }
      if (p < payload.length) {
        out.artworkBytes = payload.slice(p);
        out.artworkMime = mime.startsWith('image/') ? mime : 'image/jpeg';
      }
    }
  }
  return 10 + tagSize;
}

function parseFlac(bytes: Uint8Array, totalFileBytes: number, out: ParsedAudioMetadata): void {
  out.codec = 'FLAC';
  out.isLossless = true;
  let pos = 4;
  let totalSamples = 0;

  while (pos + 4 <= bytes.length) {
    const header = bytes[pos];
    const isLast = (header & 0x80) !== 0;
    const blockType = header & 0x7f;
    const blockLen = u24be(bytes, pos + 1);
    pos += 4;
    if (pos + blockLen > bytes.length) break;
    const block = bytes.subarray(pos, pos + blockLen);
    pos += blockLen;

    if (blockType === 0 && block.length >= 18) {
      // STREAMINFO: 20-bit sampleRate (bytes 10..12), 3-bit (ch-1), 5-bit (bps-1), 36-bit totalSamples
      const b10 = block[10];
      const b11 = block[11];
      const b12 = block[12];
      const b13 = block[13];
      out.sampleRateHz = (b10 << 12) | (b11 << 4) | (b12 >> 4);
      out.channels = ((b12 >> 1) & 0x07) + 1;
      out.bitDepth = (((b12 & 0x01) << 4) | (b13 >> 4)) + 1;
      const hiSamples = b13 & 0x0f;
      const loSamples = u32be(block, 14);
      totalSamples = hiSamples * 4294967296 + loSamples;
      if (out.sampleRateHz > 0 && totalSamples > 0) {
        out.durationSec = Math.round(totalSamples / out.sampleRateHz);
        out.bitrateKbps = Math.round((totalFileBytes * 8) / Math.max(1, out.durationSec) / 1000);
      }
    } else if (blockType === 4) {
      parseVorbisCommentBlock(block, out);
    } else if (blockType === 6 && !out.artworkBytes) {
      parseFlacPictureBlock(block, out);
    }
    if (isLast) break;
  }
}

function parseWav(bytes: Uint8Array, totalFileBytes: number, out: ParsedAudioMetadata): void {
  out.codec = 'WAV';
  out.isLossless = true;
  let pos = 12;
  let dataSize = 0;
  let byteRate = 0;

  while (pos + 8 <= bytes.length) {
    const id = readAscii(bytes, pos, 4);
    const size = u32le(bytes, pos + 4);
    pos += 8;
    if (id === 'fmt ' && pos + 16 <= bytes.length) {
      const fmtCode = u16le(bytes, pos);
      out.channels = u16le(bytes, pos + 2);
      out.sampleRateHz = u32le(bytes, pos + 4);
      byteRate = u32le(bytes, pos + 8);
      out.bitDepth = u16le(bytes, pos + 14) || 16;
      out.isLossless = fmtCode === 1 || fmtCode === 3 || fmtCode === 0xfffe;
      out.bitrateKbps = Math.round((byteRate * 8) / 1000);
    } else if (id === 'data') {
      dataSize = size;
    } else if (id === 'LIST' && pos + Math.min(size, bytes.length - pos) >= pos + 4 && readAscii(bytes, pos, 4) === 'INFO') {
      let p = pos + 4;
      const listEnd = Math.min(bytes.length, pos + size);
      while (p + 8 <= listEnd) {
        const subId = readAscii(bytes, p, 4);
        const subSize = u32le(bytes, p + 4);
        p += 8;
        if (p + subSize > listEnd) break;
        const val = decodeUtf8(bytes.subarray(p, p + subSize)).replace(/\0+$/g, '').trim();
        if (subId === 'INAM' && !out.title) out.title = val;
        else if (subId === 'IART' && !out.artist) out.artist = val;
        else if (subId === 'IPRD' && !out.album) out.album = val;
        else if (subId === 'ICRD' && !out.year) out.year = parseYear(val);
        else if (subId === 'IGNR' && !out.genre) out.genre = val;
        else if (subId === 'ITRK' && !out.trackNumber) out.trackNumber = parseIntPrefix(val);
        p += subSize + (subSize % 2);
      }
    } else if ((id === 'id3 ' || id === 'ID3 ') && pos + 10 <= bytes.length) {
      parseId3v2Tag(bytes, pos, out);
    }
    pos += size + (size % 2);
  }

  if (byteRate > 0) {
    const effectiveData = dataSize > 0 ? dataSize : Math.max(0, totalFileBytes - 44);
    out.durationSec = Math.max(1, Math.round(effectiveData / byteRate));
  }
}

function parseExtended80Be(b: Uint8Array, o: number): number {
  if (o + 10 > b.length) return 44100;
  const exp = ((b[o] & 0x7f) << 8) | b[o + 1];
  const hi = u32be(b, o + 2);
  const lo = u32be(b, o + 6);
  if (exp === 0 && hi === 0 && lo === 0) return 44100;
  const mantissa = hi * 4294967296 + lo;
  return Math.round(mantissa * Math.pow(2, exp - 16383 - 63));
}

function parseAiff(bytes: Uint8Array, totalFileBytes: number, out: ParsedAudioMetadata): void {
  const formType = readAscii(bytes, 8, 4);
  out.codec = formType === 'AIFC' ? 'AIFF-C' : 'AIFF';
  out.isLossless = true;
  let pos = 12;

  while (pos + 8 <= bytes.length) {
    const id = readAscii(bytes, pos, 4);
    const size = u32be(bytes, pos + 4);
    pos += 8;
    if (id === 'COMM' && pos + 18 <= bytes.length) {
      out.channels = u16be(bytes, pos);
      const frames = u32be(bytes, pos + 2);
      out.bitDepth = u16be(bytes, pos + 6) || 16;
      out.sampleRateHz = parseExtended80Be(bytes, pos + 8);
      if (formType === 'AIFC' && pos + 22 <= bytes.length) {
        const comp = readAscii(bytes, pos + 18, 4);
        if (comp !== 'NONE' && comp !== 'sowt' && comp !== 'twos' && comp !== 'fl32' && comp !== 'fl64') {
          out.isLossless = false;
        }
      }
      if (out.sampleRateHz > 0 && frames > 0) {
        out.durationSec = Math.max(1, Math.round(frames / out.sampleRateHz));
      } else if (out.sampleRateHz > 0 && out.channels > 0) {
        const bps = out.sampleRateHz * out.channels * (out.bitDepth / 8);
        out.durationSec = Math.max(1, Math.round(Math.max(0, totalFileBytes - 54) / bps));
      }
      out.bitrateKbps = Math.round((out.sampleRateHz * out.channels * out.bitDepth) / 1000);
    } else if (id === 'NAME' && !out.title && pos + size <= bytes.length) {
      out.title = decodeUtf8(bytes.subarray(pos, pos + size)).replace(/\0+$/g, '').trim();
    } else if (id === 'AUTH' && !out.artist && pos + size <= bytes.length) {
      out.artist = decodeUtf8(bytes.subarray(pos, pos + size)).replace(/\0+$/g, '').trim();
    } else if ((id === 'ID3 ' || id === 'id3 ') && pos + 10 <= bytes.length) {
      parseId3v2Tag(bytes, pos, out);
    }
    pos += size + (size % 2);
  }
}

function parseMp4(bytes: Uint8Array, totalFileBytes: number, out: ParsedAudioMetadata): void {
  out.codec = 'AAC';
  out.isLossless = false;

  const parseBoxes = (start: number, end: number) => {
    let pos = start;
    while (pos + 8 <= end) {
      let size = u32be(bytes, pos);
      const type = readAscii(bytes, pos + 4, 4);
      let hdr = 8;
      if (size === 1 && pos + 16 <= end) {
        size = u32be(bytes, pos + 8) * 4294967296 + u32be(bytes, pos + 12);
        hdr = 16;
      } else if (size === 0) {
        size = end - pos;
      }
      if (size < hdr || pos + size > end) break;
      const bodyStart = pos + hdr;
      const bodyEnd = pos + size;

      if (type === 'moov' || type === 'trak' || type === 'mdia' || type === 'minf' || type === 'stbl' || type === 'udta' || type === 'ilst') {
        parseBoxes(bodyStart, bodyEnd);
      } else if (type === 'meta' && bodyStart + 4 <= bodyEnd) {
        parseBoxes(bodyStart + 4, bodyEnd);
      } else if (type === 'stsd' && bodyStart + 8 <= bodyEnd) {
        parseBoxes(bodyStart + 8, bodyEnd);
      } else if (type === 'mvhd' && bodyStart + 20 <= bodyEnd) {
        const ver = bytes[bodyStart];
        const tsOff = ver === 1 ? bodyStart + 20 : bodyStart + 12;
        const durOff = tsOff + 4;
        if (durOff + 4 <= bodyEnd) {
          const ts = u32be(bytes, tsOff);
          const dur = u32be(bytes, durOff);
          if (ts > 0 && dur > 0) {
            out.durationSec = Math.max(1, Math.round(dur / ts));
            out.bitrateKbps = Math.round((totalFileBytes * 8) / out.durationSec / 1000);
          }
        }
      } else if (type === 'alac' && bodyStart + 28 <= bodyEnd) {
        out.codec = 'ALAC';
        out.isLossless = true;
        // AudioSampleEntry (28 bytes) -> inner 'alac' magic cookie (24+ bytes)
        const inner = bodyStart + 28;
        if (inner + 36 <= bodyEnd && readAscii(bytes, inner + 4, 4) === 'alac') {
          const magic = inner + 12;
          out.bitDepth = bytes[magic + 5] || 16;
          out.channels = bytes[magic + 9] || 2;
          out.sampleRateHz = u32be(bytes, magic + 20) || 44100;
        } else {
          out.channels = u16be(bytes, bodyStart + 16) || 2;
          out.bitDepth = u16be(bytes, bodyStart + 18) || 16;
          out.sampleRateHz = u16be(bytes, bodyStart + 24) || 44100;
        }
      } else if (type === 'mp4a' && bodyStart + 26 <= bodyEnd && out.codec !== 'ALAC') {
        out.codec = 'AAC';
        out.isLossless = false;
        out.channels = u16be(bytes, bodyStart + 16) || out.channels;
        const sr = u16be(bytes, bodyStart + 24);
        if (sr >= 8000) out.sampleRateHz = sr;
      } else if (
        type === '\xa9nam' ||
        type === '\xa9ART' ||
        type === '\xa9alb' ||
        type === '\xa9day' ||
        type === '\xa9gen' ||
        type === 'trkn' ||
        type === 'disk' ||
        type === 'covr'
      ) {
        // Scan child 'data' atom inside ilst item
        let sub = bodyStart;
        while (sub + 16 <= bodyEnd) {
          const subSize = u32be(bytes, sub);
          const subType = readAscii(bytes, sub + 4, 4);
          if (subSize < 16 || sub + subSize > bodyEnd) break;
          if (subType === 'data') {
            const payload = bytes.subarray(sub + 16, sub + subSize);
            if (type === '\xa9nam' && !out.title) out.title = decodeUtf8(payload).trim();
            else if (type === '\xa9ART' && !out.artist) out.artist = decodeUtf8(payload).trim();
            else if (type === '\xa9alb' && !out.album) out.album = decodeUtf8(payload).trim();
            else if (type === '\xa9day' && !out.year) out.year = parseYear(decodeUtf8(payload));
            else if (type === '\xa9gen' && !out.genre) out.genre = decodeUtf8(payload).trim();
            else if (type === 'trkn' && payload.length >= 4 && !out.trackNumber) out.trackNumber = u16be(payload, 2);
            else if (type === 'disk' && payload.length >= 4 && !out.discNumber) out.discNumber = u16be(payload, 2);
            else if (type === 'covr' && !out.artworkBytes && payload.length > 8) {
              const typeFlag = bytes[sub + 11];
              out.artworkBytes = payload.slice();
              out.artworkMime = typeFlag === 14 ? 'image/png' : 'image/jpeg';
            }
          }
          sub += subSize;
        }
      }
      pos += size;
    }
  };

  parseBoxes(0, bytes.length);
}

function parseMp3(bytes: Uint8Array, totalFileBytes: number, out: ParsedAudioMetadata): void {
  out.codec = 'MP3';
  out.isLossless = false;
  let offset = 0;
  if (readAscii(bytes, 0, 3) === 'ID3') {
    offset = Math.min(bytes.length, parseId3v2Tag(bytes, 0, out));
  }

  const mpeg1Rates = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
  const mpeg2Rates = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];
  const sampleRatesMpeg1 = [44100, 48000, 32000, 0];
  const sampleRatesMpeg2 = [22050, 24000, 16000, 0];

  const scanLimit = Math.min(bytes.length - 4, offset + 65536);
  for (let i = offset; i < scanLimit; i += 1) {
    if (bytes[i] !== 0xff || (bytes[i + 1] & 0xe0) !== 0xe0) continue;
    const versionBits = (bytes[i + 1] >> 3) & 0x03;
    const layerBits = (bytes[i + 1] >> 1) & 0x03;
    const brIdx = (bytes[i + 2] >> 4) & 0x0f;
    const srIdx = (bytes[i + 2] >> 2) & 0x03;
    const chMode = (bytes[i + 3] >> 6) & 0x03;
    if (versionBits === 1 || layerBits !== 1 || brIdx === 0 || brIdx === 15 || srIdx === 3) continue;
    const isMpeg1 = versionBits === 3;
    const br = isMpeg1 ? mpeg1Rates[brIdx] : mpeg2Rates[brIdx];
    const sr = isMpeg1 ? sampleRatesMpeg1[srIdx] : sampleRatesMpeg2[srIdx];
    if (br > 0 && sr > 0) {
      out.bitrateKbps = br;
      out.sampleRateHz = sr;
      out.channels = chMode === 3 ? 1 : 2;
      const audioBytes = Math.max(0, totalFileBytes - offset);
      out.durationSec = Math.max(1, Math.round((audioBytes * 8) / (br * 1000)));
      break;
    }
  }
}

function parseOgg(bytes: Uint8Array, totalFileBytes: number, out: ParsedAudioMetadata): void {
  out.isLossless = false;
  out.codec = 'OGG';
  // Walk Ogg pages inside the available slice to find codec + comment packet + highest granulePos
  let pos = 0;
  let packetsProcessed = 0;
  let maxGranule = 0;

  while (pos + 27 <= bytes.length) {
    if (readAscii(bytes, pos, 4) !== 'OggS') break;
    const numSegs = bytes[pos + 26];
    if (pos + 27 + numSegs > bytes.length) break;
    const lo = u32le(bytes, pos + 6);
    const hi = u32le(bytes, pos + 10);
    if (hi !== 0xffffffff && lo !== 0xffffffff) {
      const granule = hi * 4294967296 + lo;
      if (granule > maxGranule) maxGranule = granule;
    }
    let bodyLen = 0;
    for (let s = 0; s < numSegs; s += 1) bodyLen += bytes[pos + 27 + s];
    const bodyStart = pos + 27 + numSegs;
    if (bodyStart + bodyLen <= bytes.length && packetsProcessed < 4) {
      const pkt = bytes.subarray(bodyStart, bodyStart + bodyLen);
      if (readAscii(pkt, 0, 8) === 'OpusHead' && pkt.length >= 16) {
        out.codec = 'OPUS';
        out.channels = pkt[9] || 2;
        out.sampleRateHz = 48000;
      } else if (pkt.length >= 8 && readAscii(pkt, 0, 8) === 'OpusTags') {
        parseVorbisCommentBlock(pkt.subarray(8), out);
      } else if (pkt.length >= 28 && pkt[0] === 0x01 && readAscii(pkt, 1, 6) === 'vorbis') {
        out.codec = 'OGG Vorbis';
        out.channels = pkt[11] || 2;
        out.sampleRateHz = u32le(pkt, 12) || 44100;
        const nom = u32le(pkt, 20);
        if (nom > 0 && nom < 2_000_000) out.bitrateKbps = Math.round(nom / 1000);
      } else if (pkt.length >= 15 && pkt[0] === 0x03 && readAscii(pkt, 1, 6) === 'vorbis') {
        parseVorbisCommentBlock(pkt.subarray(7), out);
      }
      packetsProcessed += 1;
    }
    pos = bodyStart + bodyLen;
  }

  // Scan tail for last OggS page granule position (when caller passes header+tail slice)
  for (let i = Math.max(0, bytes.length - 65536); i <= bytes.length - 27; i += 1) {
    if (bytes[i] === 0x4f && bytes[i + 1] === 0x67 && bytes[i + 2] === 0x67 && bytes[i + 3] === 0x53) {
      const lo = u32le(bytes, i + 6);
      const hi = u32le(bytes, i + 10);
      if (hi !== 0xffffffff && hi < 0x10000000) {
        const granule = hi * 4294967296 + lo;
        if (granule > maxGranule) maxGranule = granule;
      }
    }
  }

  const rate = out.codec === 'OPUS' ? 48000 : out.sampleRateHz || 44100;
  if (maxGranule > rate) {
    out.durationSec = Math.round(maxGranule / rate);
    out.bitrateKbps = out.bitrateKbps || Math.round((totalFileBytes * 8) / Math.max(1, out.durationSec) / 1000);
  }
}

function parseWma(bytes: Uint8Array, totalFileBytes: number, out: ParsedAudioMetadata): void {
  out.codec = 'WMA';
  out.isLossless = false;
  out.decoderNote = 'WMA depends on OS/codec support and may not decode inside standard Chromium browsers.';
  // Scan ASF Header sub-objects up to 16 KB for audio stream properties (format tag 0x0163 = WMA Lossless)
  const limit = Math.min(bytes.length - 32, 32768);
  for (let i = 30; i < limit; i += 1) {
    // Audio media GUID starts with 40 9E 69 F8 4D 5B CF 11
    if (
      bytes[i] === 0x40 &&
      bytes[i + 1] === 0x9e &&
      bytes[i + 2] === 0x69 &&
      bytes[i + 3] === 0xf8 &&
      i + 70 <= bytes.length
    ) {
      // WAVEFORMATEX starts 54 bytes into Stream Properties Object
      const wf = i + 54;
      if (wf + 16 <= bytes.length) {
        const fmt = u16le(bytes, wf);
        const ch = u16le(bytes, wf + 2);
        const sr = u32le(bytes, wf + 4);
        const br = u32le(bytes, wf + 8);
        const bits = u16le(bytes, wf + 14);
        if (sr >= 8000 && sr <= 192000 && ch >= 1 && ch <= 8) {
          out.channels = ch;
          out.sampleRateHz = sr;
          out.bitDepth = bits || 16;
          out.bitrateKbps = Math.round((br * 8) / 1000);
          if (fmt === 0x0163) {
            out.codec = 'WMA Lossless';
            out.isLossless = true;
          }
          if (br > 0) {
            out.durationSec = Math.max(1, Math.round(totalFileBytes / br));
          }
          break;
        }
      }
    }
  }
}

export function parseAudioMetadata(
  bytes: Uint8Array,
  fileName: string,
  totalFileSizeBytes?: number,
): ParsedAudioMetadata {
  const totalBytes = totalFileSizeBytes ?? bytes.length;
  const ext = getAudioExtension(fileName);
  const cleanName = (fileName.split(/[\\/]/).pop() || fileName).replace(/\.[^.]+$/, '');
  const split = cleanName.split(' - ');

  const out: ParsedAudioMetadata = {
    codec: ext ? ext.toUpperCase() : 'AUDIO',
    codecLabel: ext ? `${ext.toUpperCase()} · Local Audio` : 'Local Audio',
    isLossless: false,
    sampleRateHz: 44100,
    bitDepth: 16,
    channels: 2,
    bitrateKbps: 0,
    durationSec: 0,
  };

  if (bytes.length >= 4 && readAscii(bytes, 0, 4) === 'fLaC') {
    parseFlac(bytes, totalBytes, out);
  } else if (bytes.length >= 12 && readAscii(bytes, 0, 4) === 'RIFF' && readAscii(bytes, 8, 4) === 'WAVE') {
    parseWav(bytes, totalBytes, out);
  } else if (
    bytes.length >= 12 &&
    readAscii(bytes, 0, 4) === 'FORM' &&
    (readAscii(bytes, 8, 4) === 'AIFF' || readAscii(bytes, 8, 4) === 'AIFC')
  ) {
    parseAiff(bytes, totalBytes, out);
  } else if (bytes.length >= 12 && readAscii(bytes, 4, 4) === 'ftyp') {
    parseMp4(bytes, totalBytes, out);
  } else if (bytes.length >= 4 && readAscii(bytes, 0, 4) === 'OggS') {
    parseOgg(bytes, totalBytes, out);
  } else if (bytes.length >= 4 && bytes[0] === 0x30 && bytes[1] === 0x26 && bytes[2] === 0xb2 && bytes[3] === 0x75) {
    parseWma(bytes, totalBytes, out);
  } else if (ext === 'mp3' || (bytes.length >= 3 && readAscii(bytes, 0, 3) === 'ID3')) {
    parseMp3(bytes, totalBytes, out);
  } else {
    if (ext === 'flac' || ext === 'wav' || ext === 'aif' || ext === 'aiff' || ext === 'alac') {
      out.isLossless = true;
    } else if (ext === 'opus') {
      out.sampleRateHz = 48000;
    }
  }

  if (!out.title) {
    out.title = split.length > 1 ? split.slice(1).join(' - ').trim() : cleanName;
  }
  if (!out.artist && split.length > 1) {
    out.artist = split[0].trim();
  }
  if (out.bitrateKbps <= 0 && out.durationSec > 0 && totalBytes > 0) {
    out.bitrateKbps = Math.round((totalBytes * 8) / out.durationSec / 1000);
  }

  const rateKhz = (out.sampleRateHz / 1000).toFixed(out.sampleRateHz % 1000 === 0 ? 0 : 1);
  out.codecLabel = out.isLossless
    ? `${out.codec} · ${out.bitDepth}-bit / ${rateKhz} kHz`
    : `${out.codec}${out.bitrateKbps > 0 ? ` · ${out.bitrateKbps} kbps` : ''}`;

  if (out.artworkBytes && out.artworkMime && !out.artworkDataUrl) {
    out.artworkDataUrl = bytesToDataUrl(out.artworkBytes, out.artworkMime);
  }

  return out;
}

export function formatQualityBadge(track: Partial<Track> | null | undefined): {
  badge: string;
  tone: 'hires' | 'lossless' | 'local' | 'lossy';
  summary: string;
} {
  if (!track) {
    return { badge: 'AUDIO', tone: 'lossy', summary: 'No track active' };
  }
  const codecUpper = (track.codecLabel || '').toUpperCase();
  const sr = track.sampleRateHz || 44100;
  const bd = track.bitDepth || 16;
  const rateStr = `${(sr / 1000).toFixed(sr % 1000 === 0 ? 0 : 1)} kHz`;
  const explicitlyLossless =
    track.isLossless === true ||
    track.downloadedIsLossless === true ||
    (track.source === 'local' && /\b(FLAC|ALAC|WAV|AIFF)\b/i.test(codecUpper));

  if (explicitlyLossless) {
    const isHiRes = bd >= 24 || sr > 48000;
    const badge = isHiRes
      ? 'HI-RES'
      : codecUpper.includes('ALAC')
        ? 'ALAC'
        : codecUpper.includes('WAV')
          ? 'WAV'
          : codecUpper.includes('AIFF')
            ? 'AIFF'
            : codecUpper.includes('FLAC')
              ? 'FLAC'
              : 'LOSSLESS';
    return {
      badge,
      tone: isHiRes ? 'hires' : 'lossless',
      summary: `${isHiRes ? 'Hi-Res Lossless' : 'Lossless'} · ${bd}-bit / ${rateStr}`,
    };
  }

  if (track.source === 'local') {
    const badge = codecUpper.includes('OPUS')
      ? 'OPUS'
      : codecUpper.includes('MP3')
        ? 'MP3'
        : codecUpper.includes('AAC')
          ? 'AAC'
          : 'LOCAL';
    return {
      badge,
      tone: 'local',
      summary: `${track.codecLabel || 'Local Audio'}${track.bitrateKbps ? ` · ${track.bitrateKbps} kbps` : ''}`,
    };
  }

  if (codecUpper.includes('OPUS')) {
    return { badge: 'OPUS', tone: 'lossy', summary: `Opus · ${track.bitrateKbps || 160} kbps` };
  }
  if (codecUpper.includes('MP3')) {
    return { badge: 'MP3', tone: 'lossy', summary: `MP3 · ${track.bitrateKbps || 320} kbps` };
  }
  return { badge: 'AAC', tone: 'lossy', summary: `${track.codecLabel || 'AAC'} · ${track.bitrateKbps || 256} kbps` };
}
