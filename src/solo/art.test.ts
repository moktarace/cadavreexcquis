import { describe, expect, it } from 'vitest';
import { CONSTRAINTS } from './constraints';
import { SOLO_FORMATS, boardColumns } from './config';
import { FAMILY_SPRITES, MOODS, chiefRows, sceneRows } from './art';

describe('pixel art du Solo', () => {
  it('chaque humeur du Rédacteur en chef est une grille rectangulaire de même taille', () => {
    const sizes = new Set(MOODS.map((m) => `${chiefRows(m)[0]!.length}x${chiefRows(m).length}`));
    expect(sizes.size).toBe(1);
    for (const m of MOODS) for (const row of chiefRows(m)) expect(row.length).toBe(chiefRows(m)[0]!.length);
  });

  it('les cinq expressions sont toutes différentes et partagent le même costume', () => {
    const faces = MOODS.map((m) => chiefRows(m).join('\n'));
    expect(new Set(faces).size).toBe(MOODS.length);
    const body = (m: (typeof MOODS)[number]) => chiefRows(m).slice(17).join('\n').replace(/[^nNwrk.]/g, '');
    for (const m of MOODS) expect(body(m)).toBe(body('neutral'));
  });

  it('chaque famille de contrainte a son icône, régulière et sur 12 colonnes', () => {
    for (const k of CONSTRAINTS) expect(FAMILY_SPRITES[k.family]).toBeDefined();
    for (const [family, sprite] of Object.entries(FAMILY_SPRITES)) {
      expect(sprite.label, family).toBeTruthy();
      for (const row of sprite.rows) expect(row.length, `${family}: ${row}`).toBe(12);
      expect(sprite.rows.length).toBeLessThanOrEqual(12);
    }
  });

  it('les petites scènes sont des grilles 16×12', () => {
    for (const scene of ['house', 'sun', 'moon'] as const) {
      const rows = sceneRows(scene);
      expect(rows).toHaveLength(12);
      for (const r of rows) expect(r).toHaveLength(16);
    }
  });

  it('la progression reste lisible pour tous les formats: 8 colonnes au plus', () => {
    for (const f of SOLO_FORMATS) expect(boardColumns(f.cases)).toBeLessThanOrEqual(8);
    expect(boardColumns(4)).toBe(4);
    expect(boardColumns(16)).toBe(8);
  });
});
