/*
 * Cyanide (2026) | GPL-3.0-or-later
 * Free keyless lyrics translation fallback inspired by YumaPlayer (MuwMix, GPL-3.0)
 * LyricsTranslator.kt (Google Translate public endpoints + batched requests).
 */

const LANGUAGE_TO_ISO: Record<string, string> = {
  afrikaans: 'af',
  albanian: 'sq',
  arabic: 'ar',
  bengali: 'bn',
  bulgarian: 'bg',
  chinese: 'zh-CN',
  'chinese (simplified)': 'zh-CN',
  'chinese (traditional)': 'zh-TW',
  croatian: 'hr',
  czech: 'cs',
  danish: 'da',
  dutch: 'nl',
  english: 'en',
  estonian: 'et',
  filipino: 'tl',
  finnish: 'fi',
  french: 'fr',
  german: 'de',
  greek: 'el',
  hebrew: 'iw',
  hindi: 'hi',
  hungarian: 'hu',
  indonesian: 'id',
  italian: 'it',
  japanese: 'ja',
  korean: 'ko',
  latvian: 'lv',
  lithuanian: 'lt',
  malay: 'ms',
  norwegian: 'no',
  persian: 'fa',
  polish: 'pl',
  portuguese: 'pt',
  romanian: 'ro',
  russian: 'ru',
  serbian: 'sr',
  slovak: 'sk',
  slovenian: 'sl',
  spanish: 'es',
  swahili: 'sw',
  swedish: 'sv',
  thai: 'th',
  turkish: 'tr',
  ukrainian: 'uk',
  urdu: 'ur',
  vietnamese: 'vi',
};

const BATCH_SEP = '\n|||\n';
const MAX_BATCH_LINES = 35;
const MAX_BATCH_CHARS = 3400;
const MAX_CACHE_ENTRIES = 150;

const translationCache = new Map<
  string,
  Array<{ index: number; romanized: string; translation: string }>
>();

export function mapLanguageToIsoCode(targetLanguage: string): string {
  const cleaned = targetLanguage.trim().toLowerCase();
  if (!cleaned) return 'en';
  if (LANGUAGE_TO_ISO[cleaned]) return LANGUAGE_TO_ISO[cleaned];
  if (/^[a-z]{2}(?:-[a-z]{2})?$/i.test(cleaned)) return cleaned;
  return 'en';
}

export function extractGoogleTranslateText(payload: unknown): string {
  if (!Array.isArray(payload) || !Array.isArray(payload[0])) return '';
  let out = '';
  for (const seg of payload[0]) {
    if (Array.isArray(seg) && typeof seg[0] === 'string') {
      out += seg[0];
    }
  }
  return out;
}

export function parseTranslatedBatch(translatedBlob: string, expectedCount: number): string[] {
  const parts = translatedBlob
    .split(/\s*\|\|\|\s*/)
    .map((s) => s.trim());
  if (parts.length === expectedCount) return parts;

  // Fallback split by newlines if separator spacing shifted slightly
  const byLine = translatedBlob
    .split(/\r?\n/)
    .map((s) => s.replace(/\|\|\|/g, '').trim())
    .filter(Boolean);
  if (byLine.length === expectedCount) return byLine;

  return Array.from({ length: expectedCount }, (_, idx) => parts[idx] || byLine[idx] || '');
}

async function callGoogleTranslate(text: string, targetIso: string): Promise<string | null> {
  const endpoints = [
    'https://translate.googleapis.com/translate_a/single',
    'https://clients5.google.com/translate_a/single',
  ];

  for (const endpoint of endpoints) {
    const params = new URLSearchParams({
      client: 'gtx',
      sl: 'auto',
      tl: targetIso,
      dt: 't',
      q: text,
    });
    const res = await fetch(`${endpoint}?${params.toString()}`, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(6500),
    }).catch(() => null);
    if (!res?.ok) continue;
    const json = await res.json().catch(() => null);
    const extracted = extractGoogleTranslateText(json);
    if (extracted) return extracted;
  }

  return null;
}

export async function translateLyricsFree(
  lines: string[],
  targetLanguage: string,
): Promise<Array<{ index: number; romanized: string; translation: string }> | null> {
  if (lines.length === 0) return [];
  const iso = mapLanguageToIsoCode(targetLanguage);
  const cacheKey = `${iso}::${lines.join('\u0000')}`;
  const cached = translationCache.get(cacheKey);
  if (cached) return cached;

  const results: Array<{ index: number; romanized: string; translation: string }> = [];
  let cursor = 0;

  while (cursor < lines.length) {
    const batch: Array<{ index: number; text: string }> = [];
    let charCount = 0;

    while (cursor < lines.length && batch.length < MAX_BATCH_LINES) {
      const text = lines[cursor];
      const nextLen = charCount + text.length + BATCH_SEP.length;
      if (batch.length > 0 && nextLen > MAX_BATCH_CHARS) break;
      batch.push({ index: cursor, text });
      charCount = nextLen;
      cursor += 1;
    }

    const joined = batch.map((b) => b.text).join(BATCH_SEP);
    const translated = await callGoogleTranslate(joined, iso);
    if (!translated) {
      return null;
    }
    const split = parseTranslatedBatch(translated, batch.length);
    batch.forEach((b, i) => {
      results.push({
        index: b.index,
        romanized: '',
        translation: split[i] || b.text,
      });
    });
  }

  if (translationCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = translationCache.keys().next().value;
    if (oldest) translationCache.delete(oldest);
  }
  translationCache.set(cacheKey, results);
  return results;
}
