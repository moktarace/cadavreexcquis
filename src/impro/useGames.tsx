import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ASYNC_ENABLED } from '../app/features';
import { myGames } from './api';
import { errorText } from './forms';
import { bucketOf } from './steps';
import type { ImproSummary } from './types';

export interface GamesState {
  games: ImproSummary[] | null;
  error: string | null;
  /** Il y a quelque chose à faire (dessiner, voter, animer): pastille du menu. */
  hasTodo: boolean;
  /** Relit la liste tout de suite (« Réessayer »). */
  refresh: () => void;
}

const Ctx = createContext<GamesState>({ games: null, error: null, hasTodo: false, refresh: () => undefined });

/**
 * La liste de mes parties, partagée par les écrans de premier niveau: lue à l'ouverture, puis toutes les 30 s et au
 * retour au premier plan, pour suivre la vie des parties pendant que l'application reste ouverte.
 */
export function GamesProvider({ children }: { children: ReactNode }) {
  const [games, setGames] = useState<ImproSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    const load = () => myGames().then((g) => alive && (setGames(ASYNC_ENABLED ? g : g.filter((x) => x.mode !== 'async')), setError(null)), (e) => alive && setError(errorText(e)));
    void load();
    const again = () => document.visibilityState === 'visible' && void load();
    const t = setInterval(again, 30_000);
    document.addEventListener('visibilitychange', again);
    return () => {
      alive = false;
      clearInterval(t);
      document.removeEventListener('visibilitychange', again);
    };
  }, [tick]);
  const value = useMemo<GamesState>(() => ({ games, error, hasTodo: !!games?.some((g) => bucketOf(g) === 'mine'), refresh: () => setTick((t) => t + 1) }), [games, error]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useGames = () => useContext(Ctx);
