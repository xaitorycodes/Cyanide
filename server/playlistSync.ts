export interface DiscoveredYouTubePlaylist {
  id: string;
  title: string;
  description?: string;
  artworkUrl?: string;
  sourceKind: 'liked' | 'owned' | 'library';
}

type Runs = { runs?: Array<{ text?: string }> };
type Json = Record<string, unknown>;

const textOfRuns = (r?: Runs | null): string =>
  (r?.runs ?? [])
    .map((x) => x.text ?? '')
    .join('')
    .trim();

function bestThumbUrl(node: unknown): string | undefined {
  let best: { url: string; w: number } | null = null;
  (function walk(n: unknown, depth: number) {
    if (!n || typeof n !== 'object' || depth > 8) return;
    const o = n as Json;
    if (Array.isArray(o.thumbnails)) {
      for (const t of o.thumbnails as Array<{ url?: string; width?: number }>) {
        if (t.url && (!best || (t.width ?? 0) > best.w)) {
          best = { url: t.url, w: t.width ?? 0 };
        }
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

function browseIdOfEndpoint(endpoint: unknown): string | undefined {
  return (endpoint as { browseEndpoint?: { browseId?: string } } | undefined)?.browseEndpoint?.browseId;
}

function pageTypeOfEndpoint(endpoint: unknown): string {
  const e = endpoint as {
    browseEndpoint?: {
      browseEndpointContextSupportedConfigs?: {
        browseEndpointContextMusicConfig?: { pageType?: string };
      };
    };
  };
  return e?.browseEndpoint?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType ?? '';
}

function isRealLibraryPlaylistId(canonicalId: string, pageType: string): boolean {
  if (!canonicalId || canonicalId.length < 2) return false;
  if (/PODCAST|EPISODE|AUDIOBOOK/i.test(pageType)) return false;
  if (canonicalId === 'LM' || canonicalId === 'LL' || canonicalId === 'WL' || canonicalId === 'SE') return false;
  if (/^SE[A-Za-z0-9_-]*$/.test(canonicalId)) return false;
  return true;
}

export function extractContinuationToken(data: unknown): string | null {
  let token: string | null = null;
  (function walk(node: unknown) {
    if (token || !node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const el of node) {
        if (token) return;
        walk(el);
      }
      return;
    }
    const o = node as Json;
    const next = (o.nextContinuationData as { continuation?: string } | undefined)?.continuation;
    if (typeof next === 'string' && next.trim()) {
      token = next.trim();
      return;
    }
    const cmdToken = (
      o.continuationEndpoint as { continuationCommand?: { token?: string } } | undefined
    )?.continuationCommand?.token;
    if (typeof cmdToken === 'string' && cmdToken.trim()) {
      token = cmdToken.trim();
      return;
    }
    for (const v of Object.values(o)) {
      if (token) return;
      walk(v);
    }
  })(data);
  return token;
}

export function extractInnerTubeLibraryPlaylists(data: unknown): {
  playlists: DiscoveredYouTubePlaylist[];
  continuation: string | null;
} {
  const playlists: DiscoveredYouTubePlaylist[] = [];
  const seen = new Set<string>();

  const pushPlaylist = (rawBrowseId: string | undefined, title: string, pageType: string, artworkUrl?: string) => {
    if (!rawBrowseId || !title) return;
    const trimmedTitle = title.trim();
    if (!trimmedTitle) return;
    if (/^(New playlist|Episodes for Later|Your Likes|Liked Music)$/i.test(trimmedTitle)) return;

    const canonicalId = rawBrowseId.startsWith('VL') ? rawBrowseId.slice(2) : rawBrowseId;
    if (!rawBrowseId.startsWith('VL') && !pageType.includes('PLAYLIST')) return;
    if (!isRealLibraryPlaylistId(canonicalId, pageType)) return;
    if (seen.has(canonicalId)) return;
    seen.add(canonicalId);

    playlists.push({
      id: canonicalId,
      title: trimmedTitle,
      description: 'Synced from your YouTube Music library',
      artworkUrl,
      sourceKind: 'library',
    });
  };

  (function walk(node: unknown) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const el of node) walk(el);
      return;
    }
    const o = node as Json;

    if (o.musicTwoRowItemRenderer && typeof o.musicTwoRowItemRenderer === 'object') {
      const r = o.musicTwoRowItemRenderer as Json;
      const nav = r.navigationEndpoint;
      const browseId = browseIdOfEndpoint(nav);
      const pageType = pageTypeOfEndpoint(nav);
      const title = textOfRuns(r.title as Runs);
      const artworkUrl = bestThumbUrl(r.thumbnailRenderer ?? r.thumbnail);
      pushPlaylist(browseId, title, pageType, artworkUrl);
      return;
    }

    if (o.musicResponsiveListItemRenderer && typeof o.musicResponsiveListItemRenderer === 'object') {
      const r = o.musicResponsiveListItemRenderer as Json;
      const cols = (r.flexColumns as Array<{ musicResponsiveListItemFlexColumnRenderer?: { text?: Runs } }>) ?? [];
      const title = textOfRuns(cols[0]?.musicResponsiveListItemFlexColumnRenderer?.text);
      const nav = r.navigationEndpoint;
      const browseId = browseIdOfEndpoint(nav);
      const pageType = pageTypeOfEndpoint(nav);
      const artworkUrl = bestThumbUrl(r.thumbnail);
      pushPlaylist(browseId, title, pageType, artworkUrl);
      return;
    }

    for (const v of Object.values(o)) walk(v);
  })(data);

  return {
    playlists,
    continuation: extractContinuationToken(data),
  };
}

export function mergeDiscoveredPlaylists(
  liked: DiscoveredYouTubePlaylist | null,
  owned: DiscoveredYouTubePlaylist[],
  library: DiscoveredYouTubePlaylist[],
): DiscoveredYouTubePlaylist[] {
  const byId = new Map<string, DiscoveredYouTubePlaylist>();
  const add = (pl: DiscoveredYouTubePlaylist) => {
    if (!pl.id) return;
    const prev = byId.get(pl.id);
    if (!prev) {
      byId.set(pl.id, { ...pl });
      return;
    }
    byId.set(pl.id, {
      ...prev,
      title: prev.title || pl.title,
      description: prev.description || pl.description,
      artworkUrl: prev.artworkUrl || pl.artworkUrl,
    });
  };

  if (liked) add(liked);
  for (const pl of owned) add(pl);
  for (const pl of library) add(pl);
  return Array.from(byId.values());
}

const OBVIOUS_NON_MUSIC_CATEGORIES = new Set(['2', '17', '20', '25', '26', '27', '28']);

export function shouldKeepPlaylistVideo(opts: {
  strict: boolean;
  categoryId?: string;
  channelTitle?: string;
  durationSec: number;
}): boolean {
  const isTopic = /\s-\sTopic$/i.test(opts.channelTitle ?? '');
  const isMusicCategory = opts.categoryId === '10';
  const dur = opts.durationSec;

  if (opts.strict) {
    return (isTopic || isMusicCategory) && dur >= 30;
  }

  if (dur > 0 && dur < 20) return false;
  if (isTopic || isMusicCategory) return true;
  if (opts.categoryId && OBVIOUS_NON_MUSIC_CATEGORIES.has(opts.categoryId) && dur > 900) {
    return false;
  }
  return dur === 0 || dur <= 1200;
}

export async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const cap = Math.max(1, Math.min(concurrency, items.length));
  const results = new Array<R>(items.length);
  let cursor = 0;

  await Promise.all(
    Array.from({ length: cap }, async () => {
      while (true) {
        const idx = cursor++;
        if (idx >= items.length) return;
        results[idx] = await worker(items[idx], idx);
      }
    }),
  );
  return results;
}
