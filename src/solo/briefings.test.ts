import { describe, expect, it } from 'vitest';
import { BRIEFING, briefingKind, caseOf, faceLine, pileLine, stepId } from './briefings';
import { abandonGame, acceptVerdict, beginDrawing, flipCoin, newSoloGame, submitDrawing } from './engine';
import type { Rng } from './random';

const seededRng = (seed: number): Rng => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const draw = (g: ReturnType<typeof newSoloGame<string>>, n = 'd') => submitDrawing(g, n, seededRng(1));

describe('briefings du Solo (état de présentation)', () => {
  it('seules les quatre étapes de dessin ont un briefing', () => {
    const rng = seededRng(7);
    let g = newSoloGame<string>(4, rng, 'Un boulanger jaloux');
    expect([briefingKind(g), stepId(g)]).toEqual(['intro', 'intro']);
    g = draw(g);
    expect(g.phase).toBe('constraints');
    expect([briefingKind(g), stepId(g)]).toEqual([null, null]);
    g = beginDrawing(g);
    expect([briefingKind(g), stepId(g)]).toEqual(['pile', 'pile2']);
    g = draw(g);
    expect([briefingKind(g), stepId(g)]).toEqual(['face', 'face2']);
    g = flipCoin(draw(g), rng);
    expect(stepId(g)).toBeNull();
    g = abandonGame(g);
    expect(stepId(g)).toBeNull();
  });

  it('chaque étape de dessin d\'une partie complète a un identifiant unique (jamais réutilisable pour une autre)', () => {
    for (const cases of [4, 6, 8, 16]) {
      const rng = seededRng(cases);
      let g = newSoloGame<string>(cases, rng);
      const ids: string[] = [];
      for (let guard = 0; guard < 200 && g.phase !== 'done'; guard++) {
        const id = stepId(g);
        if (id) ids.push(id);
        if (g.phase === 'constraints') g = beginDrawing(g);
        else if (g.phase === 'flip') g = flipCoin(g, rng);
        else if (g.phase === 'verdict') g = acceptVerdict(g, rng);
        else g = draw(g);
      }
      expect(g.phase).toBe('done');
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids).toHaveLength(cases === 4 ? 6 : 2 + 2 * (cases - 2));
      expect(ids.at(-1)).toBe('final');
    }
  });

  it('Pile et Face partagent le même contexte: la case survivante de départ ne change pas entre les deux briefings', () => {
    const rng = seededRng(3);
    let g = beginDrawing(draw(newSoloGame<string>(4, rng)));
    const before = g.survivors;
    g = draw(g, 'pile');
    expect(g.phase).toBe('draw_b');
    expect(g.survivors).toBe(before);
    expect(g.survivors.at(-1)).toBe('d');
  });

  it('les répliques sont courtes, sans insulte, et variées sans hasard', () => {
    expect(new Set([1, 2, 3].map(faceLine)).size).toBe(3);
    expect(pileLine(2)).not.toBe('');
    expect(BRIEFING.final.chief).toContain('la pièce ne décidera pas');
    expect(BRIEFING.intro.lines).toContain('Aucune contrainte : tu es libre !');
    expect(caseOf({ position: 2, format: { cases: 4 } as never })).toBe('Case 2/4');
  });
});
