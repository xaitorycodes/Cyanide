import { isNativeApp } from './native';

export interface StoredAuthSession {
  token: string;
  refreshToken?: string | null;
}

export type AuthStorageBackend = 'safeStorage' | 'androidKeystore' | 'httpOnlyCookie' | 'memory';

interface AndroidAuthVaultBridge {
  getSecureAuth?: () => string;
  setSecureAuth?: (json: string) => boolean;
  clearSecureAuth?: () => boolean;
}

let memorySession: StoredAuthSession | null = null;

function getAndroidVault(): AndroidAuthVaultBridge | undefined {
  if (!isNativeApp() || typeof window === 'undefined') return undefined;
  return (window as unknown as { CyanideAndroid?: AndroidAuthVaultBridge }).CyanideAndroid;
}

function isHostedWeb(): boolean {
  if (typeof window === 'undefined') return false;
  return window.location.protocol === 'https:' && window.location.hostname === 'f00lish.xyz';
}

function parseSessionJson(raw: string | null | undefined): StoredAuthSession | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredAuthSession> | null;
    if (parsed && typeof parsed.token === 'string' && parsed.token.length >= 20) {
      return {
        token: parsed.token,
        refreshToken: typeof parsed.refreshToken === 'string' ? parsed.refreshToken : null,
      };
    }
  } catch {
    // ignore corrupt payload
  }
  return null;
}

export async function detectAuthBackend(): Promise<AuthStorageBackend> {
  if (typeof window !== 'undefined' && window.yumaDesktop?.getSecureAuth) {
    try {
      const backend = await window.yumaDesktop.getSecureAuthBackend?.();
      return backend === 'safeStorage' ? 'safeStorage' : 'memory';
    } catch {
      return 'memory';
    }
  }
  if (getAndroidVault()?.getSecureAuth) {
    return 'androidKeystore';
  }
  if (isHostedWeb()) {
    return 'httpOnlyCookie';
  }
  return 'memory';
}

export async function saveSecureAuth(
  session: StoredAuthSession,
  socialApiBase: string,
): Promise<AuthStorageBackend> {
  const payload: StoredAuthSession = {
    token: session.token,
    refreshToken: session.refreshToken ?? null,
  };
  const serialized = JSON.stringify(payload);

  if (typeof window !== 'undefined' && window.yumaDesktop?.setSecureAuth) {
    try {
      const res = await window.yumaDesktop.setSecureAuth(serialized);
      if (res?.ok && res.backend === 'safeStorage') {
        memorySession = null;
        return 'safeStorage';
      }
    } catch {
      // fall through to in-memory
    }
    memorySession = payload;
    return 'memory';
  }

  const androidVault = getAndroidVault();
  if (androidVault?.setSecureAuth) {
    try {
      if (androidVault.setSecureAuth(serialized)) {
        memorySession = null;
        return 'androidKeystore';
      }
    } catch {
      // fall through to in-memory
    }
    memorySession = payload;
    return 'memory';
  }

  if (isHostedWeb()) {
    try {
      await fetch(`${socialApiBase}/auth/cookie`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: serialized,
      });
    } catch {
      // ignore network error; cookie flow remains best effort
    }
    memorySession = null;
    return 'httpOnlyCookie';
  }

  memorySession = payload;
  return 'memory';
}

export async function loadSecureAuth(
  socialApiBase: string,
): Promise<{ session: StoredAuthSession | null; backend: AuthStorageBackend }> {
  // Scrub any legacy plaintext OAuth keys immediately on every startup
  let legacyToken: string | null = null;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem('cyanide-social-auth');
      const rawLegacy = window.localStorage.getItem('cyanide_social_token_v1');
      if (rawLegacy && rawLegacy.trim().length >= 20) {
        legacyToken = rawLegacy.trim();
      }
      window.localStorage.removeItem('cyanide_social_token_v1');
    } catch {
      // ignore storage errors
    }
  }

  const backend = await detectAuthBackend();
  let session: StoredAuthSession | null = null;

  if (typeof window !== 'undefined' && window.yumaDesktop?.getSecureAuth) {
    if (backend === 'safeStorage') {
      try {
        session = parseSessionJson(await window.yumaDesktop.getSecureAuth());
      } catch {
        session = null;
      }
    } else {
      session = memorySession;
    }
  } else if (backend === 'androidKeystore') {
    try {
      session = parseSessionJson(getAndroidVault()?.getSecureAuth?.());
    } catch {
      session = null;
    }
  } else if (backend === 'httpOnlyCookie') {
    session = null;
  } else {
    session = memorySession;
  }

  if (!session && legacyToken) {
    const migrated: StoredAuthSession = { token: legacyToken, refreshToken: null };
    const savedBackend = await saveSecureAuth(migrated, socialApiBase);
    return {
      session: savedBackend === 'httpOnlyCookie' ? null : migrated,
      backend: savedBackend,
    };
  }

  return { session, backend };
}

export async function clearSecureAuth(): Promise<void> {
  memorySession = null;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem('cyanide-social-auth');
      window.localStorage.removeItem('cyanide_social_token_v1');
    } catch {
      // ignore
    }
    if (window.yumaDesktop?.clearSecureAuth) {
      try {
        await window.yumaDesktop.clearSecureAuth();
      } catch {
        // ignore
      }
    }
    const androidVault = getAndroidVault();
    if (androidVault?.clearSecureAuth) {
      try {
        androidVault.clearSecureAuth();
      } catch {
        // ignore
      }
    }
  }
}

export function describeAuthBackend(backend: AuthStorageBackend): string {
  if (backend === 'safeStorage') {
    if (typeof window !== 'undefined' && window.yumaDesktop?.platform === 'mac') {
      return 'macOS Keychain (OS-encrypted)';
    }
    return 'Windows DPAPI (OS-encrypted)';
  }
  if (backend === 'androidKeystore') {
    return 'Android Keystore AES-256-GCM';
  }
  if (backend === 'httpOnlyCookie') {
    return 'HttpOnly Secure Cookie';
  }
  return 'In-memory session (re-sign-in on reload)';
}
