import { describe, expect, it, vi } from 'vitest';

vi.mock('../backend/client', () => ({ supabase: null }));

const { pollDelay } = await import('./useGame');
const { fmtSeconds, tokenFromInput } = await import('./Home');
const { bucketOf, groupGames, listSecondsLeft } = await import('./steps');

describe('rythme de lecture', () => {
  const base = { mode: 'live' as const, status: 'drawing' as const, hidden: false, failures: 0 };

  it('est serré en live, large en asynchrone', () => {
    expect(pollDelay(base)).toBe(1500);
    expect(pollDelay({ ...base, mode: 'async' })).toBe(8000);
  });

  it('ralentit quand l’onglet est caché ou la partie terminée', () => {
    expect(pollDelay({ ...base, hidden: true })).toBeGreaterThan(pollDelay(base));
    expect(pollDelay({ ...base, mode: 'async', hidden: true })).toBeGreaterThan(pollDelay({ ...base, mode: 'async' }));
    for (const status of ['finished', 'abandoned', 'expired'] as const) expect(pollDelay({ ...base, status })).toBeGreaterThanOrEqual(15000);
  });

  it('reprend après une coupure avec un délai croissant et plafonné', () => {
    const delays = [1, 2, 3, 4, 5, 6, 10].map((failures) => pollDelay({ ...base, failures }));
    expect(delays).toEqual([2000, 4000, 8000, 16000, 30000, 30000, 30000]);
  });

  it('démarre sans connaître la partie', () => {
    expect(pollDelay({ mode: null, status: null, hidden: false, failures: 0 })).toBe(1500);
  });
});

describe('saisie du lien d’invitation', () => {
  const token = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';

  it('extrait le jeton d’un lien complet, d’un lien relatif ou d’un jeton seul', () => {
    expect(tokenFromInput(`https://moktarace.github.io/cadavreexcquis/#/lab/cases-impro/join/${token}`)).toBe(token);
    expect(tokenFromInput(`#/lab/cases-impro/join/${token}  `)).toBe(token);
    expect(tokenFromInput(token)).toBe(token);
  });

  it('refuse ce qui ne ressemble pas à un jeton', () => {
    expect(tokenFromInput('')).toBeNull();
    expect(tokenFromInput('bonjour')).toBeNull();
    expect(tokenFromInput('https://exemple.org/')).toBeNull();
  });
});

describe('durées affichées', () => {
  it('écrit les durées en clair', () => {
    expect([30, 45, 60, 90, 180, 600].map(fmtSeconds)).toEqual(['30 s', '45 s', '1 min', '1 min 30', '3 min', '10 min']);
  });
});

describe('mes parties (asynchrone, plusieurs à la fois)', () => {
  const g = (id: string, over: Record<string, unknown> = {}) =>
    ({ id, mode: 'async', status: 'drawing', step: 'drawing', theme: 't', position: 1, total_cases: 4, is_host: false, my_action: 'wait', deadline_at: null, server_now: '2026-01-01T10:00:00Z', expires_at: null, players: 4, max_players: 4, invite_token: 'x', created_at: '2026-01-01T09:00:00Z', ...over }) as never;

  it('range chaque partie selon ce que le joueur a à faire', () => {
    expect(bucketOf(g('a', { my_action: 'draw' }))).toBe('mine');
    expect(bucketOf(g('b', { my_action: 'vote' }))).toBe('mine');
    expect(bucketOf(g('c', { my_action: 'wait' }))).toBe('waiting');
    expect(bucketOf(g('d', { status: 'lobby', my_action: 'wait' }))).toBe('waiting');
    expect(bucketOf(g('e', { status: 'finished', my_action: 'done' }))).toBe('done');
    expect(bucketOf(g('f', { status: 'expired', my_action: 'done' }))).toBe('done');
    expect(bucketOf(g('h', { mode: 'live', is_host: true, my_action: 'watch' }))).toBe('mine');
    expect(bucketOf(g('i', { mode: 'live', is_host: true, status: 'finished', my_action: 'done' }))).toBe('done');
  });

  it('met en tête ce qui se termine le plus tôt, avec l’horloge du serveur', () => {
    const list = [
      g('tard', { my_action: 'draw', deadline_at: '2026-01-01T20:00:00Z' }),
      g('tot', { my_action: 'vote', deadline_at: '2026-01-01T11:30:00Z' }),
      g('sans', { my_action: 'draw', deadline_at: null }),
      g('vieille', { status: 'finished', my_action: 'done', created_at: '2025-12-01T00:00:00Z' }),
      g('recente', { status: 'finished', my_action: 'done', created_at: '2025-12-30T00:00:00Z' }),
    ];
    const grouped = groupGames(list);
    expect(grouped.mine.map((x) => x.id)).toEqual(['tot', 'tard', 'sans']);
    expect(grouped.done.map((x) => x.id)).toEqual(['recente', 'vieille']);
    expect(listSecondsLeft(list[1]!)).toBe(5400);
    expect(listSecondsLeft(g('z', { deadline_at: '2025-12-31T00:00:00Z' }))).toBe(0);
    expect(listSecondsLeft(g('y'))).toBeNull();
  });
});
