import { useMemo, useSyncExternalStore } from 'react';

/**
 * Repère local des verdicts déjà découverts: pour chaque partie asynchrone, le nombre de cases survivantes que ce joueur a vues.
 * Rien d'autre n'est conservé (jamais un dessin, jamais un nom); l'état n'est pas partagé entre appareils.
 */
const KEY = 'cl.improSeen.v1';
const LIMIT = 60;
const listeners = new Set<() => void>();
let memory: Record<string, number> = {};

function read(): Record<string, number> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as unknown;
    if (!raw || typeof raw !== 'object') return {};
    return Object.fromEntries(Object.entries(raw).filter(([k, v]) => typeof k === 'string' && Number.isInteger(v) && (v as number) >= 0)) as Record<string, number>;
  } catch {
    return memory;
  }
}

export const seenCount = (gameId: string): number => read()[gameId] ?? memory[gameId] ?? 0;

/** Retient que les `count` premiers verdicts de la partie ont été découverts (jamais en arrière). */
export function markSeen(gameId: string, count: number): void {
  const all = read();
  if ((all[gameId] ?? 0) >= count) return;
  delete all[gameId];
  all[gameId] = count;
  const keys = Object.keys(all);
  for (const k of keys.slice(0, Math.max(0, keys.length - LIMIT))) delete all[k];
  memory = all;
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    // Stockage indisponible (navigation privée): le repère ne vit alors que le temps de la page.
  }
  for (const l of listeners) l();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  window.addEventListener('storage', l);
  return () => {
    listeners.delete(l);
    window.removeEventListener('storage', l);
  };
};

/** Nombre de verdicts déjà découverts pour une partie; se met à jour quand un autre écran ou onglet les marque. */
export function useSeenCount(gameId: string | null): number {
  return useSyncExternalStore(subscribe, () => (gameId ? seenCount(gameId) : 0), () => 0);
}

/** Tous les repères (pour les cartes de « Mes parties »). */
export function useSeenAll(): Record<string, number> {
  const raw = useSyncExternalStore(subscribe, () => { try { return localStorage.getItem(KEY) ?? ''; } catch { return ''; } }, () => '');
  return useMemo(() => {
    try {
      return raw ? (JSON.parse(raw) as Record<string, number>) : memory;
    } catch {
      return memory;
    }
  }, [raw]);
}
