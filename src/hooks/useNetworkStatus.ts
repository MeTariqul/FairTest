import {useCallback, useEffect, useRef, useState} from 'react';

export interface NetworkStatusState {
  browserOnline: boolean;
  serverReachable: boolean;
  isOnline: boolean;
  checking: boolean;
  latencyMs: number | null;
  lastCheckedAt: string | null;
  recheck: () => Promise<boolean>;
  reportNetworkError: () => void;
}

export function useNetworkStatus(enabled: boolean = true, pollIntervalMs: number = 15000): NetworkStatusState {
  const initialOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
  const [browserOnline, setBrowserOnline] = useState<boolean>(initialOnline);
  const [serverReachable, setServerReachable] = useState<boolean>(initialOnline);
  const [checking, setChecking] = useState<boolean>(false);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [lastCheckedAt, setLastCheckedAt] = useState<string | null>(null);
  const mountedRef = useRef<boolean>(true);
  const inFlightRef = useRef<boolean>(false);
  const serverReachableRef = useRef<boolean>(initialOnline);
  serverReachableRef.current = serverReachable;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const checkHealth = useCallback(async (): Promise<boolean> => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      if (mountedRef.current) {
        setBrowserOnline(false);
        setServerReachable(false);
        setLatencyMs(null);
      }
      return false;
    }

    if (inFlightRef.current) {
      return serverReachableRef.current;
    }
    inFlightRef.current = true;
    if (mountedRef.current) {
      setChecking(true);
    }

    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 4000);
    const start = performance.now();

    try {
      const res = await fetch('/api/health', {
        method: 'GET',
        cache: 'no-store',
        signal: controller.signal,
      });
      const elapsed = Math.max(1, Math.round(performance.now() - start));
      const ok = res.ok;
      if (mountedRef.current) {
        setBrowserOnline(typeof navigator !== 'undefined' ? navigator.onLine : true);
        setServerReachable(ok);
        setLatencyMs(ok ? elapsed : null);
        setLastCheckedAt(new Date().toISOString());
      }
      return ok;
    } catch {
      if (mountedRef.current) {
        setBrowserOnline(typeof navigator !== 'undefined' ? navigator.onLine : false);
        setServerReachable(false);
        setLatencyMs(null);
        setLastCheckedAt(new Date().toISOString());
      }
      return false;
    } finally {
      window.clearTimeout(timeoutId);
      inFlightRef.current = false;
      if (mountedRef.current) {
        setChecking(false);
      }
    }
  }, []);

  const reportNetworkError = useCallback(() => {
    if (!mountedRef.current) return;
    const navOnline = typeof navigator !== 'undefined' ? navigator.onLine : false;
    setBrowserOnline(navOnline);
    setServerReachable(false);
    setLatencyMs(null);
  }, []);

  useEffect(() => {
    if (!enabled) return;

    const onOnline = () => {
      setBrowserOnline(true);
      void checkHealth();
    };
    const onOffline = () => {
      setBrowserOnline(false);
      setServerReachable(false);
      setLatencyMs(null);
      setLastCheckedAt(new Date().toISOString());
    };

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    void checkHealth();
    const timer = window.setInterval(() => {
      void checkHealth();
    }, pollIntervalMs);

    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.clearInterval(timer);
    };
  }, [enabled, pollIntervalMs, checkHealth]);

  const isOnline = browserOnline && serverReachable;

  return {
    browserOnline,
    serverReachable,
    isOnline,
    checking,
    latencyMs,
    lastCheckedAt,
    recheck: checkHealth,
    reportNetworkError,
  };
}
