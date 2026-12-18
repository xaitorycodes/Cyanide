import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { Request, Response } from 'express';
import type {
  AudioQualityTier,
  LosslessProviderId,
  LosslessProviderStatus,
  ResolvedAudioQuality,
} from '../../src/types/music';
import { LosslessCredentialVault, type ProviderSecretBundle } from './credentialVault';
import {
  loginQobuzWithCredentials,
  resolveFromCustomHttp,
  resolveFromQobuz,
  resolveFromSubsonic,
  testCustomHttpProvider,
  testQobuzProvider,
  testSubsonicProvider,
} from './providers';
import type { MatchQuery } from './trackMatcher';

interface StoredProviderMeta {
  id: LosslessProviderId;
  name: string;
  enabled: boolean;
  priority: number;
  qualityTier: AudioQualityTier;
  baseUrl?: string;
  username?: string;
  appId?: string;
  health: 'unknown' | 'healthy' | 'degraded' | 'error';
  lastError?: string | null;
  lastCheckedAt?: number | null;
}

interface ProxyEntry {
  url: string;
  headers?: Record<string, string>;
  mimeType: string;
  expiresAt: number;
}

const DEFAULT_PROVIDERS: StoredProviderMeta[] = [
  {
    id: 'qobuz',
    name: 'Qobuz (Authorized Account)',
    enabled: false,
    priority: 0,
    qualityTier: 'hi_res',
    baseUrl: 'https://www.qobuz.com',
    health: 'unknown',
    lastError: null,
    lastCheckedAt: null,
  },
  {
    id: 'subsonic',
    name: 'OpenSubsonic / Navidrome',
    enabled: false,
    priority: 1,
    qualityTier: 'max',
    baseUrl: '',
    health: 'unknown',
    lastError: null,
    lastCheckedAt: null,
  },
  {
    id: 'custom_http',
    name: 'Custom Lossless Server (Monochrome-Compatible)',
    enabled: false,
    priority: 2,
    qualityTier: 'hi_res',
    baseUrl: '',
    health: 'unknown',
    lastError: null,
    lastCheckedAt: null,
  },
];

const REQUIREMENTS_HINTS: Record<LosslessProviderId, string> = {
  qobuz: 'Requires your authorized Qobuz App ID, App Secret, and either User Auth Token or Qobuz Email + Password.',
  subsonic: 'Requires your Navidrome / OpenSubsonic / Gonic Server URL, username, and password.',
  custom_http: 'Requires your self-hosted Monochrome-compatible lossless endpoint URL (and optional API key).',
};

export class LosslessProviderRegistry {
  private readonly configPath: string;
  private readonly vault: LosslessCredentialVault;
  private providers: StoredProviderMeta[] = [];
  private proxyTokens = new Map<string, ProxyEntry>();

  constructor(private readonly dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.configPath = path.join(dataDir, 'lossless-providers.json');
    this.vault = new LosslessCredentialVault(dataDir);
    this.load();
  }

  private load(): void {
    const byId = new Map<LosslessProviderId, StoredProviderMeta>();
    for (const def of DEFAULT_PROVIDERS) {
      byId.set(def.id, { ...def });
    }
    if (fs.existsSync(this.configPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.configPath, 'utf8')) as StoredProviderMeta[];
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (item?.id && byId.has(item.id)) {
              byId.set(item.id, { ...byId.get(item.id)!, ...item });
            }
          }
        }
      } catch {
        // use defaults
      }
    }
    this.providers = Array.from(byId.values()).sort((a, b) => a.priority - b.priority);
  }

  private persist(): void {
    try {
      fs.writeFileSync(this.configPath, JSON.stringify(this.providers, null, 2), 'utf8');
    } catch {
      // ignore cleanly
    }
  }

  private isConfigured(meta: StoredProviderMeta, secrets: ProviderSecretBundle): { configured: boolean; authenticated: boolean } {
    if (meta.id === 'qobuz') {
      const configured = Boolean(secrets.appId && secrets.appSecret);
      const authenticated = Boolean(configured && secrets.userAuthToken);
      return { configured, authenticated };
    }
    if (meta.id === 'subsonic') {
      const configured = Boolean(meta.baseUrl?.trim() && secrets.username && secrets.password);
      return { configured, authenticated: configured };
    }
    const configured = Boolean(meta.baseUrl?.trim());
    return { configured, authenticated: configured };
  }

  public listProviders(): LosslessProviderStatus[] {
    return this.providers
      .slice()
      .sort((a, b) => a.priority - b.priority)
      .map((meta) => {
        const secrets = this.vault.getSecrets(meta.id);
        const state = this.isConfigured(meta, secrets);
        return {
          id: meta.id,
          name: meta.name,
          enabled: meta.enabled,
          priority: meta.priority,
          configured: state.configured,
          authenticated: state.authenticated,
          qualityTier: meta.qualityTier,
          baseUrl: meta.baseUrl || '',
          username: secrets.username || secrets.email || meta.username || '',
          appId: secrets.appId || meta.appId || '',
          hasSecret: Boolean(secrets.appSecret || secrets.password || secrets.apiKey),
          hasToken: Boolean(secrets.userAuthToken),
          health: meta.health,
          lastError: meta.lastError ?? null,
          lastCheckedAt: meta.lastCheckedAt ?? null,
          requirementsHint: REQUIREMENTS_HINTS[meta.id],
        };
      });
  }

  public async configureProvider(
    id: LosslessProviderId,
    payload: {
      enabled?: boolean;
      qualityTier?: AudioQualityTier;
      baseUrl?: string;
      name?: string;
      appId?: string;
      appSecret?: string;
      userAuthToken?: string;
      email?: string;
      username?: string;
      password?: string;
      apiKey?: string;
    },
  ): Promise<{ ok: boolean; provider?: LosslessProviderStatus; error?: string }> {
    const meta = this.providers.find((p) => p.id === id);
    if (!meta) return { ok: false, error: 'Unknown provider' };

    if (typeof payload.enabled === 'boolean') meta.enabled = payload.enabled;
    if (payload.qualityTier) meta.qualityTier = payload.qualityTier;
    if (typeof payload.baseUrl === 'string') meta.baseUrl = payload.baseUrl.trim();
    if (typeof payload.name === 'string' && payload.name.trim()) meta.name = payload.name.trim();
    if (typeof payload.appId === 'string') meta.appId = payload.appId.trim();
    if (typeof payload.username === 'string') meta.username = payload.username.trim();

    const secretPatch: ProviderSecretBundle = {};
    if (typeof payload.appId === 'string' && payload.appId.trim()) secretPatch.appId = payload.appId;
    if (typeof payload.appSecret === 'string' && payload.appSecret.trim()) secretPatch.appSecret = payload.appSecret;
    if (typeof payload.userAuthToken === 'string' && payload.userAuthToken.trim()) {
      secretPatch.userAuthToken = payload.userAuthToken;
    }
    if (typeof payload.username === 'string' && payload.username.trim()) secretPatch.username = payload.username;
    if (typeof payload.apiKey === 'string' && payload.apiKey.trim()) secretPatch.apiKey = payload.apiKey;
    if (typeof payload.email === 'string' && payload.email.trim()) secretPatch.email = payload.email;

    if (id === 'qobuz') {
      // Login immediately to exchange email/password for user_auth_token; never store raw password
      if (payload.email && payload.password && (payload.appId || this.vault.getSecrets('qobuz').appId)) {
        const appId = payload.appId?.trim() || this.vault.getSecrets('qobuz').appId!;
        const loginRes = await loginQobuzWithCredentials({
          baseUrl: meta.baseUrl,
          appId,
          email: payload.email,
          password: payload.password,
        });
        if (!loginRes.ok || !loginRes.userAuthToken) {
          meta.health = 'error';
          meta.lastError = loginRes.message;
          meta.lastCheckedAt = Date.now();
          this.persist();
          return { ok: false, error: loginRes.message };
        }
        secretPatch.userAuthToken = loginRes.userAuthToken;
        meta.health = 'healthy';
        meta.lastError = null;
        meta.lastCheckedAt = Date.now();
      }
    } else if (typeof payload.password === 'string' && payload.password.trim()) {
      // OpenSubsonic salted MD5 requires username + password stored encrypted in vault
      secretPatch.password = payload.password;
    }

    if (Object.keys(secretPatch).length > 0) {
      this.vault.setSecrets(id, secretPatch);
    }
    this.persist();
    return {
      ok: true,
      provider: this.listProviders().find((p) => p.id === id),
    };
  }

  public setProviderOrder(order: LosslessProviderId[]): LosslessProviderStatus[] {
    const pos = new Map(order.map((id, i) => [id, i]));
    this.providers.sort((a, b) => (pos.get(a.id) ?? 99) - (pos.get(b.id) ?? 99));
    this.providers.forEach((p, idx) => {
      p.priority = idx;
    });
    this.persist();
    return this.listProviders();
  }

  public clearCredentials(id: LosslessProviderId): LosslessProviderStatus | undefined {
    this.vault.deleteSecrets(id);
    const meta = this.providers.find((p) => p.id === id);
    if (meta) {
      meta.enabled = false;
      meta.health = 'unknown';
      meta.lastError = null;
      meta.appId = undefined;
      meta.username = undefined;
      this.persist();
    }
    return this.listProviders().find((p) => p.id === id);
  }

  public async testProvider(id: LosslessProviderId): Promise<{ ok: boolean; message: string; provider?: LosslessProviderStatus }> {
    const meta = this.providers.find((p) => p.id === id);
    if (!meta) return { ok: false, message: 'Unknown provider' };
    const secrets = this.vault.getSecrets(id);
    const res =
      id === 'qobuz'
        ? await testQobuzProvider(meta.baseUrl, secrets)
        : id === 'subsonic'
          ? await testSubsonicProvider(meta.baseUrl, secrets)
          : await testCustomHttpProvider(meta.baseUrl, secrets);

    meta.health = res.health;
    meta.lastError = res.ok ? null : res.message;
    meta.lastCheckedAt = Date.now();
    this.persist();
    return {
      ok: res.ok,
      message: res.message,
      provider: this.listProviders().find((p) => p.id === id),
    };
  }

  public registerProxyUrl(url: string, mimeType: string, headers?: Record<string, string>): string {
    const now = Date.now();
    for (const [k, v] of this.proxyTokens) {
      if (v.expiresAt <= now) this.proxyTokens.delete(k);
    }
    const token = crypto.randomBytes(16).toString('hex');
    this.proxyTokens.set(token, {
      url,
      headers,
      mimeType,
      expiresAt: now + 30 * 60 * 1000,
    });
    return token;
  }

  public getProxyEntry(token: string): ProxyEntry | undefined {
    const entry = this.proxyTokens.get(token);
    if (!entry || entry.expiresAt <= Date.now()) {
      this.proxyTokens.delete(token);
      return undefined;
    }
    return entry;
  }

  public async resolveTrack(query: MatchQuery, requestedTier: AudioQualityTier): Promise<ResolvedAudioQuality> {
    const ordered = this.providers
      .slice()
      .filter((p) => p.enabled)
      .sort((a, b) => a.priority - b.priority);

    if (ordered.length === 0) {
      return {
        matched: false,
        codec: '',
        sampleRateHz: 0,
        bitDepth: 0,
        channels: 2,
        bitrateKbps: 0,
        isLossless: false,
        provider: 'none',
        matchScore: 0,
        qualityTier: requestedTier,
        fallbackReason: 'No authorized lossless streaming provider enabled.',
      };
    }

    const errors: string[] = [];
    for (const meta of ordered) {
      const secrets = this.vault.getSecrets(meta.id);
      const { configured } = this.isConfigured(meta, secrets);
      if (!configured) {
        errors.push(`${meta.name}: credentials missing`);
        continue;
      }

      const effectiveTier = requestedTier || meta.qualityTier;
      try {
        const res =
          meta.id === 'qobuz'
            ? await resolveFromQobuz(query, effectiveTier, meta.baseUrl, secrets)
            : meta.id === 'subsonic'
              ? await resolveFromSubsonic(query, effectiveTier, meta.baseUrl, secrets)
              : await resolveFromCustomHttp(query, effectiveTier, meta.baseUrl, secrets);

        if (res.matched && res.url) {
          meta.health = 'healthy';
          meta.lastError = null;
          meta.lastCheckedAt = Date.now();
          this.persist();

          const mimeType = res.codec === 'FLAC' ? 'audio/flac' : res.codec === 'ALAC' ? 'audio/mp4' : 'audio/mpeg';
          const token = this.registerProxyUrl(res.url, mimeType, res.headers);
          return {
            matched: true,
            streamToken: token,
            proxyUrl: `/api/lossless/proxy/${token}`,
            codec: res.codec,
            sampleRateHz: res.sampleRateHz,
            bitDepth: res.bitDepth,
            channels: res.channels,
            bitrateKbps: res.bitrateKbps,
            isLossless: res.isLossless,
            provider: meta.name,
            matchScore: res.matchScore,
            qualityTier: res.qualityTier,
            downgradeNote: res.downgradeNote,
            coverArtUrl: res.coverArtUrl,
          };
        }

        if (res.reason) {
          errors.push(`${meta.name}: ${res.reason}`);
          meta.lastError = res.reason;
          meta.lastCheckedAt = Date.now();
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'resolve error';
        errors.push(`${meta.name}: ${msg}`);
        meta.health = 'degraded';
        meta.lastError = msg;
        meta.lastCheckedAt = Date.now();
      }
    }

    this.persist();
    return {
      matched: false,
      codec: '',
      sampleRateHz: 0,
      bitDepth: 0,
      channels: 2,
      bitrateKbps: 0,
      isLossless: false,
      provider: ordered[0]?.name || 'lossless',
      matchScore: 0,
      qualityTier: requestedTier,
      fallbackReason: errors.join(' | ') || 'Track unavailable on configured lossless providers.',
    };
  }

  public async proxyStream(req: Request, res: Response, token: string): Promise<void> {
    const entry = this.getProxyEntry(token);
    if (!entry) {
      res.status(404).json({ error: 'Lossless stream token expired or not found.' });
      return;
    }

    const fwdHeaders: Record<string, string> = { ...(entry.headers || {}) };
    if (typeof req.headers.range === 'string') {
      fwdHeaders.Range = req.headers.range;
    }

    try {
      const upstream = await fetch(entry.url, { headers: fwdHeaders });
      res.status(upstream.status);
      const copyHeaders = ['content-type', 'content-length', 'content-range', 'accept-ranges'];
      for (const h of copyHeaders) {
        const val = upstream.headers.get(h);
        if (val) res.setHeader(h, val);
      }
      if (!upstream.headers.get('content-type')) {
        res.setHeader('Content-Type', entry.mimeType);
      }
      res.setHeader('Cache-Control', 'no-store');
      if (!upstream.body) {
        res.end();
        return;
      }
      Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]).pipe(res);
    } catch (err) {
      if (!res.headersSent) {
        res.status(502).json({ error: `Lossless proxy stream failed: ${err instanceof Error ? err.message : 'network error'}` });
      }
    }
  }
}
