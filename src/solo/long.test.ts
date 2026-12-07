import { describe, expect, it } from 'vitest';
import { multiEstimate } from '../impro/estimate';
import { COMPACT_ABOVE, LONG_FORMAT_FROM, PAGE, TAIL, isCompact, isLongFormat, pageCount, pageSlice, progressPercent, tailIndexes } from '../impro/long';
import { formatDuration, formatRange } from '../ui/duration';
import { SOLO_FORMATS, soloFormat } from './config';
import { SoloDrawing } from './drawing';
import {
  abandonGame, acceptVerdict, beginDrawing, canUseJoker, finalComic, flipCoin, heldDrawings, newSoloGame, spendJoker, submitDrawing,
  type SoloGame,
} from './engine';
import { SOLO_ESTIMATE, soloEstimate } from './estimate';
import type { Rng } from './random';

const seeded = (seed: number): Rng => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

describe('estimation de durée du Solo', () => {
  it('formule exacte pour tous les formats: (2N−2) × 120 à 180 s + (N−2) × 30 s', () => {
    for (const f of SOLO_FORMATS) {
      const n = f.cases;
      const e = soloEstimate(n);
      expect(e.lowSeconds).toBe((2 * n - 2) * 120 + (n - 2) * 30);
      expect(e.highSeconds).toBe((2 * n - 2) * 180 + (n - 2) * 30);
      expect([e.cases, e.drawings, e.flips, e.jokers]).toEqual([n, f.drawings, f.flips, f.jokers]);
    }
    expect(SOLO_ESTIMATE).toEqual({ drawLowSeconds: 120, drawHighSeconds: 180, flipSeconds: 30 });
  });

  it('fourchettes lisibles: minutes puis heures, jamais « 347 minutes »', () => {
    expect(formatRange(soloEstimate(4).lowSeconds, soloEstimate(4).highSeconds)).toBe('13 à 19 min');
    expect(formatRange(soloEstimate(64).lowSeconds, soloEstimate(64).highSeconds)).toBe('4 h 43 à 6 h 49');
    expect(formatDuration(347 * 60)).toBe('5 h 47');
    expect(formatDuration(3600)).toBe('1 h');
    expect(formatDuration(59 * 60 + 40)).toBe('1 h');
    expect(formatDuration(0)).toBe('0 min');
    for (const f of SOLO_FORMATS) expect(formatRange(soloEstimate(f.cases).lowSeconds, soloEstimate(f.cases).highSeconds)).not.toMatch(/\d{3,} min/);
    expect(formatRange(1200, 1200)).toBe('environ 20 min');
  });

  it('formats longs: 32 et 64 cases seulement', () => {
    expect(SOLO_FORMATS.filter((f) => isLongFormat(f.cases)).map((f) => f.cases)).toEqual([32, 64]);
    expect(LONG_FORMAT_FROM).toBe(32);
    expect(isCompact(16)).toBe(false);
    expect(isCompact(32)).toBe(true);
    expect(COMPACT_ABOVE).toBe(16);
  });
});

describe('estimation de durée du Multi', () => {
  const base = { totalCases: 4, maxPlayers: 4, drawSeconds: 180, voteSeconds: 60 };
  it('exemple de référence: 4 cases, 4 dessinateurs, 3 min de dessin, 1 min de vote = 20 à 24 min', () => {
    const e = multiEstimate(base);
    expect([e.lowSeconds, e.highSeconds, e.withVote]).toEqual([1200, 1440, true]);
    expect(formatRange(e.lowSeconds, e.highSeconds)).toBe('20 à 24 min');
  });

  it('trois dessinateurs ou plus: N × (dessin + vote + échanges de 1 à 2 min)', () => {
    for (const total of [4, 8, 16, 32, 64]) for (const players of [3, 4, 16]) for (const [d, v] of [[60, 30], [180, 60], [600, 180]] as const) {
      const e = multiEstimate({ totalCases: total, maxPlayers: players, drawSeconds: d, voteSeconds: v });
      expect(e.lowSeconds).toBe(total * (d + v + 60));
      expect(e.highSeconds).toBe(total * (d + v + 120));
      expect(e.withVote).toBe(true);
    }
  });

  it('deux dessinateurs: aucun temps de vote, quelle que soit la durée de vote réglée', () => {
    for (const total of [4, 8, 16, 32, 64]) for (const v of [15, 60, 600]) {
      const e = multiEstimate({ ...base, totalCases: total, maxPlayers: 2, voteSeconds: v });
      expect(e.lowSeconds).toBe(total * (180 + 60));
      expect(e.highSeconds).toBe(total * (180 + 120));
      expect(e.withVote).toBe(false);
    }
  });
});

describe('aides des formats longs', () => {
  it('pages de 16 cases, dernières cases, progression', () => {
    expect([pageCount(4), pageCount(16), pageCount(32), pageCount(64)]).toEqual([1, 1, 2, 4]);
    expect(PAGE).toBe(16);
    expect(pageSlice(0, 64)).toEqual({ from: 0, to: 16, label: 'Cases 1 à 16' });
    expect(pageSlice(3, 64)).toEqual({ from: 48, to: 64, label: 'Cases 49 à 64' });
    expect(pageSlice(9, 64).label).toBe('Cases 49 à 64');
    expect(pageSlice(1, 20).label).toBe('Cases 17 à 20');
    expect(tailIndexes(37)).toEqual([33, 34, 35, 36]);
    expect(tailIndexes(2)).toEqual([0, 1]);
    expect(tailIndexes(0)).toEqual([]);
    expect(TAIL).toBe(4);
    expect(progressPercent(37, 64)).toBe(58);
    expect(progressPercent(0, 64)).toBe(0);
    expect(progressPercent(99, 64)).toBe(100);
  });
});

describe('Solo 64 cases: parcours complet dans le moteur', () => {
  const play = (cases: number, jokerEvery = 0) => {
    const rng = seeded(11);
    const made: SoloDrawing[] = [];
    // Dessins de test: de vrais objets SoloDrawing (octets minuscules), pour mesurer leur libération.
    const mk = () => { const d = new SoloDrawing(new Uint8Array([1, 2, 3])); made.push(d); return d; };
    let g: SoloGame<SoloDrawing> = newSoloGame<SoloDrawing>(cases, rng, 'Thème de test');
    const lost: SoloDrawing[] = [];
    let flips = 0;
    let jokers = 0;
    const steps: number[] = [];
    g = submitDrawing(g, mk(), rng);
    while (g.phase === 'constraints') {
      steps.push(g.position);
      g = beginDrawing(g);
      g = submitDrawing(g, mk(), rng);
      g = submitDrawing(g, mk(), rng);
      g = flipCoin(g, () => (flips % 2 ? 0.9 : 0.1));
      flips++;
      if (jokerEvery && flips % jokerEvery === 0 && canUseJoker(g)) { g = spendJoker(g); jokers++; }
      lost.push((g.step!.winner === 'pile' ? g.step!.face : g.step!.pile)!);
      g = acceptVerdict(g, rng);
    }
    g = submitDrawing(g, mk(), rng);
    return { g, made, lost, flips, jokers, steps };
  };

  it('126 dessins, 62 pile ou face, 8 Jokers au plus, première et dernière cases libres', () => {
    const { g, flips, steps } = play(64, 3);
    expect(g.phase).toBe('done');
    expect(g.drawings).toBe(126);
    expect(g.flips).toBe(62);
    expect(flips).toBe(62);
    expect(g.format.jokers).toBe(8);
    expect(g.jokersLeft).toBe(0);
    expect(finalComic(g)).toHaveLength(64);
    expect(steps[0]).toBe(2);
    expect(steps.at(-1)).toBe(63);
    expect(steps).toHaveLength(62);
    expect(g.step).toBeNull();
  });

  it('jamais plus de 8 Jokers, jamais renouvelés, même en les demandant à chaque verdict', () => {
    const { g, jokers } = play(64, 1);
    expect(jokers).toBe(8);
    expect(g.jokersLeft).toBe(0);
  });

  it('les propositions éliminées ne sont jamais conservées: à la fin, seules les 64 cases survivantes sont détenues', () => {
    const { g, made, lost } = play(64, 2);
    expect(lost).toHaveLength(62);
    expect(heldDrawings(g)).toHaveLength(64);
    const held = new Set(heldDrawings(g));
    for (const d of lost) expect(held.has(d)).toBe(false);
    expect(made).toHaveLength(126);
  });

  it('à tout moment, une partie en cours ne détient que ses cases survivantes et la case en cours; l\'abandon ne laisse aucune donnée', () => {
    const rng = seeded(5);
    let g: SoloGame<SoloDrawing> = newSoloGame<SoloDrawing>(64, rng, 'T');
    const mk = () => new SoloDrawing(new Uint8Array([1]));
    g = submitDrawing(g, mk(), rng);
    for (let i = 0; i < 20; i++) {
      g = beginDrawing(g);
      g = submitDrawing(g, mk(), rng);
      g = submitDrawing(g, mk(), rng);
      expect(heldDrawings(g)).toHaveLength(g.survivors.length + 2);
      g = flipCoin(g, () => 0.1);
      g = acceptVerdict(g, rng);
      expect(heldDrawings(g)).toHaveLength(g.survivors.length);
    }
    expect(g.survivors).toHaveLength(21);
    expect(heldDrawings(abandonGame(g))).toHaveLength(0);
  });

  it('le format 32 cases suit les mêmes règles (62 dessins, 30 pile ou face, 4 Jokers)', () => {
    const { g } = play(32, 1);
    expect([g.drawings, g.flips, g.format.jokers, g.jokersLeft]).toEqual([62, 30, 4, 0]);
    expect(soloFormat(32).cases).toBe(32);
    expect(soloFormat(64).cases).toBe(64);
    expect(soloFormat(48).cases).toBe(4);
  });
});
