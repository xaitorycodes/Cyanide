/**
 * Downsizes remote artwork URLs when Android Low Data Mode is active
 * to cut cellular image bandwidth during browsing, queue loads, and notifications.
 */
export function toLowDataArtworkUrl(url?: string | null): string {
  if (!url || typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (!trimmed) return '';
  if (/=w\d+-h\d+/.test(trimmed)) {
    return trimmed.replace(/=w\d+-h\d+[^&]*/, '=w180-h180-l70-rj');
  }
  if (/i\.ytimg\.com\/vi\/[A-Za-z0-9_-]{11}\/(maxresdefault|sddefault|hqdefault)\.jpg/i.test(trimmed)) {
    return trimmed.replace(/(maxresdefault|sddefault|hqdefault)\.jpg/i, 'mqdefault.jpg');
  }
  return trimmed;
}
