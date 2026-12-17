/**
 * YouTube Music catalog helpers: typed search (songs / albums / artists /
 * playlists) and browse pages (album, artist, playlist). Podcasts and
 * episodes are filtered out.
 */

const YTM_CONTEXT = {
  client: { clientName: 'WEB_REMIX', clientVersion: '1.20250317.01.00', hl: 'en', gl: 'US' },
};

export const YTM_SEARCH_FILTERS = {
  songs: 'EgWKAQIIAWoMEAMQBBAJEAoQBRAV',
  videos: 'EgWKAQIQAWoMEAMQBBAJEAoQBRAV',
  albums: 'EgWKAQIYAWoMEAMQBBAJEAoQBRAV',
  artists: 'EgWKAQIgAWoMEAMQBBAJEAoQBRAV',
  playlists: 'EgeKAQQoAEABagwQAxAEEAkQChAFEBU%3D',
} as const;

export type CatalogKind = 'song' | 'album' | 'artist' | 'playlist';

export interface CatalogItem {
  kind: CatalogKind;
  id: string; // videoId for songs, browseId otherwise
  title: string;
  subtitle: string;
  artist?: string;
  artistId?: string;
  album?: string;
  albumId?: string;
  year?: number;
  durationSec?: number;
  artworkUrl?: string;
  explicit?: boolean;
}

type Runs = { runs?: Array<{ text?: string; navigationEndpoint?: Record<string, unknown> }> };
type Json = Record<string, unknown>;

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const BROWSE_ID = /^[A-Za-z0-9_-]{2,80}$/;

async function ytmPost(
  endpoint: 'search' | 'browse' | 'music/get_search_suggestions',
  body: Json,
): Promise<Json | null> {
  const res = await fetch(`https://music.youtube.com/youtubei/v1/${endpoint}?prettyPrint=false`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://music.youtube.com',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
    },
    body: JSON.stringify({ context: YTM_CONTEXT, ...body }),
    signal: AbortSignal.timeout(9000),
  });
  if (!res.ok) return null;
  return (await res.json()) as Json;
}

const text = (r?: Runs | null) => (r?.runs ?? []).map((x) => x.text ?? '').join('').trim();

function parseDuration(label: string): number | undefined {
  if (!/^\d{1,2}(:\d{2}){1,2}$/.test(label)) return undefined;
  return label.split(':').map(Number).reduce((acc, n) => acc * 60 + n, 0);
}

function bestThumb(node: unknown): string | undefined {
  let best: { url: string; w: number } | null = null;
  (function walk(n: unknown, depth: number) {
    if (!n || typeof n !== 'object' || depth > 8) return;
    const o = n as Json;
    if (Array.isArray(o.thumbnails)) {
      for (const t of o.thumbnails as Array<{ url?: string; width?: number }>) {
        if (t.url && (!best || (t.width ?? 0) > best.w)) best = { url: t.url, w: t.width ?? 0 };
      }
      return;
    }
    for (const v of Object.values(o)) walk(v, depth + 1);
  })(node, 0);
  const url = (best as { url: string } | null)?.url;
  if (!url) return undefined;
  const abs = url.startsWith('//') ? `https:${url}` : url;
  return abs.replace(/=w\d+-h\d+[^&]*/, '=w544-h544-l90-rj');
}

function pageTypeOf(endpoint: unknown): string {
  const e = endpoint as {
    browseEndpoint?: { browseEndpointContextSupportedConfigs?: { browseEndpointContextMusicConfig?: { pageType?: string } } };
  };
  return e?.browseEndpoint?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType ?? '';
}

function browseIdOf(endpoint: unknown): string | undefined {
  return (endpoint as { browseEndpoint?: { browseId?: string } })?.browseEndpoint?.browseId;
}

/** Finds the first run linking to a page of the given type (artist / album). */
function linkedRun(runs: Runs | undefined, type: 'ARTIST' | 'ALBUM'): { name: string; id: string } | undefined {
  for (const r of runs?.runs ?? []) {
    const pt = pageTypeOf(r.navigationEndpoint);
    const id = browseIdOf(r.navigationEndpoint);
    if (id && pt.includes(type) && r.text) return { name: r.text, id };
  }
  return undefined;
}

const IS_PODCAST = /PODCAST|EPISODE|AUDIOBOOK/;

function parseListItem(r: Json, fallbackArtwork?: string, fallbackAlbum?: { name: string; id: string }): CatalogItem | null {
  const cols = (r.flexColumns as Array<{ musicResponsiveListItemFlexColumnRenderer?: { text?: Runs } }>) ?? [];
  const col = (i: number) => cols[i]?.musicResponsiveListItemFlexColumnRenderer?.text;
  const title = text(col(0));
  if (!title) return null;
  const subtitleRuns: Runs = {
    runs: cols.slice(1).flatMap((c, i) => [
      ...(i > 0 ? [{ text: ' \u2022 ' }] : []),
      ...(c.musicResponsiveListItemFlexColumnRenderer?.text?.runs ?? []),
    ]),
  };
  const subtitle = text(subtitleRuns);
  const parts = subtitle.split('\u2022').map((s) => s.trim()).filter(Boolean);

  const fixed = (r.fixedColumns as Array<{ musicResponsiveListItemFixedColumnRenderer?: { text?: Runs } }>) ?? [];
  const fixedText = text(fixed[0]?.musicResponsiveListItemFixedColumnRenderer?.text);
  const explicit = JSON.stringify(r.badges ?? '').includes('EXPLICIT');

  const videoId =
    (r.playlistItemData as { videoId?: string } | undefined)?.videoId ||
    ((r.overlay as Json | undefined) &&
      (
        (r.overlay as { musicItemThumbnailOverlayRenderer?: { content?: { musicPlayButtonRenderer?: { playNavigationEndpoint?: { watchEndpoint?: { videoId?: string } } } } } })
          .musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint?.watchEndpoint?.videoId
      ));
  const nav = r.navigationEndpoint;
  const pageType = pageTypeOf(nav);
  if (IS_PODCAST.test(pageType) || /^(Episode|Podcast)$/i.test(parts[0] ?? '')) return null;

  const artwork = bestThumb(r.thumbnail) ?? fallbackArtwork;

  if (videoId && VIDEO_ID.test(videoId)) {
    const artistLink = linkedRun(subtitleRuns, 'ARTIST');
    const albumLink = linkedRun(subtitleRuns, 'ALBUM') ?? fallbackAlbum;
    const cleanParts = parts.filter((p) => !/^(Song|Video)$/i.test(p) && !/views?$|plays?$/i.test(p));
    const durationSec = parseDuration(fixedText) ?? parseDuration(cleanParts[cleanParts.length - 1] ?? '');
    const artist = artistLink?.name ?? cleanParts[0];
    return {
      kind: 'song',
      id: videoId,
      title,
      subtitle: [artist, albumLink?.name].filter(Boolean).join(' \u2022 '),
      artist,
      artistId: artistLink?.id,
      album: albumLink?.name,
      albumId: albumLink?.id,
      durationSec,
      artworkUrl: artwork ?? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
      explicit,
    };
  }

  const browseId = browseIdOf(nav);
  if (!browseId || !BROWSE_ID.test(browseId)) return null;
  if (pageType.includes('ARTIST')) {
    return { kind: 'artist', id: browseId, title, subtitle: parts.filter((p) => !/^Artist$/i.test(p)).join(' \u2022 '), artworkUrl: artwork };
  }
  if (pageType.includes('ALBUM')) {
    const artistLink = linkedRun(subtitleRuns, 'ARTIST');
    const year = parts.map(Number).find((n) => n > 1900 && n < 2100);
    return {
      kind: 'album',
      id: browseId,
      title,
      subtitle,
      artist: artistLink?.name ?? parts[1],
      artistId: artistLink?.id,
      year,
      artworkUrl: artwork,
      explicit,
    };
  }
  if (pageType.includes('PLAYLIST')) {
    return { kind: 'playlist', id: browseId, title, subtitle: parts.filter((p) => !/^Playlist$/i.test(p)).join(' \u2022 '), artworkUrl: artwork };
  }
  return null;
}

function parseTwoRowItem(r: Json): CatalogItem | null {
  const title = text(r.title as Runs);
  const subtitleRuns = r.subtitle as Runs;
  const subtitle = text(subtitleRuns);
  const nav = r.navigationEndpoint as Json | undefined;
  const pageType = pageTypeOf(nav);
  if (!title || IS_PODCAST.test(pageType)) return null;
  const artwork = bestThumb(r.thumbnailRenderer);
  const watchId = (nav as { watchEndpoint?: { videoId?: string } } | undefined)?.watchEndpoint?.videoId;
  if (watchId && VIDEO_ID.test(watchId)) {
    const artistLink = linkedRun(subtitleRuns, 'ARTIST');
    return { kind: 'song', id: watchId, title, subtitle, artist: artistLink?.name ?? subtitle.split('\u2022')[0]?.trim(), artistId: artistLink?.id, artworkUrl: artwork };
  }
  const browseId = browseIdOf(nav);
  if (!browseId) return null;
  const year = subtitle.split('\u2022').map((s) => Number(s.trim())).find((n) => n > 1900 && n < 2100);
  if (pageType.includes('ALBUM')) {
    const artistLink = linkedRun(subtitleRuns, 'ARTIST');
    return { kind: 'album', id: browseId, title, subtitle, artist: artistLink?.name, artistId: artistLink?.id, year, artworkUrl: artwork };
  }
  if (pageType.includes('ARTIST')) return { kind: 'artist', id: browseId, title, subtitle, artworkUrl: artwork };
  if (pageType.includes('PLAYLIST')) return { kind: 'playlist', id: browseId, title, subtitle, artworkUrl: artwork };
  return null;
}

/** Collects list items (in document order) from any YTM response subtree. */
function collectItems(node: unknown, opts: { fallbackArtwork?: string; fallbackAlbum?: { name: string; id: string } } = {}): CatalogItem[] {
  const out: CatalogItem[] = [];
  const seen = new Set<string>();
  (function walk(n: unknown) {
    if (!n || typeof n !== 'object') return;
    const o = n as Json;
    let item: CatalogItem | null = null;
    if (o.musicResponsiveListItemRenderer) item = parseListItem(o.musicResponsiveListItemRenderer as Json, opts.fallbackArtwork, opts.fallbackAlbum);
    else if (o.musicTwoRowItemRenderer) item = parseTwoRowItem(o.musicTwoRowItemRenderer as Json);
    if (item) {
      const key = `${item.kind}:${item.id}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push(item);
      }
      return;
    }
    for (const v of Object.values(o)) walk(v);
  })(node);
  return out;
}

export async function searchCatalog(query: string, kind: keyof typeof YTM_SEARCH_FILTERS, limit = 20): Promise<CatalogItem[]> {
  const data = await ytmPost('search', { query, params: decodeURIComponent(YTM_SEARCH_FILTERS[kind]) });
  if (!data) return [];
  const want: CatalogKind = kind === 'songs' || kind === 'videos' ? 'song' : (kind.slice(0, -1) as CatalogKind);
  return collectItems(data).filter((i) => i.kind === want).slice(0, limit);
}

export interface SearchSuggestionsResult {
  queries: string[];
  items: CatalogItem[];
}

/**
 * YouTube Music live autocomplete & predictive suggestions.
 * Returns both predictive text completions (handling partial titles, artist names,
 * and typos) and direct rich entity hits (artists, songs, albums, playlists).
 */
export async function getSearchSuggestions(input: string): Promise<SearchSuggestionsResult> {
  const q = input.trim();
  if (!q) return { queries: [], items: [] };
  const data = await ytmPost('music/get_search_suggestions', { input: q });
  if (!data) return { queries: [], items: [] };

  const queries: string[] = [];
  const seenQ = new Set<string>();
  const items: CatalogItem[] = [];
  const seenItems = new Set<string>();

  (function walk(n: unknown) {
    if (!n || typeof n !== 'object') return;
    const o = n as Json;
    if (o.searchSuggestionRenderer && typeof o.searchSuggestionRenderer === 'object') {
      const s = o.searchSuggestionRenderer as Json;
      const suggestionText =
        text(s.suggestion as Runs) ||
        String(
          ((s.navigationEndpoint as Json | undefined)?.searchEndpoint as { query?: string } | undefined)?.query ?? '',
        ).trim();
      const key = suggestionText.toLowerCase();
      if (suggestionText && !seenQ.has(key)) {
        seenQ.add(key);
        queries.push(suggestionText);
      }
      return;
    }
    if (o.musicResponsiveListItemRenderer && typeof o.musicResponsiveListItemRenderer === 'object') {
      const parsed = parseListItem(o.musicResponsiveListItemRenderer as Json);
      if (parsed) {
        const key = `${parsed.kind}:${parsed.id}`;
        if (!seenItems.has(key)) {
          seenItems.add(key);
          items.push(parsed);
        }
      }
      return;
    }
    for (const v of Object.values(o)) walk(v);
  })(data);

  return { queries: queries.slice(0, 8), items: items.slice(0, 6) };
}

export async function searchEverything(query: string) {
  const [songs, albums, artists, playlists, suggestions] = await Promise.all([
    searchCatalog(query, 'songs', 20).catch(() => []),
    searchCatalog(query, 'albums', 12).catch(() => []),
    searchCatalog(query, 'artists', 12).catch(() => []),
    searchCatalog(query, 'playlists', 12).catch(() => []),
    getSearchSuggestions(query).catch(() => ({ queries: [], items: [] })),
  ]);

  const q = query.trim().toLowerCase();
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9\s]/g, '').trim();
  const nq = norm(q);

  // Intelligent Best Match prioritization:
  // 1) Exact or near-exact artist match -> Artist
  // 2) Exact song title match -> Song
  // 3) Exact album match -> Album
  // 4) Strong artist prefix match (e.g. searching an artist's name) -> Artist
  // 5) Direct top entity from YTM suggestions -> Top entity
  // 6) Otherwise top song
  const exactArtist = artists.find((a) => norm(a.title) === nq);
  const exactSong = songs.find((s) => norm(s.title) === nq);
  const exactAlbum = albums.find((a) => norm(a.title) === nq);
  const strongArtist =
    artists[0] && nq.length >= 3 && (norm(artists[0].title).startsWith(nq) || nq.startsWith(norm(artists[0].title)))
      ? artists[0]
      : null;
  const top =
    exactArtist ??
    exactSong ??
    exactAlbum ??
    strongArtist ??
    suggestions.items[0] ??
    songs[0] ??
    albums[0] ??
    artists[0] ??
    playlists[0] ??
    null;

  const relatedQueries = suggestions.queries.filter((s) => s.toLowerCase() !== q).slice(0, 6);

  return { top, songs, albums, artists, playlists, relatedQueries };
}

/** Finds the first object with a `title` and thumbnail inside a *HeaderRenderer. */
function findHeader(data: unknown): { title: string; subtitle: string; description: string; artworkUrl?: string; straplineArtist?: { name: string; id: string } } | null {
  let found: Json | null = null;
  const PAGE_HEADERS = [
    'musicImmersiveHeaderRenderer',
    'musicVisualHeaderRenderer',
    'musicResponsiveHeaderRenderer',
    'musicDetailHeaderRenderer',
    'musicEditablePlaylistDetailHeaderRenderer',
  ];
  (function walk(n: unknown) {
    if (found || !n || typeof n !== 'object') return;
    for (const [k, v] of Object.entries(n as Json)) {
      if (found) return;
      if (PAGE_HEADERS.includes(k) && v && typeof v === 'object' && (v as Json).title) {
        found = v as Json;
        return;
      }
      walk(v);
    }
  })(data);
  if (!found) return null;
  const h = found as Json;
  const descNode = h.description as Json | undefined;
  const description =
    text(descNode as Runs) ||
    text((descNode?.musicDescriptionShelfRenderer as Json | undefined)?.description as Runs) ||
    '';
  return {
    title: text(h.title as Runs),
    subtitle: [text(h.subtitle as Runs), text(h.secondSubtitle as Runs)].filter(Boolean).join(' \u2022 '),
    description,
    artworkUrl: bestThumb(h.thumbnail ?? h.foregroundThumbnail),
    straplineArtist: linkedRun(h.straplineTextOne as Runs, 'ARTIST'),
  };
}

export async function getAlbum(browseId: string) {
  const data = await ytmPost('browse', { browseId });
  if (!data) return null;
  const header = findHeader(data);
  const album = header ? { name: header.title, id: browseId } : undefined;
  const tracks = collectItems(data, { fallbackArtwork: header?.artworkUrl, fallbackAlbum: album })
    .filter((i) => i.kind === 'song')
    .map((t) => ({ ...t, artist: t.artist || header?.straplineArtist?.name, artistId: t.artistId || header?.straplineArtist?.id }));
  return {
    id: browseId,
    title: header?.title ?? 'Album',
    subtitle: header?.subtitle ?? '',
    artist: header?.straplineArtist?.name ?? tracks[0]?.artist,
    artistId: header?.straplineArtist?.id ?? tracks[0]?.artistId,
    artworkUrl: header?.artworkUrl,
    tracks,
  };
}

export async function getPlaylist(browseId: string) {
  const id = browseId.startsWith('VL') ? browseId : `VL${browseId}`;
  const data = await ytmPost('browse', { browseId: id });
  if (!data) return null;
  const header = findHeader(data);
  const tracks = collectItems(data).filter((i) => i.kind === 'song');
  return {
    id: browseId,
    title: header?.title ?? 'Playlist',
    subtitle: header?.subtitle ?? '',
    description: header?.description ?? '',
    artworkUrl: header?.artworkUrl ?? tracks[0]?.artworkUrl,
    tracks,
  };
}

export async function getArtist(browseId: string) {
  const data = await ytmPost('browse', { browseId });
  if (!data) return null;
  const header = findHeader(data);
  const items = collectItems(data);
  return {
    id: browseId,
    name: header?.title ?? 'Artist',
    subtitle: header?.subtitle ?? '',
    description: header?.description ?? '',
    artworkUrl: header?.artworkUrl,
    topSongs: items.filter((i) => i.kind === 'song').slice(0, 10),
    albums: items.filter((i) => i.kind === 'album').slice(0, 20),
    related: items.filter((i) => i.kind === 'artist' && i.id !== browseId).slice(0, 12),
    playlists: items.filter((i) => i.kind === 'playlist').slice(0, 10),
  };
}
