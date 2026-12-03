import { useCallback, useEffect, useRef, useState } from 'react';
import { pollGame } from './api';
import { serverOffset } from './steps';
import type { ImproUnchanged, ImproView } from './types';

export interface PollContext {
  mode: ImproView['mode'] | null;
  status: ImproView['status'] | null;
  hidden: boolean;
  /** Échecs consécutifs (hors connexion, serveur indisponible). */
  failures: number;
}

/** Délai avant la prochaine lecture (ms): serré en live, large en asynchrone, ralenti quand l'onglet est caché ou la partie finie. */
export function pollDelay(c: PollContext): number {
  if (c.failures > 0) return Math.min(30_000, 2_000 * 2 ** (c.failures - 1));
  const done = c.status === 'finished' || c.status === 'abandoned' || c.status === 'expired';
  if (done) return 20_000;
  if (c.mode === 'async') return c.hidden ? 60_000 : 8_000;
  return c.hidden ? 6_000 : 1_500;
}

export interface ImproFeed {
  view: ImproView | null;
  error: string | null;
  /** Décalage horloge serveur − horloge locale (ms). */
  offset: number;
  /** Lit tout de suite (après une action ou un retour au premier plan). */
  refresh: () => Promise<void>;
  /** Adopte la vue renvoyée par une action: elle est plus récente que la dernière lecture. */
  apply: (v: ImproView) => void;
}

const isUnchanged = (r: ImproView | ImproUnchanged): r is ImproUnchanged => 'unchanged' in r && r.unchanged === true;

/**
 * Suit une partie: une lecture par révision (la vue complète n'est téléchargée que si la partie a changé), reprise automatique
 * après coupure, lecture immédiate au retour au premier plan. L'état affiché est toujours celui du serveur.
 */
export function useImproGame(id: string | null, display = false): ImproFeed {
  const [view, setView] = useState<ImproView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const rev = useRef<number | null>(null);
  const failures = useRef(0);
  const alive = useRef(true);
  const inflight = useRef<Promise<void> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef<ImproView | null>(null);

  const adopt = useCallback((v: ImproView) => {
    rev.current = v.rev;
    latest.current = v;
    setView(v);
    setOffset(serverOffset(v));
  }, []);

  const read = useCallback(async () => {
    if (!id) return;
    if (inflight.current) return inflight.current;
    const run = (async () => {
      try {
        const sent = Date.now();
        const r = await pollGame(id, rev.current, display);
        if (!alive.current) return;
        if (isUnchanged(r)) {
          setOffset(Date.parse(r.server_now) - sent);
        } else {
          adopt(r);
        }
        failures.current = 0;
        setError(null);
      } catch (e) {
        if (!alive.current) return;
        failures.current += 1;
        setError(e instanceof Error ? e.message : 'Serveur inaccessible.');
      } finally {
        inflight.current = null;
      }
    })();
    inflight.current = run;
    return run;
  }, [id, display, adopt]);

  useEffect(() => {
    alive.current = true;
    rev.current = null;
    latest.current = null;
    setView(null);
    setError(null);
    const schedule = () => {
      if (!alive.current) return;
      if (timer.current) clearTimeout(timer.current);
      const hidden = document.visibilityState === 'hidden';
      timer.current = setTimeout(() => void tick(), pollDelay({ mode: latest.current?.mode ?? null, status: latest.current?.status ?? null, hidden, failures: failures.current }));
    };
    const tick = async () => {
      await read();
      schedule();
    };
    void tick();
    const wake = () => {
      if (document.visibilityState === 'hidden' || !alive.current) return;
      if (timer.current) clearTimeout(timer.current);
      void tick();
    };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    return () => {
      alive.current = false;
      if (timer.current) clearTimeout(timer.current);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('online', wake);
    };
  }, [id, display, read]);

  const refresh = useCallback(async () => {
    rev.current = null;
    await read();
  }, [read]);
  return { view, error, offset, refresh, apply: adopt };
}

/** Horloge locale à rafraîchissement régulier (chronomètres). */
export function useClock(periodMs = 250): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), periodMs);
    return () => clearInterval(t);
  }, [periodMs]);
  return now;
}
