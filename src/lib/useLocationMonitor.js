import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LOCATION_FRESH_MS, getLocationFix, resolveLocationState } from './geo.js';

export const LOCATION_MONITOR_POLL_MS = 2500;

/**
 * Monitor lokasi terus-menerus gaya G-Trip:
 * - cek fix GPS baru setiap ~2,5 detik selama aplikasi aktif,
 * - refresh langsung saat aplikasi kembali ke depan (visibility/focus),
 * - state lokasi dibersihkan bila GPS hilang (tidak memakai koordinat palsu),
 * - hasil resolveLocationState dipakai untuk gating absensi & peta beranda.
 */
export function useLocationMonitor({
  locations = [],
  geofenceEnabled = true,
  pollMs = LOCATION_MONITOR_POLL_MS,
  enabled = true,
} = {}) {
  const [state, setState] = useState({ phase: 'checking', coords: null, error: '' });
  const [now, setNow] = useState(() => Date.now());
  const inflightRef = useRef(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refresh = useCallback(() => {
    if (inflightRef.current) return inflightRef.current;
    const request = getLocationFix({ timeoutMs: 5000, maximumAgeMs: 0 })
      .then((res) => {
        if (!mountedRef.current) return res;
        if (res.ok) {
          setState({ phase: 'ok', coords: res.coords, error: '' });
        } else {
          setState((prev) => {
            const keep =
              prev.coords &&
              Date.now() - Number(prev.coords.timestamp || 0) <= LOCATION_FRESH_MS &&
              res.status !== 'permission' &&
              res.status !== 'disabled' &&
              res.status !== 'mock';
            if (keep) {
              return { ...prev, error: res.reason || prev.error || '' };
            }
            return {
              phase: 'error',
              coords: null,
              error: res.reason || 'Lokasi belum terdeteksi. Aktifkan GPS dan izin lokasi.',
            };
          });
        }
        return res;
      })
      .finally(() => {
        if (inflightRef.current === request) inflightRef.current = null;
      });
    inflightRef.current = request;
    return request;
  }, []);

  useEffect(() => {
    if (!enabled) return undefined;
    let alive = true;
    let timer = null;
    const schedule = () => {
      if (!alive) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(run, pollMs);
    };
    const run = async () => {
      if (!alive) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        schedule();
        return;
      }
      await refresh().catch(() => null);
      schedule();
    };
    void run();

    const onVisible = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (timer) clearTimeout(timer);
      void refresh().catch(() => null).finally(schedule);
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [enabled, pollMs, refresh]);

  useEffect(() => {
    if (!enabled) return undefined;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [enabled]);

  const resolved = useMemo(
    () => resolveLocationState({ coords: state.coords, locations, geofenceEnabled, now }),
    [state.coords, locations, geofenceEnabled, now],
  );

  return { ...state, resolved, refresh };
}
