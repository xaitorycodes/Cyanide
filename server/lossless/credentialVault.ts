import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface ProviderSecretBundle {
  appId?: string;
  appSecret?: string;
  userAuthToken?: string;
  email?: string;
  username?: string;
  password?: string;
  apiKey?: string;
}

type VaultMap = Record<string, ProviderSecretBundle>;

/**
 * Local AES-256-GCM credential vault for user-supplied streaming provider credentials.
 * Uses a per-install 32-byte key stored with restricted permissions (`0600`) and
 * never writes plaintext secrets into logs or config files.
 */
export class LosslessCredentialVault {
  private readonly keyPath: string;
  private readonly vaultPath: string;
  private cachedKey: Buffer | null = null;

  constructor(private readonly dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.keyPath = path.join(dataDir, '.lossless-vault-key');
    this.vaultPath = path.join(dataDir, 'lossless-vault.enc');
  }

  private ensureKey(): Buffer {
    if (this.cachedKey) return this.cachedKey;
    if (fs.existsSync(this.keyPath)) {
      const hex = fs.readFileSync(this.keyPath, 'utf8').trim();
      const buf = Buffer.from(hex, 'hex');
      if (buf.length === 32) {
        this.cachedKey = buf;
        return buf;
      }
    }
    const key = crypto.randomBytes(32);
    fs.writeFileSync(this.keyPath, key.toString('hex'), { mode: 0o600 });
    try {
      fs.chmodSync(this.keyPath, 0o600);
    } catch {
      // Windows NTFS ignores POSIX mode bits cleanly
    }
    this.cachedKey = key;
    return key;
  }

  private readAll(): VaultMap {
    if (!fs.existsSync(this.vaultPath)) return {};
    try {
      const raw = fs.readFileSync(this.vaultPath);
      if (raw.length < 29) return {};
      const iv = raw.subarray(0, 12);
      const tag = raw.subarray(12, 28);
      const ciphertext = raw.subarray(28);
      const decipher = crypto.createDecipheriv('aes-256-gcm', this.ensureKey(), iv);
      decipher.setAuthTag(tag);
      const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
      const parsed = JSON.parse(plain) as VaultMap;
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  private writeAll(map: VaultMap): void {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.ensureKey(), iv);
    const plain = Buffer.from(JSON.stringify(map), 'utf8');
    const enc = Buffer.concat([cipher.update(plain), cipher.final()]);
    const tag = cipher.getAuthTag();
    const out = Buffer.concat([iv, tag, enc]);
    fs.writeFileSync(this.vaultPath, out, { mode: 0o600 });
  }

  public getSecrets(providerId: string): ProviderSecretBundle {
    const map = this.readAll();
    return { ...(map[providerId] || {}) };
  }

  public setSecrets(providerId: string, bundle: ProviderSecretBundle): void {
    const map = this.readAll();
    const next: ProviderSecretBundle = { ...(map[providerId] || {}) };
    for (const [k, v] of Object.entries(bundle)) {
      if (typeof v === 'string' && v.trim()) {
        (next as Record<string, string>)[k] = v.trim();
      } else if (v === '') {
        delete (next as Record<string, string>)[k];
      }
    }
    map[providerId] = next;
    this.writeAll(map);
  }

  public deleteSecrets(providerId: string): void {
    const map = this.readAll();
    if (!(providerId in map)) return;
    delete map[providerId];
    this.writeAll(map);
  }
}
