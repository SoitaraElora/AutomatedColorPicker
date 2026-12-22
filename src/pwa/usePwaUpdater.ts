import { useCallback, useEffect, useRef, useState } from 'react';
import { registerSW } from 'virtual:pwa-register';

export type VersionCheckResult = 'update-available' | 'up-to-date' | 'offline';

export interface PwaUpdaterState {
  readonly currentVersion: string;
  readonly latestVersion: string | null;
  readonly updateAvailable: boolean;
  readonly isChecking: boolean;
  readonly checkForUpdate: (manual?: boolean) => Promise<VersionCheckResult>;
  readonly applyUpdate: () => void;
}

const AUTO_RELOAD_GUARD_KEY = 'chromamap:auto-reloaded-version';
const MIN_AUTO_CHECK_GAP_MS = 12_000;
const PERIODIC_CHECK_MS = 120_000;

interface VersionManifest {
  readonly version?: string;
  readonly builtAt?: string;
}

/**
 * Keeps Cloudflare Pages + iPad PWA builds fresh with zero stale-cache friction:
 * - Registers the NetworkFirst Service Worker immediately.
 * - Checks `/version.json` (no-store) on SW takeover, tab focus, iPad resume, and periodic intervals.
 * - Auto-reloads seamlessly if the workspace is empty; surfaces a non-destructive 1-tap update button
 *   when the artist already has a PSD or color card open.
 */
export function usePwaUpdater(hasWorkspaceData: boolean): PwaUpdaterState {
  const currentVersion = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev';
  const [latestVersion, setLatestVersion] = useState<string | null>(null);
  const [isChecking, setIsChecking] = useState(false);

  const hasWorkspaceDataRef = useRef(hasWorkspaceData);
  const registrationRef = useRef<ServiceWorkerRegistration | null>(null);
  const lastCheckAtRef = useRef(0);

  useEffect(() => {
    hasWorkspaceDataRef.current = hasWorkspaceData;
  }, [hasWorkspaceData]);

  const applyUpdate = useCallback(() => {
    const reloadNow = () => window.location.reload();
    if (typeof window !== 'undefined' && 'caches' in window) {
      void window.caches
        .delete('html-shell')
        .catch(() => undefined)
        .finally(reloadNow);
    } else {
      reloadNow();
    }
  }, []);

  const checkForUpdate = useCallback(
    async (manual = false): Promise<VersionCheckResult> => {
      const now = Date.now();
      if (!manual && now - lastCheckAtRef.current < MIN_AUTO_CHECK_GAP_MS) {
        return latestVersion && latestVersion !== currentVersion
          ? 'update-available'
          : 'up-to-date';
      }
      lastCheckAtRef.current = now;
      if (manual) setIsChecking(true);

      try {
        // Trigger SW script byte-check in parallel so new precache assets download right away
        if (registrationRef.current) {
          void registrationRef.current.update().catch(() => undefined);
        }

        const baseUrl = import.meta.env.BASE_URL || '/';
        const normalizedBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
        const res = await fetch(`${normalizedBase}version.json?t=${now}`, {
          cache: 'no-store',
          headers: { 'Cache-Control': 'no-cache' },
        });
        if (!res.ok) return 'offline';

        const data = (await res.json()) as VersionManifest;
        const remote = typeof data.version === 'string' ? data.version.trim() : '';
        if (!remote || remote === currentVersion) {
          setLatestVersion(null);
          return 'up-to-date';
        }

        setLatestVersion(remote);

        // Seamless reload only when canvas is completely empty and we haven't already reloaded for this SHA
        if (!manual && !hasWorkspaceDataRef.current && currentVersion !== 'dev') {
          try {
            const alreadyReloaded = window.sessionStorage.getItem(AUTO_RELOAD_GUARD_KEY);
            if (alreadyReloaded !== remote) {
              window.sessionStorage.setItem(AUTO_RELOAD_GUARD_KEY, remote);
              applyUpdate();
              return 'update-available';
            }
          } catch {
            // sessionStorage may be blocked in strict private browsing; fall back to banner button
          }
        }

        return 'update-available';
      } catch {
        return 'offline';
      } finally {
        if (manual) setIsChecking(false);
      }
    },
    [currentVersion, latestVersion, applyUpdate],
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;

    registerSW({
      immediate: true,
      onRegisteredSW(_swUrl, reg) {
        if (reg) {
          registrationRef.current = reg;
        }
      },
      onRegisterError() {
        // Non-fatal in unsupported contexts (e.g. non-HTTPS local IP)
      },
    });

    const onControllerChange = () => {
      void checkForUpdate(false);
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void checkForUpdate(false);
      }
    };

    const onWindowFocus = () => {
      void checkForUpdate(false);
    };

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);
    }
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('focus', onWindowFocus);

    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void checkForUpdate(false);
      }
    }, PERIODIC_CHECK_MS);

    return () => {
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
      }
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('focus', onWindowFocus);
      window.clearInterval(timer);
    };
  }, [checkForUpdate]);

  return {
    currentVersion,
    latestVersion,
    updateAvailable: Boolean(latestVersion && latestVersion !== currentVersion),
    isChecking,
    checkForUpdate,
    applyUpdate,
  };
}
