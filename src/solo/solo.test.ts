import { describe, expect, it } from 'vitest';
import { CONSTRAINTS, drawConstraints, progressOf, type Family } from './constraints';
import { SOLO_FORMATS, describeFormat, soloFormat } from './config';
import { SoloDrawing } from './drawing';
import {
  SoloError, CHIEF, abandonGame, acceptVerdict, againLine, beginDrawing, canUseJoker, finalComic, flipCoin, heldDrawings, isOver, newSoloGame, submitDrawing, spendJoker,
  type SoloGame, type SoloPhase,
} from './engine';
import { systemRng, type Rng } from './random';
import { SOLO_THEMES, pickTheme } from './themes';

/** Suite de tirages imposés (puis 0 quand elle est épuisée). */
const seq = (...values: number[]): Rng => { let i = 0; return () => values[i++] ?? 0; };
/** Générateur pseudo-aléatoire reproductible (mulberry32). */
const seeded = (seed: number): Rng => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const PILE = 0.1;
const FACE = 0.9;

type G = SoloGame<string>;
let n = 0;
const draw = (g: G, rng: Rng = seq()) => submitDrawing(g, `d${++n}`, rng);

/** Joue une partie complète; `coin` donne le tirage de chaque pile ou face, `joker(i)` dit s'il faut inverser le i-ème verdict. */
function play(cases: number, coin: (i: number) => number, joker: (i: number) => boolean = () => false, rng: Rng = seeded(7)) {
  let g: G = newSoloGame<string>(cases, rng, 'Thème de test');
  const phases: SoloPhase[] = [g.phase];
  let flips = 0;
  g = draw(g, rng); phases.push(g.phase);
  while (g.phase === 'constraints') {
    g = beginDrawing(g); phases.push(g.phase);
    g = draw(g, rng); phases.push(g.phase);
    g = draw(g, rng); phases.push(g.phase);
    g = flipCoin(g, seq(coin(flips))); phases.push(g.phase);
    if (joker(flips) && canUseJoker(g)) g = spendJoker(g);
    flips++;
    g = acceptVerdict(g, rng); phases.push(g.phase);
  }
  g = draw(g, rng); phases.push(g.phase);
  return { g, phases, flips };
}

describe('formats', () => {
  it('six longueurs: dessins, pile ou face et Jokers attendus', () => {
    expect(SOLO_FORMATS.map((f) => [f.cases, f.drawings, f.flips, f.jokers])).toEqual([[4, 6, 2, 0], [6, 10, 4, 1], [8, 14, 6, 1], [16, 30, 14, 2], [32, 62, 30, 4], [64, 126, 62, 8]]);
    for (const f of SOLO_FORMATS) {
      expect(f.drawings).toBe(2 * f.cases - 2);
      expect(f.flips).toBe(f.cases - 2);
    }
  });

  it('un format inconnu retombe sur 4 cases; la description est lisible', () => {
    expect(soloFormat(5).cases).toBe(4);
    expect(soloFormat(null).cases).toBe(4);
    expect(describeFormat(soloFormat(4))).toBe('4 cases · 6 dessins · 2 pile ou face');
    expect(describeFormat(soloFormat(16))).toContain('2 Jokers');
  });
});

describe('déroulement', () => {
  it.each(SOLO_FORMATS.map((f) => [f.cases, f.drawings, f.flips]))('%i cases: %i dessins et %i pile ou face exactement', (cases, drawings, flips) => {
    const { g } = play(cases!, () => PILE);
    expect(g.phase).toBe('done');
    expect(g.drawings).toBe(drawings);
    expect(g.flips).toBe(flips);
    expect(finalComic(g)).toHaveLength(cases!);
  });

  it('première case libre, A puis B puis pièce, dernière case libre', () => {
    const { phases } = play(4, () => PILE);
    expect(phases).toEqual([
      'draw_intro', 'constraints',
      'draw_a', 'draw_b', 'flip', 'verdict', 'constraints',
      'draw_a', 'draw_b', 'flip', 'verdict', 'draw_final', 'done',
    ]);
  });

  it('aucune contrainte à la première ni à la dernière case', () => {
    let g: G = newSoloGame<string>(4, seeded(1), 'T');
    expect(g.step).toBeNull();
    g = draw(g);
    expect(g.step?.constraints).toHaveLength(2);
    const last = play(4, () => PILE).g;
    expect(last.step).toBeNull();
    let h: G = newSoloGame<string>(4, seeded(2), 'T');
    h = draw(h);
    h = beginDrawing(h); h = draw(h); h = draw(h); h = flipCoin(h, seq(PILE)); h = acceptVerdict(h, seeded(3)); h = beginDrawing(h); h = draw(h); h = draw(h); h = flipCoin(h, seq(FACE));
    h = acceptVerdict(h, seeded(4));
    expect(h.phase).toBe('draw_final');
    expect(h.step).toBeNull();
  });

  it('Pile désigne la proposition A, Face la proposition B', () => {
    for (const [coin, expected] of [[PILE, 'pile'], [FACE, 'face']] as const) {
      let g: G = newSoloGame<string>(4, seeded(5), 'T');
      g = submitDrawing(g, 'intro', seeded(5));
      g = beginDrawing(g);
      g = submitDrawing(g, 'A', seeded(5));
      g = submitDrawing(g, 'B', seeded(5));
      g = flipCoin(g, seq(coin));
      expect(g.step?.flip).toBe(expected);
      g = acceptVerdict(g, seeded(5));
      expect(g.survivors).toEqual(['intro', expected === 'pile' ? 'A' : 'B']);
    }
  });

  it('la pièce est équitable: 50 % de chaque côté avec un générateur uniforme', () => {
    let pile = 0;
    const rng = seeded(99);
    for (let i = 0; i < 4000; i++) {
      let g: G = newSoloGame<string>(4, rng, 'T');
      g = draw(g, rng); g = beginDrawing(g); g = draw(g, rng); g = draw(g, rng);
      if (flipCoin(g, rng).step?.flip === 'pile') pile++;
    }
    expect(pile / 4000).toBeGreaterThan(0.47);
    expect(pile / 4000).toBeLessThan(0.53);
    expect(systemRng()).toBeGreaterThanOrEqual(0);
  });
});

describe('garanties du moteur', () => {
  const upToFlip = () => {
    let g: G = newSoloGame<string>(6, seeded(3), 'T');
    g = draw(g); g = beginDrawing(g); g = draw(g);
    return g;
  };
  const codeOf = (fn: () => unknown) => { try { fn(); } catch (e) { return e instanceof SoloError ? e.code : 'autre'; } return 'aucune erreur'; };

  it('impossible de lancer la pièce avant la validation des deux propositions', () => {
    const a = upToFlip();
    expect(a.phase).toBe('draw_b');
    expect(codeOf(() => flipCoin(a, seq(PILE)))).toBe('ILLEGAL_PHASE');
    expect(codeOf(() => flipCoin(beginDrawing(draw(newSoloGame<string>(4, seeded(1), 'T'))), seq(PILE)))).toBe('ILLEGAL_PHASE');
  });

  it('impossible de relancer la pièce ni de redessiner une proposition validée', () => {
    let g = draw(upToFlip());
    g = flipCoin(g, seq(FACE));
    expect(codeOf(() => flipCoin(g, seq(PILE)))).toBe('ILLEGAL_PHASE');
    expect(codeOf(() => draw(g))).toBe('ILLEGAL_PHASE');
    expect(g.step?.flip).toBe('face');
  });

  it('une proposition validée ne peut plus être remplacée: aucune action ne touche à A ou B déjà posées', () => {
    let g = upToFlip();
    const a = g.step!.pile;
    g = draw(g);
    expect(g.step!.pile).toBe(a);
    expect(codeOf(() => beginDrawing(g))).toBe('ILLEGAL_PHASE');
    expect(codeOf(() => draw(g, seq()))).toBe('ILLEGAL_PHASE');
  });

  it('actions refusées hors de leur étape', () => {
    const g: G = newSoloGame<string>(4, seeded(1), 'T');
    expect(codeOf(() => beginDrawing(g))).toBe('ILLEGAL_PHASE');
    expect(codeOf(() => acceptVerdict(g, seeded(1)))).toBe('ILLEGAL_PHASE');
    expect(codeOf(() => spendJoker(g))).toBe('ILLEGAL_PHASE');
    expect(codeOf(() => finalComic(g))).toBe('ILLEGAL_PHASE');
  });

  it('une partie terminée ou abandonnée n\'accepte plus aucune action', () => {
    const done = play(4, () => PILE).g;
    expect(codeOf(() => draw(done))).toBe('GAME_OVER');
    expect(codeOf(() => abandonGame(done))).toBe('GAME_OVER');
    const gone = abandonGame(newSoloGame<string>(4, seeded(1), 'T'));
    expect(codeOf(() => draw(gone))).toBe('GAME_OVER');
    expect(isOver(gone)).toBe(true);
  });

  it('le moteur ne modifie jamais l\'état reçu', () => {
    const g = upToFlip();
    const before = JSON.stringify(g);
    draw(g);
    expect(JSON.stringify(g)).toBe(before);
  });
});

describe('Jokers', () => {
  const atVerdict = (cases: number, coin = PILE) => {
    let g: G = newSoloGame<string>(cases, seeded(11), 'T');
    g = draw(g); g = beginDrawing(g); g = draw(g); g = draw(g);
    return flipCoin(g, seq(coin));
  };
  const codeOf = (fn: () => unknown) => { try { fn(); } catch (e) { return e instanceof SoloError ? e.code : 'autre'; } return 'aucune erreur'; };

  it('aucun Joker sur 4 cases', () => {
    const g = atVerdict(4);
    expect(g.jokersLeft).toBe(0);
    expect(canUseJoker(g)).toBe(false);
    expect(codeOf(() => spendJoker(g))).toBe('NO_JOKER');
  });

  it('un Joker inverse le verdict sans nouveau tirage et se consomme', () => {
    for (const [coin, first, after] of [[PILE, 'pile', 'face'], [FACE, 'face', 'pile']] as const) {
      const g = atVerdict(6, coin);
      expect(g.step?.winner).toBe(first);
      expect(canUseJoker(g)).toBe(true);
      const j = spendJoker(g);
      expect(j.step?.winner).toBe(after);
      expect(j.step?.flip).toBe(first);
      expect(j.jokersLeft).toBe(0);
      expect(j.flips).toBe(g.flips);
    }
  });

  it('un seul Joker par verdict, même s\'il en reste un autre', () => {
    const g = atVerdict(16);
    expect(g.jokersLeft).toBe(2);
    const j = spendJoker(g);
    expect(j.jokersLeft).toBe(1);
    expect(canUseJoker(j)).toBe(false);
    expect(codeOf(() => spendJoker(j))).toBe('JOKER_ALREADY_USED');
  });

  it('16 cases: deux Jokers au plus sur toute la partie, jamais renouvelés ni gagnés', () => {
    const { g } = play(16, () => PILE, () => true);
    expect(g.jokersLeft).toBe(0);
    expect(g.flips).toBe(14);
    expect(g.drawings).toBe(30);
  });

  it('6 et 8 cases: un seul Joker disponible dès le début', () => {
    expect(newSoloGame<string>(6, seeded(1)).jokersLeft).toBe(1);
    expect(newSoloGame<string>(8, seeded(1)).jokersLeft).toBe(1);
    expect(newSoloGame<string>(16, seeded(1)).jokersLeft).toBe(2);
    expect(newSoloGame<string>(4, seeded(1)).jokersLeft).toBe(0);
    const { g } = play(8, () => FACE, (i) => i === 0 || i === 3);
    expect(g.jokersLeft).toBe(0);
  });

  it('le Joker décide de la case conservée', () => {
    let g = atVerdict(6, PILE);
    g = spendJoker(g);
    const loser = g.step!.pile;
    const winner = g.step!.face;
    g = acceptVerdict(g, seeded(2));
    expect(g.survivors[1]).toBe(winner);
    expect(heldDrawings(g)).not.toContain(loser);
  });
});

describe('proposition perdante, BD finale et abandon', () => {
  it('la proposition perdante disparaît de l\'état dès le verdict confirmé', () => {
    let g: G = newSoloGame<string>(4, seeded(1), 'T');
    g = submitDrawing(g, 'intro', seeded(1)); g = beginDrawing(g);
    g = submitDrawing(g, 'perdante', seeded(1)); g = submitDrawing(g, 'gagnante', seeded(1));
    g = flipCoin(g, seq(FACE));
    expect(heldDrawings(g)).toContain('perdante');
    g = acceptVerdict(g, seeded(1));
    expect(JSON.stringify(g)).not.toContain('perdante');
    expect(g.survivors).toEqual(['intro', 'gagnante']);
    expect(g.step?.pile ?? null).toBeNull();
  });

  it('la BD finale ne contient que les cases survivantes, dans l\'ordre', () => {
    const { g } = play(4, (i) => (i === 0 ? PILE : FACE));
    const comic = finalComic(g);
    expect(comic).toHaveLength(4);
    expect(new Set(comic).size).toBe(4);
    expect(heldDrawings(g)).toHaveLength(4);
  });

  it('abandonner vide tout et libère les dessins', () => {
    let g: G = newSoloGame<string>(6, seeded(1), 'Secret');
    g = draw(g); g = beginDrawing(g); g = draw(g);
    const gone = abandonGame(g);
    expect(gone.phase).toBe('abandoned');
    expect(gone.survivors).toEqual([]);
    expect(gone.step).toBeNull();
    expect(gone.theme).toBe('');
    expect(heldDrawings(gone)).toEqual([]);
    expect(JSON.stringify(gone)).not.toContain('Secret');
  });

  it('un dessin libéré rend ses octets et son adresse temporaire', () => {
    const d = new SoloDrawing(new Uint8Array([1, 2, 3]));
    const url = d.url;
    expect(url.startsWith('blob:')).toBe(true);
    expect(d.url).toBe(url);
    d.release();
    expect(d.released).toBe(true);
    expect(() => d.png).toThrow();
    d.release();
  });
});

describe('contraintes narratives', () => {
  it('une banque de contraintes originales, sans doublon d\'identifiant ni de texte', () => {
    expect(CONSTRAINTS.length).toBeGreaterThanOrEqual(36);
    expect(new Set(CONSTRAINTS.map((k) => k.id)).size).toBe(CONSTRAINTS.length);
    expect(new Set(CONSTRAINTS.map((k) => k.text)).size).toBe(CONSTRAINTS.length);
    const families = new Set<Family>(CONSTRAINTS.map((k) => k.family));
    expect([...families].sort()).toEqual(['emotion', 'evenement', 'mise_en_scene', 'objet', 'personnage', 'rebondissement', 'relation', 'revelation', 'temporalite']);
    for (const k of CONSTRAINTS) {
      expect(k.text).toMatch(/\.$/);
      expect(Object.keys(k).sort().filter((key) => !['id', 'family', 'text', 'from', 'to'].includes(key))).toEqual([]);
    }
  });

  const eligibleAt = (pos: number, total: number) => CONSTRAINTS.filter((k) => (k.from ?? 0) <= progressOf(pos, total) && (k.to ?? 1) >= progressOf(pos, total));

  it('deux contraintes toujours différentes pour une même case, éligibles à la progression, dans chaque format', () => {
    for (const f of SOLO_FORMATS) {
      for (let seed = 1; seed <= 60; seed++) {
        const rng = seeded(seed);
        for (let pos = 2; pos < f.cases; pos++) {
          const [a, b] = drawConstraints(rng, pos, f.cases);
          expect(a.id).not.toBe(b.id);
          const ids = eligibleAt(pos, f.cases).map((k) => k.id);
          expect(ids).toContain(a.id);
          expect(ids).toContain(b.id);
        }
      }
    }
    // Même avec un générateur bloqué sur ses valeurs extrêmes, jamais deux fois la même.
    for (const v of [0, 0.999999]) {
      const [a, b] = drawConstraints(() => v, 3, 8);
      expect(a.id).not.toBe(b.id);
    }
  });

  it('une contrainte peut réapparaître dès l\'étape suivante, sans limite', () => {
    const rng = seq(0, 0, 0, 0);
    const first = drawConstraints(rng, 2, 8);
    const next = drawConstraints(rng, 3, 8);
    expect(next.map((k) => k.id)).toEqual(first.map((k) => k.id));
    // Dans une vraie partie: le tirage constant ramène les mêmes contraintes à chaque case tant qu'elles restent éligibles.
    let g: G = newSoloGame<string>(16, () => 0, 'T');
    g = draw(g, () => 0);
    const seen: string[] = [];
    while (g.phase === 'constraints') {
      seen.push(...g.step!.constraints.map((k) => k.id));
      g = beginDrawing(g); g = draw(g, () => 0); g = draw(g, () => 0); g = flipCoin(g, () => 0); g = acceptVerdict(g, () => 0);
    }
    expect(seen).toHaveLength(28);
    expect(new Set(seen).size).toBeLessThan(10);
    expect(seen.filter((id) => id === seen[0]).length).toBeGreaterThan(5);
  });

  it('une contrainte est tirée plusieurs fois au fil d\'une partie aléatoire', () => {
    let games = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const rng = seeded(seed);
      let g: G = newSoloGame<string>(8, rng, 'T');
      g = draw(g, rng);
      const seen: string[] = [];
      while (g.phase === 'constraints') {
        seen.push(...g.step!.constraints.map((k) => k.id));
        g = beginDrawing(g); g = draw(g, rng); g = draw(g, rng); g = flipCoin(g, rng); g = acceptVerdict(g, rng);
      }
      if (new Set(seen).size < seen.length) games++;
    }
    expect(games).toBeGreaterThan(40);
  });

  it('les parties de 16 cases ne peuvent pas épuiser la pioche: 14 cases, deux contraintes différentes à chacune', () => {
    for (let seed = 1; seed <= 100; seed++) {
      const rng = seeded(seed);
      let g: G = newSoloGame<string>(16, rng, 'T');
      g = draw(g, rng);
      let steps = 0;
      while (g.phase === 'constraints') {
        const [a, b] = g.step!.constraints;
        expect(a.id).not.toBe(b.id);
        steps++;
        g = beginDrawing(g); g = draw(g, rng); g = draw(g, rng); g = flipCoin(g, rng); g = acceptVerdict(g, rng);
      }
      expect(steps).toBe(14);
      expect(g.phase).toBe('draw_final');
      expect(g.step).toBeNull();
    }
  });

  it('les répétitions ne modifient pas les probabilités: aucune mémoire dans le tirage', () => {
    const N = 60000;
    const rng = seeded(2024);
    const e2 = eligibleAt(2, 8);
    const e3 = eligibleAt(3, 8);
    const firstCount = new Map<string, number>();
    let same = 0;
    let secondOfFirst = 0;
    for (let i = 0; i < N; i++) {
      const [a, b] = drawConstraints(rng, 2, 8);
      const [c] = drawConstraints(rng, 3, 8);
      firstCount.set(a.id, (firstCount.get(a.id) ?? 0) + 1);
      if (c.id === a.id) same++;
      if (b.id === a.id) secondOfFirst++;
    }
    expect(secondOfFirst).toBe(0);
    // Premier tirage équiprobable parmi les éligibles.
    for (const k of e2) expect(Math.abs((firstCount.get(k.id) ?? 0) / N - 1 / e2.length)).toBeLessThan(0.008);
    // La contrainte de la case précédente n'est ni favorisée ni défavorisée à la case suivante.
    const both = e2.filter((k) => e3.some((x) => x.id === k.id)).length;
    expect(Math.abs(same / N - both / (e2.length * e3.length))).toBeLessThan(0.004);
  });

  it('le second tirage exclut seulement le premier et reste équiprobable', () => {
    const N = 60000;
    const pool = eligibleAt(3, 8);
    expect(pool.length).toBeGreaterThan(20);
    const second = new Map<string, number>();
    const rng2 = seeded(78);
    for (let i = 0; i < N; i++) {
      const id = drawConstraints(rng2, 3, 8)[1].id;
      second.set(id, (second.get(id) ?? 0) + 1);
    }
    for (const k of pool) expect(Math.abs((second.get(k.id) ?? 0) / N - 1 / pool.length)).toBeLessThan(0.008);
  });

  it('le moteur signale les répétitions pour le Rédacteur en chef sans en tenir compte au tirage', () => {
    const rng: Rng = () => 0;
    let g: G = newSoloGame<string>(6, rng, 'T');
    g = draw(g, rng);
    expect(g.step!.repeated).toEqual([]);
    const first = g.step!.constraints.map((k) => k.id);
    g = beginDrawing(g); g = draw(g, rng); g = draw(g, rng); g = flipCoin(g, rng); g = acceptVerdict(g, rng);
    expect(g.step!.constraints.map((k) => k.id)).toEqual(first);
    expect(g.step!.repeated).toEqual(first);
    const lines = new Set([2, 3, 4, 5, 6, 7].map(againLine));
    expect(lines.size).toBe(CHIEF.again.length);
    for (const l of lines) expect(CHIEF.again).toContain(l);
    expect(abandonGame(g).seen).toEqual([]);
  });
});

describe('thèmes locaux', () => {
  it('la banque versionnée est embarquée et le tirage est local', () => {
    expect(SOLO_THEMES.length).toBeGreaterThan(100);
    expect(SOLO_THEMES).toContain(pickTheme(seeded(1)));
    expect(pickTheme(seq(0.9999))).toBe(SOLO_THEMES[SOLO_THEMES.length - 1]);
    expect(pickTheme(seq(0), [])).toBe('Thème libre');
  });
});

