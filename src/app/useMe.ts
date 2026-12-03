import { useCallback, useEffect, useState } from 'react';
import { explain, ensureSession, getNickname, setNickname, type Me } from '../backend/api';

export interface MeState {
  me: Me | null;
  nickname: string;
  error: string | null;
  rename: (name: string) => Promise<void>;
}

/** Le joueur connecté (compte anonyme ouvert automatiquement) et son pseudonyme. */
export function useMe(): MeState {
  const [me, setMe] = useState<Me | null>(null);
  const [nickname, setNick] = useState('');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    ensureSession()
      .then(async (m) => {
        const n = await getNickname(m.userId);
        if (alive) { setMe(m); setNick(n); }
      })
      .catch((e) => alive && setError(explain(e)));
    return () => {
      alive = false;
    };
  }, []);
  const rename = useCallback(async (name: string) => {
    if (!me) return;
    await setNickname(me.userId, name);
    setNick(name.trim());
  }, [me]);
  return { me, nickname, error, rename };
}
