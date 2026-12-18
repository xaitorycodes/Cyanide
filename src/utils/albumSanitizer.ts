const GENERIC_ALBUM_NAMES = new Set([
  'liked music',
  'liked songs',
  'youtube playlist',
  'youtube music',
  'youtube',
  'cyanide',
  'single',
  'unknown album',
  'unknown',
]);

export function isGenericAlbumName(
  album?: string | null,
  extraPlaylistNames?: Iterable<string>,
): boolean {
  const clean = typeof album === 'string' ? album.trim() : '';
  if (!clean) return true;
  const lower = clean.toLowerCase();
  if (GENERIC_ALBUM_NAMES.has(lower)) return true;
  if (extraPlaylistNames) {
    for (const name of extraPlaylistNames) {
      if (typeof name === 'string' && name.trim().toLowerCase() === lower) {
        return true;
      }
    }
  }
  return false;
}

export function sanitizeAlbumName(
  album?: string | null,
  extraPlaylistNames?: Iterable<string>,
): string {
  const clean = typeof album === 'string' ? album.trim() : '';
  if (!clean || isGenericAlbumName(clean, extraPlaylistNames)) return '';
  return clean;
}
