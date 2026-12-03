import { describe, expect, it, vi } from 'vitest';

vi.mock('../backend/client', () => ({ supabase: null }));

const { pollDelay } = await import('./useGame');
const { fmtSeconds, tokenFromInput } = await import('./Home');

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
